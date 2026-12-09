-- ============================================================================
-- AxionOS — Phase 3: Commercial Foundation (SaaS Billing, Credits, Invites,
-- Whitelabel Brand Config, Server-Side AUTO_CHAIN Queue, LGPD Consents)
-- ============================================================================
-- 100% additive & idempotent. Safe to run repeatedly in Lovable Cloud SQL Editor.
-- Zero destructive DROP TABLE / DROP COLUMN operations.
-- ============================================================================

-- ── 1. Extend product_plans (Stripe catalog mapping + included monthly credits) ──
ALTER TABLE public.product_plans
  ADD COLUMN IF NOT EXISTS stripe_product_id text,
  ADD COLUMN IF NOT EXISTS stripe_price_id_monthly text,
  ADD COLUMN IF NOT EXISTS stripe_price_id_annual text,
  ADD COLUMN IF NOT EXISTS annual_price_usd numeric,
  ADD COLUMN IF NOT EXISTS monthly_credits integer NOT NULL DEFAULT 0;

-- Seed Free tier idempotently (matches Phase 0 usage-limit-enforcer fallback)
INSERT INTO public.product_plans (
  plan_name,
  monthly_price_usd,
  annual_price_usd,
  max_initiatives_per_month,
  max_tokens_per_month,
  max_deployments_per_month,
  max_parallel_runs,
  monthly_credits,
  sort_order,
  is_active,
  features
)
SELECT
  'Free',
  0,
  0,
  5,
  500000,
  3,
  2,
  500,
  0,
  true,
  '["500 créditos/mês (500k tokens)", "Até 5 iniciativas/mês", "3 deploys/mês", "Download ZIP e preview isolado"]'::jsonb
WHERE NOT EXISTS (
  SELECT 1 FROM public.product_plans WHERE lower(plan_name) = 'free'
);

-- Populate monthly_credits and annual_price_usd on existing tiers without overwriting manual edits
UPDATE public.product_plans
SET
  monthly_credits = CASE
    WHEN monthly_credits > 0 THEN monthly_credits
    WHEN lower(plan_name) = 'free' THEN 500
    WHEN lower(plan_name) = 'starter' THEN 2000
    WHEN lower(plan_name) = 'pro' THEN 10000
    WHEN lower(plan_name) = 'enterprise' THEN 100000
    ELSE GREATEST(500, (max_tokens_per_month / 1000)::integer)
  END,
  annual_price_usd = COALESCE(
    annual_price_usd,
    CASE
      WHEN lower(plan_name) = 'starter' THEN 278
      WHEN lower(plan_name) = 'pro' THEN 950
      ELSE 0
    END
  )
WHERE monthly_credits = 0 OR annual_price_usd IS NULL;

-- ── 2. Extend billing_accounts (subscription tracking, bonus credits, risk flag) ──
ALTER TABLE public.billing_accounts
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bonus_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS risk_flag text;

CREATE INDEX IF NOT EXISTS idx_billing_accounts_stripe_customer_id
  ON public.billing_accounts (stripe_customer_id)
  WHERE stripe_customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_billing_accounts_stripe_subscription_id
  ON public.billing_accounts (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- ── 3. Stripe Webhook Idempotency Table (service_role only) ──
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  payload_summary jsonb
);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stripe_webhook_events FROM PUBLIC, anon, authenticated;

-- ── 4. Organization Credit Ledger (read-only for org members; service_role writes) ──
CREATE TABLE IF NOT EXISTS public.org_credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  delta integer NOT NULL,
  balance_after integer,
  reason text NOT NULL,
  ref_type text,
  ref_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_org_credit_ledger_org_created
  ON public.org_credit_ledger (organization_id, created_at DESC);

ALTER TABLE public.org_credit_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Org members can view credit ledger" ON public.org_credit_ledger;
CREATE POLICY "Org members can view credit ledger"
  ON public.org_credit_ledger
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

-- ── 5. Organization Team Invitations (SHA-256 token_hash only) ──
CREATE TABLE IF NOT EXISTS public.organization_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  role public.org_role NOT NULL DEFAULT 'editor',
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  accepted_by uuid,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_invitations_status_chk CHECK (status IN ('pending', 'accepted', 'revoked', 'expired'))
);

CREATE INDEX IF NOT EXISTS idx_org_invitations_org_status
  ON public.organization_invitations (organization_id, status, created_at DESC);

ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Org admins can view invitations" ON public.organization_invitations;
CREATE POLICY "Org admins can view invitations"
  ON public.organization_invitations
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.organization_members m
      WHERE m.organization_id = organization_invitations.organization_id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner', 'admin')
    )
  );

-- Restrict column visibility so token_hash is never exposed via client SELECT
REVOKE SELECT ON TABLE public.organization_invitations FROM authenticated, anon;
GRANT SELECT (id, organization_id, email, role, invited_by, status, expires_at, accepted_by, accepted_at, created_at)
  ON TABLE public.organization_invitations TO authenticated;

-- ── 6. Whitelabel brand_config on organizations ──
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS brand_config jsonb NOT NULL DEFAULT '{}'::jsonb;

DROP POLICY IF EXISTS "Org owners and admins can update organization" ON public.organizations;
CREATE POLICY "Org owners and admins can update organization"
  ON public.organizations
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.organization_members m
      WHERE m.organization_id = organizations.id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.organization_members m
      WHERE m.organization_id = organizations.id
        AND m.user_id = auth.uid()
        AND m.role IN ('owner', 'admin')
    )
  );

-- ── 7. Server-Side AUTO_CHAIN Queue (pipeline_chain_queue) ──
CREATE TABLE IF NOT EXISTS public.pipeline_chain_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  initiative_id uuid NOT NULL REFERENCES public.initiatives(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  next_stage text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  triggered_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pipeline_chain_queue_status_chk CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'canceled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pipeline_chain_queue_active_unique
  ON public.pipeline_chain_queue (initiative_id, next_stage)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_pipeline_chain_queue_due
  ON public.pipeline_chain_queue (status, run_after)
  WHERE status = 'pending';

ALTER TABLE public.pipeline_chain_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Org members can view pipeline chain queue" ON public.pipeline_chain_queue;
CREATE POLICY "Org members can view pipeline chain queue"
  ON public.pipeline_chain_queue
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

-- ── 8. LGPD User Consents (user_consents) ──
CREATE TABLE IF NOT EXISTS public.user_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  consent_type text NOT NULL,
  version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  user_agent text
);

CREATE INDEX IF NOT EXISTS idx_user_consents_user
  ON public.user_consents (user_id, accepted_at DESC);

ALTER TABLE public.user_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own consents" ON public.user_consents;
CREATE POLICY "Users can view own consents"
  ON public.user_consents
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can record own consents" ON public.user_consents;
CREATE POLICY "Users can record own consents"
  ON public.user_consents
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());
