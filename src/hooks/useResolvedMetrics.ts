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

export type PlatformHealthStatus = "healthy" | "warning" | "critical" | "idle";

interface HealthCheckPayload {
  status?: string;
  checks?: {
    database?: {
      status?: string;
      latency_ms?: number;
    };
  };
  timestamp?: string;
  total_latency_ms?: number;
}

export interface PlatformHealthProbe {
  status: "healthy" | "degraded" | "unhealthy";
  latencyMs: number;
  dbLatencyMs?: number;
  checkedAt: string;
}

const THROUGHPUT_WINDOW_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isHealthCheckStatus(value: unknown): value is "healthy" | "degraded" | "unhealthy" {
  return value === "healthy" || value === "degraded" || value === "unhealthy";
}

function mapProbeToHealthStatus(probe: PlatformHealthProbe | null | undefined): PlatformHealthStatus {
  if (!probe) return "idle";
  if (probe.status === "healthy") return "healthy";
  if (probe.status === "degraded") return "warning";
  return "critical";
}

function formatHealthUptimeLabel(probe: PlatformHealthProbe | null | undefined): string {
  if (!probe) return "—";
  if (probe.status === "healthy") return "Online";
  if (probe.status === "degraded") return "Degraded";
  return "Offline";
}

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

  const {
    data: healthProbe,
    isLoading: healthLoading,
    dataUpdatedAt: healthUpdatedAt,
  } = useQuery<PlatformHealthProbe | null>({
    queryKey: ["platform-health-check"],
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: 0,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<PlatformHealthProbe | null> => {
      const started = performance.now();
      try {
        const { data, error } = await supabase.functions.invoke<HealthCheckPayload>("health-check");
        const measuredMs = Math.max(1, Math.round(performance.now() - started));

        let payload: HealthCheckPayload | null = data ?? null;

        if (error) {
          // HTTP 503 from health-check carries a structured unhealthy JSON payload in error.context
          const ctx = (error as { context?: unknown }).context;
          if (ctx instanceof Response) {
            try {
              const parsed = (await ctx.clone().json()) as unknown;
              if (parsed && typeof parsed === "object" && "status" in parsed) {
                payload = parsed as HealthCheckPayload;
              }
            } catch {
              // Ignore non-JSON bodies and treat probe as unreachable
            }
          }
          if (!payload) {
            return null;
          }
        }

        if (!payload || !isHealthCheckStatus(payload.status)) {
          return null;
        }

        const serverLatency =
          typeof payload.total_latency_ms === "number" && Number.isFinite(payload.total_latency_ms)
            ? Math.max(0, Math.round(payload.total_latency_ms))
            : null;
        const dbLatencyMs =
          typeof payload.checks?.database?.latency_ms === "number" &&
          Number.isFinite(payload.checks.database.latency_ms)
            ? Math.max(0, Math.round(payload.checks.database.latency_ms))
            : undefined;
        const latencyMs = serverLatency !== null ? serverLatency : measuredMs;
        const checkedAt =
          typeof payload.timestamp === "string" && payload.timestamp.trim()
            ? payload.timestamp
            : new Date().toISOString();

        return {
          status: payload.status,
          latencyMs,
          dbLatencyMs,
          checkedAt,
        };
      } catch {
        return null;
      }
    },
  });

  // Stable baseline timestamp so useMemo never invalidates on every render
  const stableFallbackTs = useMemo(() => new Date().toISOString(), []);
  const kpisTs = kpisUpdatedAt ? new Date(kpisUpdatedAt).toISOString() : stableFallbackTs;
  const productTs = productUpdatedAt ? new Date(productUpdatedAt).toISOString() : stableFallbackTs;
  const jobsTs = jobsUpdatedAt ? new Date(jobsUpdatedAt).toISOString() : stableFallbackTs;
  const approvalsTs = approvalsUpdatedAt ? new Date(approvalsUpdatedAt).toISOString() : stableFallbackTs;
  const healthTs = healthProbe?.checkedAt
    ?? (healthUpdatedAt ? new Date(healthUpdatedAt).toISOString() : stableFallbackTs);
  const healthStatus = mapProbeToHealthStatus(healthProbe);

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
      // Live runtime health & latency from /functions/v1/health-check probe
      {
        key: "system_uptime",
        value: formatHealthUptimeLabel(healthProbe),
        updatedAt: healthTs,
      },
      {
        key: "system_latency",
        value: healthProbe ? `${healthProbe.latencyMs}ms` : "—",
        updatedAt: healthTs,
      },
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
    healthProbe,
    kpisTs,
    productTs,
    jobsTs,
    approvalsTs,
    healthTs,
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
    healthStatus,
    healthLoading,
    healthProbe: healthProbe ?? null,
    loading: !kpis && !product,
  };
}
