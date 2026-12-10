/**
 * Central Metric Registry — Phase 3
 *
 * Every metric displayed in AxionOS is declared here.
 * Dashboards MUST reference metrics from this registry.
 *
 * Organized by Telemetry Layer:
 *   1. Execution Telemetry (pipelines, deploys, runtime)
 *   2. Product Telemetry (idea→software, tokens, cost)
 *   3. System Telemetry (health, autonomy, governance)
 */

import type { MetricRegistryEntry } from "./metric-contract";

// ═══════════════════════════════════════════════════════════════════
// 1. EXECUTION TELEMETRY
// ═══════════════════════════════════════════════════════════════════

const executionMetrics: MetricRegistryEntry[] = [
  // ── Runtime Real ──
  {
    key: "system_uptime",
    label: "System Status",
    source: "runtime_real",
    unit: "",
    layer: "execution",
    calculation: "Live /functions/v1/health-check probe status (healthy | degraded | unhealthy)",
    updateFrequency: "120s",
    explanation: "Live platform health derived from /functions/v1/health-check edge & database probe.",
  },
  {
    key: "system_latency",
    label: "System Latency",
    source: "runtime_real",
    unit: "ms",
    layer: "execution",
    calculation: "Live /functions/v1/health-check probe latency (total_latency_ms or measured round-trip ms)",
    updateFrequency: "120s",
    explanation: "Live round-trip / server latency measured via /functions/v1/health-check probe.",
  },
  {
    key: "last_incident",
    label: "Last Incident",
    source: "mock",
    unit: "",
    layer: "execution",
    calculation: "incident_tracking (not yet connected)",
    updateFrequency: "on_event",
    explanation: "Not yet connected — incident tracking integration required.",
  },

  // ── Pipeline Real ──
  {
    key: "pipeline_success_rate",
    label: "Pipeline Success Rate",
    source: "pipeline_real",
    unit: "%",
    layer: "execution",
    calculation: "completed_jobs / total_jobs * 100 (initiative_jobs table, filtered by org)",
    updateFrequency: "per_request",
  },
  {
    key: "deploy_success_rate",
    label: "Deploy Success Rate",
    source: "pipeline_real",
    unit: "%",
    layer: "execution",
    calculation: "AVG(initiative_observability.deploy_success_rate) for org",
    updateFrequency: "per_request",
  },
  {
    key: "repair_success_rate",
    label: "Auto-Repair Success Rate",
    source: "pipeline_real",
    unit: "%",
    layer: "execution",
    calculation: "AVG(initiative_observability.automatic_repair_success_rate) for org",
    updateFrequency: "per_request",
  },
  {
    key: "pipeline_throughput_avg",
    label: "Pipeline Throughput (Avg)",
    source: "calculated",
    unit: "/d",
    layer: "execution",
    calculation: "COUNT(initiative_jobs last 14d) / 14 (scoped by organization)",
    updateFrequency: "per_request",
    explanation: "Average pipeline job executions per day over the last 14 days.",
  },
  {
    key: "pipeline_throughput_peak",
    label: "Pipeline Throughput (Peak)",
    source: "pipeline_real",
    unit: "/d",
    layer: "execution",
    calculation: "MAX(daily COUNT(initiative_jobs)) over last 14 days (scoped by organization)",
    updateFrequency: "per_request",
    explanation: "Highest single-day pipeline job execution count over the last 14 days.",
  },
  {
    key: "pipeline_errors",
    label: "Pipeline Errors",
    source: "pipeline_real",
    unit: "",
    layer: "execution",
    calculation: "COUNT(initiative_jobs) WHERE status IN (failed, error) AND created_at >= now() - 24h",
    updateFrequency: "per_request",
    explanation: "Number of failed pipeline jobs in the last 24 hours for this organization.",
  },
  {
    key: "total_deployments",
    label: "Total Deployments",
    source: "pipeline_real",
    unit: "",
    layer: "execution",
    calculation: "COUNT(initiative_jobs) WHERE stage IN (publish, deploy) AND status = completed",
    updateFrequency: "per_request",
  },
  {
    key: "total_repairs",
    label: "Total Repairs",
    source: "pipeline_real",
    unit: "",
    layer: "execution",
    calculation: "COUNT(initiative_jobs) WHERE stage IN (rework, build_repair, self_healing)",
    updateFrequency: "per_request",
  },
];

// ═══════════════════════════════════════════════════════════════════
// 2. PRODUCT TELEMETRY
// ═══════════════════════════════════════════════════════════════════

const productMetrics: MetricRegistryEntry[] = [
  {
    key: "total_initiatives",
    label: "Total Initiatives",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(initiatives) WHERE organization_id = org",
    updateFrequency: "per_request",
  },
  {
    key: "deployed_initiatives",
    label: "Deployed Initiatives",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(initiatives) WHERE stage_status = deployed",
    updateFrequency: "per_request",
  },
  {
    key: "active_agents",
    label: "Active Agents",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(agents with completed subtasks in story_subtasks)",
    updateFrequency: "per_request",
  },
  {
    key: "monthly_cost",
    label: "Monthly Cost",
    source: "pipeline_real",
    unit: "$",
    layer: "product",
    calculation: "SUM(initiative_jobs.cost_usd) WHERE created_at >= month_start",
    updateFrequency: "per_request",
  },
  {
    key: "tokens_used",
    label: "Tokens Used",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "SUM(agent_outputs.tokens_used) WHERE created_at >= month_start",
    updateFrequency: "per_request",
  },
  {
    key: "pending_review",
    label: "Pending Review",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(agent_outputs) WHERE status = pending_review",
    updateFrequency: "per_request",
  },
  {
    key: "stories_done",
    label: "Stories Completed",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(stories) WHERE status = done",
    updateFrequency: "per_request",
  },
  {
    key: "stories_total",
    label: "Stories Total",
    source: "pipeline_real",
    unit: "",
    layer: "product",
    calculation: "COUNT(stories)",
    updateFrequency: "per_request",
  },
  {
    key: "approval_rate",
    label: "Approval Rate",
    source: "pipeline_real",
    unit: "%",
    layer: "product",
    calculation: "approved_or_deployed / total_reviewed * 100 (agent_outputs)",
    updateFrequency: "per_request",
  },

  // ── Strategic / Cost Metrics ──
  {
    key: "avg_cost_per_initiative",
    label: "Avg Cost per Initiative",
    source: "calculated",
    unit: "$",
    layer: "product",
    calculation: "total_cost / total_initiatives",
    updateFrequency: "per_request",
    explanation: "Total pipeline cost divided by number of initiatives.",
  },
  {
    key: "total_pipeline_cost",
    label: "Total Pipeline Cost",
    source: "pipeline_real",
    unit: "$",
    layer: "product",
    calculation: "SUM(initiative_jobs.cost_usd) for org jobs",
    updateFrequency: "per_request",
  },
  {
    key: "cost_per_artifact",
    label: "Cost per Artifact",
    source: "calculated",
    unit: "$",
    layer: "product",
    calculation: "SUM(agent_outputs.cost_estimate) / COUNT(agent_outputs)",
    updateFrequency: "per_request",
    explanation: "Average cost per generated artifact.",
  },
  {
    key: "avg_discovery_time",
    label: "Avg Discovery Time",
    source: "pipeline_real",
    unit: "min",
    layer: "product",
    calculation: "AVG(initiative_jobs.duration_ms) WHERE stage = discovery AND status = success / 60000",
    updateFrequency: "per_request",
  },
  {
    key: "avg_planning_time",
    label: "Avg Planning Time",
    source: "pipeline_real",
    unit: "min",
    layer: "product",
    calculation: "AVG(initiative_jobs.duration_ms) WHERE stage = planning AND status = success / 60000",
    updateFrequency: "per_request",
  },
  {
    key: "avg_execution_time",
    label: "Avg Execution Time",
    source: "pipeline_real",
    unit: "min",
    layer: "product",
    calculation: "AVG(initiative_jobs.duration_ms) WHERE stage = execution AND status = success / 60000",
    updateFrequency: "per_request",
  },
  {
    key: "rework_rate",
    label: "Rework Rate",
    source: "calculated",
    unit: "%",
    layer: "product",
    calculation: "rework_jobs / success_jobs * 100",
    updateFrequency: "per_request",
    explanation: "Percentage of pipeline jobs that required rework.",
  },
  {
    key: "rejection_rate",
    label: "Rejection Rate",
    source: "calculated",
    unit: "%",
    layer: "product",
    calculation: "reject_jobs / success_jobs * 100",
    updateFrequency: "per_request",
    explanation: "Percentage of pipeline jobs that were rejected.",
  },
];

// ═══════════════════════════════════════════════════════════════════
// 3. SYSTEM TELEMETRY
// ═══════════════════════════════════════════════════════════════════

const systemMetrics: MetricRegistryEntry[] = [
  {
    key: "pending_approvals",
    label: "Pending Approvals",
    source: "pipeline_real",
    unit: "",
    layer: "system",
    calculation: "COUNT(initiatives) awaiting stage gate approval (discovered, squad_formed, planned, ready_to_publish)",
    updateFrequency: "per_request",
    explanation: "Initiatives currently paused at a gate awaiting human approval.",
  },
  {
    key: "blocked_actions",
    label: "Blocked Actions",
    source: "mock",
    unit: "",
    layer: "system",
    calculation: "governance_engine (not yet connected)",
    updateFrequency: "n/a",
    explanation: "Not yet connected — governance enforcement telemetry required.",
  },
  {
    key: "policy_violations",
    label: "Policy Violations",
    source: "mock",
    unit: "",
    layer: "system",
    calculation: "policy_engine (not yet connected)",
    updateFrequency: "n/a",
    explanation: "Not yet connected — policy engine telemetry required.",
  },
  {
    key: "autonomy_score",
    label: "Autonomy Score",
    source: "mock",
    unit: "%",
    layer: "system",
    calculation: "autonomy_posture_engine (not yet connected)",
    updateFrequency: "n/a",
    explanation: "Not yet connected — autonomy posture engine required.",
  },
  {
    key: "doctrine_compliance",
    label: "Doctrine Compliance",
    source: "mock",
    unit: "%",
    layer: "system",
    calculation: "doctrine_engine (not yet connected)",
    updateFrequency: "n/a",
    explanation: "Not yet connected — doctrine compliance monitor required.",
  },
];

// ═══════════════════════════════════════════════════════════════════
// COMBINED REGISTRY
// ═══════════════════════════════════════════════════════════════════

export const METRIC_REGISTRY: MetricRegistryEntry[] = [
  ...executionMetrics,
  ...productMetrics,
  ...systemMetrics,
];

/** Lookup a metric definition by key */
export function getRegistryEntry(key: string): MetricRegistryEntry | undefined {
  return METRIC_REGISTRY.find((m) => m.key === key);
}

/** Get all metrics for a telemetry layer */
export function getMetricsByLayer(layer: "execution" | "product" | "system"): MetricRegistryEntry[] {
  return METRIC_REGISTRY.filter((m) => m.layer === layer);
}

/** Get all mock metrics (for transparency) */
export function getMockMetrics(): MetricRegistryEntry[] {
  return METRIC_REGISTRY.filter((m) => m.source === "mock");
}
