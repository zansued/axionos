# Canon ingestion hotfix

- [x] Reproduce Firecrawl response and identify false timeout classification.
- [x] Add tested response validation and bounded retries without public-provider fallback.
- [x] Deploy and verify authenticated ingestion failure is visible without a blank page.
- [x] Verify failed runs persist as failed: individual/batch through authenticated UI; scheduled status through shared tests and code review (job not executed).
- [ ] Restore successful scraping — blocked on the self-hosted Firecrawl endpoint returning HTTP 404.