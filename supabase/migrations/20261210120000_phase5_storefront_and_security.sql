-- ============================================================================
-- AxionOS — Phase 5: Public Storefront View & Security Hardening
-- ============================================================================
-- 100% additive & idempotent. Safe to run repeatedly in Lovable Cloud SQL Editor.
-- Exposes active plan catalog to public `/pricing` visitors WITHOUT exposing
-- internal Stripe product/price identifiers (`stripe_product_id`, `stripe_price_id_*`).
-- ============================================================================

CREATE OR REPLACE VIEW public.public_product_plans AS
SELECT
  id,
  plan_name,
  monthly_price_usd,
  annual_price_usd,
  max_initiatives_per_month,
  max_tokens_per_month,
  max_deployments_per_month,
  max_parallel_runs,
  monthly_credits,
  features,
  sort_order
FROM public.product_plans
WHERE is_active = true
ORDER BY sort_order ASC;

REVOKE ALL ON TABLE public.public_product_plans FROM PUBLIC;
GRANT SELECT ON TABLE public.public_product_plans TO anon, authenticated;
