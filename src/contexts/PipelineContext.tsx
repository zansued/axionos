import { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Enums } from "@/integrations/supabase/types";
import { useAuth } from "@/contexts/AuthContext";
import { useOrg } from "@/contexts/OrgContext";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";

interface PipelineState {
  /** initiative_id → stage currently running */
  running: Record<string, string>;
}

/** Completed pipeline events for badge notifications */
export interface PipelineEvent {
  id: string;
  initiativeId: string;
  stage: string;
  label: string;
  timestamp: number;
  read: boolean;
}

interface PipelineContextValue {
  running: Record<string, string>;
  events: PipelineEvent[];
  unreadCount: number;
  isRunning: (initiativeId: string) => boolean;
  getRunningStage: (initiativeId: string) => string | null;
  runStage: (
    initiativeId: string,
    stage: string,
    comment?: string,
    publishParams?: { github_token?: string; connection_id?: string; owner: string; repo: string; base_branch: string }
  ) => void;
  rollbackToStage: (initiativeId: string, macroKey: string) => Promise<void>;
  markAllRead: () => void;
}

interface InitiativeExecutionProgress {
  ci_status?: string;
  ci_passed?: boolean;
  ci_run_id?: string | number;
  last_ci_at?: string;
  repo_alert?: string;
  repo_status?: string;
  deploy_status?: string;
  deploy_url?: string;
}

interface RealtimeInitiativeRow {
  id?: string;
  stage_status?: string;
  updated_at?: string;
  execution_progress?: InitiativeExecutionProgress | null;
}

interface PipelineStageResult {
  status?: string;
  job_id?: string;
  success?: boolean;
  background_pending?: boolean;
  orchestration?: string;
  opportunities_found?: number;
  viability_score?: number;
  demand_level?: string;
  competition_level?: string;
  viability_index?: number;
  validation_score?: number;
  estimated_adoption?: string;
  risk_level?: string;
  pricing_model?: string;
  tiers_count?: number;
  score?: number;
  repairs?: unknown[];
  passed?: boolean;
  issues?: unknown[];
  fixes_applied?: number;
  prevention_rules_active?: number;
  stack?: string;
  files_injected?: number;
  build_confidence?: number;
  build_prediction?: boolean;
  files_generated?: number;
  validation_passed?: boolean;
  total_files?: number;
  total_imports?: number;
  broken_imports?: number;
  graph_health_score?: number;
  total_dependencies?: number;
  missing_dependencies?: number;
  deprecated_libraries?: number;
  dependency_health_score?: number;
  packages_checked?: number;
  drift_events?: number;
  ecosystem_health_score?: number;
  skipped?: boolean | number;
  schema_name?: string;
  creation_method?: string;
  schema_validated?: boolean;
  tables_created?: unknown[];
  rls_enabled?: boolean;
  bucket_created?: boolean;
  entities_detected?: number;
  relationships_detected?: number;
  attributes_detected?: number;
  services_generated?: number;
  total_actions?: number;
  validation_rules?: number;
  workflows_count?: number;
  tables_generated?: number;
  total_columns?: number;
  rls_policies?: number;
  indexes_created?: number;
  entities_exposed?: number;
  endpoints_created?: number;
  rpc_functions?: number;
  webhooks_created?: number;
  pages_generated?: number;
  components_generated?: number;
  hooks_generated?: number;
  errors_analyzed?: number;
  rules_created?: number;
  rules_updated?: number;
  architectural_patterns?: number;
  agents?: unknown[];
  stories?: unknown[];
  stories_created?: number;
  total_subtasks?: number;
  new_status?: string;
  previous_status?: string;
  code_files?: number;
  batch_incomplete?: boolean;
  processed_in_batch?: number;
  fixed?: number;
  remaining_to_validate?: number;
  overall_pass?: boolean;
  artifacts_validated?: number;
  failed?: number;
  pending_review?: number;
  warnings_count?: number;
  errors_count?: number;
  files_analyzed?: number;
  drift_score?: number;
  files_pushed?: number;
  files_committed?: number;
  version?: string;
  attempt?: number;
  patches_applied?: number;
  commit_sha?: string;
  message?: string;
  deploy_status?: string;
  error_message?: string;
  deploy_url?: string;
  metrics_collected?: number;
  users_tracked?: number;
  events_analyzed?: number;
  patterns_detected?: number;
  optimizations_suggested?: number;
  features_added?: number;
  modules_removed?: number;
  patterns_learned?: number;
  products_managed?: number;
  improvements_applied?: number;
  executed?: number;
  remaining_to_execute?: number;
  total?: number;
  [key: string]: unknown;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string") return msg;
  }
  return String(error ?? "");
}

const PipelineContext = createContext<PipelineContextValue | null>(null);

export function PipelineProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { currentOrg } = useOrg();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [running, setRunning] = useState<Record<string, string>>({});
  const runningRef = useRef<Record<string, string>>({});
  const [events, setEvents] = useState<PipelineEvent[]>([]);
  const mountedRef = useRef(true);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const seenRepoAlertsRef = useRef<Map<string, string>>(new Map());
  const seenDeploySuccessRef = useRef<Set<string>>(new Set());
  const seenStageStatusRef = useRef<Map<string, string>>(new Map());

  const updateRunning = useCallback(
    (updater: (prev: Record<string, string>) => Record<string, string>) => {
      setRunning((prev) => {
        const next = updater(prev);
        runningRef.current = next;
        return next;
      });
    },
    []
  );

  const clearScheduledTimer = useCallback((initiativeId: string) => {
    const existing = timersRef.current.get(initiativeId);
    if (existing !== undefined) {
      clearTimeout(existing);
      timersRef.current.delete(initiativeId);
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current.clear();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAllTimers();
    };
  }, [clearAllTimers]);

  // Reset runtime state and cancel pending timers on logout
  useEffect(() => {
    if (!user) {
      clearAllTimers();
      runningRef.current = {};
      setRunning({});
      setEvents([]);
      handledCIRef.current.clear();
      retryCountRef.current = {};
      seenRepoAlertsRef.current.clear();
      seenDeploySuccessRef.current.clear();
      seenStageStatusRef.current.clear();
    }
  }, [user, clearAllTimers]);

  const addEvent = useCallback((initiativeId: string, stage: string, label: string) => {
    setEvents((prev) => [
      { id: crypto.randomUUID(), initiativeId, stage, label, timestamp: Date.now(), read: false },
      ...prev.slice(0, 49), // keep last 50
    ]);
  }, []);

  const markAllRead = useCallback(() => {
    setEvents((prev) => prev.map((e) => ({ ...e, read: true })));
  }, []);

  const unreadCount = events.filter((e) => !e.read).length;

  // Track handled CI completions keyed by `${initiativeId}:${runKey}`
  const handledCIRef = useRef<Set<string>>(new Set());
  const retryCountRef = useRef<Record<string, number>>({});

  // ── Realtime: subscribe ONLY when authenticated, scoped strictly to currentOrg ──
  useEffect(() => {
    if (!user || !currentOrg?.id) return;

    const orgId = currentOrg.id;
    const channel = supabase
      .channel(`pipeline-initiative-updates-${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "initiatives",
          filter: `organization_id=eq.${orgId}`,
        },
        (payload) => {
          const newRow = (payload.new ?? {}) as RealtimeInitiativeRow;
          const oldRow = (payload.old ?? {}) as RealtimeInitiativeRow;
          const initiativeId = typeof newRow.id === "string" ? newRow.id : "";
          if (!initiativeId) return;
          const progress =
            newRow.execution_progress && typeof newRow.execution_progress === "object"
              ? newRow.execution_progress
              : undefined;
          const oldProgress =
            oldRow.execution_progress && typeof oldRow.execution_progress === "object"
              ? oldRow.execution_progress
              : undefined;

          // Keep UI live as server-side pipeline-chain-worker advances stage_status
          if (typeof newRow.stage_status === "string") {
            const prevStageStatus = seenStageStatusRef.current.get(initiativeId);
            if (prevStageStatus !== newRow.stage_status) {
              seenStageStatusRef.current.set(initiativeId, newRow.stage_status);
              queryClient.invalidateQueries({ queryKey: ["initiatives"] });
              queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
              queryClient.invalidateQueries({ queryKey: ["squads"] });
            }
          }

          // Clear previous CI handled keys when initiative re-enters active execution/validation
          if (
            typeof newRow.stage_status === "string" &&
            ["in_progress", "validating", "repairing_build"].includes(newRow.stage_status)
          ) {
            for (const key of Array.from(handledCIRef.current)) {
              if (key.startsWith(`${initiativeId}:`)) {
                handledCIRef.current.delete(key);
              }
            }
          }

          // CI webhook confirmed real runtime validation success
          const isRealCIPass =
            progress?.ci_status === "passed" ||
            progress?.ci_status === "success" ||
            progress?.ci_passed === true;
          const ciRunKey = `${initiativeId}:${progress?.ci_run_id || progress?.last_ci_at || newRow.updated_at || "pass"}`;

          if (
            newRow.stage_status === "ready_to_publish" &&
            isRealCIPass &&
            !handledCIRef.current.has(ciRunKey)
          ) {
            handledCIRef.current.add(ciRunKey);
            const label = "✅ CI passou! Runtime Validation concluída — pronto para publicar";
            toast({ title: label });
            addEvent(initiativeId, "runtime_validation", label);

            updateRunning((prev) => {
              if (prev[initiativeId] !== "runtime_validation") return prev;
              const next = { ...prev };
              delete next[initiativeId];
              return next;
            });

            queryClient.invalidateQueries({ queryKey: ["initiatives"] });
            queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
          }

          // CI webhook reported failure — trigger fix swarm notification
          if (
            newRow.stage_status === "validating" &&
            progress?.ci_status === "failed" &&
            oldProgress?.ci_status !== "failed"
          ) {
            const failKey = `${initiativeId}:fail:${progress?.ci_run_id || newRow.updated_at || "1"}`;
            if (!handledCIRef.current.has(failKey)) {
              handledCIRef.current.add(failKey);
              const label = `❌ CI falhou — Fix Swarm acionado automaticamente`;
              toast({ variant: "destructive", title: label });
              addEvent(initiativeId, "runtime_validation", label);

              updateRunning((prev) => {
                if (prev[initiativeId] !== "runtime_validation") return prev;
                const next = { ...prev };
                delete next[initiativeId];
                return next;
              });

              queryClient.invalidateQueries({ queryKey: ["initiatives"] });
            }
          }

          // ── Repo lifecycle alerts (deduped in memory since Realtime oldRow omits columns without REPLICA IDENTITY FULL) ──
          if (progress?.repo_alert) {
            const lastSeenAlert = seenRepoAlertsRef.current.get(initiativeId);
            if (progress.repo_alert !== lastSeenAlert && progress.repo_alert !== oldProgress?.repo_alert) {
              seenRepoAlertsRef.current.set(initiativeId, progress.repo_alert);
              const repoStatus = progress.repo_status ?? "";
              const isDestructive = ["deleted", "branch_deleted", "failed"].includes(repoStatus);
              const icon = repoStatus === "deleted" ? "🗑️" :
                repoStatus === "branch_deleted" ? "⚠️" :
                repoStatus === "archived" ? "📦" :
                repoStatus === "privatized" ? "🔒" :
                progress.deploy_status === "failed" ? "❌" :
                progress.deploy_status === "success" ? "✅" : "ℹ️";

              const label = `${icon} ${progress.repo_alert}`;
              toast({ variant: isDestructive ? "destructive" : "default", title: label });
              addEvent(initiativeId, "repo_lifecycle", label);
              queryClient.invalidateQueries({ queryKey: ["initiatives"] });
            }
          }

          // Deploy success notification (deduped in memory)
          if (progress?.deploy_status === "success") {
            const deployKey = `${initiativeId}:${progress.deploy_url || newRow.updated_at || "ok"}`;
            if (!seenDeploySuccessRef.current.has(deployKey) && oldProgress?.deploy_status !== "success") {
              seenDeploySuccessRef.current.add(deployKey);
              const url = progress.deploy_url || "";
              const label = `✅ Deploy concluído${url ? `: ${url}` : ""}`;
              toast({ title: label });
              addEvent(initiativeId, "deploy", label);
              queryClient.invalidateQueries({ queryKey: ["initiatives"] });
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, currentOrg?.id, toast, addEvent, queryClient, updateRunning]);

  // Map stage names to dedicated edge function names
  const getStageFunctionName = (stage: string): string => {
    const functionMap: Record<string, string> = {
      // v3 Venture Intelligence Layer
      opportunity_discovery: "opportunity-discovery-engine",
      market_signal_analysis: "market-signal-analyzer",
      product_validation: "product-validation-engine",
      revenue_strategy: "revenue-strategy-engine",
      // v2 Core Pipeline
      comprehension: "pipeline-comprehension",
      architecture: "pipeline-architecture",
      discovery: "pipeline-discovery",
      squad_formation: "pipeline-squad",
      planning: "pipeline-planning",
      approve: "pipeline-approve",
      reject: "pipeline-reject",
      execution: "pipeline-execution-orchestrator",
      validation: "pipeline-validation",
      deep_validation: "pipeline-deep-validation",
      publish: "pipeline-publish",
      fast_modify: "pipeline-fast-modify",
      full_review: "pipeline-full-review",
      brain_sync: "brain-sync",
      drift_detection: "pipeline-drift-detection",
      runtime_validation: "pipeline-runtime-validation",
      preventive_validation: "pipeline-preventive-validation",
      architecture_simulation: "pipeline-architecture-simulation",
      bootstrap_intelligence: "project-bootstrap-intelligence",
      foundation_scaffold: "pipeline-foundation-scaffold",
      module_graph_simulation: "pipeline-module-graph-simulation",
      dependency_intelligence: "pipeline-dependency-intelligence",
      ecosystem_drift: "ecosystem-drift-intelligence",
      supabase_schema_bootstrap: "supabase-schema-bootstrap",
      supabase_provisioning: "supabase-provisioning-engine",
      domain_model_analysis: "ai-domain-model-analyzer",
      data_model_generation: "supabase-data-model-generator",
      business_logic_synthesis: "ai-business-logic-synthesizer",
      api_generation: "autonomous-api-generator",
      ui_generation: "autonomous-ui-generator",
      adaptive_learning: "adaptive-learning-engine",
      error_intelligence: "error-intelligence",
      build_repair: "autonomous-build-repair",
      deploy_vercel: "initiative-deploy-engine",
      // Background Intelligence (runs autonomously after Runtime)
      observability: "observability-engine",
      product_analytics: "product-analytics-engine",
      user_behavior_analysis: "user-behavior-analyzer",
      growth_optimization: "growth-optimization-engine",
      product_evolution: "product-evolution-engine",
      architecture_evolution: "architecture-evolution-engine",
      portfolio_management: "startup-portfolio-manager",
      system_evolution: "system-evolution-engine",
    };
    return functionMap[stage] || "run-initiative-pipeline";
  };

  const runStageInternal = useCallback(
    async (
      initiativeId: string,
      stage: string,
      comment?: string,
      publishParams?: { github_token?: string; connection_id?: string; owner: string; repo: string; base_branch: string },
      isAutoChain = false
    ) => {
      if (!mountedRef.current) return;

      // Guard using ref (prevents stale closure AND blocks manual double-click of same stage)
      const currentlyRunning = runningRef.current[initiativeId];
      if (currentlyRunning && (!isAutoChain || currentlyRunning !== stage)) {
        if (!isAutoChain) {
          console.warn(
            `[PipelineContext] Blocked duplicate stage "${stage}" — "${currentlyRunning}" already running for ${initiativeId}`
          );
          toast({
            title: `⚠️ Estágio "${currentlyRunning}" ainda em execução. Aguarde antes de iniciar "${stage}".`,
          });
          return;
        }
      }
      // Pre-flight: check stories exist before execution
      if (stage === "execution") {
        const { count } = await supabase
          .from("stories")
          .select("id", { count: "exact", head: true })
          .eq("initiative_id", initiativeId);
        if (!count || count === 0) {
          toast({
            variant: "destructive",
            title: "⚠️ Nenhuma story encontrada",
            description: "Execute o Planning primeiro para gerar as stories antes da execução.",
          });
          updateRunning((prev) => {
            if (prev[initiativeId] !== stage) return prev;
            const next = { ...prev };
            delete next[initiativeId];
            return next;
          });
          return;
        }
      }

      clearScheduledTimer(initiativeId);
      updateRunning((prev) => ({ ...prev, [initiativeId]: stage }));
      let willChain = false;

      const scheduleNextStage = (nextStage: string, delayMs: number) => {
        willChain = true;
        updateRunning((prev) => ({ ...prev, [initiativeId]: nextStage }));
        clearScheduledTimer(initiativeId);
        const timer = setTimeout(() => {
          timersRef.current.delete(initiativeId);
          if (!mountedRef.current) return;
          void runStageInternal(initiativeId, nextStage, undefined, undefined, true);
        }, delayMs);
        timersRef.current.set(initiativeId, timer);
      };

      const enqueueOrScheduleNextStage = async (
        nextStage: string,
        delayMs: number
      ): Promise<void> => {
        try {
          const { data, error } = await supabase.functions.invoke<{ queued?: boolean }>(
            "pipeline-chain-worker",
            {
              body: {
                action: "enqueue",
                initiative_id: initiativeId,
                next_stage: nextStage,
              },
            }
          );
          if (!error && data?.queued) {
            queryClient.invalidateQueries({ queryKey: ["initiatives"] });
            queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
            return;
          }
          console.warn(
            `[PipelineContext] pipeline-chain-worker enqueue failed for "${nextStage}", falling back to client timer:`,
            error?.message ?? "missing queued confirmation"
          );
        } catch (enqueueErr: unknown) {
          const msg = enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
          console.warn(
            `[PipelineContext] pipeline-chain-worker unavailable for "${nextStage}", falling back to client timer:`,
            msg
          );
        }

        if (!mountedRef.current) return;
        scheduleNextStage(nextStage, delayMs);
      };

      try {
        const session = (await supabase.auth.getSession()).data.session;
        if (!session) throw new Error("Não autenticado");

        // Auto-cleanup stale running jobs (>10min) SCOPED STRICTLY to this initiative
        const staleThreshold = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        await supabase
          .from("initiative_jobs")
          .update({
            status: "failed",
            error: "Auto-cleanup: exceeded max runtime (10min)",
            completed_at: new Date().toISOString(),
          })
          .eq("initiative_id", initiativeId)
          .eq("status", "running")
          .lt("created_at", staleThreshold);

        const payload: Record<string, unknown> = {
          initiativeId,
          stage,
          ...(stage === "deploy_vercel"
            ? {
                ...(currentOrg?.id ? { organizationId: currentOrg.id } : {}),
                deploy_mode: "direct",
                deploy_target: "vercel",
                auto_repair: true,
              }
            : {}),
          ...(comment ? { comment } : {}),
          ...(publishParams || {}),
        };

        const functionName = getStageFunctionName(stage);

        // Auto-retry with exponential backoff for timeout/network errors
        const MAX_RETRIES = 2;
        let rawResult: PipelineStageResult | null = null;
        let lastError: unknown = null;

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
          if (attempt > 0) {
            const delay = Math.min(3000 * attempt, 8000);
            toast({ title: `🔄 Tentativa ${attempt + 1}/${MAX_RETRIES + 1} — reconectando em ${delay / 1000}s...` });
            await new Promise((r) => setTimeout(r, delay));
          }

          const { data, error } = await supabase.functions.invoke<PipelineStageResult>(functionName, {
            body: { ...payload, ...(attempt > 0 ? { retry_attempt: attempt } : {}) },
          });

          if (!error) {
            rawResult = data && typeof data === "object" ? data : {};
            lastError = null;
            break;
          }

          const msg = error.message || "";
          const isTimeout = msg.includes("Failed to send a request") ||
            msg.includes("FunctionsFetchError") ||
            msg.includes("AbortError") ||
            msg.includes("network") ||
            msg.includes("timeout");

          if (isTimeout && attempt < MAX_RETRIES) {
            lastError = error;
            continue; // retry
          }

          // Non-retryable or last attempt
          let message = msg || "Erro ao executar pipeline";
          const context = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
          if (context && typeof context.json === "function") {
            const errJson = await context.json().catch(() => null);
            if (errJson?.error) message = errJson.error;
          }
          throw new Error(message);
        }

        if (lastError && !rawResult) {
          throw new Error("Conexão falhou após múltiplas tentativas. Verifique sua rede e tente novamente.");
        }

        // Handle background-processed stages: poll job until completion
        let result: PipelineStageResult = rawResult ?? {};
        if (result.status === "processing" && result.job_id) {
          toast({ title: `⏳ ${stage} em processamento em background...` });
          const jobId = result.job_id;
          const maxPolls = 120; // up to ~4 minutes
          for (let i = 0; i < maxPolls; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            if (!mountedRef.current) return;
            const { data: job, error: pollError } = await supabase
              .from("initiative_jobs")
              .select("status, outputs, error")
              .eq("id", jobId)
              .maybeSingle();
            if (pollError) {
              console.warn("[PipelineContext] Job poll transient error:", pollError.message);
              continue;
            }
            if (!job) continue;
            if (job.status === "success") {
              result = {
                success: true,
                ...(typeof job.outputs === "object" && job.outputs && !Array.isArray(job.outputs)
                  ? (job.outputs as PipelineStageResult)
                  : {}),
              };
              break;
            }
            if (job.status === "failed") {
              throw new Error(typeof job.error === "string" ? job.error : "Background job failed");
            }
            // Still running, continue polling
          }
          // If still processing after max polls, treat as timeout
          if (result.status === "processing") {
            throw new Error("Background job timed out. Check pipeline status.");
          }
        }
        const stageLabels: Record<string, string> = {
          // v3 Venture Intelligence Layer
          opportunity_discovery: `Opportunity Discovery: ${result.opportunities_found || 0} oportunidades, viability score ${result.viability_score || 0}/100 ✅`,
          market_signal_analysis: `Market Signals: demand ${result.demand_level || "?"}, competition ${result.competition_level || "?"}, viability ${result.viability_index || 0}/100 ✅`,
          product_validation: `Product Validation: score ${result.validation_score || 0}/100, adoption ${result.estimated_adoption || "?"}, risk ${result.risk_level || "?"} ✅`,
          revenue_strategy: `Revenue Strategy: ${result.pricing_model || "SaaS"}, ${result.tiers_count || 0} tiers definidos ✅`,
          // v2 Core Pipeline
          comprehension: `Compreensão concluída: 4 agentes (Vision, Market, Requirements, Product Architect) ✅`,
          architecture: `Arquitetura técnica concluída: 4 agentes (System, Data, API Architect, Dependency Planner) ✅`,
          architecture_simulation: `Simulação de arquitetura concluída: score ${result.score || 0}/100, ${result.repairs?.length || 0} reparos ${result.passed ? "✅" : "⚠️"}`,
          preventive_validation: `Validação Preventiva: ${result.issues?.length || 0} issues, ${result.fixes_applied || 0} corrigidos, ${result.prevention_rules_active || 0} regras ativas ✅`,
          bootstrap_intelligence: `Bootstrap Intelligence: ${result.stack || "react-vite"} stack, ${result.files_injected || 0} arquivos injetados, build confidence ${((result.build_confidence || 0) * 100).toFixed(0)}% ${result.build_prediction ? "✅" : "⚠️"}`,
          foundation_scaffold: `Foundation Scaffold: ${result.files_generated || 0} arquivos (${result.stack || "react-vite"}). Build confidence: ${((result.build_confidence || 0) * 100).toFixed(0)}% ${result.validation_passed ? "✅" : "⚠️"}`,
          module_graph_simulation: `Module Graph: ${result.total_files || 0} arquivos, ${result.total_imports || 0} imports, ${result.broken_imports || 0} broken, score ${result.graph_health_score || 0} ${result.passed ? "✅" : "⚠️"}`,
          dependency_intelligence: `Dep Intelligence: ${result.total_dependencies || 0} deps, ${result.missing_dependencies || 0} missing, ${result.deprecated_libraries || 0} deprecated, score ${result.dependency_health_score || 0} ${result.passed ? "✅" : "⚠️"}`,
          ecosystem_drift: `Ecosystem Drift: ${result.packages_checked || 0} deps, ${result.drift_events || 0} events, score ${result.ecosystem_health_score || 0} ${(result.ecosystem_health_score ?? 0) >= 0.75 ? "✅" : "⚠️"}`,
          supabase_schema_bootstrap: result.skipped
            ? `Schema Bootstrap: pulado (sem conexão Supabase)`
            : `Schema Bootstrap: ${result.schema_name || "?"} criado (${result.creation_method || "?"}) ${result.schema_validated ? "✅" : "⚠️"}`,
          supabase_provisioning: result.skipped
            ? `DB Provisioning: pulado (sem schema)`
            : `DB Provisioning: ${result.tables_created?.length || 0} tabelas, RLS ${result.rls_enabled ? "✅" : "⚠️"}, bucket ${result.bucket_created ? "✅" : "⚠️"}`,
          domain_model_analysis: `Domain Analysis: ${result.entities_detected || 0} entidades, ${result.relationships_detected || 0} relacionamentos, ${result.attributes_detected || 0} atributos ✅`,
          business_logic_synthesis: `Business Logic: ${result.services_generated || 0} serviços, ${result.total_actions || 0} ações, ${result.validation_rules || 0} validações, ${result.workflows_count || 0} workflows ✅`,
          data_model_generation: `Data Model: ${result.tables_generated || 0} tabelas, ${result.total_columns || 0} colunas, ${result.rls_policies || 0} RLS policies, ${result.indexes_created || 0} indexes ✅`,
          api_generation: `API Generator: ${result.entities_exposed || 0} entidades, ${result.endpoints_created || 0} endpoints, ${result.rpc_functions || 0} RPCs, ${result.webhooks_created || 0} webhooks ✅`,
          ui_generation: `UI Generator: ${result.pages_generated || 0} páginas, ${result.components_generated || 0} componentes, ${result.hooks_generated || 0} hooks ✅`,
          adaptive_learning: `Learning Engine: ${result.errors_analyzed || 0} erros analisados, ${result.rules_created || 0} regras criadas, ${result.rules_updated || 0} atualizadas, ${result.architectural_patterns || 0} padrões ✅`,
          discovery: "Descoberta inteligente concluída ✅",
          squad_formation: `Squad formado com ${result.agents?.length || 0} agentes ✅`,
          planning: `Planejamento concluído: 3 agentes, ${result.stories?.length || result.stories_created || 0} stories, ${result.total_subtasks || 0} subtasks ✅`,
          approve: result.new_status === "completed"
            ? "🏁 Iniciativa concluída com sucesso!"
            : result.new_status
              ? `Stage avançou: ${result.previous_status || "?"} → ${result.new_status} ✅`
              : "Stage aprovado ✅",
          reject: "Ajustes solicitados — pipeline retornou ao estágio anterior ⟲",
          execution: `Implementação concluída: ${result.code_files || 0} arquivos (Code Architect → Developer → Integration) ✅`,
          validation: result.batch_incomplete
            ? `Fix Loop: ${result.processed_in_batch || 0} processados, ${result.fixed || 0} corrigidos, ${result.remaining_to_validate || 0} restantes ⏳`
            : result.overall_pass
              ? `Verificação aprovada: ${result.passed || 0}/${result.artifacts_validated || 0} artefatos${result.fixed ? `, ${result.fixed} corrigidos pelo Fix Agent (max 3x)` : ""} ✅`
              : `Fix Loop: ${result.failed || 0} falhas, ${result.fixed || 0} corrigidos, ${result.pending_review || 0} escalados para humano de ${result.artifacts_validated || 0} artefatos ⚠️`,
          deep_validation: result.passed
            ? `Deep Static Analysis: ${result.total_files || 0} arquivos verificados, ${result.warnings_count || 0} warnings ✅`
            : `Deep Static Analysis: ${result.errors_count || 0} erros, ${result.warnings_count || 0} warnings em ${result.total_files || 0} arquivos ❌`,
          drift_detection: result.passed
            ? `Drift Detection: ${result.files_analyzed || 0} arquivos, drift score ${result.drift_score || 0}% ✅`
            : `Drift Detection: ${result.errors_count || 0} violações, drift score ${result.drift_score || 0}% ⚠️`,
          runtime_validation: `Runtime Validation: ${result.files_pushed || 0} arquivos enviados para CI (tsc + vite build). Resultados via webhook ⏳`,
          publish: `Release Agent: ${result.files_committed || 0} arquivos publicados v${result.version || "1.0.0"} (Pre-flight → Changelog → Push → Verificação) ✅`,
          build_repair: result.success
            ? `Build Repair: attempt ${result.attempt || 1}, ${result.patches_applied || 0} patches, commit ${(result.commit_sha || "").slice(0, 7)} ✅`
            : `Build Repair: attempt ${result.attempt || 1} falhou — ${result.message || "erro"} ❌`,
          deploy_vercel:
            result?.deploy_status === "deploying"
              ? "🚀 Build iniciado na nuvem! Acompanhe os logs ao vivo abaixo."
              : result?.deploy_status === "deploy_failed"
                ? `❌ Deploy falhou${result?.error_message ? `: ${String(result.error_message).slice(0, 120)}` : " — verifique os logs abaixo."}`
                : result?.deploy_status === "deployed"
                  ? `🚀 App publicado online${result?.deploy_url ? `: ${result.deploy_url}` : "!"} ✅`
                  : "🚀 Build iniciado na nuvem! Acompanhe os logs ao vivo abaixo.",
          // Background Intelligence (autonomous)
          observability: `System Intelligence: ${result.metrics_collected || 0} métricas coletadas ✅`,
          product_analytics: `System Intelligence: ${result.users_tracked || 0} usuários, ${result.events_analyzed || 0} eventos ✅`,
          user_behavior_analysis: `System Intelligence: ${result.patterns_detected || 0} padrões detectados ✅`,
          growth_optimization: `System Intelligence: ${result.optimizations_suggested || 0} otimizações sugeridas ✅`,
          product_evolution: `Product Evolution: ${result.features_added || 0} features, ${result.modules_removed || 0} removidos ✅`,
          architecture_evolution: `Architecture Evolution: ${result.patterns_learned || 0} padrões aprendidos ✅`,
          portfolio_management: `Portfolio: ${result.products_managed || 0} produtos gerenciados ✅`,
          system_evolution: `System Evolution: ${result.improvements_applied || 0} melhorias aplicadas ✅`,
        };
        const isBackgroundPending =
          result.background_pending === true || result.orchestration === "subjob_v1_bg";
        const label = stageLabels[stage] || "Concluído!";
        const isDestructiveToast =
          stage === "deploy_vercel" && result?.deploy_status === "deploy_failed";
        if (!isBackgroundPending) {
          toast({
            variant: isDestructiveToast ? "destructive" : "default",
            title: label,
          });
        }

        // Add event for completed stages (not intermediate batch steps or background-pending launches)
        const isFinalStep = !isBackgroundPending && (stage !== "validation" || !result.batch_incomplete);
        if (isFinalStep && !["approve", "reject"].includes(stage)) {
          addEvent(initiativeId, stage, label);
        }

        queryClient.invalidateQueries({ queryKey: ["initiatives"] });
        queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
        queryClient.invalidateQueries({ queryKey: ["squads"] });

        // Auto-continue execution when batch is incomplete (time budget pause)
        if (stage === "execution" && result.success && result.batch_incomplete) {
          toast({ title: `⏳ Execução em lotes: ${result.executed || 0} prontos, ${result.remaining_to_execute || 0} restantes. Continuando automaticamente...` });
          scheduleNextStage("execution", 2000);
          return;
        }

        // Auto-trigger validation after execution completes fully
        if (stage === "execution" && result.success && !result.batch_incomplete) {
          const skippedCount = typeof result.skipped === "number" ? result.skipped : 0;
          const producedOrReused = (result.code_files || 0) + skippedCount;
          if (producedOrReused <= 0) {
            toast({
              variant: "destructive",
              title: "⚠️ Execução concluída sem arquivos pendentes para processar. Rode Planning/Execution novamente para gerar artefatos.",
            });
            addEvent(initiativeId, stage, "Execução sem artefatos processáveis — validação automática não iniciada");
          } else {
            retryCountRef.current[`${initiativeId}:execution`] = 0;
            toast({ title: "🔍 Iniciando validação automática dos artefatos..." });
            scheduleNextStage("validation", 1500);
            return;
          }
        }

        // Continue validation automatically while there are remaining batched artifacts
        if (stage === "validation" && result.success && result.batch_incomplete) {
          toast({ title: `🔁 Continuando validação automática (${result.remaining_to_validate || 0} restantes)...` });
          scheduleNextStage("validation", 1200);
          return;
        }

        // Auto-trigger deep validation after AI validation completes
        if (stage === "validation" && result.success && !result.batch_incomplete) {
          const validatedCount = result.artifacts_validated ?? result.total ?? 0;
          if (validatedCount <= 0) {
            toast({ variant: "destructive", title: "⚠️ Nenhum artefato encontrado para validar. Execute o pipeline de execução primeiro." });
            addEvent(initiativeId, stage, "Fix Loop: nenhum artefato — execução pode não ter gerado código");
          } else {
            retryCountRef.current[`${initiativeId}:validation`] = 0;
            if (result.overall_pass) {
              toast({ title: "✅ Fix Loop concluído! Iniciando Deep Static Analysis..." });
            } else {
              toast({ title: `⚠️ Fix Loop: ${result.failed || 0} falhas, ${result.fixed || 0} corrigidos. Continuando com Deep Static Analysis...` });
            }
            addEvent(initiativeId, stage, `Fix Loop finalizado: ${result.passed || 0} aprovados, ${result.failed || 0} falhas, ${result.fixed || 0} corrigidos`);
            scheduleNextStage("deep_validation", 1500);
            return;
          }
        }

        // Auto-trigger drift detection after deep validation passes
        if (stage === "deep_validation" && result.success && result.passed) {
          toast({ title: "🏗️ Iniciando Architectural Drift Detection..." });
          scheduleNextStage("drift_detection", 1500);
          return;
        }

        // Auto-trigger runtime validation after drift detection passes
        if (stage === "drift_detection" && result.success && result.passed) {
          toast({ title: "🚀 Iniciando Runtime Validation (tsc + vite build via CI)..." });
          scheduleNextStage("runtime_validation", 1500);
          return;
        }

        // ── Auto-chain: full pipeline stage progression ──
        const AUTO_CHAIN: Record<string, { fn: string; label: string }> = {
          // Discovery & Architecture sub-stages
          comprehension:            { fn: "architecture",              label: "🏗️ Arquitetura" },
          architecture:             { fn: "architecture_simulation",   label: "🔬 Simulação de Arquitetura" },
          architecture_simulation:  { fn: "preventive_validation",     label: "🛡️ Validação Preventiva" },
          preventive_validation:    { fn: "bootstrap_intelligence",    label: "🧠 Bootstrap Intelligence" },
          bootstrap_intelligence:   { fn: "foundation_scaffold",       label: "🏗️ Foundation Scaffold" },
          foundation_scaffold:      { fn: "module_graph_simulation",   label: "🔗 Module Graph Simulation" },
          module_graph_simulation:  { fn: "dependency_intelligence",   label: "📦 Dependency Intelligence" },
          // Infrastructure chain
          dependency_intelligence:  { fn: "supabase_schema_bootstrap", label: "🗄️ Schema Bootstrap" },
          supabase_schema_bootstrap:{ fn: "supabase_provisioning",     label: "🗄️ DB Provisioning" },
          supabase_provisioning:    { fn: "domain_model_analysis",     label: "🧠 Domain Analysis" },
          domain_model_analysis:    { fn: "data_model_generation",     label: "🗄️ Data Model Generation" },
          data_model_generation:    { fn: "business_logic_synthesis",  label: "⚙️ Business Logic Synthesis" },
          business_logic_synthesis: { fn: "api_generation",            label: "🔌 API Generation" },
          api_generation:           { fn: "ui_generation",             label: "🖥️ UI Generation" },
          ui_generation:            { fn: "squad_formation",           label: "👥 Squad Formation" },
          // Squad & Planning chain
          squad_formation:          { fn: "planning",                  label: "📋 Planning" },
          planning:                 { fn: "execution",                 label: "⚡ Execução" },
          // Post-deploy chain
          observability:            { fn: "product_analytics",         label: "📊 Product Analytics" },
          product_analytics:        { fn: "user_behavior_analysis",    label: "🧠 User Behavior Analysis" },
          user_behavior_analysis:   { fn: "growth_optimization",       label: "🚀 Growth Optimization" },
          growth_optimization:      { fn: "product_evolution",         label: "🔄 Product Evolution" },
          product_evolution:        { fn: "architecture_evolution",    label: "🏗️ Architecture Evolution" },
          architecture_evolution:   { fn: "portfolio_management",      label: "📂 Portfolio Management" },
          portfolio_management:     { fn: "system_evolution",          label: "🌐 System Evolution" },
        };

        if (result.background_pending === true || result.orchestration === "subjob_v1_bg") {
          toast({
            title: "🏗️ Arquitetura iniciada em background (5 subjobs) — a próxima etapa rodará automaticamente ao concluir.",
          });
          return;
        }

        const nextChain = AUTO_CHAIN[stage];
        if (nextChain && result.success) {
          // Guard: planning → execution requires stories
          if (stage === "planning") {
            const storiesCount = result.stories?.length || result.stories_created || 0;
            if (storiesCount === 0) {
              toast({ variant: "destructive", title: "⚠️ Planning não gerou stories. Execução não iniciada." });
            } else {
              toast({ title: `✅ Planning concluído com ${storiesCount} stories! ${nextChain.label} — iniciando automaticamente...` });
              await enqueueOrScheduleNextStage(nextChain.fn, 1500);
              return;
            }
          } else {
            const isSkipped = result.skipped === true;
            const icon = isSkipped ? "⏭️" : "✅";
            toast({ title: `${icon} ${isSkipped ? "Pulado" : "Concluído"}! ${nextChain.label} — iniciando automaticamente...` });
            await enqueueOrScheduleNextStage(nextChain.fn, 1500);
            return;
          }
        }

        // Auto-continuation after approve: chain into the next runnable stage
        if (stage === "approve" && result.success && result.new_status) {
          const autoContinueMap: Record<string, { fn: string; label: string }> = {
            bootstrapping_schema: { fn: "supabase_schema_bootstrap", label: "🗄️ Schema Bootstrap" },
            provisioning_db: { fn: "supabase_provisioning", label: "🗄️ DB Provisioning" },
            analyzing_domain: { fn: "domain_model_analysis", label: "🧠 Domain Analysis" },
            generating_data_model: { fn: "data_model_generation", label: "🗄️ Data Model Generation" },
            synthesizing_logic: { fn: "business_logic_synthesis", label: "⚙️ Business Logic Synthesis" },
            generating_api: { fn: "api_generation", label: "🔌 API Generation" },
            generating_ui: { fn: "ui_generation", label: "🖥️ UI Generation" },
            simulating_modules: { fn: "module_graph_simulation", label: "🔗 Module Graph Simulation" },
            analyzing_dependencies: { fn: "dependency_intelligence", label: "📦 Dependency Intelligence" },
            architecture_ready: { fn: "architecture", label: "🏗️ Arquitetura" },
            squad_ready: { fn: "squad_formation", label: "👥 Squad Formation" },
            planning_ready: { fn: "planning", label: "📋 Planning" },
            in_progress: { fn: "execution", label: "⚡ Execução" },
            // Post-deploy / runtime chain
            observability_ready: { fn: "observability", label: "📡 System Observability" },
            analytics_ready: { fn: "product_analytics", label: "📊 Product Analytics" },
            behavior_analyzed: { fn: "user_behavior_analysis", label: "🧠 User Behavior Analysis" },
            user_behavior_analyzed: { fn: "user_behavior_analysis", label: "🧠 User Behavior Analysis" },
            growth_optimized: { fn: "growth_optimization", label: "🚀 Growth Optimization" },
            product_evolved: { fn: "product_evolution", label: "🔄 Product Evolution" },
            architecture_evolved: { fn: "architecture_evolution", label: "🏗️ Architecture Evolution" },
          };
          const next = autoContinueMap[result.new_status];
          if (next) {
            toast({ title: `${next.label} — iniciando automaticamente...` });
            scheduleNextStage(next.fn, 1500);
            return;
          }
        }
      } catch (e: unknown) {
        const errMsg = getErrorMessage(e);
        const isTimeout =
          errMsg.includes("tempo limite") ||
          errMsg.includes("timed out") ||
          errMsg.includes("timeout") ||
          errMsg.includes("Failed to send") ||
          errMsg.includes("FunctionsFetchError") ||
          errMsg.includes("AbortError");

        // Auto-retry execution on timeout (bounded at 5 attempts)
        if (stage === "execution" && isTimeout) {
          const retryKey = `${initiativeId}:execution`;
          const retryCount = (retryCountRef.current[retryKey] || 0) + 1;
          retryCountRef.current[retryKey] = retryCount;
          if (retryCount > 5) {
            retryCountRef.current[retryKey] = 0;
            toast({ variant: "destructive", title: "❌ Limite de retries atingido (5×). Verifique a Edge Function de execução." });
            addEvent(initiativeId, stage, `❌ Auto-retry abortado após 5 tentativas`);
            return;
          }
          toast({ title: `⏳ Timeout (tentativa ${retryCount}/5). Continuando execução automaticamente...` });
          addEvent(initiativeId, stage, `⏳ Timeout — auto-retry ${retryCount}/5`);
          scheduleNextStage("execution", 3000);
          return;
        }

        // Auto-retry validation on timeout (bounded at 3 attempts — fixes infinite loop)
        if (stage === "validation" && isTimeout) {
          const retryKey = `${initiativeId}:validation`;
          const retryCount = (retryCountRef.current[retryKey] || 0) + 1;
          retryCountRef.current[retryKey] = retryCount;
          if (retryCount > 3) {
            retryCountRef.current[retryKey] = 0;
            toast({ variant: "destructive", title: "❌ Validação excedeu limite de retries (3×). Verifique os logs." });
            addEvent(initiativeId, stage, `❌ Auto-retry de validação abortado após 3 tentativas`);
            return;
          }
          toast({ title: `⏳ Validação: timeout (tentativa ${retryCount}/3). Continuando automaticamente...` });
          addEvent(initiativeId, stage, `⏳ Timeout — auto-retry validação ${retryCount}/3`);
          scheduleNextStage("validation", 3000);
          return;
        }

        toast({ variant: "destructive", title: "Erro", description: errMsg });
        addEvent(initiativeId, stage, `❌ Erro em ${stage}: ${errMsg.slice(0, 80)}`);
      } finally {
        // Keep running state intact when an auto-chain/retry timer was scheduled
        if (!willChain) {
          updateRunning((prev) => {
            if (prev[initiativeId] !== stage) return prev;
            const next = { ...prev };
            delete next[initiativeId];
            return next;
          });
        }
      }
    },
    [toast, queryClient, addEvent, updateRunning, clearScheduledTimer, currentOrg?.id]
  );

  const runStage = useCallback(
    (
      initiativeId: string,
      stage: string,
      comment?: string,
      publishParams?: { github_token?: string; connection_id?: string; owner: string; repo: string; base_branch: string }
    ) => {
      void runStageInternal(initiativeId, stage, comment, publishParams, false);
    },
    [runStageInternal]
  );

  const rollbackToStage = useCallback(
    async (initiativeId: string, macroKey: string) => {
    const rollbackMap: Record<string, string> = {
      // v3 Venture Intelligence
      opportunity_discovery: "draft",
      market_signals: "opportunity_discovered",
      product_validation: "market_signals_analyzed",
      revenue_strategy: "product_validated",
      // v2 Core Pipeline
      discovery: "revenue_strategized",
      architecture: "discovered",
      simulation: "architected",
      preventive_validation: "architecture_simulated",
      bootstrap: "preventive_validated",
      scaffold: "bootstrapped",
      module_graph: "scaffolded",
      dependency_intelligence: "modules_simulated",
      schema_bootstrap: "dependencies_analyzed",
      db_provisioning: "schema_bootstrapped",
      domain_analysis: "db_provisioned",
      data_model_generation: "domain_analyzed",
      business_logic: "data_model_generated",
      api_generation: "logic_synthesized",
      ui_generation: "api_generated",
      squad: "ui_generated",
      planning: "planning_ready",
      execution: "planned",
      validation: "in_progress",
      build_repair: "validating",
      publish: "ready_to_publish",
      // Background Intelligence (autonomous — all map to Runtime in visible pipeline)
      observability: "published",
      product_analytics: "product_observed",
      user_behavior: "product_metrics_analyzed",
      growth_optimization: "user_behavior_analyzed",
      adaptive_learning: "growth_optimized",
      product_evolution: "system_learned",
      architecture_evolution: "product_evolved",
      portfolio_management: "architecture_evolved",
      system_evolution: "portfolio_managed",
    };
      const targetStatus = rollbackMap[macroKey];
      if (!targetStatus) return;
      clearScheduledTimer(initiativeId);
      updateRunning((prev) => {
        if (!prev[initiativeId]) return prev;
        const next = { ...prev };
        delete next[initiativeId];
        return next;
      });
      for (const key of Array.from(handledCIRef.current)) {
        if (key.startsWith(`${initiativeId}:`)) {
          handledCIRef.current.delete(key);
        }
      }
      try {
        const { error } = await supabase
          .from("initiatives")
          .update({ stage_status: targetStatus as Enums<"initiative_stage_status"> })
          .eq("id", initiativeId);
        if (error) throw error;
        toast({ title: `Pipeline retornado para refazer "${macroKey}" ⟲` });
        queryClient.invalidateQueries({ queryKey: ["initiatives"] });
      } catch (e: unknown) {
        toast({ variant: "destructive", title: "Erro no rollback", description: getErrorMessage(e) });
      }
    },
    [toast, queryClient, clearScheduledTimer, updateRunning]
  );

  return (
    <PipelineContext.Provider
      value={{
        running,
        events,
        unreadCount,
        isRunning: (id) => !!running[id],
        getRunningStage: (id) => running[id] || null,
        runStage,
        rollbackToStage,
        markAllRead,
      }}
    >
      {children}
    </PipelineContext.Provider>
  );
}

const NOOP_PIPELINE: PipelineContextValue = {
  running: {},
  events: [],
  unreadCount: 0,
  isRunning: () => false,
  getRunningStage: () => null,
  runStage: () => {},
  rollbackToStage: async () => {},
  markAllRead: () => {},
};

export function usePipeline() {
  const ctx = useContext(PipelineContext);
  return ctx || NOOP_PIPELINE;
}
