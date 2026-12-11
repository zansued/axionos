export interface FirecrawlScrapePayload {
  success?: boolean;
  error?: string;
  markdown?: string;
  data?: { markdown?: string };
}

export class FirecrawlResponseError extends Error {
  constructor(
    public readonly status: number,
    public readonly details: string,
    public readonly code: "http_error" | "invalid_response" | "provider_error",
  ) {
    super(`Firecrawl HTTP ${status}: ${details}`);
    this.name = "FirecrawlResponseError";
  }
}

/** Read once; never replace a provider's plaintext HTTP failure with a JSON error. */
export async function readFirecrawlResponse<T = FirecrawlScrapePayload>(response: Response): Promise<T> {
  const text = await response.text();
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { /* Plaintext reverse-proxy errors are valid diagnostics. */ }
  const record = typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? payload as Record<string, unknown> : undefined;
  const details = typeof record?.error === "string" ? record.error
    : typeof record?.message === "string" ? record.message : text.trim() || response.statusText || "Resposta vazia";
  if (!response.ok) throw new FirecrawlResponseError(response.status, details.slice(0, 500), "http_error");
  if (!record) throw new FirecrawlResponseError(response.status, details.slice(0, 500), "invalid_response");
  if (record.success === false) throw new FirecrawlResponseError(response.status, details.slice(0, 500), "provider_error");
  return record as T;
}