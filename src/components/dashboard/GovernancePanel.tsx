/**
 * GovernancePanel — Governance posture summary.
 * Consumes metrics via the Metric Data Contract and routes View All
 * based on workspace surface access.
 */

import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import { Shield, ArrowUpRight } from "lucide-react";
import { motion } from "framer-motion";
import { StatusDot } from "./DashboardOverview";
import { useResolvedMetrics } from "@/hooks/useResolvedMetrics";
import { useRoleBasedExperience } from "@/hooks/useRoleBasedExperience";
import { canAccessSurface } from "@/lib/permissions";

const item = { hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } };

function metricSeverity(
  value: number | string | undefined
): "healthy" | "warning" | "critical" | "idle" {
  if (value === undefined || value === "—") return "idle";
  if (typeof value === "string") return "healthy";
  if (value === 0) return "healthy";
  if (value <= 2) return "warning";
  return "critical";
}

export function GovernancePanel() {
  const navigate = useNavigate();
  const { canonicalRole } = useRoleBasedExperience();
  const { getMetric } = useResolvedMetrics();

  const approvals = getMetric("pending_approvals");
  const blocked = getMetric("blocked_actions");
  const violations = getMetric("policy_violations");
  const autonomy = getMetric("autonomy_score");
  const doctrine = getMetric("doctrine_compliance");

  const itemsData = [
    { label: "Pending Approvals", metric: approvals, severity: metricSeverity(approvals?.value) },
    { label: "Blocked Actions", metric: blocked, severity: metricSeverity(blocked?.value) },
    { label: "Policy Violations", metric: violations, severity: metricSeverity(violations?.value) },
    {
      label: "Autonomy Score",
      metric: autonomy,
      severity: autonomy?.value && autonomy.value !== "—" ? ("healthy" as const) : ("idle" as const),
    },
  ];

  const hasUnconnected = [blocked, violations, autonomy, doctrine].some(
    (m) => m?.source === "mock"
  );

  const handleViewAll = () => {
    const target = canAccessSurface(canonicalRole, "workspace")
      ? "/owner/delivery-governance"
      : "/builder/execution-observability";
    navigate(target);
  };

  const doctrineNumber = typeof doctrine?.value === "number" ? doctrine.value : null;

  return (
    <motion.div variants={item}>
      <Card className="border-border/40 bg-card/80 h-full">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <Shield className="h-4 w-4 text-axion-purple" />
                Governance & Autonomy
              </CardTitle>
              {hasUnconnected && (
                <Badge variant="outline" className="text-[8px] px-1 py-0 border-border/60 text-muted-foreground font-normal">
                  Partial
                </Badge>
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground"
              onClick={handleViewAll}
            >
              View All <ArrowUpRight className="h-3 w-3 ml-1" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {itemsData.map((g) => (
            <div key={g.label} className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <StatusDot status={g.severity} />
                <span className="text-xs">{g.label}</span>
                {g.metric?.source === "mock" && g.metric?.explanation && (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="text-[9px] text-muted-foreground/60 cursor-help">ⓘ</span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-[220px] text-xs">
                        {g.metric.explanation}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>
              <span
                className={`text-xs font-mono font-medium ${
                  g.severity === "critical"
                    ? "text-destructive"
                    : g.severity === "warning"
                    ? "text-warning"
                    : "text-muted-foreground"
                }`}
              >
                {g.metric?.value ?? "—"}
              </span>
            </div>
          ))}
          <Separator />
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Doctrine Compliance</span>
                {doctrine?.source === "mock" && (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Badge variant="outline" className="text-[7px] px-1 py-0 border-border/60 text-muted-foreground font-normal cursor-help">
                          n/c
                        </Badge>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-[220px] text-xs">
                        {doctrine.explanation || "Doctrine compliance monitor not yet connected."}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>
              <span className="font-mono">
                {doctrineNumber !== null ? `${doctrineNumber}%` : "—"}
              </span>
            </div>
            <Progress value={doctrineNumber ?? 0} className="h-1.5" />
          </div>
        </CardContent>
      </Card>
    </motion.div>
  );
}
