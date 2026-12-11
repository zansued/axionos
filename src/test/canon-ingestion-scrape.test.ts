import { describe, expect, it, vi } from "vitest";
import { scrapeCanonSource } from "../../supabase/functions/canon-ingestion-agent/scrape.ts";

const config = { baseUrl: "https://firecrawl.techstorebrasil.com/", apiKey: "test-key" };
const sourceUrl = "https://tailwindcss.com/docs";

describe("Canon Firecrawl scraping", () => {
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
    const request = vi.fn().mockRejectedValue(new DOMException("deadline", "TimeoutError"));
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
});