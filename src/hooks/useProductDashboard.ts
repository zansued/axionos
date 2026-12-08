import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";

const REPAIR_STAGES = new Set([
  "rework",
  "build_repair",
  "self_healing",
  "build_self_healing",
  "autonomous_build_repair",
  "fix_orchestrator",
]);

export interface ProductDashboardKPIs {
  totalInitiatives: number;
  deployedCount: number;
  pipelineSuccessRate: number;
  deploySuccessRate: number;
  repairSuccessRate: number;
  monthlyCost: number;
  tokensUsed: number;
  totalRuns: number;
  totalDeployments: number;
  totalRepairs: number;
}

export function useProductDashboard() {
  const { currentOrg } = useOrg();

  return useQuery<ProductDashboardKPIs>({
    queryKey: ["product-dashboard", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) throw new Error("No org");
      const now = new Date();
      const monthStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
      ).toISOString();

      const [initRes, jobsRes, outputsRes, obsRes] = await Promise.all([
        supabase
          .from("initiatives")
          .select("id, stage_status")
          .eq("organization_id", currentOrg.id),
        supabase
          .from("initiative_jobs")
          .select("id, initiative_id, stage, status, cost_usd, initiatives!inner(organization_id)")
          .eq("initiatives.organization_id", currentOrg.id)
          .gte("created_at", monthStart),
        supabase
          .from("agent_outputs")
          .select("id, tokens_used, cost_estimate")
          .eq("organization_id", currentOrg.id)
          .gte("created_at", monthStart),
        supabase
          .from("initiative_observability")
          .select("pipeline_success_rate, deploy_success_rate, automatic_repair_success_rate")
          .eq("organization_id", currentOrg.id),
      ]);

      const inits = initRes.data ?? [];
      const orgJobs = jobsRes.data ?? [];
      const outputs = outputsRes.data ?? [];
      const obs = obsRes.data ?? [];

      const isSucceeded = (status: string) => status === "completed" || status === "success";
      const completedJobs = orgJobs.filter((j) => isSucceeded(j.status)).length;
      const pipelineSuccessRate = orgJobs.length > 0 ? (completedJobs / orgJobs.length) * 100 : 0;

      const avgDeploy = obs.length > 0
        ? obs.reduce((s, o) => s + Number(o.deploy_success_rate), 0) / obs.length
        : 0;
      const avgRepair = obs.length > 0
        ? obs.reduce((s, o) => s + Number(o.automatic_repair_success_rate), 0) / obs.length
        : 0;

      const deployJobs = orgJobs.filter((j) => ["publish", "deploy"].includes(j.stage) && isSucceeded(j.status));
      const repairJobs = orgJobs.filter((j) => REPAIR_STAGES.has(j.stage));

      const initsWithWorkerJobs = new Set(
        orgJobs.filter((j) => j.stage === "execution_worker").map((j) => j.initiative_id)
      );
      const billableJobs = orgJobs.filter(
        (j) => !(j.stage === "execution_orchestrator" && initsWithWorkerJobs.has(j.initiative_id))
      );

      return {
        totalInitiatives: inits.length,
        deployedCount: inits.filter((i) => i.stage_status === "deployed" || i.stage_status === "published").length,
        pipelineSuccessRate: Math.round(pipelineSuccessRate * 10) / 10,
        deploySuccessRate: Math.round(avgDeploy * 10) / 10,
        repairSuccessRate: Math.round(avgRepair * 10) / 10,
        monthlyCost: billableJobs.reduce((s, j) => s + (Number(j.cost_usd) || 0), 0),
        tokensUsed: outputs.reduce((s, o) => s + (o.tokens_used ?? 0), 0),
        totalRuns: orgJobs.length,
        totalDeployments: deployJobs.length,
        totalRepairs: repairJobs.length,
      };
    },
    enabled: !!currentOrg,
  });
}
