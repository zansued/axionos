# Architecture rules

- Decode Firecrawl responses through `_shared/firecrawl-response.ts` before using their content; preserve HTTP status and bounded provider diagnostics instead of converting plaintext proxy failures into JSON errors.
- Canon ingestion uses a tested, deadline-bounded progressive scrape helper without switching providers on failure; keep source URL validation and organization checks at the caller.
- Persist Canon sync completion through the shared lifecycle-to-status helper; failed scraping is not successful empty ingestion.