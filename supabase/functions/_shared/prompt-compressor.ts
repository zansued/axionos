/**
 * Prompt Compression Engine — AI Efficiency Layer
 *
 * Compresses engineering context before sending to LLMs.
 * Preserves: architecture decisions, dependency constraints,
 * unresolved errors, build config, system rules, and fenced code blocks.
 * Removes: redundant blank lines and verbose non-code prose.
 *
 * Uses cheapest available provider (DeepSeek or OpenAI) via `ai-router.ts`.
 */

import { routeRequest } from "./ai-router.ts";
import { isReasoningOrGpt5Model, usesMaxCompletionTokens } from "./text-encoding.ts";

const COMPRESSION_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_TOKENS_CAP = 4096;
const MAX_AI_INPUT_CHARS = 48_000;
const LOVABLE_GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";

export interface CompressionResult {
  compressed: string;
  originalTokens: number;
  compressedTokens: number;
  ratio: number;
  usedAI: boolean;
}

/** Approximate token count (1 token ≈ 4 chars) */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Code-fence-aware, linear-time (ReDoS-safe) pre-compression.
 * - Preserves fenced code blocks (```...``` and ~~~...~~~) verbatim
 *   (never strips `//` comments, `console.*`, SQL, JSX, or TS lines).
 * - Outside code fences: trims trailing whitespace, collapses repeated
 *   horizontal separator lines, and collapses excessive consecutive blank lines.
 */
function preCompress(text: string): string {
  const lines = text.split(/\r?\n/);
  const output: string[] = [];

  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;
  let consecutiveBlanks = 0;
  let prevWasSeparator = false;

  for (const rawLine of lines) {
    const trimmedStart = rawLine.trimStart();

    if (activeFenceChar === null) {
      // Detect opening markdown code fence (3+ backticks or tildes)
      const firstChar = trimmedStart[0];
      if (firstChar === "`" || firstChar === "~") {
        let len = 0;
        while (len < trimmedStart.length && trimmedStart[len] === firstChar) len++;
        if (len >= 3) {
          activeFenceChar = firstChar;
          activeFenceLen = len;
          consecutiveBlanks = 0;
          prevWasSeparator = false;
          output.push(rawLine);
          continue;
        }
      }

      // Outside code fence: trim trailing spaces/tabs only
      const cleaned = rawLine.replace(/[ \t]+$/, "");

      if (cleaned.length === 0) {
        consecutiveBlanks++;
        if (consecutiveBlanks <= 1) {
          output.push("");
        }
        continue;
      }

      consecutiveBlanks = 0;

      // Collapse repeated separator lines (--- / ===) without backtracking regex
      const trimmedBoth = cleaned.trim();
      const isSeparator =
        trimmedBoth.length >= 3 &&
        (trimmedBoth.split("").every((ch) => ch === "-") ||
          trimmedBoth.split("").every((ch) => ch === "="));

      if (isSeparator) {
        if (!prevWasSeparator) {
          output.push("---");
          prevWasSeparator = true;
        }
        continue;
      }

      prevWasSeparator = false;
      output.push(cleaned);
    } else {
      // Inside code fence: preserve verbatim
      output.push(rawLine);

      // Detect matching closing fence (same char, at least as many, only optional trailing whitespace)
      if (trimmedStart[0] === activeFenceChar) {
        let len = 0;
        while (len < trimmedStart.length && trimmedStart[len] === activeFenceChar) len++;
        if (len >= activeFenceLen && trimmedStart.slice(len).trim().length === 0) {
          activeFenceChar = null;
          activeFenceLen = 0;
        }
      }
    }
  }

  // Strip leading and trailing empty lines only
  let start = 0;
  while (start < output.length && output[start] === "") start++;
  let end = output.length;
  while (end > start && output[end - 1] === "") end--;

  return output.slice(start, end).join("\n");
}

/**
 * Extract critical context markers that must be preserved.
 */
function extractCriticalMarkers(text: string): string[] {
  const markers: string[] = [];

  // Architecture decisions
  const adrMatches = text.match(/(?:ADR|decision|architecture)[：:]\s*[^\n]+/gi);
  if (adrMatches) markers.push(...adrMatches.slice(0, 10));

  // Dependency constraints
  const depMatches = text.match(/(?:depends on|requires|peer dependency|version)[：:]\s*[^\n]+/gi);
  if (depMatches) markers.push(...depMatches.slice(0, 10));

  // Errors
  const errMatches = text.match(/(?:error|failure|bug|issue|broken)[：:]\s*[^\n]+/gi);
  if (errMatches) markers.push(...errMatches.slice(0, 10));

  // Build config
  const buildMatches = text.match(/(?:vite|webpack|tsconfig|build|bundle)[：:]\s*[^\n]+/gi);
  if (buildMatches) markers.push(...buildMatches.slice(0, 5));

  return markers;
}

/**
 * Compress a prompt/context using safe rule-based cleanup + optional AI summarization.
 * On failure or missing API key, returns the full `preCompressed` text without silent truncation.
 *
 * @param text - The text to compress
 * @param apiKey - Optional API key fallback for Lovable Gateway when env vars are unset
 * @param maxOutputTokens - Target compressed size in tokens
 * @param skipAI - If true, only use rule-based compression
 */
export async function compressPrompt(
  text: string,
  apiKey: string,
  maxOutputTokens = 2000,
  skipAI = false,
): Promise<CompressionResult> {
  const originalTokens = estimateTokens(text);

  // Skip compression for short texts
  if (originalTokens <= maxOutputTokens) {
    return {
      compressed: text,
      originalTokens,
      compressedTokens: originalTokens,
      ratio: 1,
      usedAI: false,
    };
  }

  // Phase 1: Safe code-fence-aware pre-compression
  const preCompressed = preCompress(text);
  const preTokens = estimateTokens(preCompressed);
  const preRatio = originalTokens > 0 ? Math.min(1, preTokens / originalTokens) : 1;

  // If rule-based is enough or AI skipped, return full pre-compressed text
  if (preTokens <= maxOutputTokens || skipAI) {
    return {
      compressed: preCompressed,
      originalTokens,
      compressedTokens: preTokens,
      ratio: preRatio,
      usedAI: false,
    };
  }

  // Avoid silent truncation if input exceeds safe AI compression window
  if (preCompressed.length > MAX_AI_INPUT_CHARS) {
    return {
      compressed: preCompressed,
      originalTokens,
      compressedTokens: preTokens,
      ratio: 1,
      usedAI: false,
    };
  }

  // Phase 2: AI-powered summarization resolved directly via ai-router (no circular ai-client import)
  const routing = routeRequest({ taskClass: "prompt_compression" });
  const config = routing.primary;
  const trimmedCallerKey = (apiKey || "").trim();
  const effectiveKey =
    config.key ||
    (config.url === LOVABLE_GATEWAY_URL && trimmedCallerKey && !trimmedCallerKey.startsWith("sk-")
      ? trimmedCallerKey
      : "");

  if (!effectiveKey) {
    return {
      compressed: preCompressed,
      originalTokens,
      compressedTokens: preTokens,
      ratio: 1,
      usedAI: false,
    };
  }

  const criticalMarkers = extractCriticalMarkers(preCompressed);
  const cappedMaxTokens = Math.max(1, Math.min(Math.floor(maxOutputTokens), MAX_OUTPUT_TOKENS_CAP));

  const systemPrompt = `You are a technical context compressor for a software engineering AI pipeline.
Compress the following engineering context to ~${cappedMaxTokens} tokens.

MUST PRESERVE:
- Architecture decisions and ADRs
- Dependency constraints and version requirements
- Unresolved errors and their root causes
- Build configuration details
- System rules and constraints
- Type signatures and interfaces
- File paths and module names

MUST REMOVE:
- Verbose explanations and rationale paragraphs
- Redundant information
- Generic descriptions

Output ONLY the compressed context. No commentary.`;

  const userPrompt = `Critical markers to preserve:\n${criticalMarkers.join("\n")}\n\n---\n\nContext to compress:\n${preCompressed}`;

  const body: Record<string, unknown> = {
    model: config.model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };

  if (usesMaxCompletionTokens(config.model)) {
    body.max_completion_tokens = cappedMaxTokens;
  } else {
    body.max_tokens = cappedMaxTokens;
  }

  if (!isReasoningOrGpt5Model(config.model)) {
    body.temperature = 0.1;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new DOMException(`Compression timed out after ${COMPRESSION_TIMEOUT_MS}ms`, "TimeoutError"));
  }, COMPRESSION_TIMEOUT_MS);

  try {
    const resp = await fetch(config.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${effectiveKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      console.warn(`[prompt-compressor] Provider returned ${resp.status}, keeping full preCompressed text`);
    } else {
      const data = await resp.json();
      const aiContent = typeof data.choices?.[0]?.message?.content === "string"
        ? data.choices[0].message.content.trim()
        : "";
      const finishReason = data.choices?.[0]?.finish_reason;

      if (aiContent.length > 0 && finishReason !== "length") {
        const compressedTokens = estimateTokens(aiContent);
        if (compressedTokens < preTokens) {
          return {
            compressed: aiContent,
            originalTokens,
            compressedTokens,
            ratio: originalTokens > 0 ? compressedTokens / originalTokens : 1,
            usedAI: true,
          };
        }
      }
    }
  } catch (e) {
    console.warn("[prompt-compressor] AI compression failed, keeping full preCompressed text:", e);
  } finally {
    clearTimeout(timeoutId);
  }

  // Fallback: return full preCompressed text WITHOUT silent truncation
  return {
    compressed: preCompressed,
    originalTokens,
    compressedTokens: preTokens,
    ratio: 1,
    usedAI: false,
  };
}
