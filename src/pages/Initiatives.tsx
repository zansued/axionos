import { useState, useEffect, useCallback } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { AppLayout } from "@/components/AppLayout";
import { ArrowLeft } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrg } from "@/contexts/OrgContext";
import { usePipeline } from "@/contexts/PipelineContext";
import { supabase } from "@/integrations/supabase/client";
import type { Json, TablesInsert } from "@/integrations/supabase/types";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { getUserFriendlyError } from "@/lib/error-utils";
import { InitiativeList } from "@/components/initiatives/InitiativeList";
import { InitiativeDetail } from "@/components/initiatives/InitiativeDetail";
import { InitiativeWizard } from "@/components/initiatives/wizard/InitiativeWizard";
import type { InitiativeBrief } from "@/components/initiatives/wizard/types";
import { SLABreachAlerts } from "@/components/governance/SLABreachAlerts";
import { useSLABreaches } from "@/hooks/useStageSLA";
import { useI18n } from "@/contexts/I18nContext";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";

import { exportToCSV } from "@/lib/export-utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { exportToPDF } from "@/lib/export-utils";

const ACTIVE_PROCESSING_STATUSES = new Set<string>([
  "in_progress",
  "running",
  "discovering",
  "comprehending",
  "architecting",
  "simulating_architecture",
  "validating_preventive",
  "planning_bootstrap",
  "scaffolding",
  "simulating_modules",
  "analyzing_dependencies",
  "bootstrapping_schema",
  "provisioning_db",
  "analyzing_domain",
  "generating_data_model",
  "synthesizing_logic",
  "generating_api",
  "generating_ui",
  "forming_squad",
  "planning",
  "validating",
  "repairing_build",
  "publishing",
  "deploying",
  "learning_system",
  "opportunity_discovering",
  "analyzing_market_signals",
  "validating_product",
  "strategizing_revenue",
  "observing_product",
  "analyzing_product_metrics",
  "analyzing_user_behavior",
  "optimizing_growth",
  "evolving_product",
  "evolving_architecture",
  "managing_portfolio",
  "evolving_system",
]);

interface SimulationRange {
  min_usd?: number | null;
  max_usd?: number | null;
  min?: number | null;
  max?: number | null;
}

interface SimulationReportPayload {
  pipeline_recommendation?: string;
  risk_flags?: Json;
  estimated_cost_range?: SimulationRange;
  estimated_time_minutes?: SimulationRange;
  recommended_generation_depth?: string;
}

interface GitConnectionSafeRow {
  id: string;
  repo_owner: string;
  repo_name: string;
  default_branch: string;
  has_token: boolean;
  status: string;
  provider: string;
  workspace_id: string;
  created_at: string;
}

interface GitConnectionsSafeClient {
  from(table: "git_connections_safe"): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(column: string, value: string): {
          order(
            column: string,
            options: { ascending: boolean }
          ): Promise<{
            data: GitConnectionSafeRow[] | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
}

function isStageActivelyProcessing(stageStatus: string | null | undefined): boolean {
  return Boolean(stageStatus && ACTIVE_PROCESSING_STATUSES.has(stageStatus));
}

export default function Initiatives() {
  const { user } = useAuth();
  const { currentOrg } = useOrg();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { id: routeId } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [selectedId, setSelectedIdState] = useState<string | null>(routeId ?? null);
  const [initialIdea, setInitialIdea] = useState<string | undefined>(undefined);
  const [openWizardOnSeed, setOpenWizardOnSeed] = useState(false);
  const { runStage, rollbackToStage, getRunningStage, isRunning } = usePipeline();
  const { t, locale } = useI18n();

  // Keep selectedId in sync with `/builder/projects/:id`
  useEffect(() => {
    setSelectedIdState(routeId ?? null);
  }, [routeId]);

  const setSelectedId = useCallback(
    (nextId: string | null) => {
      setSelectedIdState(nextId);
      if (nextId) {
        navigate(`/builder/projects/${nextId}`);
      } else {
        navigate("/builder/projects");
      }
    },
    [navigate]
  );

  // Consume idea seeded from LandingPage (`sessionStorage`) or Onboarding (`location.state`)
  useEffect(() => {
    const navState = location.state as
      | { ideaText?: string; template?: string; vertical?: string }
      | null;
    if (navState?.ideaText && navState.ideaText.trim()) {
      const parts = [navState.ideaText.trim()];
      if (navState.vertical) parts.push(`Vertical: ${navState.vertical}`);
      if (navState.template) parts.push(`Template: ${navState.template}`);
      setInitialIdea(parts.join("\n"));
      setOpenWizardOnSeed(true);
      navigate(location.pathname, { replace: true, state: null });
      return;
    }

    const storedIdea = sessionStorage.getItem("axion_initial_idea");
    if (storedIdea && storedIdea.trim()) {
      setInitialIdea(storedIdea.trim());
      setOpenWizardOnSeed(true);
      sessionStorage.removeItem("axion_initial_idea");
    }
  }, [location.state, location.pathname, navigate]);

  const handleInitialConsumed = useCallback(() => {
    setOpenWizardOnSeed(false);
  }, []);

  const { data: initiatives = [], isLoading } = useQuery({
    queryKey: ["initiatives", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) return [];
      const { data, error } = await supabase
        .from("initiatives")
        .select("*, squads(id, name, squad_members(id, role_in_squad, agents(name, role)))")
        .eq("organization_id", currentOrg.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!currentOrg,
    refetchInterval: (query) => {
      // Poll every 5s ONLY when an initiative is actively executing (not idle at human gates)
      const inits = query.state.data;
      if (!inits) return false;
      const hasProcessing = inits.some(
        (i) => isRunning(i.id) || isStageActivelyProcessing(i.stage_status)
      );
      return hasProcessing ? 5000 : false;
    },
  });

  const selected = initiatives.find((i) => i.id === selectedId);
  const selectedIsProcessing = Boolean(
    selected && (isRunning(selected.id) || isStageActivelyProcessing(selected.stage_status))
  );

  const { data: jobs = [] } = useQuery({
    queryKey: ["initiative-jobs", selectedId],
    queryFn: async () => {
      if (!selectedId) return [];
      const { data, error } = await supabase
        .from("initiative_jobs")
        .select("*")
        .eq("initiative_id", selectedId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!selectedId,
    refetchInterval: selectedIsProcessing ? 5000 : false,
  });

  const { data: initiativeStories = [], isLoading: isLoadingStories } = useQuery({
    queryKey: ["initiative-stories", selectedId],
    queryFn: async () => {
      if (!selectedId) return [];
      const { data, error } = await supabase
        .from("stories")
        .select("*, story_phases(*, story_subtasks(*))")
        .eq("initiative_id", selectedId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
    enabled: !!selectedId,
    refetchInterval: selectedIsProcessing ? 5000 : false,
    staleTime: 10000,
  });

  const createMutation = useMutation({
    mutationFn: async (brief: InitiativeBrief) => {
      if (!currentOrg || !user) throw new Error("Sem organização");
      const enrichedDesc = [
        brief.description,
        brief.problem_statement && `Problem: ${brief.problem_statement}`,
        brief.target_audience && `Audience: ${brief.target_audience}`,
        brief.core_features.length > 0 && `Features: ${brief.core_features.join(", ")}`,
        brief.integrations.length > 0 && `Integrations: ${brief.integrations.join(", ")}`,
      ].filter(Boolean).join("\n");

      const simReport =
        brief._simulation_report && typeof brief._simulation_report === "object"
          ? (brief._simulation_report as SimulationReportPayload)
          : undefined;
      const insertData: TablesInsert<"initiatives"> = {
        title: brief.name,
        description: enrichedDesc,
        idea_raw: brief.description,
        organization_id: currentOrg.id,
        user_id: user.id,
        stage_status: "draft",
        status: "idea",
        complexity: brief.core_features.length + brief.integrations.length <= 3 ? "low" : brief.core_features.length + brief.integrations.length <= 6 ? "medium" : "high",
        target_user: brief.target_audience || null,
        initiative_brief: (brief._initiative_brief as unknown as Json) ?? null,
        blueprint: (brief._blueprint as Json) ?? null,
        generation_depth: brief._initiative_brief?.generation_depth || null,
        simulation_report: (simReport as unknown as Json) ?? null,
        pipeline_recommendation: simReport?.pipeline_recommendation || null,
        risk_flags: simReport?.risk_flags ?? null,
        estimated_cost_min: simReport?.estimated_cost_range?.min_usd || null,
        estimated_cost_max: simReport?.estimated_cost_range?.max_usd || null,
        estimated_time_min: simReport?.estimated_time_minutes?.min || null,
        estimated_time_max: simReport?.estimated_time_minutes?.max || null,
        recommended_generation_depth: simReport?.recommended_generation_depth || null,
        discovery_payload: {
          product_type: brief.product_type,
          core_features: brief.core_features,
          integrations: brief.integrations,
          generation_depth: brief.generation_depth,
          technical_preferences: brief.technical_preferences,
          deployment_target: brief.deployment_target,
        } as unknown as Json,
      };
      const { data, error } = await supabase
        .from("initiatives")
        .insert(insertData)
        .select().single();
      if (error) throw error;
      return data;
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["initiatives"] });
      setSelectedId(data.id);
      if (variables.auto_start !== false) {
        const initialStage =
          variables.start_mode === "venture_discovery"
            ? "opportunity_discovery"
            : "comprehension";
        toast({
          title:
            locale === "en-US"
              ? "Initiative created — starting automatic build..."
              : "Iniciativa criada — iniciando construção automática...",
        });
        runStage(data.id, initialStage);
      } else {
        toast({ title: t("initiatives.created") });
      }
    },
    onError: (e: unknown) => toast({ variant: "destructive", title: t("common.error"), description: getUserFriendlyError(e) }),
  });

  const { data: gitConnections = [] } = useQuery<GitConnectionSafeRow[]>({
    queryKey: ["git-connections", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) return [];
      const safeClient = supabase as unknown as GitConnectionsSafeClient;
      const { data, error } = await safeClient
        .from("git_connections_safe")
        .select("id, repo_owner, repo_name, default_branch, has_token, status, provider, workspace_id, created_at")
        .eq("organization_id", currentOrg.id)
        .eq("status", "active")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!currentOrg,
  });

  const runningStage = selectedId ? getRunningStage(selectedId) : null;
  const { breaches } = useSLABreaches(initiatives);

  const handleDeleteInitiative = async (id: string) => {
    try {
      const { error } = await supabase.rpc("delete_initiative_cascade", { p_initiative_id: id });
      if (error) throw error;
      toast({ title: t("initiatives.deleted"), description: t("initiatives.deletedDesc") });
      setSelectedId(null);
      queryClient.invalidateQueries({ queryKey: ["initiatives"] });
    } catch (e: unknown) {
      toast({ variant: "destructive", title: t("initiatives.deleteError"), description: getUserFriendlyError(e) });
    }
  };

  const handleExportCSV = () => {
    const rows = initiatives.map((i) => ({
      title: i.title,
      status: i.status,
      stage: i.stage_status,
      complexity: i.complexity || "",
      risk: i.risk_level || "",
      created: i.created_at,
    }));
    exportToCSV(rows, "initiatives");
  };

  const handleExportPDF = () => {
    const rows = initiatives.map((i) => ({
      title: i.title,
      status: i.status,
      stage: i.stage_status,
      complexity: i.complexity || "",
      risk: i.risk_level || "",
      created: new Date(i.created_at).toLocaleDateString(),
    }));
    exportToPDF(t("initiatives.title"), rows, "initiatives");
  };

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">{t("initiatives.title")}</h1>
            <p className="text-muted-foreground mt-1">{t("initiatives.subtitle")}</p>
          </div>
          <div className="flex items-center gap-2">
            {initiatives.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <Download className="h-3.5 w-3.5" />
                    {t("common.export")}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onClick={handleExportCSV}>{t("common.exportCSV")}</DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportPDF}>{t("common.exportPDF")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <InitiativeWizard
              onSubmit={(brief) => createMutation.mutateAsync(brief)}
              isPending={createMutation.isPending}
              initialIdea={initialIdea}
              initialOpen={openWizardOnSeed}
              onInitialConsumed={handleInitialConsumed}
            />
          </div>
        </div>

        {breaches.length > 0 && (
          <SLABreachAlerts breaches={breaches} onNavigate={(id) => setSelectedId(id)} />
        )}

        {selected ? (
          <div className="space-y-3">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-muted-foreground hover:text-foreground -ml-2"
              onClick={() => setSelectedId(null)}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {locale === "en-US" ? "All initiatives" : "Todas iniciativas"}
            </Button>
            <InitiativeDetail
              initiative={selected}
              jobs={jobs}
              stories={initiativeStories}
              isLoadingStories={isLoadingStories}
              runningStage={runningStage}
              gitConnections={gitConnections}
              onRunStage={(stage, comment, publishParams) => runStage(selected.id, stage, comment, publishParams)}
              onApprove={() => runStage(selected.id, "approve")}
              onRollbackToStage={(macroKey) => rollbackToStage(selected.id, macroKey)}
              onDelete={() => handleDeleteInitiative(selected.id)}
            />
          </div>
        ) : (
          <InitiativeList
            initiatives={initiatives}
            isLoading={isLoading}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        )}
      </div>
    </AppLayout>
  );
}
