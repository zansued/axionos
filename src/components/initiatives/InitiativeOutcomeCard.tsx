import { useState, useEffect, type ElementType } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  CheckCircle2, Globe, GitBranch, ExternalLink, Rocket,
  AlertTriangle, Clock, Loader2, Lightbulb,
} from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";

const STAGE_HINTS: Record<string, { en: string[]; pt: string[] }> = {
  discovery: {
    en: [
      "Understanding your idea and extracting requirements…",
      "Mapping user needs and business rules…",
      "Identifying key features and priorities…",
    ],
    pt: [
      "Entendendo sua ideia e extraindo requisitos…",
      "Mapeando necessidades do usuário e regras de negócio…",
      "Identificando funcionalidades-chave e prioridades…",
    ],
  },
  architecture: {
    en: [
      "Designing the system architecture…",
      "Modeling the data layer and relationships…",
      "Defining API contracts and endpoints…",
      "Mapping dependencies between components…",
      "Synthesizing the final architecture blueprint…",
    ],
    pt: [
      "Projetando a arquitetura do sistema…",
      "Modelando camada de dados e relacionamentos…",
      "Definindo contratos de API e endpoints…",
      "Mapeando dependências entre componentes…",
      "Sintetizando o blueprint final da arquitetura…",
    ],
  },
  stories: {
    en: [
      "Breaking down features into user stories…",
      "Defining acceptance criteria for each story…",
      "Organizing stories by priority and complexity…",
    ],
    pt: [
      "Quebrando funcionalidades em user stories…",
      "Definindo critérios de aceite para cada story…",
      "Organizando stories por prioridade e complexidade…",
    ],
  },
  coding: {
    en: [
      "Generating code for your application…",
      "Building components and business logic…",
      "Writing tests and validations…",
    ],
    pt: [
      "Gerando código da sua aplicação…",
      "Construindo componentes e lógica de negócio…",
      "Escrevendo testes e validações…",
    ],
  },
  validation: {
    en: [
      "Running build checks and static analysis…",
      "Validating code quality and structure…",
      "Checking for errors and inconsistencies…",
    ],
    pt: [
      "Executando verificações de build e análise estática…",
      "Validando qualidade e estrutura do código…",
      "Verificando erros e inconsistências…",
    ],
  },
  deploying: {
    en: [
      "Preparing deployment artifacts…",
      "Publishing to the target environment…",
    ],
    pt: [
      "Preparando artefatos de deploy…",
      "Publicando no ambiente de destino…",
    ],
  },
  _default: {
    en: [
      "Processing your initiative…",
      "Working on the next step…",
      "Almost there, keep watching…",
    ],
    pt: [
      "Processando sua iniciativa…",
      "Trabalhando na próxima etapa…",
      "Quase lá, continue acompanhando…",
    ],
  },
};

// Maps stage_status / runningStage to a user-friendly pipeline step label
const STAGE_LABELS: Record<string, { en: string; pt: string }> = {
  opportunity_discovery: { en: "Opportunity Discovery", pt: "Descoberta de Oportunidade" },
  opportunity_discovering: { en: "Opportunity Discovery", pt: "Descoberta de Oportunidade" },
  opportunity_discovered: { en: "Opportunity Discovered", pt: "Oportunidade Descoberta" },
  analyzing_market_signals: { en: "Market Signals", pt: "Sinais de Mercado" },
  market_signals_analyzed: { en: "Market Signals", pt: "Sinais de Mercado" },
  validating_product: { en: "Product Validation", pt: "Validação de Produto" },
  product_validated: { en: "Product Validated", pt: "Produto Validado" },
  strategizing_revenue: { en: "Revenue Strategy", pt: "Estratégia de Receita" },
  revenue_strategized: { en: "Revenue Strategy", pt: "Estratégia de Receita" },
  comprehension: { en: "Comprehension", pt: "Compreensão" },
  comprehending: { en: "Comprehension", pt: "Compreensão" },
  discovering: { en: "Discovery", pt: "Descoberta" },
  discovered: { en: "Discovery done", pt: "Compreensão concluída" },
  discovery_done: { en: "Discovery done", pt: "Descoberta concluída" },
  architecture_ready: { en: "Architecture ready", pt: "Pronto para Arquitetura" },
  architecture: { en: "Architecture", pt: "Arquitetura" },
  architecting: { en: "Architecture", pt: "Arquitetura" },
  architected: { en: "Architecture done", pt: "Arquitetura concluída" },
  architecture_done: { en: "Architecture done", pt: "Arquitetura concluída" },
  simulating_architecture: { en: "Architecture Simulation", pt: "Simulação de Arquitetura" },
  architecture_simulated: { en: "Architecture Simulated", pt: "Arquitetura Simulada" },
  validating_architecture: { en: "Preventive Validation", pt: "Validação Preventiva" },
  architecture_validated: { en: "Architecture Validated", pt: "Arquitetura Validada" },
  bootstrapping: { en: "Bootstrap", pt: "Bootstrap" },
  bootstrapped: { en: "Bootstrapped", pt: "Bootstrap concluído" },
  scaffolding: { en: "Scaffold", pt: "Scaffold" },
  scaffolded: { en: "Scaffolded", pt: "Scaffold concluído" },
  modules_simulated: { en: "Module Graph", pt: "Grafo de Módulos" },
  dependencies_analyzed: { en: "Dependencies Analyzed", pt: "Dependências Analisadas" },
  squad_ready: { en: "Squad ready", pt: "Pronto para Squad" },
  forming_squad: { en: "Forming Squad", pt: "Formando Squad" },
  squad_formed: { en: "Squad formed", pt: "Squad formado" },
  planning_ready: { en: "Planning ready", pt: "Pronto para Planejamento" },
  scoping: { en: "Planning", pt: "Planejamento" },
  planning: { en: "Planning", pt: "Planejamento" },
  planned: { en: "Planned", pt: "Planejado" },
  execution: { en: "Engineering", pt: "Execução" },
  in_progress: { en: "Engineering", pt: "Engenharia" },
  engineering: { en: "Engineering", pt: "Engenharia" },
  coding: { en: "Coding", pt: "Codificação" },
  validation: { en: "Validation", pt: "Validação" },
  validating: { en: "Validation", pt: "Validação" },
  ready_to_publish: { en: "Ready to Deploy", pt: "Pronto para Deploy" },
  deploy_vercel: { en: "1-Click Deploy", pt: "Deploy 1-Clique" },
  deploying: { en: "Deploy", pt: "Deploy" },
  deployed: { en: "Deployed", pt: "Implantado" },
  runtime_active: { en: "Runtime Active", pt: "Runtime Ativo" },
  observing_product: { en: "Runtime Active", pt: "Runtime Ativo" },
  product_observed: { en: "Runtime Active", pt: "Runtime Ativo" },
  optimizing_growth: { en: "Runtime Active", pt: "Runtime Ativo" },
  growth_optimized: { en: "Runtime Active", pt: "Runtime Ativo" },
};

// Pipeline stage ordering for progress estimation
const STAGE_ORDER = [
  "draft", "discovering", "comprehending", "discovered", "discovery_done",
  "architecture_ready", "architecting", "architected", "architecture_done",
  "simulating_architecture", "architecture_simulated",
  "validating_architecture", "architecture_validated",
  "bootstrapping", "bootstrapped", "scaffolding", "scaffolded",
  "squad_ready", "forming_squad", "squad_formed",
  "planning_ready", "scoping", "planning", "planned",
  "in_progress", "engineering", "coding",
  "validating", "publishing", "deploying",
  "ready_to_publish", "published", "deployed",
  "runtime_active", "completed",
];

const RUNTIME_STATUSES = new Set<string>([
  "runtime_active",
  "observability_ready",
  "analytics_ready",
  "behavior_analyzed",
  "observing_product",
  "product_observed",
  "analyzing_product_metrics",
  "product_metrics_analyzed",
  "analyzing_user_behavior",
  "user_behavior_analyzed",
  "optimizing_growth",
  "growth_optimized",
  "learning_system",
  "system_learned",
  "evolving_product",
  "product_evolved",
  "evolving_architecture",
  "architecture_evolved",
  "managing_portfolio",
  "portfolio_managed",
  "evolving_system",
  "system_evolved",
]);

const HUMAN_GATE_STATUSES = new Set<string>([
  "opportunity_discovered",
  "market_signals_analyzed",
  "product_validated",
  "revenue_strategized",
  "discovery_ready",
  "discovered",
  "discovery_done",
  "architecture_ready",
  "architected",
  "architecture_done",
  "architecture_simulated",
  "architecture_validated",
  "preventive_validated",
  "bootstrap_planned",
  "bootstrapped",
  "foundation_scaffolded",
  "scaffolded",
  "modules_simulated",
  "module_graph_simulated",
  "dependencies_analyzed",
  "schema_bootstrapped",
  "db_provisioned",
  "domain_analyzed",
  "data_model_generated",
  "logic_synthesized",
  "api_generated",
  "ui_generated",
  "squad_ready",
  "squad_formed",
  "planning_ready",
  "planned",
  "build_repaired",
]);

const ACTIVELY_EXECUTING_STATUSES = new Set<string>([
  "opportunity_discovering",
  "analyzing_market_signals",
  "market_signals_analyzing",
  "validating_product",
  "product_validating",
  "strategizing_revenue",
  "revenue_strategizing",
  "discovering",
  "comprehending",
  "architecting",
  "simulating_architecture",
  "validating_architecture",
  "validating_preventive",
  "bootstrapping",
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
  "scoping",
  "planning",
  "in_progress",
  "executing",
  "coding",
  "engineering",
  "validating",
  "repairing_build",
  "publishing",
  "deploying",
  "running",
]);

function resolveHintStage(runningStage: string | null | undefined, stageKey: string): string {
  const key = runningStage || stageKey;
  if (["comprehension", "comprehending", "discovering", "discovery", "opportunity_discovery", "opportunity_discovering"].includes(key)) {
    return "discovery";
  }
  if (["architecture", "architecting", "simulating_architecture", "validating_architecture"].includes(key)) {
    return "architecture";
  }
  if (["planning", "scoping", "squad_formation", "forming_squad"].includes(key)) {
    return "stories";
  }
  if (["execution", "in_progress", "executing", "coding", "engineering"].includes(key)) {
    return "coding";
  }
  if (["validation", "validating", "deep_validation", "drift_detection", "runtime_validation", "repairing_build"].includes(key)) {
    return "validation";
  }
  if (["deploy_vercel", "deploying", "publish", "publishing"].includes(key)) {
    return "deploying";
  }
  return "_default";
}

function useRotatingHint(stage: string, isActive: boolean, lang: "en" | "pt") {
  const [index, setIndex] = useState(0);

  const hints = STAGE_HINTS[stage]?.[lang] || STAGE_HINTS._default[lang];

  useEffect(() => {
    if (!isActive) return;
    setIndex(0);
    const interval = setInterval(() => {
      setIndex((prev) => (prev + 1) % hints.length);
    }, 4000);
    return () => clearInterval(interval);
  }, [stage, isActive, hints.length]);

  return isActive ? hints[index] : null;
}

function useElapsed(startTime: string | null | undefined, active: boolean) {
  const [elapsed, setElapsed] = useState("");

  useEffect(() => {
    if (!active || !startTime) { setElapsed(""); return; }
    const update = () => {
      const diff = Math.max(0, Math.floor((Date.now() - new Date(startTime).getTime()) / 1000));
      if (diff < 60) setElapsed(`${diff}s`);
      else if (diff < 3600) setElapsed(`${Math.floor(diff / 60)}m ${diff % 60}s`);
      else setElapsed(`${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m`);
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [startTime, active]);

  return elapsed;
}

export interface InitiativeOutcomeJob {
  stage: string;
  status: string;
  error?: string | null;
  created_at?: string;
}

export interface InitiativeOutcomeInput {
  stage_status?: string | null;
  status?: string | null;
  deploy_url?: string | null;
  repo_url?: string | null;
  updated_at?: string | null;
  execution_progress?: unknown;
}

interface InitiativeOutcomeCardProps {
  initiative: InitiativeOutcomeInput;
  jobs?: InitiativeOutcomeJob[];
  runningStage?: string | null;
}

type OutcomeInfo = {
  status:
    | "completed"
    | "runtime"
    | "deployed"
    | "deploy_failed"
    | "ready_to_deploy"
    | "repository_ready"
    | "needs_attention"
    | "not_started"
    | "awaiting_action"
    | "in_progress";
  icon: ElementType;
  color: string;
  bgColor: string;
  borderColor: string;
};

function getOutcome(
  init: InitiativeOutcomeInput,
  jobs?: InitiativeOutcomeJob[],
  runningStage?: string | null
): OutcomeInfo {
  const stage = init.stage_status || init.status || "draft";
  const latestJob = jobs?.[0];

  if (["completed", "system_evolved", "portfolio_managed"].includes(stage)) {
    return { status: "completed", icon: CheckCircle2, color: "text-success", bgColor: "bg-success/5", borderColor: "border-success/30" };
  }
  if (RUNTIME_STATUSES.has(stage)) {
    return { status: "runtime", icon: Globe, color: "text-success", bgColor: "bg-success/5", borderColor: "border-success/30" };
  }
  if (stage === "deployed" && init.deploy_url) {
    return { status: "deployed", icon: Globe, color: "text-success", bgColor: "bg-success/5", borderColor: "border-success/30" };
  }
  if (stage === "deploy_failed") {
    return { status: "deploy_failed", icon: AlertTriangle, color: "text-destructive", bgColor: "bg-destructive/5", borderColor: "border-destructive/30" };
  }

  // Latest job failed while no stage is actively running → static Needs Attention (no spinner)
  if (!runningStage && latestJob?.status === "failed" && stage !== "deployed") {
    return { status: "needs_attention", icon: AlertTriangle, color: "text-warning", bgColor: "bg-warning/5", borderColor: "border-warning/30" };
  }
  if (!runningStage && stage === "repair_failed") {
    return { status: "needs_attention", icon: AlertTriangle, color: "text-warning", bgColor: "bg-warning/5", borderColor: "border-warning/30" };
  }

  if (!runningStage && (stage === "published" || stage === "ready_to_publish")) {
    if (init.repo_url) {
      return { status: "repository_ready", icon: GitBranch, color: "text-primary", bgColor: "bg-primary/5", borderColor: "border-primary/30" };
    }
    return { status: "ready_to_deploy", icon: Rocket, color: "text-primary", bgColor: "bg-primary/5", borderColor: "border-primary/30" };
  }

  if (!runningStage && (stage === "draft" || stage === "idea")) {
    return { status: "not_started", icon: Lightbulb, color: "text-muted-foreground", bgColor: "", borderColor: "border-border/50" };
  }

  if (!runningStage && HUMAN_GATE_STATUSES.has(stage)) {
    return { status: "awaiting_action", icon: Clock, color: "text-primary", bgColor: "bg-primary/5", borderColor: "border-primary/20" };
  }

  if (Boolean(runningStage) || (ACTIVELY_EXECUTING_STATUSES.has(stage) && latestJob?.status !== "failed")) {
    return { status: "in_progress", icon: Loader2, color: "text-primary", bgColor: "bg-primary/5", borderColor: "border-primary/20" };
  }

  return { status: "awaiting_action", icon: Clock, color: "text-muted-foreground", bgColor: "bg-muted/20", borderColor: "border-border/50" };
}

function summarizeError(rawError: string | null | undefined): string | null {
  if (!rawError) return null;
  const cleaned = rawError.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

export function InitiativeOutcomeCard({
  initiative,
  jobs,
  runningStage,
}: InitiativeOutcomeCardProps) {
  const { locale } = useI18n();
  const en = locale === "en-US";
  const outcome = getOutcome(initiative, jobs, runningStage);
  const Icon = outcome.icon;

  const stageKey = (initiative.stage_status || initiative.status || "").replace(/^(pipeline_|stage_)/, "");
  const isInProgress = outcome.status === "in_progress";
  const hintStage = resolveHintStage(runningStage, stageKey);
  const hint = useRotatingHint(hintStage, isInProgress, en ? "en" : "pt");

  // Compute estimated progress from stage position
  const stageIdx = STAGE_ORDER.indexOf(stageKey);
  const progressPct = isInProgress && stageIdx > 0
    ? Math.min(95, Math.round((stageIdx / (STAGE_ORDER.length - 1)) * 100))
    : 0;

  // Get a user-friendly label for the current stage
  const activeLabelKey = (isInProgress && runningStage) ? runningStage : stageKey;
  const stageLabel = STAGE_LABELS[activeLabelKey] || STAGE_LABELS[stageKey];
  const stageLabelStr = stageLabel ? (en ? stageLabel.en : stageLabel.pt) : null;

  // Elapsed time ONLY ticks when actively in_progress
  const elapsed = useElapsed(initiative.updated_at, isInProgress);

  // Latest execution progress (strictly typed, no any)
  const rawExec = initiative.execution_progress;
  const execProgress =
    rawExec && typeof rawExec === "object" && !Array.isArray(rawExec)
      ? (rawExec as { current?: unknown; total?: unknown })
      : null;
  const execTotal = typeof execProgress?.total === "number" ? execProgress.total : 0;
  const execCurrent = typeof execProgress?.current === "number" ? execProgress.current : 0;
  const hasExecDetail = execTotal > 0;

  // Concise error summary from the latest failed job
  const latestFailedJob = !runningStage && jobs?.[0]?.status === "failed" ? jobs[0] : null;
  const latestErrorSummary = summarizeError(latestFailedJob?.error);

  const content: Record<
    OutcomeInfo["status"],
    { title: string; description: string; actions?: { label: string; href?: string; variant?: "default" | "outline" }[] }
  > = {
    deployed: {
      title: en ? "Product deployed successfully" : "Produto deployado com sucesso",
      description: en
        ? "Your initiative is live. The code is validated, published, and deployed."
        : "Sua iniciativa está no ar. O código foi validado, publicado e deployado.",
      actions: [
        ...(initiative.deploy_url ? [{ label: en ? "Open Deployment" : "Abrir Deploy", href: initiative.deploy_url }] : []),
        ...(initiative.repo_url ? [{ label: en ? "View Repository" : "Ver Repositório", href: initiative.repo_url, variant: "outline" as const }] : []),
      ],
    },
    deploy_failed: {
      title: en ? "Deployment failed" : "Deploy falhou",
      description: en
        ? "The deploy did not succeed. Check the error details below and retry."
        : "O deploy não foi concluído. Verifique os detalhes do erro abaixo e tente novamente.",
    },
    ready_to_deploy: {
      title: en ? "Ready for 1-Click Deploy" : "Pronto para Deploy 1-Clique",
      description: en
        ? "Your code has been validated and is ready to publish with 1 click on Vercel — GitHub is optional."
        : "Seu código foi validado e está pronto para publicar com 1 clique na Vercel — GitHub é opcional.",
    },
    repository_ready: {
      title: en ? "Repository ready" : "Repositório pronto",
      description: en
        ? "Your code has been validated and published to GitHub. You can now deploy it."
        : "Seu código foi validado e publicado no GitHub. Agora você pode fazer o deploy.",
      actions: initiative.repo_url ? [{ label: en ? "View Repository" : "Ver Repositório", href: initiative.repo_url }] : [],
    },
    needs_attention: {
      title: en ? "Needs attention" : "Precisa de atenção",
      description: latestFailedJob
        ? (en
            ? `The latest stage (${latestFailedJob.stage}) failed and paused execution. Review the error below and retry.`
            : `A última etapa (${latestFailedJob.stage}) falhou e pausou a execução. Revise o erro abaixo e tente novamente.`)
        : (en
            ? "The build encountered issues that require review. Check the details below."
            : "O build encontrou problemas que precisam de revisão. Veja os detalhes abaixo."),
    },
    not_started: {
      title: en ? "Ready to start" : "Pronto para começar",
      description: en
        ? "Run the pipeline to start building your product automatically."
        : "Execute o pipeline para começar a construir seu produto automaticamente.",
    },
    awaiting_action: {
      title: en ? "Awaiting next action" : "Aguardando próxima etapa",
      description: en
        ? "The previous step is complete. Use the action buttons above to review or continue."
        : "A etapa anterior foi concluída. Use os botões acima para revisar ou continuar o pipeline.",
    },
    in_progress: {
      title: en ? "Building your product" : "Construindo seu produto",
      description: en
        ? "The pipeline is processing your initiative. Each step is tracked and traceable."
        : "O pipeline está processando sua iniciativa. Cada etapa é rastreada e rastreável.",
    },
    completed: {
      title: en ? "Initiative completed" : "Iniciativa concluída",
      description: en
        ? "This initiative has been fully processed and completed successfully."
        : "Esta iniciativa foi totalmente processada e concluída com sucesso.",
    },
    runtime: {
      title: en ? "Runtime Active — Software Running" : "Runtime Ativo — Software Rodando",
      description: en
        ? "Your software is deployed and running. System intelligence continues improving it in the background."
        : "Seu software está implantado e rodando. A inteligência do sistema continua melhorando em background.",
      actions: [
        ...(initiative.deploy_url ? [{ label: en ? "Open App" : "Abrir App", href: initiative.deploy_url }] : []),
        ...(initiative.repo_url ? [{ label: en ? "View Repository" : "Ver Repositório", href: initiative.repo_url, variant: "outline" as const }] : []),
      ],
    },
  };

  const info = content[outcome.status];

  return (
    <Card className={`${outcome.borderColor} ${outcome.bgColor}`}>
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <div className={`p-2 rounded-lg bg-muted/50 shrink-0 ${outcome.color}`}>
            <Icon className={`h-5 w-5 ${isInProgress ? "animate-spin" : ""}`} />
          </div>
          <div className="flex-1 min-w-0 space-y-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm font-medium">{info.title}</p>
                {(isInProgress || outcome.status === "awaiting_action") && stageLabelStr && (
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 bg-primary/10 text-primary border-primary/20">
                    {en ? "Stage" : "Etapa"}: {stageLabelStr}
                  </Badge>
                )}
                {isInProgress && elapsed && (
                  <span className="text-[10px] text-muted-foreground flex items-center gap-0.5">
                    <Clock className="h-2.5 w-2.5" />{elapsed}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">{info.description}</p>

              {/* Concise error summary for failed latest job */}
              {outcome.status === "needs_attention" && latestErrorSummary && (
                <div
                  className="mt-2 rounded-md border border-destructive/25 bg-destructive/5 px-2.5 py-1.5 text-[11px] font-mono text-destructive break-words"
                  title={latestFailedJob?.error ?? undefined}
                >
                  {latestErrorSummary}
                </div>
              )}

              {/* Progress bar for active in-progress state */}
              {isInProgress && progressPct > 0 && (
                <div className="mt-2 space-y-1">
                  <Progress value={progressPct} className="h-1.5" />
                  <div className="flex justify-between text-[10px] text-muted-foreground">
                    <span>~{progressPct}% {en ? "estimated" : "estimado"}</span>
                    {hasExecDetail && (
                      <span>{execCurrent}/{execTotal} {en ? "tasks" : "tarefas"}</span>
                    )}
                  </div>
                </div>
              )}

              {hint && (
                <p className="text-xs text-primary/80 mt-1.5 animate-pulse transition-all duration-500" key={hint}>
                  💡 {hint}
                </p>
              )}
            </div>
            {info.actions && info.actions.length > 0 && (
              <div className="flex gap-2 flex-wrap">
                {info.actions.map((action, i) => (
                  <a key={i} href={action.href} target="_blank" rel="noopener noreferrer">
                    <Button size="sm" variant={action.variant || "default"} className="gap-1.5 text-xs">
                      {action.label}
                      <ExternalLink className="h-3 w-3" />
                    </Button>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
