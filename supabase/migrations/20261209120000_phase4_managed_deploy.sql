-- ============================================================================
-- AxionOS — Phase 4: Zero-Friction Managed One-Click Deploy
-- ============================================================================
-- 100% additive & idempotent. Safe to run repeatedly in Lovable Cloud SQL Editor.
-- Zero destructive DROP TABLE / DROP COLUMN operations.
-- ============================================================================

ALTER TABLE public.initiatives
  ADD COLUMN IF NOT EXISTS deploy_deployment_id text,
  ADD COLUMN IF NOT EXISTS deploy_mode text NOT NULL DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS deploy_build_logs jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS deploy_auto_repair_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS custom_domain text;

CREATE INDEX IF NOT EXISTS idx_initiatives_deploy_deployment_id
  ON public.initiatives (deploy_deployment_id)
  WHERE deploy_deployment_id IS NOT NULL;
