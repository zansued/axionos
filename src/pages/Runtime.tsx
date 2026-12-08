/**
 * Runtime — Post-deploy monitoring surface backed by real org-scoped
 * initiatives and initiative_jobs data.
 */

import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { AppLayout } from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Radio,
  CheckCircle2,
  AlertTriangle,
  Activity,
  ArrowUpRight,
  Clock,
  Server,
  Loader2,
  ExternalLink,
  FolderKanban,
} from "lucide-react";
import { motion } from "framer-motion";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import type { Database } from "@/integrations/supabase/types";

type StageStatus = Database["public"]["Enums"]["initiative_stage_status"];

interface RuntimeInitiative {
  id: string;
  title: string;
  stage_status: StageStatus;
  deploy_status: string | null;
  health_status: string | null;
  deploy_url: string | null;
  repo_url: string | null;
  deployed_at: string | null;
  updated_at: string;
}

interface RuntimeJob {
  id: string;
  initiative_id: string;
  stage: string;
  status: string;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
  initiativeTitle: string;
}

const container = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { staggerChildren: 0.04 } },
};
const item = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } };

const RUNTIME_DAYS_WINDOW = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function StatusDot({ status }: { status: "healthy" | "warning" | "critical" | "idle" }) {
  const colors = {
    healthy: "bg-success",
    warning: "bg-warning",
    critical: "bg-destructive",
    idle: "bg-muted-foreground",
  };
  return (
    <span className="relative flex h-2 w-2 shrink-0">
      {status === "healthy" && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-50" />
      )}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${colors[status]}`} />
    </span>
  );
}

function extractInitiativeTitle(
  joined: { title: string } | Array<{ title: string }> | null | undefined
): string {
  if (!joined) return "Initiative";
  if (Array.isArray(joined)) return joined[0]?.title ?? "Initiative";
  return joined.title || "Initiative";
}

function isSafeHttpUrl(url: string | null): url is string {
  if (!url) return false;
  return url.startsWith("https://") || url.startsWith("http://");
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function formatRelative(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return formatDistanceToNow(d, { addSuffix: true });
}

function formatStageLabel(stage: string): string {
  return stage.replace(/_/g, " ");
}

function deriveInstanceStatus(inst: RuntimeInitiative): {
  dot: "healthy" | "warning" | "critical" | "idle";
  label: string;
} {
  if (
    inst.stage_status === "deploy_failed" ||
    inst.deploy_status === "failed" ||
    inst.health_status === "critical" ||
    inst.health_status === "down"
  ) {
    return { dot: "critical", label: "Failed" };
  }
  if (inst.stage_status === "deployed" || inst.stage_status === "published") {
    if (inst.health_status === "degraded" || inst.health_status === "warning") {
      return { dot: "warning", label: "Degraded" };
    }
    return {
      dot: "healthy",
      label: inst.stage_status === "deployed" ? "Deployed" : "Published",
    };
  }
  if (
    inst.stage_status === "deploying" ||
    inst.stage_status === "validating" ||
    inst.stage_status === "in_progress"
  ) {
    return { dot: "warning", label: formatStageLabel(inst.stage_status) };
  }
  return { dot: "idle", label: formatStageLabel(inst.stage_status) };
}

function isDeployedOrPublished(inst: RuntimeInitiative): boolean {
  return (
    inst.stage_status === "deployed" ||
    inst.stage_status === "published" ||
    Boolean(inst.deploy_url)
  );
}

function isSucceededJob(status: string): boolean {
  return status === "completed" || status === "success";
}

function isFailedJob(status: string): boolean {
  return status === "failed" || status === "error";
}

export default function Runtime() {
  const navigate = useNavigate();
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;

  const { data: instances = [], isLoading: loadingInstances } = useQuery<RuntimeInitiative[]>({
    queryKey: ["runtime-initiatives", orgId],
    enabled: Boolean(orgId),
    staleTime: 30_000,
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("initiatives")
        .select(
          "id, title, stage_status, deploy_status, health_status, deploy_url, repo_url, deployed_at, updated_at"
        )
        .eq("organization_id", orgId)
        .or(
          "stage_status.in.(deployed,published,deploying,deploy_failed,validating,in_progress,ready_to_publish),deploy_url.not.is.null,repo_url.not.is.null"
        )
        .order("updated_at", { ascending: false })
        .limit(30);

      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: jobs = [], isLoading: loadingJobs } = useQuery<RuntimeJob[]>({
    queryKey: ["runtime-jobs-30d", orgId],
    enabled: Boolean(orgId),
    staleTime: 30_000,
    queryFn: async () => {
      if (!orgId) return [];
      const since = new Date(Date.now() - RUNTIME_DAYS_WINDOW * MS_PER_DAY).toISOString();
      const { data, error } = await supabase
        .from("initiative_jobs")
        .select(
          "id, initiative_id, stage, status, duration_ms, error, created_at, completed_at, initiatives!inner(id, title, organization_id)"
        )
        .eq("initiatives.organization_id", orgId)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(30);

      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: row.id,
        initiative_id: row.initiative_id,
        stage: row.stage,
        status: row.status,
        duration_ms: row.duration_ms,
        error: row.error,
        created_at: row.created_at,
        completed_at: row.completed_at,
        initiativeTitle: extractInitiativeTitle(row.initiatives),
      }));
    },
  });

  const kpis = useMemo(() => {
    const deployedCount = instances.filter(isDeployedOrPublished).length;
    const runningCount = jobs.filter((j) => j.status === "running").length;
    const finishedJobs = jobs.filter((j) => isSucceededJob(j.status) || isFailedJob(j.status));
    const succeededCount = finishedJobs.filter((j) => isSucceededJob(j.status)).length;
    const successRate =
      finishedJobs.length > 0
        ? `${Math.round((succeededCount / finishedJobs.length) * 1000) / 10}%`
        : "—";

    const durations = jobs
      .map((j) => j.duration_ms)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d >= 0);
    const avgDurationMs =
      durations.length > 0
        ? durations.reduce((sum, val) => sum + val, 0) / durations.length
        : null;

    const failedInstances = instances.filter(
      (i) => deriveInstanceStatus(i).dot === "critical"
    ).length;

    return {
      deployedCount,
      trackedCount: instances.length,
      runningCount,
      successRate,
      finishedCount: finishedJobs.length,
      avgDurationLabel: formatDuration(avgDurationMs),
      failedInstances,
    };
  }, [instances, jobs]);

  const isLoading = loadingInstances || loadingJobs;
  const globalStatus: {
    dot: "healthy" | "warning" | "critical" | "idle";
    label: string;
    badge: string;
    badgeClass: string;
  } = isLoading
    ? {
        dot: "idle",
        label: "Loading runtime telemetry...",
        badge: "Syncing",
        badgeClass: "border-border/60 text-muted-foreground",
      }
    : kpis.failedInstances > 0
    ? {
        dot: "critical",
        label: `${kpis.failedInstances} instance${kpis.failedInstances === 1 ? "" : "s"} need attention`,
        badge: "Action Required",
        badgeClass: "border-destructive/30 text-destructive",
      }
    : kpis.runningCount > 0
    ? {
        dot: "warning",
        label: `${kpis.runningCount} pipeline job${kpis.runningCount === 1 ? "" : "s"} running`,
        badge: "Executing",
        badgeClass: "border-warning/30 text-warning",
      }
    : kpis.deployedCount > 0 || jobs.length > 0
    ? {
        dot: "healthy",
        label: "Pipeline Runtime Active",
        badge: `${kpis.successRate} success (30d)`,
        badgeClass: "border-success/30 text-success",
      }
    : {
        dot: "idle",
        label: "No active deployments yet",
        badge: "Idle",
        badgeClass: "border-border/60 text-muted-foreground",
      };

  return (
    <AppLayout>
      <motion.div
        variants={container}
        initial="hidden"
        animate="show"
        className="space-y-4 max-w-[1400px]"
      >
        {/* Header */}
        <div>
          <h1 className="text-xl font-display font-semibold tracking-tight flex items-center gap-2">
            <Radio className="h-5 w-5 text-primary" />
            Runtime
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Deployed initiatives and recent execution jobs for your organization
          </p>
        </div>

        {/* Global Status Bar */}
        <motion.div variants={item}>
          <Card className="border-border/40 bg-card/80">
            <CardContent className="py-3 px-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4 sm:gap-6">
                  <div className="flex items-center gap-2">
                    <StatusDot status={globalStatus.dot} />
                    <span className="text-xs font-medium">{globalStatus.label}</span>
                  </div>
                  <Separator orientation="vertical" className="hidden sm:block h-4" />
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Server className="h-3 w-3" /> {kpis.deployedCount} deployed
                    </span>
                    <span className="flex items-center gap-1">
                      <Loader2 className={`h-3 w-3 ${kpis.runningCount > 0 ? "animate-spin text-primary" : ""}`} />{" "}
                      {kpis.runningCount} running
                    </span>
                    <span className="flex items-center gap-1">
                      <Activity className="h-3 w-3" /> {kpis.avgDurationLabel} avg duration
                    </span>
                  </div>
                </div>
                <Badge variant="outline" className={`text-[10px] ${globalStatus.badgeClass}`}>
                  {globalStatus.badge}
                </Badge>
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* KPI Summary Grid */}
        <motion.div variants={item} className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Card className="border-border/40 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Active / Deployed
              </p>
              <p className="text-2xl font-display font-bold mt-1">{kpis.deployedCount}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {kpis.trackedCount} tracked initiatives
              </p>
            </CardContent>
          </Card>
          <Card className="border-border/40 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Running Jobs
              </p>
              <p className="text-2xl font-display font-bold mt-1">{kpis.runningCount}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">in-flight executions</p>
            </CardContent>
          </Card>
          <Card className="border-border/40 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Success Rate (30d)
              </p>
              <p className="text-2xl font-display font-bold mt-1">{kpis.successRate}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {kpis.finishedCount} finished {kpis.finishedCount === 1 ? "job" : "jobs"}
              </p>
            </CardContent>
          </Card>
          <Card className="border-border/40 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Avg Duration (30d)
              </p>
              <p className="text-2xl font-display font-bold mt-1">{kpis.avgDurationLabel}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">across recent jobs</p>
            </CardContent>
          </Card>
        </motion.div>

        {/* Deployed & Active Instances */}
        <motion.div variants={item}>
          <Card className="border-border/40 bg-card/80">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <Server className="h-4 w-4 text-primary" />
                  Deployed & Active Instances
                </CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground"
                  onClick={() => navigate("/builder/execution-observability")}
                >
                  View All <ArrowUpRight className="h-3 w-3 ml-1" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-1">
              {loadingInstances ? (
                <div className="space-y-2 py-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="h-12 rounded-lg bg-muted/40 animate-pulse" />
                  ))}
                </div>
              ) : instances.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <Server className="h-7 w-7 text-muted-foreground/40 mb-2" />
                  <p className="text-sm font-medium">No deployed or active initiatives yet</p>
                  <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                    Create and run an initiative to track its pipeline execution, repository, and deployment status here.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-4 text-xs gap-1.5"
                    onClick={() => navigate("/builder/projects")}
                  >
                    <FolderKanban className="h-3.5 w-3.5" />
                    Go to Projects
                  </Button>
                </div>
              ) : (
                instances.map((inst) => {
                  const statusInfo = deriveInstanceStatus(inst);
                  const badgeClass =
                    statusInfo.dot === "healthy"
                      ? "border-success/30 text-success"
                      : statusInfo.dot === "warning"
                      ? "border-warning/30 text-warning"
                      : statusInfo.dot === "critical"
                      ? "border-destructive/30 text-destructive"
                      : "border-border/60 text-muted-foreground";
                  const timestamp = inst.deployed_at ?? inst.updated_at;

                  return (
                    <div
                      key={inst.id}
                      className="flex items-center gap-4 py-3 px-3 rounded-lg hover:bg-muted/30 transition-colors"
                    >
                      <StatusDot status={statusInfo.dot} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{inst.title}</p>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground mt-0.5">
                          <span className="capitalize">Stage: {formatStageLabel(inst.stage_status)}</span>
                          {isSafeHttpUrl(inst.deploy_url) && (
                            <a
                              href={inst.deploy_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              Live URL <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                          {isSafeHttpUrl(inst.repo_url) && (
                            <a
                              href={inst.repo_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                            >
                              Repository <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <Badge variant="outline" className={`text-[10px] capitalize ${badgeClass}`}>
                          {statusInfo.label}
                        </Badge>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {inst.deployed_at ? "Deployed " : "Updated "}
                          {formatRelative(timestamp)}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </motion.div>

        {/* Recent Events (initiative_jobs last 30d) */}
        <motion.div variants={item}>
          <Card className="border-border/40 bg-card/80">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <Clock className="h-4 w-4 text-axion-cyan" />
                  Recent Execution Jobs (Last 30d)
                </CardTitle>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {jobs.length} {jobs.length === 1 ? "job" : "jobs"}
                </span>
              </div>
            </CardHeader>
            <CardContent>
              {loadingJobs ? (
                <div className="space-y-2 py-2">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="h-8 rounded-md bg-muted/40 animate-pulse" />
                  ))}
                </div>
              ) : jobs.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-center">
                  <Clock className="h-6 w-6 text-muted-foreground/40 mb-2" />
                  <p className="text-xs text-muted-foreground">
                    No pipeline execution jobs in the last 30 days.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2 text-xs text-primary"
                    onClick={() => navigate("/builder/projects")}
                  >
                    Open Projects <ArrowUpRight className="h-3 w-3 ml-1" />
                  </Button>
                </div>
              ) : (
                <div className="space-y-1">
                  {jobs.map((job) => {
                    const icon = isSucceededJob(job.status) ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />
                    ) : isFailedJob(job.status) ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-destructive shrink-0" />
                    ) : job.status === "running" ? (
                      <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />
                    ) : (
                      <Activity className="h-3.5 w-3.5 text-warning shrink-0" />
                    );

                    const badgeClass = isSucceededJob(job.status)
                      ? "border-success/30 text-success"
                      : isFailedJob(job.status)
                      ? "border-destructive/30 text-destructive"
                      : job.status === "running"
                      ? "border-primary/30 text-primary"
                      : "border-warning/30 text-warning";

                    return (
                      <div
                        key={job.id}
                        className="flex items-center gap-3 py-2 px-2 rounded-md hover:bg-muted/30 transition-colors"
                      >
                        {icon}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs truncate">
                            <span className="font-medium capitalize">
                              {formatStageLabel(job.stage)}
                            </span>
                            <span className="text-muted-foreground"> — {job.initiativeTitle}</span>
                          </p>
                          {job.error && (
                            <p className="text-[10px] text-destructive/80 truncate">{job.error}</p>
                          )}
                        </div>
                        <span className="text-[10px] text-muted-foreground font-mono hidden sm:inline whitespace-nowrap">
                          {formatDuration(job.duration_ms)}
                        </span>
                        <Badge
                          variant="outline"
                          className={`text-[9px] px-1.5 py-0 capitalize shrink-0 ${badgeClass}`}
                        >
                          {job.status}
                        </Badge>
                        <span className="text-[10px] text-muted-foreground font-mono whitespace-nowrap">
                          {formatRelative(job.completed_at ?? job.created_at)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </motion.div>

        {/* Telemetry note */}
        <motion.div variants={item}>
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-primary/5 border border-primary/10">
            <Separator orientation="vertical" className="h-4 bg-primary/30" />
            <p className="text-[11px] text-muted-foreground">
              Displaying real organization pipeline and deployment records. External uptime/latency probes will appear here once connected.
            </p>
          </div>
        </motion.div>
      </motion.div>
    </AppLayout>
  );
}
