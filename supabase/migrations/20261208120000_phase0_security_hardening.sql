-- ============================================================================
-- AxionOS — Phase 0: Critical Security Hardening & Multi-Tenant Isolation
-- Date: 2026-12-08
-- Idempotent migration (safe to run via Supabase CLI or Lovable Cloud SQL).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. C2: Remove open self-join policy on organization_members
--    (Org creation already uses atomic RPC create_organization_with_owner)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can add themselves as member" ON public.organization_members;

-- ----------------------------------------------------------------------------
-- 2. C7: Lock down client-side mutations on billing & usage enforcement tables
--    (Only service_role / server-side webhooks may write billing/limits/snapshots)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Admins can manage billing" ON public.billing_accounts;
DROP POLICY IF EXISTS "Admins can manage usage limits" ON public.org_usage_limits;
DROP POLICY IF EXISTS "Admins can manage usage snapshots" ON public.usage_monthly_snapshots;

-- Ensure SELECT policies exist and are restricted to authenticated members/admins
DROP POLICY IF EXISTS "Org members can view usage limits" ON public.org_usage_limits;
CREATE POLICY "Org members can view usage limits"
  ON public.org_usage_limits FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

DROP POLICY IF EXISTS "Org members can view usage snapshots" ON public.usage_monthly_snapshots;
CREATE POLICY "Org members can view usage snapshots"
  ON public.usage_monthly_snapshots FOR SELECT TO authenticated
  USING (public.is_org_member(auth.uid(), organization_id));

-- ----------------------------------------------------------------------------
-- 3. Global Platform Admin / Reviewer RBAC (separates tenant roles from platform)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'platform_admin'
    CHECK (role IN ('platform_admin', 'platform_reviewer')),
  granted_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own platform role" ON public.platform_admins;
CREATE POLICY "Users can view own platform role"
  ON public.platform_admins FOR SELECT TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.platform_admins FROM PUBLIC, anon;
GRANT SELECT ON public.platform_admins TO authenticated;
GRANT ALL ON public.platform_admins TO service_role;

CREATE OR REPLACE FUNCTION public.get_platform_role(_user_id uuid DEFAULT auth.uid())
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN _user_id = auth.uid() THEN (
      SELECT pa.role FROM public.platform_admins pa WHERE pa.user_id = _user_id
    )
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_platform_admin(_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_platform_role(_user_id) = 'platform_admin', false);
$$;

REVOKE ALL ON FUNCTION public.get_platform_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_platform_role(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_platform_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. H2: Enforce RLS on public.initiative_timeline_v view
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_views WHERE schemaname = 'public' AND viewname = 'initiative_timeline_v'
  ) THEN
    EXECUTE 'ALTER VIEW public.initiative_timeline_v SET (security_invoker = on)';
    EXECUTE 'REVOKE ALL ON public.initiative_timeline_v FROM PUBLIC, anon';
    EXECUTE 'GRANT SELECT ON public.initiative_timeline_v TO authenticated, service_role';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 5. H3: Lock down SECURITY DEFINER RPCs against anon & cross-tenant access
-- ----------------------------------------------------------------------------

-- Harden match_prompt_cache: require explicit match_org_id (never return other orgs)
CREATE OR REPLACE FUNCTION public.match_prompt_cache(
  query_embedding vector(768),
  match_threshold float DEFAULT 0.92,
  match_stage text DEFAULT NULL,
  match_org_id uuid DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  prompt_hash text,
  response text,
  stage text,
  model_used text,
  similarity float
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'extensions'
AS $$
BEGIN
  -- Refuse unscoped lookups to prevent cross-tenant cache leaks
  IF match_org_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    apc.id,
    apc.prompt_hash,
    apc.response,
    apc.stage,
    apc.model_used,
    (1 - (apc.embedding <=> query_embedding))::float AS similarity
  FROM public.ai_prompt_cache apc
  WHERE apc.expires_at > now()
    AND apc.embedding IS NOT NULL
    AND apc.organization_id = match_org_id
    AND (match_stage IS NULL OR apc.stage = match_stage)
    AND (1 - (apc.embedding <=> query_embedding)) > match_threshold
  ORDER BY apc.embedding <=> query_embedding
  LIMIT 1;
END;
$$;

-- Harden get_canon_graph_neighborhood: enforce org membership + cap recursion depth (1..5)
CREATE OR REPLACE FUNCTION public.get_canon_graph_neighborhood(
  p_organization_id uuid,
  p_node_id uuid,
  p_depth integer DEFAULT 1,
  p_relation_types text[] DEFAULT NULL,
  p_min_strength numeric DEFAULT 0
)
RETURNS TABLE (
  node_id uuid,
  canon_entry_id uuid,
  label text,
  node_type text,
  domain_scope text,
  centrality_score numeric,
  edge_id uuid,
  relation_type text,
  strength numeric,
  confidence numeric,
  direction text,
  provenance_source text,
  depth integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_depth integer := LEAST(GREATEST(COALESCE(p_depth, 1), 1), 5);
BEGIN
  -- Enforce membership when invoked by an end-user JWT (service_role has auth.uid() IS NULL)
  IF auth.uid() IS NOT NULL AND NOT public.is_org_member(auth.uid(), p_organization_id) THEN
    RAISE EXCEPTION 'Organization access denied' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH RECURSIVE neighborhood AS (
    SELECT
      n.id AS node_id, n.canon_entry_id, n.label, n.node_type, n.domain_scope, n.centrality_score,
      NULL::uuid AS edge_id, NULL::text AS relation_type, NULL::numeric AS strength,
      NULL::numeric AS confidence, 'self'::text AS direction, NULL::text AS provenance_source, 0 AS depth
    FROM canon_graph_nodes n
    WHERE n.id = p_node_id AND n.organization_id = p_organization_id

    UNION

    SELECT tn.id, tn.canon_entry_id, tn.label, tn.node_type, tn.domain_scope, tn.centrality_score,
      e.id, e.relation_type::text, e.strength, e.confidence, 'outbound'::text, e.provenance_source, nb.depth + 1
    FROM neighborhood nb
    JOIN canon_graph_edges e ON e.source_node_id = nb.node_id
      AND e.organization_id = p_organization_id AND e.strength >= p_min_strength
      AND (p_relation_types IS NULL OR e.relation_type::text = ANY(p_relation_types))
    JOIN canon_graph_nodes tn ON tn.id = e.target_node_id
    WHERE nb.depth < v_depth

    UNION

    SELECT sn.id, sn.canon_entry_id, sn.label, sn.node_type, sn.domain_scope, sn.centrality_score,
      e.id, e.relation_type::text, e.strength, e.confidence, 'inbound'::text, e.provenance_source, nb.depth + 1
    FROM neighborhood nb
    JOIN canon_graph_edges e ON e.target_node_id = nb.node_id
      AND e.organization_id = p_organization_id AND e.strength >= p_min_strength
      AND (p_relation_types IS NULL OR e.relation_type::text = ANY(p_relation_types))
    JOIN canon_graph_nodes sn ON sn.id = e.source_node_id
    WHERE nb.depth < v_depth
  )
  SELECT DISTINCT ON (neighborhood.node_id, neighborhood.edge_id)
    neighborhood.node_id, neighborhood.canon_entry_id, neighborhood.label,
    neighborhood.node_type, neighborhood.domain_scope, neighborhood.centrality_score,
    neighborhood.edge_id, neighborhood.relation_type, neighborhood.strength,
    neighborhood.confidence, neighborhood.direction, neighborhood.provenance_source, neighborhood.depth
  FROM neighborhood
  ORDER BY neighborhood.node_id, neighborhood.edge_id, neighborhood.depth;
END;
$$;

-- Revoke PUBLIC/anon/authenticated EXECUTE on internal service-only RPCs safely via pg_proc
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('match_prompt_cache', 'match_brain_nodes', 'get_unembedded_nodes')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;

  -- Revoke anon EXECUTE on user/RLS RPCs (keep authenticated + service_role)
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'get_canon_graph_neighborhood',
        'is_org_member',
        'get_user_org_role',
        'has_gate_permission',
        'delete_initiative_cascade',
        'create_organization_with_owner'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 6. H4: Prevent git_connections.github_token from ever being read by browsers
--    Uses a trigger-maintained `has_token` boolean + column-level SELECT grant
--    + security_invoker view (100% native Postgres, works on Lovable Cloud).
-- ----------------------------------------------------------------------------
ALTER TABLE public.git_connections
  ADD COLUMN IF NOT EXISTS has_token boolean NOT NULL DEFAULT false;

UPDATE public.git_connections
SET has_token = (github_token IS NOT NULL AND length(trim(github_token)) > 0);

CREATE OR REPLACE FUNCTION public.sync_git_connection_has_token()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.has_token := (NEW.github_token IS NOT NULL AND length(trim(NEW.github_token)) > 0);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_git_connection_has_token ON public.git_connections;
CREATE TRIGGER trg_sync_git_connection_has_token
  BEFORE INSERT OR UPDATE OF github_token ON public.git_connections
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_git_connection_has_token();

-- Table-level REVOKE SELECT followed by explicit column-level GRANT (excludes github_token)
REVOKE SELECT ON public.git_connections FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  organization_id,
  workspace_id,
  provider,
  repo_owner,
  repo_name,
  default_branch,
  status,
  connected_by,
  created_at,
  updated_at,
  has_token
) ON public.git_connections TO authenticated;
GRANT ALL ON public.git_connections TO service_role;

-- Safe view respecting caller's RLS (security_invoker = on) without touching github_token
CREATE OR REPLACE VIEW public.git_connections_safe
WITH (security_invoker = on) AS
SELECT
  id,
  organization_id,
  workspace_id,
  provider,
  repo_owner,
  repo_name,
  default_branch,
  status,
  connected_by,
  created_at,
  updated_at,
  has_token
FROM public.git_connections;

REVOKE ALL ON public.git_connections_safe FROM PUBLIC, anon;
GRANT SELECT ON public.git_connections_safe TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 7. M5: Prevent cross-tenant audit log spoofing
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can insert own audit logs" ON public.audit_logs;
CREATE POLICY "Users can insert own audit logs"
  ON public.audit_logs FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (organization_id IS NULL OR public.is_org_member(auth.uid(), organization_id))
  );

-- ----------------------------------------------------------------------------
-- 8. M1: Sync Drizzle migration 0000_tighten_org_insert_and_semantic_reads.sql
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Authenticated users can create organizations" ON public.organizations;

DROP POLICY IF EXISTS "Authenticated users can read semantic_retrieval_indices" ON public.semantic_retrieval_indices;
DROP POLICY IF EXISTS "Org members can read semantic_retrieval_indices" ON public.semantic_retrieval_indices;
CREATE POLICY "Org members can read semantic_retrieval_indices"
  ON public.semantic_retrieval_indices FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.organization_members om WHERE om.user_id = auth.uid()));

DROP POLICY IF EXISTS "Authenticated users can read semantic_retrieval_domains" ON public.semantic_retrieval_domains;
DROP POLICY IF EXISTS "Org members can read semantic_retrieval_domains" ON public.semantic_retrieval_domains;
CREATE POLICY "Org members can read semantic_retrieval_domains"
  ON public.semantic_retrieval_domains FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.organization_members om WHERE om.user_id = auth.uid()));

-- ============================================================================
-- POST-MIGRATION MANUAL STEP (run once in Lovable Cloud SQL Editor):
-- Replace <YOUR_EMAIL> with the founder/operator email to grant Platform Admin:
--
--   INSERT INTO public.platform_admins (user_id, role, granted_note)
--   SELECT id, 'platform_admin', 'Founder bootstrap'
--   FROM auth.users
--   WHERE email = '<YOUR_EMAIL>'
--   ON CONFLICT (user_id) DO UPDATE SET role = 'platform_admin';
-- ============================================================================
