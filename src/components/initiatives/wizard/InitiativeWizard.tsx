import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { QuickStartView } from "./QuickStartView";
import { BlueprintReview } from "./BlueprintReview";
import { RefinementView } from "./RefinementView";
import { SimulationView, SimulationLoading } from "./SimulationView";
import type { SimulationReport } from "./SimulationView";
import type { InitiativeBrief, AIBlueprint } from "./types";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import { useI18n } from "@/contexts/I18nContext";
import { useToast } from "@/hooks/use-toast";

type WizardPhase = "quick-start" | "analyzing" | "review" | "refine" | "simulating" | "simulation-result";

const VALID_DEPTHS: ReadonlyArray<InitiativeBrief["generation_depth"]> = [
  "discovery",
  "prd_architecture",
  "prd_arch_stories",
  "full_pipeline",
];

function parseGenerationDepth(
  value: string | undefined,
  fallback: InitiativeBrief["generation_depth"] = "full_pipeline"
): InitiativeBrief["generation_depth"] {
  if (value && (VALID_DEPTHS as ReadonlyArray<string>).includes(value)) {
    return value as InitiativeBrief["generation_depth"];
  }
  return fallback;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return fallback;
}

const INITIAL_BRIEF: InitiativeBrief = {
  name: "",
  description: "",
  problem_statement: "",
  target_audience: "",
  product_type: "",
  core_features: [],
  integrations: [],
  generation_depth: "full_pipeline",
  technical_preferences: {},
  deployment_target: "vercel",
  auto_start: true,
  start_mode: "express",
};

interface Props {
  onSubmit: (brief: InitiativeBrief) => Promise<unknown> | void;
  isPending: boolean;
  initialIdea?: string;
  initialOpen?: boolean;
  onInitialConsumed?: () => void;
}

export function InitiativeWizard({
  onSubmit,
  isPending,
  initialIdea,
  initialOpen = false,
  onInitialConsumed,
}: Props) {
  const { currentOrg } = useOrg();
  const { locale, t } = useI18n();
  const en = locale === "en-US";
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<WizardPhase>("quick-start");
  const [brief, setBrief] = useState<InitiativeBrief>({ ...INITIAL_BRIEF });
  const [blueprint, setBlueprint] = useState<AIBlueprint | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisFailed, setAnalysisFailed] = useState(false);
  const [seedIdea, setSeedIdea] = useState("");
  const [simulating, setSimulating] = useState(false);
  const [simulationReport, setSimulationReport] = useState<SimulationReport | null>(null);
  const [analysisMeta, setAnalysisMeta] = useState<{ cost_usd?: number; duration_ms?: number }>({});
  const { toast } = useToast();

  useEffect(() => {
    if (initialOpen && initialIdea?.trim()) {
      setSeedIdea(initialIdea.trim());
      setOpen(true);
      onInitialConsumed?.();
    }
  }, [initialOpen, initialIdea, onInitialConsumed]);

  const reset = () => {
    setBrief({ ...INITIAL_BRIEF });
    setBlueprint(null);
    setSimulationReport(null);
    setPhase("quick-start");
    setAnalyzing(false);
    setAnalysisFailed(false);
    setSeedIdea("");
    setSimulating(false);
  };

  const handleExpressCreate = async (
    ideaText: string,
    depth?: string,
    extra?: { referenceUrl?: string; competitor?: string; additionalContext?: string }
  ) => {
    const clean = ideaText.trim();
    if (!clean) return;
    const firstLine = clean.split(/\r?\n/)[0].trim();
    const suggestedName =
      firstLine.length > 60 ? `${firstLine.slice(0, 60).trim()}…` : firstLine;
    const validDepth = parseGenerationDepth(depth, "full_pipeline");

    const extraContext = [
      extra?.referenceUrl ? `Reference URL: ${extra.referenceUrl}` : "",
      extra?.competitor ? `Competitor: ${extra.competitor}` : "",
      extra?.additionalContext ? `Context: ${extra.additionalContext}` : "",
    ].filter(Boolean);

    const fullDescription =
      extraContext.length > 0 ? `${clean}\n\n${extraContext.join("\n")}` : clean;

    const expressBrief: InitiativeBrief = {
      ...INITIAL_BRIEF,
      name: suggestedName || (en ? "New Initiative" : "Nova Iniciativa"),
      description: fullDescription,
      product_type: "saas",
      generation_depth: validDepth,
      deployment_target: "vercel",
      auto_start: true,
      start_mode: validDepth === "discovery" ? "venture_discovery" : "express",
    };

    const enrichedBrief: InitiativeBrief = {
      ...expressBrief,
      _initiative_brief: buildInitiativeBrief(expressBrief),
    };

    try {
      await onSubmit(enrichedBrief);
      reset();
      setOpen(false);
    } catch {
      // Preserve draft & keep dialog open; parent mutation displays error toast
    }
  };

  const handleManualCreate = (ideaText: string, depth?: string) => {
    const clean = ideaText.trim();
    if (!clean) return;
    const firstLine = clean.split(/\r?\n/)[0].trim();
    const suggestedName =
      firstLine.length > 60 ? `${firstLine.slice(0, 60).trim()}…` : firstLine;
    const validDepth = parseGenerationDepth(depth, "full_pipeline");
    setBlueprint(null);
    setBrief({
      ...INITIAL_BRIEF,
      name: suggestedName || (en ? "New Initiative" : "Nova Iniciativa"),
      description: clean,
      product_type: "saas",
      generation_depth: validDepth,
      auto_start: true,
      start_mode: validDepth === "discovery" ? "venture_discovery" : "express",
    });
    setPhase("refine");
  };

  const handleAnalyze = async (idea: string, referenceUrl?: string, competitor?: string, additionalContext?: string, depth?: string) => {
    setSeedIdea(idea);
    setAnalysisFailed(false);
    setAnalyzing(true);
    setPhase("analyzing");

    try {
      const { data, error } = await supabase.functions.invoke("generate-initiative-blueprint", {
        body: { idea, reference_url: referenceUrl, competitor, additional_context: additionalContext },
      });

      if (error) throw error;
      if (data?.error) throw new Error(String(data.error));

      const bp: AIBlueprint = data.blueprint;
      setBlueprint(bp);
      setAnalysisMeta({ cost_usd: data.meta?.cost_usd, duration_ms: data.meta?.duration_ms });

      const resolvedDepth = parseGenerationDepth(
        depth,
        parseGenerationDepth(bp.recommended_depth, "full_pipeline")
      );

      setBrief({
        name: bp.project_name,
        description: bp.short_description,
        problem_statement: bp.problem_statement,
        target_audience: bp.target_audience,
        product_type: bp.product_type,
        core_features: bp.suggested_features || [],
        integrations: bp.suggested_integrations || [],
        generation_depth: resolvedDepth,
        technical_preferences: {},
        deployment_target: "vercel",
        auto_start: true,
        start_mode: resolvedDepth === "discovery" ? "venture_discovery" : "express",
        market_opportunity: bp.market_opportunity,
        competitor_insights: bp.competitor_insights,
        reasoning: bp.reasoning,
      });

      setPhase("review");
    } catch (e: unknown) {
      console.error("Blueprint generation failed:", e);
      setAnalysisFailed(true);
      const errMsg = getErrorMessage(e, en ? "Please try again." : "Tente novamente.");
      toast({
        variant: "destructive",
        title: en ? "AI analysis unavailable" : "Análise de IA indisponível",
        description: en
          ? `${errMsg} You can still create and build directly.`
          : `${errMsg} Você pode continuar clicando em Criar e Construir Agora.`,
      });
      setPhase("quick-start");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleApproveBlueprint = () => {
    setPhase("refine");
  };

  // After refinement, run simulation before final submit
  const handleRunSimulation = async () => {
    setSimulating(true);
    setPhase("simulating");

    const initiativeBrief = buildInitiativeBrief(brief);

    try {
      const { data, error } = await supabase.functions.invoke("initiative-simulation-engine", {
        body: {
          initiative_id: "preview", // placeholder — not persisted yet
          ...(currentOrg?.id ? { organization_id: currentOrg.id } : {}),
          initiative_brief: initiativeBrief,
        },
      });

      if (error) throw error;
      if (data?.error) throw new Error(String(data.error));

      setSimulationReport(data.simulation_report);
      setPhase("simulation-result");
    } catch (e: unknown) {
      console.error("Simulation failed:", e);
      toast({
        variant: "destructive",
        title: en ? "Simulation failed" : "Simulação falhou",
        description: getErrorMessage(e, en ? "Please try again." : "Tente novamente."),
      });
      // Fall back to refine phase — user can still proceed without simulation
      setPhase("refine");
    } finally {
      setSimulating(false);
    }
  };

  const handleSubmit = async () => {
    const startMode =
      brief.start_mode ?? (brief.generation_depth === "discovery" ? "venture_discovery" : "express");
    const enrichedBrief: InitiativeBrief = {
      ...brief,
      auto_start: true,
      start_mode: startMode,
      _initiative_brief: buildInitiativeBrief(brief),
      _blueprint: blueprint,
      _simulation_report: simulationReport || undefined,
    };
    try {
      await onSubmit(enrichedBrief);
      // Only clear draft and close modal after creation succeeds
      reset();
      setOpen(false);
    } catch {
      // Preserve draft & keep dialog open; parent mutation displays error toast
    }
  };

  const handleOpenChange = (v: boolean) => {
    setOpen(v);
    if (!v) reset();
  };

  const phaseTitle: Record<WizardPhase, string> = en
    ? {
        "quick-start": "What do you want to build?",
        analyzing: "What do you want to build?",
        review: "AI Initiative Blueprint",
        refine: "Refine & Launch",
        simulating: "Pre-Execution Simulation",
        "simulation-result": "Simulation Report",
      }
    : {
        "quick-start": "O que você quer construir?",
        analyzing: "O que você quer construir?",
        review: "Blueprint da Iniciativa (IA)",
        refine: "Refinar e Iniciar",
        simulating: "Simulação Pré-Execução",
        "simulation-result": "Relatório da Simulação",
      };

  const phaseSubtitle: Record<WizardPhase, string> = en
    ? {
        "quick-start": "Describe your idea and launch the autonomous build pipeline in 1 click.",
        analyzing: "Describe your idea and let AxionOS analyze the opportunity.",
        review: "Review and edit the AI-generated blueprint.",
        refine: "Optional refinements before running the simulation.",
        simulating: "AxionOS is simulating your initiative before pipeline execution.",
        "simulation-result": "Review the simulation results and start the pipeline.",
      }
    : {
        "quick-start": "Descreva sua ideia e inicie a construção autônoma em 1 clique.",
        analyzing: "O AxionOS está analisando sua ideia e preparando o blueprint.",
        review: "Revise e ajuste o blueprint gerado pela IA.",
        refine: "Refinamentos opcionais antes da simulação e execução.",
        simulating: "O AxionOS está simulando sua iniciativa antes da execução do pipeline.",
        "simulation-result": "Revise o resultado da simulação e inicie o pipeline.",
      };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <Plus className="h-4 w-4" /> {t("initiatives.new")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-6 pt-5 pb-0">
          <DialogTitle className="font-display text-base">
            {phaseTitle[phase]}
          </DialogTitle>
          <p className="text-xs text-muted-foreground mt-0.5">
            {phaseSubtitle[phase]}
          </p>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 min-h-0">
          {(phase === "quick-start" || phase === "analyzing") && (
            <QuickStartView
              onAnalyze={handleAnalyze}
              onExpressCreate={handleExpressCreate}
              onManualCreate={handleManualCreate}
              initialIdea={seedIdea}
              analysisFailed={analysisFailed}
              isAnalyzing={analyzing}
              isSubmitting={isPending}
            />
          )}
          {phase === "review" && blueprint && (
            <BlueprintReview
              brief={brief}
              blueprint={blueprint}
              meta={analysisMeta}
              onChange={(updates) => setBrief((prev) => ({ ...prev, ...updates }))}
              onApprove={handleApproveBlueprint}
              onRegenerate={() => setPhase("quick-start")}
            />
          )}
          {phase === "refine" && (
            <RefinementView
              brief={brief}
              onChange={(updates) => setBrief((prev) => ({ ...prev, ...updates }))}
              onSubmit={handleRunSimulation}
              onSkipSimulation={handleSubmit}
              onBack={() => setPhase(blueprint ? "review" : "quick-start")}
              isPending={simulating}
              isSubmitting={isPending}
            />
          )}
          {phase === "simulating" && (
            <SimulationLoading />
          )}
          {phase === "simulation-result" && simulationReport && (
            <SimulationView
              report={simulationReport}
              isSimulating={false}
              onProceed={handleSubmit}
              onRefine={() => setPhase("refine")}
              onBack={() => setPhase("refine")}
              isPending={isPending}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Helpers ───

function buildInitiativeBrief(brief: InitiativeBrief) {
  return {
    name: brief.name,
    description: brief.description,
    problem: brief.problem_statement || "To be defined",
    target_users: brief.target_audience ? [brief.target_audience] : ["General users"],
    product_type: mapProductType(brief.product_type),
    core_features: brief.core_features,
    integrations: brief.integrations,
    tech_preferences: brief.technical_preferences,
    deployment_target: brief.deployment_target || "vercel",
    complexity_estimate: mapComplexity(brief.core_features.length + brief.integrations.length),
    generation_depth: mapDepth(brief.generation_depth),
    expected_outputs: ["repository", "prd"],
  };
}

function mapProductType(type: string): string {
  const map: Record<string, string> = {
    saas: "saas", mvp: "saas", dashboard: "internal_tool", crud: "internal_tool",
    landing: "saas", custom: "saas", marketplace: "marketplace",
    mobile_app: "mobile_app", ai_product: "ai_product", api_product: "api_product",
  };
  return map[type] || "saas";
}

function mapComplexity(featureCount: number): string {
  if (featureCount <= 3) return "simple";
  if (featureCount <= 6) return "moderate";
  return "complex";
}

function mapDepth(depth: string): string {
  const map: Record<string, string> = {
    discovery: "mvp", prd_architecture: "mvp",
    prd_arch_stories: "production", full_pipeline: "production",
  };
  return map[depth] || "mvp";
}
