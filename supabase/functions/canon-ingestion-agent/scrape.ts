import { FirecrawlResponseError, readFirecrawlResponse } from "../_shared/firecrawl-response.ts";

interface ScrapeConfig { baseUrl: string; apiKey: string }
type ScrapeResult = { success: true; markdown: string } | {
  success: false;
  status: number;
  details: string;
  code: string;
  retryable: boolean;
};

const STRATEGIES = [
  { onlyMainContent: true, timeout: 30000, waitFor: 0 },
  { onlyMainContent: true, timeout: 60000, waitFor: 3000 },
  { onlyMainContent: false, timeout: 90000, waitFor: 0 },
];
const TOTAL_BUDGET_MS = 45000;

/** Caller must validate the source URL and organization before invoking. No provider fallback. */
export async function scrapeCanonSource(
  config: ScrapeConfig,
  sourceUrl: string,
  request: typeof fetch = fetch,
): Promise<ScrapeResult> {
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  let failure: Extract<ScrapeResult, { success: false }> = {
    success: false, status: 502, details: "Nenhum conteúdo extraído", code: "empty_content", retryable: true,
  };
  for (const strategy of STRATEGIES) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const timeout = Math.min(strategy.timeout, remaining);
    try {
      const response = await request(`${config.baseUrl.replace(/\/+$/, "")}/v1/scrape`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeout),
        body: JSON.stringify({ url: sourceUrl, formats: ["markdown"], ...strategy, timeout }),
      });
      const payload = await readFirecrawlResponse(response);
      const markdown = payload.data?.markdown ?? payload.markdown;
      if (typeof markdown === "string" && markdown.trim()) return { success: true, markdown };
      failure = { success: false, status: 502, details: "Firecrawl não retornou conteúdo markdown", code: "empty_content", retryable: true };
    } catch (error: unknown) {
      if (error instanceof FirecrawlResponseError) {
        const retryable = error.code === "invalid_response" || error.status >= 500 || error.status === 408;
        failure = { success: false, status: error.status, details: error.details, code: error.code, retryable };
      } else {
        const timedOut = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
        failure = { success: false, status: timedOut ? 504 : 502,
          details: timedOut ? "Tempo limite de conexão com Firecrawl excedido" : "Não foi possível conectar ao Firecrawl",
          code: timedOut ? "timeout" : "network_error", retryable: true };
      }
      if (!failure.retryable) break;
    }
  }
  return failure;
}