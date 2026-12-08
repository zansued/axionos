// Pure UTF-8 Base64, AI JSON extraction, HTML escaping, and model capability helpers.
// Zero Deno-specific imports so it can be unit-tested directly under Vitest.

/**
 * Encode any UTF-8 string (including PT-BR accents, em-dashes, and emojis) to Base64
 * without triggering `InvalidCharacterError` from native `btoa()`.
 */
export function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  if (bytes.length === 0) return "";
  const CHUNK_SIZE = 0x8000; // 32 KB chunks avoid call-stack overflow on String.fromCharCode
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decode a Base64 string (including GitHub API line-wrapped Base64) back to UTF-8 text
 * without mojibake on multibyte characters.
 */
export function base64ToUtf8(base64: string): string {
  const cleaned = base64.replace(/\s+/g, "");
  if (!cleaned) return "";
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export type ParsedJsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/**
 * Safely parse JSON returned by LLMs:
 * - Strips BOM and whitespace
 * - Unwraps markdown code fences (```json ... ``` or ``` ... ```)
 * - Falls back to extracting the first balanced `{...}` or `[...]` block
 * Never swallows parse failures silently — returns `{ ok: false, error }`.
 */
export function safeParseAIJson<T = unknown>(raw: string | null | undefined): ParsedJsonResult<T> {
  if (typeof raw !== "string") {
    return { ok: false, error: "Empty or non-string AI response" };
  }

  let text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) {
    return { ok: false, error: "Empty AI response" };
  }

  // 1. Direct parse
  try {
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    // continue
  }

  // 2. Unwrap markdown code fence (pick first fenced block if present)
  const fenceMatch = text.match(/```(?:json|JSON)?\s*\r?\n?([\s\S]*?)\r?\n?\s*```/);
  if (fenceMatch && fenceMatch[1]) {
    const inner = fenceMatch[1].trim();
    try {
      return { ok: true, data: JSON.parse(inner) as T };
    } catch {
      text = inner;
    }
  }

  // 3. Extract first balanced JSON object/array respecting string literals & escapes
  const objIdx = text.indexOf("{");
  const arrIdx = text.indexOf("[");
  const startIdx =
    objIdx === -1 ? arrIdx : arrIdx === -1 ? objIdx : Math.min(objIdx, arrIdx);

  if (startIdx !== -1) {
    const openChar = text[startIdx];
    const closeChar = openChar === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = startIdx; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth++;
      } else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          const candidate = text.slice(startIdx, i + 1);
          try {
            return { ok: true, data: JSON.parse(candidate) as T };
          } catch (err) {
            return {
              ok: false,
              error: `Malformed JSON block: ${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
      }
    }
  }

  return { ok: false, error: "Could not locate valid JSON in AI response" };
}

/**
 * Returns true for GPT-5 / o-series / DeepSeek-Reasoner models that require
 * `max_completion_tokens` (or reject `temperature` overrides).
 */
export function isReasoningOrGpt5Model(model: string): boolean {
  const normalized = (model || "").toLowerCase().replace(/^openai\//, "");
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4") ||
    normalized.includes("deepseek-reasoner")
  );
}

/**
 * Returns true specifically for OpenAI models requiring `max_completion_tokens`
 * instead of `max_tokens` (DeepSeek reasoner still uses `max_tokens`).
 */
export function usesMaxCompletionTokens(model: string): boolean {
  const normalized = (model || "").toLowerCase().replace(/^openai\//, "");
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  );
}

/**
 * Escape text safely for HTML insertion (e.g., generated `<title>` tags).
 */
export function escapeHtmlText(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
