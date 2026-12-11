// Unified AI client: handles OpenAI and DeepSeek with retries, cost tracking,
// and AI Efficiency Layer (prompt compression, semantic cache, model routing).
// Primary providers: OpenAI + DeepSeek. No Gemini defaults.
// Routing delegated to Canonical AI Router + Routing Matrix.

import { compressPrompt } from "./prompt-compressor.ts";
import { lookupCache, storeInCache, type CacheMiss } from "./semantic-cache.ts";
import { routeRequest, logRoutingDecision, type ProviderConfig, type RoutingTier } from "./ai-router.ts";
import { estimateTokenCost, CANONICAL_MODELS } from "./ai-routing-matrix.ts";
import { isReasoningOrGpt5Model, usesMaxCompletionTokens } from "./text-encoding.ts";

const DEFAULT_FETCH_TIMEOUT_MS = 45_000;
const OPENAI_API_URL = "https://api.openai.com/v1/chat/completions";
const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";
const LOVABLE_GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const DETERMINISTIC_4XX_STATUSES = new Set([400, 401, 402, 403, 404, 422]);
const PROVIDER_FALLBACK_4XX_STATUSES = new Set([401, 402, 403, 404]);
const MISSING_KEY_ERROR =
  "AI API key não configurada. Defina OPENAI_API_KEY, DEEPSEEK_API_KEY ou LOVABLE_API_KEY nas variáveis de ambiente do Supabase.";

class NonRetryableAIError extends Error {
  readonly status?: number;
  readonly allowFallback: boolean;

  constructor(message: string, status?: number, allowFallback = false) {
    super(message);
    this.name = "NonRetryableAIError";
    this.status = status;
    this.allowFallback = allowFallback;
  }
}

function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException("Aborted", "AbortError"));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException(`AI request timed out after ${timeoutMs}ms`, "TimeoutError"));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

function sleepWithAbort(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.reject(
      abortSignal.reason instanceof Error
        ? abortSignal.reason
        : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        abortSignal?.reason instanceof Error
          ? abortSignal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

function buildChatCompletionBody(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  options: {
    jsonMode?: boolean;
    stream?: boolean;
    maxTokens?: number;
    temperature?: number;
  } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };

  if (options.jsonMode) body.response_format = { type: "json_object" };
  if (options.stream) body.stream = true;

  if (typeof options.maxTokens === "number" && options.maxTokens > 0) {
    if (usesMaxCompletionTokens(model)) {
      body.max_completion_tokens = options.maxTokens;
    } else {
      body.max_tokens = options.maxTokens;
    }
  }

  if (typeof options.temperature === "number" && !isReasoningOrGpt5Model(model)) {
    body.temperature = options.temperature;
  }

  return body;
}

export interface AIResult {
  content: string;
  tokens: number;
  durationMs: number;
  costUsd: number;
  model: string;
  /** Efficiency layer metadata */
  efficiency?: {
    cacheHit: boolean;
    compressionRatio: number;
    routedModel: string;
    complexity: string;
    tokensSaved: number;
  };
}

export interface AIConfig {
  url: string;
  key: string;
  model: string;
  proModel: string;
}

/** Get AI configuration based on available API keys.
 *  Priority: OpenAI > DeepSeek > Lovable Gateway (last resort).
 *  No Gemini defaults.
 */
export function getAIConfig(): AIConfig {
  const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")?.trim();
  const DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY")?.trim();

  if (OPENAI_API_KEY) {
    return {
      url: "https://api.openai.com/v1/chat/completions",
      key: OPENAI_API_KEY,
      model: Deno.env.get("OPENAI_MODEL_FAST")?.trim() || CANONICAL_MODELS.GPT5_MINI,
      proModel: Deno.env.get("OPENAI_MODEL_STRONG")?.trim() || CANONICAL_MODELS.GPT5_4,
    };
  }

  if (DEEPSEEK_API_KEY) {
    return {
      url: "https://api.deepseek.com/v1/chat/completions",
      key: DEEPSEEK_API_KEY,
      model: Deno.env.get("DEEPSEEK_MODEL_FAST")?.trim() || CANONICAL_MODELS.DEEPSEEK_CHAT,
      proModel: Deno.env.get("DEEPSEEK_MODEL_STRONG")?.trim() || CANONICAL_MODELS.DEEPSEEK_REASONER,
    };
  }

  // Last resort: Lovable AI Gateway — explicit OpenAI models, never Gemini
  const LOVABLE_KEY = Deno.env.get("LOVABLE_API_KEY")?.trim() || "";
  return {
    url: LOVABLE_GATEWAY_URL,
    key: LOVABLE_KEY,
    model: CANONICAL_MODELS.GATEWAY_GPT5_NANO,
    proModel: CANONICAL_MODELS.GATEWAY_GPT5_MINI,
  };
}

/**
 * Call AI with Efficiency Layer: compression → cache → routing → retry.
 * Uses canonical AI Router for provider selection.
 */
export async function callAI(
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  jsonMode = false,
  maxRetries = 3,
  usePro = false,
  stage?: string,
  orgId?: string,
  initiativeId?: string,
  skipEfficiency = false,
  abortSignal?: AbortSignal,
): Promise<AIResult> {
  if (abortSignal?.aborted) {
    throw abortSignal.reason instanceof Error
      ? abortSignal.reason
      : new DOMException("Aborted", "AbortError");
  }

  const routing = routeRequest({
    systemPrompt,
    userPrompt,
    stage,
    forceTier: usePro ? "high_confidence" : undefined,
  });
  logRoutingDecision(routing.metadata);

  // Build a deduplicated multi-step fallback chain with valid keys matching each target provider URL.
  // Never inject a caller-supplied key onto a mismatched provider URL.
  const configs: ProviderConfig[] = [];
  const pushUniqueConfig = (candidate: ProviderConfig | undefined) => {
    if (!candidate || !candidate.key) return;
    if (!configs.some((c) => c.url === candidate.url && c.model === candidate.model)) {
      configs.push(candidate);
    }
  };

  // 1. Primary provider from router
  if (routing.primary.key) {
    pushUniqueConfig(routing.primary);
  } else {
    const trimmedCallerKey = (apiKey || "").trim();
    if (
      trimmedCallerKey &&
      routing.primary.url === LOVABLE_GATEWAY_URL &&
      !trimmedCallerKey.startsWith("sk-")
    ) {
      pushUniqueConfig({
        url: routing.primary.url,
        key: trimmedCallerKey,
        model: routing.primary.model,
      });
    }
  }

  // 2. If primary targets OpenAI with a gpt-5* model, add gpt-4o-mini immediately after
  //    so OpenAI accounts without GPT-5 project access degrade cleanly on 403/404.
  if (
    routing.primary.key &&
    routing.primary.url === OPENAI_API_URL &&
    routing.primary.model.startsWith("gpt-5")
  ) {
    pushUniqueConfig({
      url: routing.primary.url,
      key: routing.primary.key,
      model: CANONICAL_MODELS.GPT4O_MINI,
    });
  }

  // 3. Router fallback (when key present & distinct)
  if (routing.fallback?.key) {
    pushUniqueConfig(routing.fallback);
    if (
      routing.fallback.url === OPENAI_API_URL &&
      routing.fallback.model.startsWith("gpt-5")
    ) {
      pushUniqueConfig({
        url: routing.fallback.url,
        key: routing.fallback.key,
        model: CANONICAL_MODELS.GPT4O_MINI,
      });
    }
  }

  // 4. DeepSeek direct fallback (if configured and not already in chain)
  const deepseekKey = Deno.env.get("DEEPSEEK_API_KEY")?.trim();
  if (deepseekKey && !configs.some((c) => c.url === DEEPSEEK_API_URL)) {
    pushUniqueConfig({
      url: DEEPSEEK_API_URL,
      key: deepseekKey,
      model: usePro ? CANONICAL_MODELS.DEEPSEEK_REASONER : CANONICAL_MODELS.DEEPSEEK_CHAT,
    });
  }

  // 5. Lovable AI Gateway last-resort fallback (if configured and not already in chain)
  const lovableKey = Deno.env.get("LOVABLE_API_KEY")?.trim();
  if (lovableKey && !configs.some((c) => c.url === LOVABLE_GATEWAY_URL)) {
    pushUniqueConfig({
      url: LOVABLE_GATEWAY_URL,
      key: lovableKey,
      model: CANONICAL_MODELS.GATEWAY_GPT5_MINI,
    });
  }

  if (configs.length === 0) {
    throw new Error(MISSING_KEY_ERROR);
  }

  const effectiveKey = configs[0].key;
  const effectiveModel = configs[0].model;

  let compressedSystem = systemPrompt;
  let compressedUser = userPrompt;
  let compressionRatio = 1;
  let tokensSaved = 0;
  let efficiencyOverheadMs = 0;
  let cacheMissData: CacheMiss | null = null;

  // ── Efficiency Layer ──
  // OX-2: Skipped in execution stage — verified overhead (up to 3 extra AI calls per invocation)
  // exceeds benefit when cache hit rate is near-zero (unique code gen prompts).
  if (!skipEfficiency) {
    // 1. Prompt Compression
    const compressionStart = Date.now();
    try {
      const combined = systemPrompt + "\n" + userPrompt;
      if (combined.length > 8000) {
        const result = await compressPrompt(userPrompt, effectiveKey, 3000);
        compressedUser = result.compressed;
        compressionRatio = result.ratio;
        tokensSaved = Math.max(0, result.originalTokens - result.compressedTokens);
        const compressionMs = Date.now() - compressionStart;
        efficiencyOverheadMs += compressionMs;
        console.log(
          `[efficiency] Compression: ${result.originalTokens} → ${result.compressedTokens} tokens (${Math.round((1 - result.ratio) * 100)}% saved, AI=${result.usedAI}, ${compressionMs}ms)`,
        );
      }
    } catch (e) {
      efficiencyOverheadMs += Date.now() - compressionStart;
      console.warn("[efficiency] Compression failed, using original:", e);
    }

    // 2. Semantic Cache
    if (stage) {
      const cacheStart = Date.now();
      try {
        const cacheResult = await lookupCache(
          compressedSystem + "\n" + compressedUser,
          stage,
          effectiveKey,
          orgId,
        );

        const cacheMs = Date.now() - cacheStart;
        efficiencyOverheadMs += cacheMs;

        if (cacheResult.hit) {
          console.log(
            `[efficiency] Cache HIT (similarity=${cacheResult.similarity.toFixed(3)}, saved=${cacheResult.tokensSaved} tokens, lookup=${cacheMs}ms)`,
          );
          return {
            content: cacheResult.response,
            tokens: 0,
            durationMs: cacheMs,
            costUsd: 0,
            model: "cache",
            efficiency: {
              cacheHit: true,
              compressionRatio,
              routedModel: "cache",
              complexity: "cached",
              tokensSaved: cacheResult.tokensSaved + tokensSaved,
            },
          };
        }
        // OX-2: Preserve embedding from cache miss for post-call store (avoids double lookup)
        cacheMissData = cacheResult;
        console.log(`[efficiency] Cache MISS (lookup=${cacheMs}ms)`);
      } catch (e) {
        efficiencyOverheadMs += Date.now() - cacheStart;
        console.warn("[efficiency] Cache lookup failed:", e);
      }
    }
  }

  if (efficiencyOverheadMs > 0) {
    console.log(
      `[efficiency] Total pre-call overhead: ${efficiencyOverheadMs}ms (stage=${stage || "unknown"}, skipEfficiency=${skipEfficiency})`,
    );
  }

  // 3. Model from routing decision
  const routingDecision = {
    model: effectiveModel,
    complexity: routing.metadata.complexity,
    reason: routing.metadata.reason,
    estimatedCostMultiplier: routing.metadata.estimatedCostMultiplier,
  };

  console.log(
    `[ai-client] Routed to ${effectiveModel} via ${routing.metadata.provider} (${routingDecision.complexity}: ${routingDecision.reason})`,
  );

  // ── AI Call with Retries + Fallback ──
  const attempts = Math.max(1, maxRetries);
  let lastError: Error | null = null;

  for (let cfgIdx = 0; cfgIdx < configs.length; cfgIdx++) {
    if (abortSignal?.aborted) {
      throw abortSignal.reason instanceof Error
        ? abortSignal.reason
        : new DOMException("Aborted", "AbortError");
    }

    const cfg = configs[cfgIdx];

    for (let attempt = 0; attempt < attempts; attempt++) {
      if (abortSignal?.aborted) {
        throw abortSignal.reason instanceof Error
          ? abortSignal.reason
          : new DOMException("Aborted", "AbortError");
      }

      const timeoutHandle = createTimeoutSignal(DEFAULT_FETCH_TIMEOUT_MS, abortSignal);
      try {
        const start = Date.now();
        const body = buildChatCompletionBody(cfg.model, compressedSystem, compressedUser, {
          jsonMode,
        });

        const resp = await fetch(cfg.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cfg.key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: timeoutHandle.signal,
        });

        if (resp.status === 429 || resp.status >= 500 || resp.status === 408) {
          await resp.body?.cancel().catch(() => {});
          lastError = new Error(`AI error ${resp.status}`);
          if (attempt < attempts - 1) {
            const backoffMs = Math.min(1000 * Math.pow(2, attempt), 15000) + Math.random() * 1000;
            console.warn(
              `AI ${resp.status} from ${cfg.model}, retry ${attempt + 1}/${attempts} after ${Math.round(backoffMs)}ms`,
            );
            await sleepWithAbort(backoffMs, abortSignal);
          }
          continue;
        }

        if (DETERMINISTIC_4XX_STATUSES.has(resp.status)) {
          const t = await resp.text().catch(() => "");
          if (PROVIDER_FALLBACK_4XX_STATUSES.has(resp.status)) {
            console.warn(
              `[ai-client] ${resp.status} from ${cfg.model}: ${t} — skipping retries, trying fallback provider`,
            );
            const errPrefix = resp.status === 404 ? "AI model/provider error" : "AI credits/auth error";
            lastError = new NonRetryableAIError(`${errPrefix} ${resp.status}: ${t}`, resp.status, true);
            break;
          }
          throw new NonRetryableAIError(`AI error ${resp.status}: ${t}`, resp.status, false);
        }

        if (!resp.ok) {
          const t = await resp.text().catch(() => "");
          throw new NonRetryableAIError(`AI error ${resp.status}: ${t}`, resp.status, false);
        }

        const data = await resp.json();
        const durationMs = Date.now() - start;
        const promptTokens =
          typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : undefined;
        const completionTokens =
          typeof data.usage?.completion_tokens === "number" ? data.usage.completion_tokens : undefined;
        const tokens =
          typeof data.usage?.total_tokens === "number"
            ? data.usage.total_tokens
            : (promptTokens ?? 0) + (completionTokens ?? 0);
        const costUsd = estimateTokenCost(cfg.model, tokens, promptTokens, completionTokens);

        const choice = data.choices?.[0];
        const message = choice?.message;
        const finishReason: string | undefined = choice?.finish_reason;
        const content = typeof message?.content === "string" ? message.content : "";
        const reasoningContent =
          typeof message?.reasoning_content === "string" ? message.reasoning_content : "";

        if (!content && reasoningContent) {
          console.warn(
            `[ai-client] Empty content from ${cfg.model} while reasoning_content has ${reasoningContent.length} chars (finish_reason=${finishReason || "unknown"})`,
          );
        }

        // Store in semantic cache (async, non-blocking).
        // Skip caching empty outputs or truncated (finish_reason === "length") responses.
        if (
          !skipEfficiency &&
          stage &&
          content.trim().length > 0 &&
          finishReason !== "length" &&
          cacheMissData &&
          !cacheMissData.hit &&
          cacheMissData.promptHash &&
          cacheMissData.embedding.length > 0
        ) {
          const storePromise = storeInCache(
            cacheMissData.promptHash,
            cacheMissData.embedding,
            content,
            stage,
            cfg.model,
            tokens,
            orgId,
            initiativeId,
          ).catch((e) => console.warn("[efficiency] Cache store failed:", e));

          const edgeRuntime = (
            globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }
          ).EdgeRuntime;
          if (typeof edgeRuntime?.waitUntil === "function") {
            edgeRuntime.waitUntil(storePromise);
          }
        }

        return {
          content,
          tokens,
          durationMs,
          costUsd,
          model: cfg.model,
          efficiency: skipEfficiency
            ? undefined
            : {
                cacheHit: false,
                compressionRatio,
                routedModel: cfg.model,
                complexity: routingDecision.complexity,
                tokensSaved,
              },
        };
      } catch (e) {
        // Never retry or fall back if caller cancelled the request
        if (abortSignal?.aborted) {
          throw e instanceof Error ? e : new Error(String(e));
        }

        // Never retry deterministic client errors
        if (e instanceof NonRetryableAIError) {
          lastError = e;
          if (e.allowFallback) break;
          throw e;
        }

        // Per-fetch timeout: move to fallback provider rather than compounding long waits
        if (timeoutHandle.didTimeout()) {
          lastError = new Error(`AI request timed out after ${DEFAULT_FETCH_TIMEOUT_MS}ms (${cfg.model})`);
          console.warn(`[ai-client] ${lastError.message}`);
          break;
        }

        // Never retry explicit AbortError
        if (e instanceof Error && e.name === "AbortError") {
          throw e;
        }

        // Transient network / parse error — retry with backoff
        lastError = e instanceof Error ? e : new Error(String(e));
        if (attempt < attempts - 1) {
          const backoffMs = Math.min(1000 * Math.pow(2, attempt), 15000) + Math.random() * 1000;
          console.warn(
            `callAI error on ${cfg.model}, retry ${attempt + 1}/${attempts} after ${Math.round(backoffMs)}ms:`,
            lastError.message,
          );
          await sleepWithAbort(backoffMs, abortSignal);
        }
      } finally {
        timeoutHandle.cleanup();
      }
    }

    if (cfgIdx < configs.length - 1 && !abortSignal?.aborted) {
      console.warn(
        `[ai-router] Provider ${cfg.model} exhausted, falling back to ${configs[cfgIdx + 1].model}`,
      );
    }
  }

  throw lastError || new Error("callAI failed after retries across all providers");
}

/**
 * Simple AI call without retries (for non-critical or streaming use cases).
 * Uses canonical router for provider selection.
 */
export async function callAIRaw(
  systemPrompt: string,
  userPrompt: string,
  options: {
    jsonMode?: boolean;
    stream?: boolean;
    stage?: string;
    tier?: RoutingTier;
    maxTokens?: number;
    temperature?: number;
    abortSignal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const routing = routeRequest({
    systemPrompt,
    userPrompt,
    stage: options.stage,
    forceTier: options.tier,
  });
  logRoutingDecision(routing.metadata);

  if (!routing.primary.key) {
    throw new Error(MISSING_KEY_ERROR);
  }

  const body = buildChatCompletionBody(routing.primary.model, systemPrompt, userPrompt, {
    jsonMode: options.jsonMode,
    stream: options.stream,
    maxTokens: options.maxTokens,
    temperature: options.temperature,
  });

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;
  const timeoutHandle = createTimeoutSignal(timeoutMs, options.abortSignal);

  try {
    return await fetch(routing.primary.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routing.primary.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: timeoutHandle.signal,
    });
  } finally {
    timeoutHandle.cleanup();
  }
}
