import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scrapeCanonSource } from "../../supabase/functions/canon-ingestion-agent/scrape.ts";
import { readFirecrawlResponse, FirecrawlResponseError } from "../../supabase/functions/_shared/firecrawl-response.ts";
import { getIngestionError } from "../lib/canon/ingestion-error";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { getCanonSyncStatus } from "../../supabase/functions/_shared/canon-sync-status.ts";

const config = { baseUrl: "https://firecrawl.techstorebrasil.com/", apiKey: "test-key" };
const sourceUrl = "https://tailwindcss.com/docs";

describe("Canon Firecrawl scraping", () => {
  beforeEach(() => {
    vi.stubGlobal("AbortSignal", { timeout: vi.fn(() => new AbortController().signal) });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("preserves a plaintext 404 and stops configuration-error retries", async () => {
    const request = vi.fn().mockResolvedValue(new Response("404 page not found", { status: 404 }));
    const result = await scrapeCanonSource(config, sourceUrl, request);
    expect(result).toMatchObject({ success: false, status: 404, details: "404 page not found", retryable: false });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("https://firecrawl.techstorebrasil.com/v1/scrape");
  });

  it("retries transient errors and returns nested markdown", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response("Bad gateway", { status: 502 }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { markdown: "# Documentation" } }));
    expect(await scrapeCanonSource(config, sourceUrl, request)).toEqual({ success: true, markdown: "# Documentation" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not accept markdown in a provider-declared failure", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ success: false, error: "Invalid key", data: { markdown: "not valid" } }));
    expect(await scrapeCanonSource(config, sourceUrl, request)).toMatchObject({ success: false, details: "Invalid key" });
  });

  it("reports invalid JSON without claiming timeout", async () => {
    const request = vi.fn().mockImplementation(async () => new Response("not JSON"));
    const result = await scrapeCanonSource(config, sourceUrl, request);
    expect(result).toMatchObject({ success: false, code: "invalid_response", details: "not JSON" });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("classifies actual deadline expiry separately", async () => {
    const timeout = new Error("deadline");
    timeout.name = "TimeoutError";
    const request = vi.fn().mockRejectedValue(timeout);
    expect(await scrapeCanonSource(config, sourceUrl, request)).toMatchObject({ success: false, code: "timeout", status: 504 });
  });

  it("accepts legacy top-level markdown", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ markdown: "# Legacy" }));
    expect(await scrapeCanonSource(config, sourceUrl, request)).toEqual({ success: true, markdown: "# Legacy" });
  });

  it("stops on rate limits and preserves the provider error", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ error: "Rate limited" }, { status: 429 }));
    expect(await scrapeCanonSource(config, sourceUrl, request)).toMatchObject({ success: false, status: 429, details: "Rate limited" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("bounds each request by the remaining total deadline", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValueOnce(0).mockReturnValueOnce(44000).mockReturnValueOnce(45000);
    const request = vi.fn().mockRejectedValue(new Error("network"));
    try {
      await scrapeCanonSource(config, sourceUrl, request);
      expect(AbortSignal.timeout).toHaveBeenCalledWith(1000);
      expect(request).toHaveBeenCalledTimes(1);
    } finally { now.mockRestore(); }
  });
});

describe("Shared Firecrawl response decoding", () => {
  it("retains plaintext errors in scheduled and optional reference flows", async () => {
    await expect(readFirecrawlResponse(new Response("404 page not found", { status: 404 })))
      .rejects.toMatchObject({ status: 404, details: "404 page not found", code: "http_error" });
  });
  it("rejects invalid 200 responses instead of passing them to processing", async () => {
    await expect(readFirecrawlResponse(new Response("<html>unavailable</html>")))
      .rejects.toBeInstanceOf(FirecrawlResponseError);
  });
  it("keeps search result arrays compatible", async () => {
    const payload = { success: true, data: [{ markdown: "result" }] };
    expect(await readFirecrawlResponse(Response.json(payload))).toEqual(payload);
  });
});

describe("Ingestion invocation failures", () => {
  it("extracts server failure details from a failed function response", async () => {
    const failure = new FunctionsHttpError(Response.json({ error: "provider endpoint missing", status: 404 }, { status: 502 }));
    expect((await getIngestionError(failure)).message).toBe("provider endpoint missing");
  });
  it("keeps the original error when the function body is unreadable", async () => {
    const failure = new FunctionsHttpError(new Response("invalid JSON", { status: 502 }));
    expect(await getIngestionError(failure)).toBe(failure);
  });
});

describe("Canon sync status", () => {
  it("records failed scraping as failed instead of completed_empty", () => {
    expect(getCanonSyncStatus(0, "failed")).toBe("failed");
  });
  it("keeps a genuinely empty successful extraction distinct", () => {
    expect(getCanonSyncStatus(0, "parsed")).toBe("completed_empty");
  });
  it("records extracted candidates as completed", () => {
    expect(getCanonSyncStatus(3, "candidate_generated")).toBe("completed");
  });
});