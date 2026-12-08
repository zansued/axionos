/**
 * Billing Calculator
 * Computes cost breakdowns from existing usage data.
 * 
 * Cost model:
 * - PRIMARY source of truth: initiative_jobs.cost_usd (recorded per-job by pipeline)
 * - SECONDARY: agent_outputs.cost_estimate (per-output cost)
 * - token_cost is informational only, NOT added to estimated_monthly_cost
 *   because cost_usd already accounts for token costs at the job level.
 * 
 * All queries are org-scoped to prevent cross-tenant data leakage.
 */

import { createClient } from "npm:@supabase/supabase-js@2";

export interface BillingBreakdown {
  estimated_monthly_cost: number;
  token_cost_informational: number;
  job_cost: number;
  repair_cost: number;
  total_tokens: number;
  total_runs: number;
  total_deployments: number;
  total_repairs: number;
  cost_by_stage: Record<string, number>;
  cost_by_model: Record<string, number>;
}

// Informational only — for display, not billing
const INFORMATIONAL_COST_PER_1K_TOKENS = 0.002;
const PAGE_SIZE = 1000;

const REPAIR_STAGES = new Set([
  "rework",
  "build_repair",
  "build_self_healing",
  "self_healing",
  "autonomous_build_repair",
  "fix_orchestrator",
]);

async function fetchAllPages<T>(
  queryPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  label: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await queryPage(from, from + PAGE_SIZE - 1);
    if (error) {
      console.error(`[billing-calculator] ${label} page failed (from=${from}):`, error.message);
      break;
    }
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

export async function calculateBilling(
  serviceClient: ReturnType<typeof createClient>,
  organizationId: string,
  periodStart?: Date,
  periodEnd?: Date,
): Promise<BillingBreakdown> {
  const start = periodStart ?? (() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  })();

  const end = periodEnd ?? new Date();
  const startIso = start.toISOString();
  const endIso = end.toISOString();

  // Get initiative IDs for this org (org-scoped, paginated past PostgREST 1000-row ceiling)
  const inits = await fetchAllPages<{ id: string }>(
    (from, to) =>
      serviceClient
        .from("initiatives")
        .select("id")
        .eq("organization_id", organizationId)
        .order("id", { ascending: true })
        .range(from, to),
    "initiatives",
  );

  const initIds = inits.map((i) => i.id);

  // Fetch outputs (already org-scoped via organization_id, paginated)
  const allOutputs = await fetchAllPages<{
    id: string;
    tokens_used: number | null;
    cost_estimate: number | null;
    model_used: string | null;
    created_at: string;
  }>(
    (from, to) =>
      serviceClient
        .from("agent_outputs")
        .select("id, tokens_used, cost_estimate, model_used, created_at")
        .eq("organization_id", organizationId)
        .gte("created_at", startIso)
        .lte("created_at", endIso)
        .order("id", { ascending: true })
        .range(from, to),
    "agent_outputs",
  );

  // Fetch jobs in org-scoped initiative chunks (paginated within each chunk)
  const allOrgJobs: any[] = [];
  const chunkSize = 100;
  for (let i = 0; i < initIds.length; i += chunkSize) {
    const chunk = initIds.slice(i, i + chunkSize);
    const jobChunk = await fetchAllPages<any>(
      (from, to) =>
        serviceClient
          .from("initiative_jobs")
          .select("id, initiative_id, stage, cost_usd, model, status, created_at")
          .in("initiative_id", chunk)
          .gte("created_at", startIso)
          .lte("created_at", endIso)
          .order("id", { ascending: true })
          .range(from, to),
      "initiative_jobs",
    );
    allOrgJobs.push(...jobChunk);
  }

  // Deduplicate ~2x execution cost double-counting:
  // `pipeline-execution-orchestrator` aggregates `workerResult.costUsd` from every completed
  // `pipeline-execution-worker` (plus any direct non-file subtask costs) into its own
  // `execution_orchestrator` job row's `cost_usd`. Meanwhile, each worker also writes its own
  // `execution_worker` row with `cost_usd`. When an initiative has at least one
  // `execution_orchestrator` row with `cost_usd > 0`, skip `execution_worker` rows from cost
  // summation while retaining orphaned worker costs for runs where no orchestrator recorded cost.
  const initsWithOrchestratorCost = new Set<string>();
  for (const j of allOrgJobs) {
    if (j.stage === "execution_orchestrator" && (Number(j.cost_usd) || 0) > 0 && j.initiative_id) {
      initsWithOrchestratorCost.add(j.initiative_id);
    }
  }

  // Aggregate
  const total_tokens = allOutputs.reduce((s, o) => s + (o.tokens_used ?? 0), 0);
  const token_cost_informational = (total_tokens / 1000) * INFORMATIONAL_COST_PER_1K_TOKENS;

  const cost_by_stage: Record<string, number> = {};
  const cost_by_model: Record<string, number> = {};
  let repair_runs = 0;
  let repair_cost = 0;
  let job_cost = 0;

  allOrgJobs.forEach((j) => {
    const isDuplicateWorkerCost =
      j.stage === "execution_worker" &&
      j.initiative_id &&
      initsWithOrchestratorCost.has(j.initiative_id);

    const cost = isDuplicateWorkerCost ? 0 : (Number(j.cost_usd) || 0);

    if (!isDuplicateWorkerCost) {
      job_cost += cost;
      cost_by_stage[j.stage] = (cost_by_stage[j.stage] || 0) + cost;

      if (j.model) {
        cost_by_model[j.model] = (cost_by_model[j.model] || 0) + cost;
      }
    }

    if (REPAIR_STAGES.has(j.stage)) {
      repair_runs++;
      repair_cost += cost;
    }
  });

  const deployJobs = allOrgJobs.filter((j) =>
    ["publish", "deploy"].includes(j.stage) && j.status === "success"
  );

  return {
    // Single source of truth: deduplicated job-level recorded costs
    estimated_monthly_cost: job_cost,
    token_cost_informational,
    job_cost,
    repair_cost,
    total_tokens,
    total_runs: allOrgJobs.length,
    total_deployments: deployJobs.length,
    total_repairs: repair_runs,
    cost_by_stage,
    cost_by_model,
  };
}
