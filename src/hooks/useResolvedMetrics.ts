/**
 * useResolvedMetrics — Phase 3 / Phase 2B (Zero Mocks)
 *
 * Bridges real org-scoped data hooks (useDashboardKPIs, useProductDashboard,
 * and lightweight pipeline/approval queries) into the Metric Data Contract.
 *
 * Metrics without an external monitor resolve honestly to "—" rather than
 * fabricated placeholder numbers.
 */

import { useMemo, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, startOfDay, subDays } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import { useDashboardKPIs } from "@/hooks/useDashboardKPIs";
import { useProductDashboard } from "@/hooks/useProductDashboard";
import { resolveMetrics, type Metric } from "@/lib/metrics";

export interface OrgPipelineJobSample {
  id: string;
  status: string;
  created_at: string;
}

const THROUGHPUT_WINDOW_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function useOrgRecentPipelineJobs(orgId: string | undefined) {
  return useQuery<OrgPipelineJobSample[]>({
    queryKey: ["org-pipeline-jobs-14d", orgId],
    enabled: Boolean(orgId),
    staleTime: 30_000,
    queryFn: async () => {
      if (!orgId) return [];
      const since = startOfDay(subDays(new Date(), THROUGHPUT_WINDOW_DAYS - 1)).toISOString();
      const { data, error } = await supabase
        .from("initiative_jobs")
        .select("id, status, created_at, initiatives!inner(organization_id)")
        .eq("initiatives.organization_id", orgId)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(1000);

      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: row.id,
        status: row.status,
        created_at: row.created_at,
      }));
    },
  });
}

function isFailedJobStatus(status: string): boolean {
  return status === "failed" || status === "error";
}

export function useResolvedMetrics() {
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;

  const { data: kpis, dataUpdatedAt: kpisUpdatedAt } = useDashboardKPIs();
  const { data: product, dataUpdatedAt: productUpdatedAt } = useProductDashboard();
  const { data: recentJobs, dataUpdatedAt: jobsUpdatedAt } = useOrgRecentPipelineJobs(orgId);

  const { data: pendingApprovalsCount, dataUpdatedAt: approvalsUpdatedAt } = useQuery<number>({
    queryKey: ["org-pending-approvals-count", orgId],
    enabled: Boolean(orgId),
    staleTime: 30_000,
    queryFn: async () => {
      if (!orgId) return 0;
      const { data, error } = await supabase
        .from("initiatives")
        .select("id, stage_status, approved_at_discovery, approved_at_squad, approved_at_planning")
        .eq("organization_id", orgId)
        .in("stage_status", ["discovered", "squad_formed", "planned", "ready_to_publish"]);

      if (error) throw error;
      return (data ?? []).filter((init) => {
        if (init.stage_status === "discovered") return !init.approved_at_discovery;
        if (init.stage_status === "squad_formed") return !init.approved_at_squad;
        if (init.stage_status === "planned") return !init.approved_at_planning;
        return init.stage_status === "ready_to_publish";
      }).length;
    },
  });

  // Stable baseline timestamp so useMemo never invalidates on every render
  const stableFallbackTs = useMemo(() => new Date().toISOString(), []);
  const kpisTs = kpisUpdatedAt ? new Date(kpisUpdatedAt).toISOString() : stableFallbackTs;
  const productTs = productUpdatedAt ? new Date(productUpdatedAt).toISOString() : stableFallbackTs;
  const jobsTs = jobsUpdatedAt ? new Date(jobsUpdatedAt).toISOString() : stableFallbackTs;
  const approvalsTs = approvalsUpdatedAt ? new Date(approvalsUpdatedAt).toISOString() : stableFallbackTs;

  const throughputSummary = useMemo(() => {
    if (!recentJobs) {
      return {
        avg: null as string | null,
        peak: null as string | null,
        errors24h: null as number | null,
      };
    }

    const total = recentJobs.length;
    const referenceMs = jobsUpdatedAt || Date.parse(stableFallbackTs);
    const cutoff24h = referenceMs - MS_PER_DAY;
    const errors24h = recentJobs.filter(
      (job) => isFailedJobStatus(job.status) && Date.parse(job.created_at) >= cutoff24h
    ).length;

    if (total === 0) {
      return {
        avg: "—",
        peak: "—",
        errors24h: 0,
      };
    }

    const dailyCounts = new Map<string, number>();
    for (const job of recentJobs) {
      const dayKey = format(new Date(job.created_at), "yyyy-MM-dd");
      dailyCounts.set(dayKey, (dailyCounts.get(dayKey) ?? 0) + 1);
    }

    let peakCount = 0;
    for (const count of dailyCounts.values()) {
      if (count > peakCount) peakCount = count;
    }

    const avgPerDay = total / THROUGHPUT_WINDOW_DAYS;
    return {
      avg: `${avgPerDay >= 10 ? Math.round(avgPerDay) : avgPerDay.toFixed(1)}/d`,
      peak: `${peakCount}/d`,
      errors24h,
    };
  }, [recentJobs, jobsUpdatedAt, stableFallbackTs]);

  const metrics = useMemo<Metric[]>(() => {
    return resolveMetrics([
      // ── Execution Telemetry ──
      // External runtime monitors not connected yet — never fabricate numbers
      { key: "system_uptime", value: "—", updatedAt: stableFallbackTs },
      { key: "system_latency", value: "—", updatedAt: stableFallbackTs },
      { key: "last_incident", value: "—", updatedAt: stableFallbackTs },
      {
        key: "pipeline_success_rate",
        value: product?.pipelineSuccessRate ?? null,
        updatedAt: productTs,
        trend: product && product.totalRuns > 0 ? "up" : "neutral",
        thresholds: { warning: 70, error: 50, inverted: true },
      },
      {
        key: "deploy_success_rate",
        value: product?.deploySuccessRate ?? null,
        updatedAt: productTs,
        trend: product && product.totalDeployments > 0 ? "up" : "neutral",
        thresholds: { warning: 70, error: 50, inverted: true },
      },
      {
        key: "repair_success_rate",
        value: product?.repairSuccessRate ?? null,
        updatedAt: productTs,
      },
      {
        key: "pipeline_throughput_avg",
        value: throughputSummary.avg,
        updatedAt: jobsTs,
      },
      {
        key: "pipeline_throughput_peak",
        value: throughputSummary.peak,
        updatedAt: jobsTs,
      },
      {
        key: "pipeline_errors",
        value: throughputSummary.errors24h,
        updatedAt: jobsTs,
        thresholds: { warning: 1, error: 5 },
      },
      {
        key: "total_deployments",
        value: product?.totalDeployments ?? null,
        updatedAt: productTs,
      },
      {
        key: "total_repairs",
        value: product?.totalRepairs ?? null,
        updatedAt: productTs,
      },

      // ── Product Telemetry ──
      {
        key: "total_initiatives",
        value: product?.totalInitiatives ?? null,
        updatedAt: productTs,
        trend: "neutral",
      },
      {
        key: "deployed_initiatives",
        value: product?.deployedCount ?? null,
        updatedAt: productTs,
      },
      {
        key: "active_agents",
        value: kpis?.topAgents.length ?? null,
        updatedAt: kpisTs,
        trend: "neutral",
      },
      {
        key: "monthly_cost",
        value: product?.monthlyCost ?? null,
        updatedAt: productTs,
        trend: "neutral",
      },
      {
        key: "tokens_used",
        value: product?.tokensUsed ?? null,
        updatedAt: productTs,
      },
      {
        key: "pending_review",
        value: kpis?.pendingReview ?? null,
        updatedAt: kpisTs,
        trend: kpis?.pendingReview && kpis.pendingReview > 5 ? "down" : "neutral",
      },
      {
        key: "stories_done",
        value: kpis?.storiesDone ?? null,
        updatedAt: kpisTs,
      },
      {
        key: "stories_total",
        value: kpis?.storiesTotal ?? null,
        updatedAt: kpisTs,
      },
      {
        key: "approval_rate",
        value: kpis?.approvalRate ?? null,
        updatedAt: kpisTs,
      },

      // ── System Telemetry ──
      {
        key: "pending_approvals",
        value: pendingApprovalsCount ?? null,
        updatedAt: approvalsTs,
        thresholds: { warning: 1, error: 5 },
      },
      // Unconnected governance/posture engines — honest "—"
      { key: "blocked_actions", value: "—", updatedAt: stableFallbackTs },
      { key: "policy_violations", value: "—", updatedAt: stableFallbackTs },
      { key: "autonomy_score", value: "—", updatedAt: stableFallbackTs },
      { key: "doctrine_compliance", value: "—", updatedAt: stableFallbackTs },
    ]);
  }, [
    kpis,
    product,
    throughputSummary,
    pendingApprovalsCount,
    kpisTs,
    productTs,
    jobsTs,
    approvalsTs,
    stableFallbackTs,
  ]);

  /** Lookup a single resolved metric by key */
  const getMetric = useCallback(
    (key: string): Metric | undefined => metrics.find((m) => m.key === key),
    [metrics]
  );

  /** Get all metrics for a telemetry layer */
  const getByLayer = useCallback(
    (layer: "execution" | "product" | "system") =>
      metrics.filter((m) => m.layer === layer),
    [metrics]
  );

  /** Get all mock/unconnected metrics for transparency */
  const mockMetrics = useMemo(
    () => metrics.filter((m) => m.source === "mock"),
    [metrics]
  );

  return {
    metrics,
    getMetric,
    getByLayer,
    mockMetrics,
    loading: !kpis && !product,
  };
}
