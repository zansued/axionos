/**
 * RuntimeActivity — Live event feed of recent organization initiative_jobs.
 */

import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  ArrowUpRight,
  Loader2,
  Clock,
} from "lucide-react";
import { motion } from "framer-motion";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";

const item = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } };

interface RecentJobItem {
  id: string;
  stage: string;
  status: string;
  createdAt: string;
  initiativeTitle: string;
}

function extractInitiativeTitle(
  joined: { title: string } | Array<{ title: string }> | null | undefined
): string {
  if (!joined) return "Initiative";
  if (Array.isArray(joined)) return joined[0]?.title ?? "Initiative";
  return joined.title || "Initiative";
}

function formatStage(stage: string): string {
  return stage.replace(/_/g, " ");
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return formatDistanceToNow(date, { addSuffix: true });
}

function jobVisuals(status: string) {
  if (status === "completed" || status === "success") {
    return {
      icon: <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />,
      badgeClass: "border-success/30 text-success",
      label: "completed",
    };
  }
  if (status === "failed" || status === "error") {
    return {
      icon: <AlertTriangle className="h-3.5 w-3.5 text-destructive shrink-0" />,
      badgeClass: "border-destructive/30 text-destructive",
      label: "failed",
    };
  }
  if (status === "running") {
    return {
      icon: <Loader2 className="h-3.5 w-3.5 text-primary animate-spin shrink-0" />,
      badgeClass: "border-primary/30 text-primary",
      label: "running",
    };
  }
  return {
    icon: <Clock className="h-3.5 w-3.5 text-warning shrink-0" />,
    badgeClass: "border-warning/30 text-warning",
    label: status || "pending",
  };
}

export function RuntimeActivity() {
  const navigate = useNavigate();
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;

  const { data: events = [], isLoading } = useQuery<RecentJobItem[]>({
    queryKey: ["dashboard-runtime-activity", orgId],
    enabled: Boolean(orgId),
    staleTime: 30_000,
    queryFn: async () => {
      if (!orgId) return [];
      const { data, error } = await supabase
        .from("initiative_jobs")
        .select("id, stage, status, created_at, initiatives!inner(id, title, organization_id)")
        .eq("initiatives.organization_id", orgId)
        .order("created_at", { ascending: false })
        .limit(8);

      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: row.id,
        stage: row.stage,
        status: row.status,
        createdAt: row.created_at,
        initiativeTitle: extractInitiativeTitle(row.initiatives),
      }));
    },
  });

  return (
    <motion.div variants={item}>
      <Card className="border-border/40 bg-card/80 h-full">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Activity className="h-4 w-4 text-axion-cyan" />
              Runtime Activity
            </CardTitle>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground"
              onClick={() => navigate("/builder/runtime")}
            >
              Live View <ArrowUpRight className="h-3 w-3 ml-1" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2 py-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-7 rounded-md bg-muted/40 animate-pulse" />
              ))}
            </div>
          ) : events.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Activity className="h-6 w-6 text-muted-foreground/40 mb-2" />
              <p className="text-xs text-muted-foreground">No pipeline jobs executed yet.</p>
              <p className="text-[11px] text-muted-foreground/70 mt-0.5">
                Start an initiative to see live execution events here.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {events.map((e) => {
                const visuals = jobVisuals(e.status);
                return (
                  <div
                    key={e.id}
                    className="flex items-center gap-2.5 py-2 px-2 rounded-md hover:bg-muted/30 transition-colors"
                  >
                    {visuals.icon}
                    <div className="flex-1 min-w-0">
                      <p className="text-xs truncate">
                        <span className="font-medium capitalize">{formatStage(e.stage)}</span>
                        <span className="text-muted-foreground"> · {e.initiativeTitle}</span>
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] px-1.5 py-0 capitalize shrink-0 ${visuals.badgeClass}`}
                    >
                      {visuals.label}
                    </Badge>
                    <span className="text-[10px] text-muted-foreground font-mono whitespace-nowrap shrink-0">
                      {formatRelativeTime(e.createdAt)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </motion.div>
  );
}
