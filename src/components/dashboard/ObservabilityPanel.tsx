/**
 * ObservabilityPanel — Mini 14-day throughput histogram (real org jobs) and quick actions.
 */

import { useMemo } from "react";
import { format, startOfDay, subDays } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { BarChart3, Zap, Plus, Bot, Eye, Radio, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { useOrg } from "@/contexts/OrgContext";
import { useOrgRecentPipelineJobs, useResolvedMetrics } from "@/hooks/useResolvedMetrics";

const item = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } };
const BUCKET_DAYS = 14;

interface DayBucket {
  key: string;
  label: string;
  total: number;
  failed: number;
}

export function ObservabilityMini() {
  const { currentOrg } = useOrg();
  const { getMetric } = useResolvedMetrics();
  const { data: recentJobs, isLoading } = useOrgRecentPipelineJobs(currentOrg?.id);

  const avg = getMetric("pipeline_throughput_avg");
  const peak = getMetric("pipeline_throughput_peak");
  const errors = getMetric("pipeline_errors");

  const { buckets, maxCount, totalRuns } = useMemo(() => {
    const today = startOfDay(new Date());
    const map = new Map<string, DayBucket>();
    const list: DayBucket[] = [];

    for (let offset = BUCKET_DAYS - 1; offset >= 0; offset -= 1) {
      const day = subDays(today, offset);
      const key = format(day, "yyyy-MM-dd");
      const bucket: DayBucket = {
        key,
        label: format(day, "dd MMM"),
        total: 0,
        failed: 0,
      };
      map.set(key, bucket);
      list.push(bucket);
    }

    for (const job of recentJobs ?? []) {
      const key = format(new Date(job.created_at), "yyyy-MM-dd");
      const bucket = map.get(key);
      if (bucket) {
        bucket.total += 1;
        if (job.status === "failed" || job.status === "error") {
          bucket.failed += 1;
        }
      }
    }

    const max = list.reduce((acc, b) => (b.total > acc ? b.total : acc), 0);
    const sum = list.reduce((acc, b) => acc + b.total, 0);
    return { buckets: list, maxCount: max, totalRuns: sum };
  }, [recentJobs]);

  return (
    <motion.div variants={item}>
      <Card className="border-border/40 bg-card/80 h-full">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" />
              Pipeline Throughput
            </CardTitle>
            <span className="text-xs text-muted-foreground">Last 14d</span>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex items-end gap-1 h-20">
              {Array.from({ length: BUCKET_DAYS }).map((_, i) => (
                <div
                  key={i}
                  className="flex-1 h-2 rounded-sm bg-muted/50 animate-pulse"
                />
              ))}
            </div>
          ) : totalRuns === 0 ? (
            <div className="flex flex-col justify-end h-20 gap-2">
              <p className="text-[11px] text-muted-foreground text-center my-auto">
                No pipeline executions recorded in the last 14 days.
              </p>
              <div className="flex items-end gap-1 h-2">
                {buckets.map((bucket) => (
                  <div
                    key={bucket.key}
                    className="flex-1 h-1 rounded-sm bg-muted/40"
                    title={`${bucket.label}: 0 runs`}
                  />
                ))}
              </div>
            </div>
          ) : (
            <TooltipProvider>
              <div className="flex items-end gap-1 h-20">
                {buckets.map((bucket) => {
                  const heightPct =
                    bucket.total > 0 && maxCount > 0
                      ? Math.max(12, Math.round((bucket.total / maxCount) * 100))
                      : 4;
                  const barClass =
                    bucket.total === 0
                      ? "bg-muted/40"
                      : bucket.failed > 0 && bucket.failed === bucket.total
                      ? "bg-destructive/50 hover:bg-destructive/70"
                      : bucket.failed > 0
                      ? "bg-warning/50 hover:bg-warning/70"
                      : "bg-primary/40 hover:bg-primary/70";
                  return (
                    <Tooltip key={bucket.key}>
                      <TooltipTrigger asChild>
                        <div
                          className={`flex-1 rounded-sm transition-colors ${barClass}`}
                          style={{ height: `${heightPct}%` }}
                        />
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs">
                        <p className="font-medium">{bucket.label}</p>
                        <p className="text-muted-foreground">
                          {bucket.total} {bucket.total === 1 ? "run" : "runs"}
                          {bucket.failed > 0 ? ` (${bucket.failed} failed)` : ""}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            </TooltipProvider>
          )}
          <div className="flex items-center justify-between mt-3 text-xs text-muted-foreground">
            <span>Avg: {avg?.value ?? "—"}</span>
            <span>Peak: {peak?.value ?? "—"}</span>
            <span>Errors (24h): {errors?.value ?? "—"}</span>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}

export function QuickActions() {
  const navigate = useNavigate();
  const actions = [
    { label: "New Project", icon: Plus, action: () => navigate("/builder/projects") },
    { label: "Inspect Agents", icon: Bot, action: () => navigate("/builder/agents") },
    { label: "Runtime", icon: Radio, action: () => navigate("/builder/runtime") },
    { label: "Observability", icon: Eye, action: () => navigate("/builder/execution-observability") },
    { label: "Quality", icon: BarChart3, action: () => navigate("/builder/quality-dashboard") },
    { label: "Intelligence", icon: Sparkles, action: () => navigate("/builder/execution-observability") },
  ];

  return (
    <motion.div variants={item}>
      <Card className="border-border/40 bg-card/80">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-medium flex items-center gap-2">
            <Zap className="h-4 w-4 text-axion-orange" />
            Quick Actions
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {actions.map((a) => (
              <Button
                key={a.label}
                variant="outline"
                size="sm"
                className="h-auto py-3 flex flex-col items-center gap-1.5 text-xs border-border/40 hover:border-primary/30 hover:bg-primary/5"
                onClick={a.action}
              >
                <a.icon className="h-4 w-4 text-muted-foreground" />
                {a.label}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
