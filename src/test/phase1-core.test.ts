import { describe, it, expect } from "vitest";
import {
  utf8ToBase64,
  base64ToUtf8,
  safeParseAIJson,
  isReasoningOrGpt5Model,
  usesMaxCompletionTokens,
  escapeHtmlText,
} from "../../supabase/functions/_shared/text-encoding";
import { estimateTokenCost } from "../../supabase/functions/_shared/ai-routing-matrix";
import { validateTransition } from "../../supabase/functions/_shared/initiative-state-machine";
import {
  buildZipUint8Array,
  crc32,
  sanitizeZipPath,
} from "../lib/zip-builder";

describe("Phase 1 — UTF-8 Base64 encoding (GitHub PT-BR safety)", () => {
  it("round-trips PT-BR accents, em-dash, and emojis without throwing", () => {
    const sample = "# Clínica Odontológica — Gestão & Automação 🚀\nconst ação = 'coração';";
    const encoded = utf8ToBase64(sample);
    expect(encoded.length).toBeGreaterThan(0);
    expect(base64ToUtf8(encoded)).toBe(sample);
  });

  it("handles GitHub API line-wrapped Base64 and empty strings", () => {
    expect(utf8ToBase64("")).toBe("");
    expect(base64ToUtf8("")).toBe("");
    const b64 = utf8ToBase64("Olá mundo com múltiplos acentos: áéíóú çãõü!");
    const wrapped = b64.match(/.{1,12}/g)!.join("\n");
    expect(base64ToUtf8(wrapped)).toBe("Olá mundo com múltiplos acentos: áéíóú çãõü!");
  });

  it("handles large payloads (>100 KB) without stack overflow", () => {
    const big = "linha com acentuação éçã — 1234567890\n".repeat(4000);
    const decoded = base64ToUtf8(utf8ToBase64(big));
    expect(decoded).toBe(big);
  });
});

describe("Phase 1 — safeParseAIJson (no silent fail-open)", () => {
  it("parses raw JSON, markdown json fences, and prose-wrapped JSON", () => {
    expect(safeParseAIJson<{ ok: boolean }>('{"ok": true}')).toEqual({ ok: true, data: { ok: true } });
    expect(safeParseAIJson<{ a: number }>("```json\n{\"a\": 42}\n```")).toEqual({
      ok: true,
      data: { a: 42 },
    });
    expect(safeParseAIJson<string[]>("Here is the result:\n```JSON\n[\"x\", \"y\"]\n```\nDone.")).toEqual({
      ok: true,
      data: ["x", "y"],
    });
    expect(safeParseAIJson<{ msg: string }>('Sure! {"msg": "brace } inside string"} hope this helps')).toEqual({
      ok: true,
      data: { msg: "brace } inside string" },
    });
  });

  it("returns ok:false on empty or malformed JSON", () => {
    expect(safeParseAIJson("").ok).toBe(false);
    expect(safeParseAIJson(null).ok).toBe(false);
    expect(safeParseAIJson("No JSON here at all").ok).toBe(false);
    expect(safeParseAIJson('{"broken": [1, 2').ok).toBe(false);
  });
});

describe("Phase 1 — Model capability & HTML escape helpers", () => {
  it("distinguishes GPT-5 / o-series vs DeepSeek-Reasoner vs standard chat models", () => {
    expect(isReasoningOrGpt5Model("gpt-5-mini")).toBe(true);
    expect(isReasoningOrGpt5Model("openai/gpt-5-nano")).toBe(true);
    expect(isReasoningOrGpt5Model("gpt-5.4")).toBe(true);
    expect(isReasoningOrGpt5Model("deepseek-reasoner")).toBe(true);
    expect(isReasoningOrGpt5Model("deepseek-chat")).toBe(false);
    expect(isReasoningOrGpt5Model("gpt-4o-mini")).toBe(false);

    expect(usesMaxCompletionTokens("gpt-5-mini")).toBe(true);
    expect(usesMaxCompletionTokens("o3-mini")).toBe(true);
    expect(usesMaxCompletionTokens("deepseek-reasoner")).toBe(false);
    expect(usesMaxCompletionTokens("deepseek-chat")).toBe(false);
  });

  it("escapes HTML characters for scaffold <title>", () => {
    expect(escapeHtmlText('<img src=x onerror="alert(1)">')).toBe(
      "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"
    );
  });
});

describe("Phase 1 — estimateTokenCost (input vs output separation)", () => {
  it("prices output tokens higher than input tokens when breakdown is supplied", () => {
    const mostlyInput = estimateTokenCost("gpt-5-mini", 1_000_000, 900_000, 100_000);
    const mostlyOutput = estimateTokenCost("gpt-5-mini", 1_000_000, 100_000, 900_000);
    expect(mostlyOutput).toBeGreaterThan(mostlyInput);
    expect(mostlyInput).toBeGreaterThan(0);
  });

  it("keeps backward-compatible 2-argument blended pricing", () => {
    const blended = estimateTokenCost("deepseek-chat", 1_000_000);
    expect(blended).toBeGreaterThan(0);
  });
});

describe("Phase 1 — initiative-state-machine terminal states", () => {
  it("prevents terminal states from transitioning to universal targets", () => {
    const res = validateTransition("completed", "rejected");
    expect(res.allowed).toBe(false);
  });
});

describe("Phase 1 — Pure ZIP archive builder", () => {
  it("matches standard IEEE 802.3 CRC-32 test vector ('123456789' = 0xCBF43926)", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it("sanitizes Zip Slip traversal, drive prefixes, and backslashes", () => {
    expect(sanitizeZipPath("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeZipPath("C:\\src\\app\\index.tsx")).toBe("src/app/index.tsx");
    expect(sanitizeZipPath("/leading/slash.ts")).toBe("leading/slash.ts");
    expect(sanitizeZipPath("..")).toBe("");
  });

  it("produces valid PKWARE ZIP headers, UTF-8 names, and EOCD record", () => {
    const zip = buildZipUint8Array([
      { path: "README.md", content: "# Clínica — Olá 🚀" },
      { path: "src/index.ts", content: "export const ok = true;\n" },
      { path: "../ignored-prefix/a.txt", content: "safe" },
    ]);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // Local file header signature at byte 0: PK\x03\x04
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // UTF-8 filename flag (bit 11)
    expect(view.getUint16(6, true) & (1 << 11)).toBe(1 << 11);

    // EOCD at end (22 bytes, comment length 0): PK\x05\x06
    const eocdOffset = zip.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(3); // entries on disk
    expect(view.getUint16(eocdOffset + 10, true)).toBe(3); // total entries

    // Central directory starts with PK\x01\x02
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(view.getUint32(cdOffset, true)).toBe(0x02014b50);
  });
});
