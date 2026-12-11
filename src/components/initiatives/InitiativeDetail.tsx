import { useState, useEffect, useCallback, useRef, type ComponentType, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatedTooltip, type TooltipItem } from "@/components/ui/animated-tooltip";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Brain, Users, FileText, Cpu, Loader2, Target, TrendingUp, Shield,
  Layers, AlertTriangle, ArrowRight, Sparkles, Rocket, BookOpen,
  CheckCircle2, Clock, DollarSign, Zap, RotateCcw, GitBranch, ExternalLink,
  Download, Globe, Trash2, ChevronDown, ChevronRight, Wrench
} from "lucide-react";
import { InitiativeCodePreview } from "./InitiativeCodePreview";
import { AgentMessagesTimeline } from "./AgentMessagesTimeline";
import { ExecutionProgress } from "./ExecutionProgress";
import { BuildHealthReport } from "./BuildHealthReport";
import { CIFixSwarmStatus } from "./CIFixSwarmStatus";
import { ArchitecturalDriftStatus } from "./ArchitecturalDriftStatus";
import { RuntimeValidationStatus } from "./RuntimeValidationStatus";
import { ProjectBrainPanel } from "@/components/brain/ProjectBrainPanel";
import { DeployLiveCard } from "./DeployLiveCard";
import { InitiativeObservabilityCard } from "./InitiativeObservabilityCard";
import { InitiativeOutcomeCard } from "./InitiativeOutcomeCard";
import { RepairEvidenceCard } from "./RepairEvidenceCard";
import { RepairRoutingCard } from "./RepairRoutingCard";
import { ArchitectureSubjobsPanel } from "./ArchitectureSubjobsPanel";
import { getMacroStageIndex, getAvailableActions, RISK_COLORS } from "./pipeline-config";
import PipelineGraphView from "./PipelineGraphView";
import { ReadinessPanel } from "./ReadinessPanel";
import { ArtifactReviewPanel } from "./ArtifactReviewPanel";

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

interface GitConnection {
  id: string;
  repo_owner: string;
  repo_name: string;
  default_branch: string;
  has_token?: boolean;
  workspace_id?: string;
}

interface DiscoveryEstimate {
  effort_weeks?: string | number | null;
  estimated_stories?: string | number | null;
}

interface DiscoveryPayload {
  refined_idea?: string | null;
  business_model?: string | null;
  mvp_scope?: string | null;
  market_analysis?: string | null;
  suggested_stack?: string | null;
  strategic_vision?: string | null;
  feasibility_analysis?: string | null;
  initial_estimate?: DiscoveryEstimate | null;
}

interface ExecutionProgressValidation {
  current_artifact_summary?: string | null;
  last_issue_summary?: string | null;
}

interface ExecutionProgressData {
  current_subtask_description?: string | null;
  current_file?: string | null;
  validation?: ExecutionProgressValidation | null;
  [key: string]: unknown;
}

interface BuildHealthCheck {
  id: string;
  category: string;
  label: string;
  status: "pass" | "fail" | "warn" | "fixed";
  detail?: string;
}

interface BuildHealthSummary {
  total: number;
  pass: number;
  fixed: number;
  warn: number;
  fail: number;
  score: number;
}

interface BuildHealthReportData {
  checks: BuildHealthCheck[];
  summary: BuildHealthSummary;
  issues: string[];
}

interface PublishJobOutputs {
  repo_url?: string | null;
  owner?: string | null;
  repo?: string | null;
  branch?: string | null;
  health_report?: BuildHealthReportData | null;
  [key: string]: unknown;
}

interface InitiativeSquadMemberRecord {
  id: string;
  role_in_squad?: string | null;
  agents?: {
    name?: string | null;
    role?: string | null;
  } | null;
}

interface InitiativeSquadRecord {
  id: string;
  name?: string | null;
  squad_members?: InitiativeSquadMemberRecord[] | null;
}

export interface InitiativeRecord {
  id: string;
  title: string;
  description?: string | null;
  organization_id: string;
  workspace_id?: string | null;
  status?: string | null;
  stage_status?: string | null;
  execution_progress?: unknown;
  discovery_payload?: unknown;
  repo_url?: string | null;
  deploy_url?: string | null;
  deploy_status?: string | null;
  deploy_target?: string | null;
  deploy_mode?: string | null;
  deploy_deployment_id?: string | null;
  deploy_build_logs?: unknown;
  deploy_auto_repair_count?: number | null;
  deploy_error_code?: string | null;
  deploy_error_message?: string | null;
  health_status?: string | null;
  deployed_at?: string | null;
  last_deploy_check_at?: string | null;
  commit_hash?: string | null;
  approved_at_discovery?: string | null;
  approved_at_squad?: string | null;
  approved_at_planning?: string | null;
  refined_idea?: string | null;
  complexity?: string | null;
  risk_level?: string | null;
  prd_content?: string | null;
  architecture_content?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  squads?: InitiativeSquadRecord[] | null;
}

export type InitiativeJobRecord = {
  id: string;
  stage: string;
  status: string;
  outputs?: unknown;
  duration_ms?: number | null;
  cost_usd?: number | null;
  model?: string | null;
  created_at?: string;
  error?: string | null;
};

export interface StorySubtaskRecord {
  id: string;
  description: string;
  status: string;
  sort_order: number;
  file_path?: string | null;
}

export interface StoryPhaseRecord {
  id: string;
  name: string;
  sort_order: number;
  story_subtasks?: StorySubtaskRecord[] | null;
}

export interface StoryRecord {
  id: string;
  title: string;
  description?: string | null;
  priority: string;
  story_phases?: StoryPhaseRecord[] | null;
}

interface SavePatResponse {
  connection_id?: string;
  id?: string;
  connection?: { id?: string };
  error?: string;
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function getPublishOutputs(outputs: unknown): PublishJobOutputs | null {
  const rec = parseRecord(outputs);
  return rec ? (rec as PublishJobOutputs) : null;
}

function isBuildHealthReport(value: unknown): value is BuildHealthReportData {
  const rec = parseRecord(value);
  return Boolean(
    rec &&
      Array.isArray(rec.checks) &&
      parseRecord(rec.summary) &&
      Array.isArray(rec.issues)
  );
}

interface InitiativeDetailProps {
  initiative: InitiativeRecord;
  jobs: InitiativeJobRecord[];
  stories?: StoryRecord[];
  isLoadingStories?: boolean;
  runningStage: string | null;
  gitConnections?: GitConnection[];
  onRunStage: (
    stage: string,
    comment?: string,
    publishParams?: { github_token?: string; connection_id?: string; owner: string; repo: string; base_branch: string }
  ) => void;
  onApprove: () => void;
  onRollbackToStage?: (macroKey: string) => void;
  onDelete?: () => void;
}

export function InitiativeDetail({ initiative, jobs, stories = [], isLoadingStories = false, runningStage, gitConnections = [], onRunStage, onApprove, onRollbackToStage, onDelete }: InitiativeDetailProps) {
  const stageStatus = initiative.stage_status || initiative.status || "draft";
  const macroIdx = getMacroStageIndex(stageStatus);
  const actions = getAvailableActions(stageStatus);
  const failedJobsCount = jobs.filter((j) => j.status === "failed").length;
  const shouldOpenAdvanced = failedJobsCount > 0 || stageStatus === "architecting";
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(shouldOpenAdvanced);
  const prevInitiativeIdRef = useRef<string>(initiative.id);

  useEffect(() => {
    if (prevInitiativeIdRef.current !== initiative.id) {
      prevInitiativeIdRef.current = initiative.id;
      setAdvancedOpen(shouldOpenAdvanced);
    } else if (shouldOpenAdvanced) {
      setAdvancedOpen(true);
    }
  }, [initiative.id, shouldOpenAdvanced]);
  const liveExecution = parseRecord(initiative.execution_progress) as ExecutionProgressData | null;
  const liveTraceLabel = runningStage === "execution"
    ? liveExecution?.current_subtask_description || liveExecution?.current_file || null
    : runningStage === "validation"
      ? liveExecution?.validation?.current_artifact_summary || liveExecution?.validation?.last_issue_summary || null
      : null;
  const dp: DiscoveryPayload = (parseRecord(initiative.discovery_payload) as DiscoveryPayload | null) ?? {};
  const { toast: publishToast } = useToast();
  const queryClient = useQueryClient();
  const [rollbackConfirm, setRollbackConfirm] = useState<{ key: string; label: string } | null>(null);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectComment, setRejectComment] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [publishOpen, setPublishOpen] = useState(false);
  const [ghToken, setGhToken] = useState("");
  const [ghOwner, setGhOwner] = useState(gitConnections[0]?.repo_owner || "");
  const [ghRepo, setGhRepo] = useState(gitConnections[0]?.repo_name || "");
  const [ghBranch, setGhBranch] = useState(gitConnections[0]?.default_branch || "main");
  const [selectedConnectionId, setSelectedConnectionId] = useState(gitConnections[0]?.id || "manual");
  const [saveToken] = useState(true);
  const [ghTargets, setGhTargets] = useState<Array<{ login: string; type: "user" | "org" }>>([]);
  const [loadingGhTargets, setLoadingGhTargets] = useState(false);

  const selectedConn =
    selectedConnectionId && selectedConnectionId !== "manual"
      ? gitConnections.find((c) => c.id === selectedConnectionId)
      : undefined;
  const hasServerToken = Boolean(selectedConn?.has_token);

  // Optional enhancement: load available GitHub user/org targets for OAuth/saved connections
  useEffect(() => {
    if (
      !publishOpen ||
      !hasServerToken ||
      !selectedConnectionId ||
      selectedConnectionId === "manual" ||
      !initiative.organization_id
    ) {
      setGhTargets([]);
      return;
    }

    let cancelled = false;
    setLoadingGhTargets(true);

    const loadTargets = async () => {
      try {
        const { data, error } = await supabase.functions.invoke<{
          user_login?: string;
          targets?: Array<{ login: string; type: "user" | "org" }>;
        }>("github-oauth-connect", {
          body: {
            action: "list_targets",
            organization_id: initiative.organization_id,
            connection_id: selectedConnectionId,
          },
        });
        if (cancelled) return;
        if (!error && Array.isArray(data?.targets)) {
          setGhTargets(data.targets);
          if (data.user_login) {
            const defaultLogin = data.user_login;
            setGhOwner((prev) => prev || defaultLogin);
          }
        }
      } catch {
        // Non-blocking optional enhancement
      } finally {
        if (!cancelled) setLoadingGhTargets(false);
      }
    };

    void loadTargets();
    return () => {
      cancelled = true;
    };
  }, [publishOpen, hasServerToken, selectedConnectionId, initiative.organization_id]);

  const handleDeployStatusSettled = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["initiatives"] });
    void queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
  }, [queryClient]);

  const handleTriggerAutoRepair = useCallback(
    async (buildLog?: string) => {
      try {
        const { data, error } = await supabase.functions.invoke<{
          success?: boolean;
          redeploy_triggered?: boolean;
          patches_applied?: number;
          message?: string;
          error?: string;
        }>("autonomous-build-repair", {
          body: {
            initiativeId: initiative.id,
            organizationId: initiative.organization_id,
            mode: "direct",
            ...(buildLog ? { build_log: buildLog } : {}),
            redeploy_after_repair: true,
          },
        });

        if (error) {
          let message = error.message || "Falha ao executar auto-repair.";
          const context = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
          if (context && typeof context.json === "function") {
            const errJson = await context.json().catch(() => null);
            if (errJson?.error) message = errJson.error;
          }
          throw new Error(message);
        }

        if (data?.error) {
          throw new Error(data.error);
        }

        publishToast({
          title: "✨ Auto-repair IA acionado!",
          description:
            data?.message ||
            "Correções aplicadas diretamente no projeto e novo deploy iniciado na nuvem.",
        });
        void queryClient.invalidateQueries({ queryKey: ["initiatives"] });
        void queryClient.invalidateQueries({ queryKey: ["initiative-jobs"] });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Erro ao acionar correção automática.";
        publishToast({
          variant: "destructive",
          title: "Erro no Auto-repair IA",
          description: message,
        });
        throw err;
      }
    },
    [initiative.id, initiative.organization_id, publishToast, queryClient]
  );

  const handleSelectConnection = (connId: string) => {
    setSelectedConnectionId(connId);
    // Always clear typed token when switching connections to prevent cross-connection reuse
    setGhToken("");
    if (connId === "manual") {
      setGhOwner("");
      setGhRepo("");
      setGhBranch("main");
    } else {
      const conn = gitConnections.find((c) => c.id === connId);
      if (conn) {
        setGhOwner(conn.repo_owner);
        setGhRepo(conn.repo_name);
        setGhBranch(conn.default_branch);
      }
    }
  };

  const handleReject = () => {
    if (rejectComment.trim().length < 10) return;
    onRunStage("reject", rejectComment.trim());
    setRejectOpen(false);
    setRejectComment("");
  };

  const handlePublish = async () => {
    const trimmedToken = ghToken.trim();
    const trimmedOwner = ghOwner.trim();
    const trimmedRepo = ghRepo.trim();
    const trimmedBranch = ghBranch.trim() || "main";
    if ((!trimmedToken && !hasServerToken) || !trimmedOwner) return;

    const selectedConnId =
      selectedConnectionId && selectedConnectionId !== "manual"
        ? selectedConnectionId
        : undefined;
    const workspaceId =
      initiative.workspace_id ??
      selectedConn?.workspace_id ??
      gitConnections[0]?.workspace_id ??
      undefined;
    let effectiveConnectionId = selectedConnId;
    let savedOnServer = false;

    // Save newly typed PAT through github-oauth-connect so tokens are encrypted server-side (AES-256-GCM)
    if (trimmedToken && saveToken && (selectedConnId || workspaceId)) {
      try {
        const { data: saveData, error } = await supabase.functions.invoke<SavePatResponse>(
          "github-oauth-connect",
          {
            body: {
              action: "save_pat",
              organization_id: initiative.organization_id,
              workspace_id: workspaceId,
              connection_id: selectedConnId,
              repo_owner: trimmedOwner,
              repo_name: trimmedRepo,
              default_branch: trimmedBranch,
              github_token: trimmedToken,
            },
          }
        );
        if (error || saveData?.error) {
          console.error("Failed to save token via github-oauth-connect:", error ?? saveData?.error);
        } else {
          const returnedConnId =
            saveData?.connection_id ?? saveData?.id ?? saveData?.connection?.id;
          if (typeof returnedConnId === "string" && returnedConnId.trim()) {
            effectiveConnectionId = returnedConnId;
          }
          savedOnServer = Boolean(effectiveConnectionId);
          void queryClient.invalidateQueries({ queryKey: ["git-connections"] });
          publishToast({ title: "Token salvo com criptografia na conexão Git" });
        }
      } catch (err: unknown) {
        console.error("Failed to save token via github-oauth-connect:", err);
      }
    }

    onRunStage("publish", undefined, {
      ...(!savedOnServer && trimmedToken ? { github_token: trimmedToken } : {}),
      ...(effectiveConnectionId ? { connection_id: effectiveConnectionId } : {}),
      owner: trimmedOwner,
      repo: trimmedRepo,
      base_branch: trimmedBranch,
    });
    setGhToken("");
    setPublishOpen(false);
  };

  // Find publish job with repo URL
  const publishJob = jobs.find((j) => j.stage === "publish" && j.status === "success");
  const publishOutputs = getPublishOutputs(publishJob?.outputs);
  const repoUrl = initiative.repo_url || publishOutputs?.repo_url || undefined;
  const deployUrl = initiative.deploy_url;

  return (
    <div className="space-y-4">
      {/* Header + Macro Pipeline */}
      <Card className="border-border/50">
        <CardHeader className="pb-3">
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <CardTitle className="font-display text-xl truncate">{initiative.title}</CardTitle>
              </div>
              <div className="flex gap-2 shrink-0 flex-wrap justify-end">
              {actions.map((action) => {
                const hasDescription = !!action.description;
                
                if (action.type === "reject") {
                  return (
                    <Button
                      key={action.stage}
                      onClick={() => setRejectOpen(true)}
                      disabled={!!runningStage}
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-destructive border-destructive/30 hover:bg-destructive/10"
                      title={action.description}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {action.label}
                    </Button>
                  );
                }
                
                if (action.type === "publish") {
                  return (
                    <div key={action.stage} className="relative group">
                      <Button
                        onClick={() => setPublishOpen(true)}
                        disabled={!!runningStage}
                        variant="outline"
                        size="sm"
                        className="gap-1.5 border-border/70 text-foreground hover:bg-muted"
                        title={action.description}
                      >
                        {runningStage === "publish" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
                        {runningStage === "publish" ? "Exportando..." : action.label}
                      </Button>
                      {hasDescription && (
                        <div className="absolute z-50 hidden group-hover:block bottom-full left-1/2 -translate-x-1/2 mb-2 w-72 p-2.5 rounded-lg border border-border bg-popover text-popover-foreground text-[11px] leading-relaxed shadow-lg pointer-events-none">
                          {action.description}
                          <div className="absolute top-full left-1/2 -translate-x-1/2 w-2 h-2 bg-popover border-r border-b border-border rotate-45 -mt-1" />
                        </div>
                      )}
                    </div>
                  );
                }

                const isDirectDeployAction = action.stage === "deploy_vercel";

                return (
                  <div key={action.stage} className="relative group">
                    <Button
                      onClick={() => action.type === "approve" ? onApprove() : onRunStage(action.stage)}
                      disabled={!!runningStage}
                      variant={action.variant === "primary" ? "default" : action.variant === "outline" ? "outline" : action.type === "approve" ? "default" : "secondary"}
                      className={isDirectDeployAction && action.variant === "primary" ? "gap-2 font-semibold shadow-sm" : "gap-2"}
                      title={action.description}
                    >
                      {runningStage === action.stage ? <Loader2 className="h-4 w-4 animate-spin" /> :
                        isDirectDeployAction ? <Rocket className="h-4 w-4" /> :
                        action.type === "approve" ? <CheckCircle2 className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
                      {runningStage === action.stage ? "Processando..." : action.label}
                    </Button>
                    {hasDescription && (
                      <div className="absolute z-50 hidden group-hover:block bottom-full left-1/2 -translate-x-1/2 mb-2 w-72 p-2.5 rounded-lg border border-border bg-popover text-popover-foreground text-[11px] leading-relaxed shadow-lg pointer-events-none">
                        {action.description}
                        <div className="absolute top-full left-1/2 -translate-x-1/2 w-2 h-2 bg-popover border-r border-b border-border rotate-45 -mt-1" />
                      </div>
                    )}
                  </div>
                );
              })}
              {onDelete && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-destructive hover:bg-destructive/10"
                  onClick={() => setDeleteOpen(true)}
                  disabled={!!runningStage}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            </div>
            {initiative.description && <p className="text-sm text-muted-foreground line-clamp-2 break-words">{initiative.description}</p>}
          </div>
          {/* Approval timestamps + PR link */}
          <div className="flex gap-3 mt-2 text-[10px] text-muted-foreground flex-wrap">
            {initiative.approved_at_discovery && (
              <span className="flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-success" /> Discovery aprovado</span>
            )}
            {initiative.approved_at_squad && (
              <span className="flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-success" /> Squad aprovado</span>
            )}
            {initiative.approved_at_planning && (
              <span className="flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-success" /> Planning aprovado</span>
            )}
            {repoUrl && (
              <a href={repoUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-primary hover:underline">
                <GitBranch className="h-3 w-3" /> Repositório
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            )}
          </div>
        </CardHeader>
      </Card>

      {/* Reject dialog */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <RotateCcw className="h-5 w-5 text-destructive" />
              Solicitar Ajustes
            </DialogTitle>
            <DialogDescription>
              Descreva o que precisa ser corrigido. O pipeline voltará ao estágio anterior e um job de rework será registrado.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            placeholder="Descreva os ajustes necessários (mínimo 10 caracteres)..."
            value={rejectComment}
            onChange={(e) => setRejectComment(e.target.value)}
            rows={4}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancelar</Button>
            <Button
              variant="destructive"
              onClick={handleReject}
              disabled={rejectComment.trim().length < 10}
              className="gap-1.5"
            >
              <RotateCcw className="h-4 w-4" />
              Confirmar Ajustes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rollback confirmation dialog */}
      <Dialog open={!!rollbackConfirm} onOpenChange={(open) => !open && setRollbackConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <RotateCcw className="h-5 w-5 text-warning" />
              Voltar para "{rollbackConfirm?.label}"
            </DialogTitle>
            <DialogDescription>
              O pipeline será retornado para o estágio <strong>{rollbackConfirm?.label}</strong>, permitindo refazer essa etapa. Os dados posteriores serão preservados mas poderão ser sobrescritos ao re-executar.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRollbackConfirm(null)}>Cancelar</Button>
            <Button
              variant="default"
              className="gap-1.5 bg-warning text-warning-foreground hover:bg-warning/90"
              onClick={() => {
                if (rollbackConfirm && onRollbackToStage) {
                  onRollbackToStage(rollbackConfirm.key);
                }
                setRollbackConfirm(null);
              }}
            >
              <RotateCcw className="h-4 w-4" />
              Confirmar Rollback
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" />
              Excluir Iniciativa
            </DialogTitle>
            <DialogDescription>
              Tem certeza que deseja excluir <strong>"{initiative.title}"</strong>? Esta ação é irreversível e removerá todos os dados associados: stories, subtasks, artefatos, código, validações, mensagens de agentes e jobs do pipeline.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>Cancelar</Button>
            <Button
              variant="destructive"
              className="gap-1.5"
              onClick={() => {
                setDeleteOpen(false);
                onDelete?.();
              }}
            >
              <Trash2 className="h-4 w-4" />
              Excluir Permanentemente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Publish dialog — optional GitHub export */}
      <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <GitBranch className="h-5 w-5 text-primary" />
              Exportar para GitHub (Opcional)
            </DialogTitle>
            <DialogDescription>
              Um <strong>novo repositório</strong> será criado automaticamente para esta iniciativa. O AxionOS commitará os artefatos e abrirá um Pull Request. Você não precisa de GitHub para publicar seu app em 1 clique.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-md border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>
                Prefere não colar Personal Access Tokens? Conecte sua conta GitHub em 1 clique via OAuth.
              </span>
              <Link
                to="/builder/connections"
                onClick={() => setPublishOpen(false)}
                className="text-primary font-medium hover:underline whitespace-nowrap shrink-0 inline-flex items-center gap-1"
              >
                Conexões
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div>
              <Label htmlFor="gh-token" className="text-xs">GitHub Token (PAT com escopo <code className="text-[10px] bg-muted px-1 rounded">repo</code>)</Label>
              <Input
                id="gh-token"
                type="password"
                placeholder={hasServerToken ? "Usando token salvo no servidor (opcional substituir)" : "ghp_..."}
                value={ghToken}
                onChange={(e) => setGhToken(e.target.value)}
              />
              {gitConnections.length > 0 && (
                <div className="mt-2">
                  <Label className="text-xs text-muted-foreground">Ou usar token de uma conexão existente:</Label>
                  <Select value={selectedConnectionId} onValueChange={handleSelectConnection}>
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Selecione..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="manual">Inserir manualmente</SelectItem>
                      {gitConnections.map(conn => (
                        <SelectItem key={conn.id} value={conn.id}>
                          {conn.repo_owner}/{conn.repo_name} {conn.has_token ? "🔑" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            <div>
              <Label htmlFor="gh-owner" className="text-xs">Owner / Organização GitHub</Label>
              <Input id="gh-owner" placeholder="meu-usuario-ou-org" value={ghOwner} onChange={(e) => setGhOwner(e.target.value)} />
              {loadingGhTargets && (
                <p className="text-[10px] text-muted-foreground mt-1 flex items-center gap-1">
                  <Loader2 className="h-2.5 w-2.5 animate-spin" /> Carregando contas e organizações GitHub...
                </p>
              )}
              {ghTargets.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {ghTargets.map((target) => (
                    <Button
                      key={`${target.type}-${target.login}`}
                      type="button"
                      size="sm"
                      variant={ghOwner === target.login ? "default" : "outline"}
                      className="h-6 px-2 text-[10px]"
                      onClick={() => setGhOwner(target.login)}
                    >
                      {target.login} ({target.type})
                    </Button>
                  ))}
                </div>
              )}
              <p className="text-[10px] text-muted-foreground mt-0.5">O repositório será criado sob este usuário/org.</p>
            </div>
            <div>
              <Label htmlFor="gh-repo" className="text-xs">Nome do repositório (opcional)</Label>
              <Input
                id="gh-repo"
                placeholder={initiative.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "meu-app"}
                value={ghRepo}
                onChange={(e) => setGhRepo(e.target.value)}
              />
              <p className="text-[10px] text-muted-foreground mt-0.5">Se vazio, será gerado a partir do título da iniciativa.</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPublishOpen(false)}>Cancelar</Button>
            <Button
              onClick={handlePublish}
              disabled={(!ghToken.trim() && !hasServerToken) || !ghOwner}
              className="gap-1.5"
            >
              <GitBranch className="h-4 w-4" />
              Exportar para GitHub
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Outcome Card — product-level status */}
      <InitiativeOutcomeCard initiative={initiative} jobs={jobs} runningStage={runningStage} />

      {/* Running indicator */}
      {runningStage && runningStage !== "approve" && runningStage !== "reject" && (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-4 flex items-center gap-3">
            <Loader2 className="h-5 w-5 animate-spin text-primary shrink-0" />
            <div>
              <p className="text-sm font-medium">
                {runningStage === "comprehension" && "IA analisando sua ideia e preparando a arquitetura..."}
                {runningStage === "discovery" && "IA analisando ideia, mercado e viabilidade..."}
                {runningStage === "opportunity_discovery" && "IA mapeando oportunidades de mercado..."}
                {runningStage === "architecture" && "Projetando arquitetura técnica em 5 camadas..."}
                {runningStage === "squad_formation" && "Montando squad ideal de agentes..."}
                {runningStage === "planning" && "Gerando PRD → Arquitetura → Stories..."}
                {runningStage === "execution" && "Agentes executando subtasks automaticamente..."}
                {runningStage === "validation" && "🔁 Fix Loop — Validando e corrigindo artefatos com IA..."}
                {runningStage === "deep_validation" && "🔬 Deep Static Analysis — Verificando imports, tipos e build..."}
                {runningStage === "drift_detection" && "🏗️ Drift Detection — Verificando desvios arquiteturais..."}
                {runningStage === "runtime_validation" && "🚀 Runtime Validation — Executando tsc + vite build..."}
                {runningStage === "preventive_validation" && "🛡️ Validação Preventiva da Arquitetura..."}
                {runningStage === "publish" && "Criando branch, commitando artefatos e abrindo PR..."}
                {runningStage === "deploy_vercel" && "🚀 Publicando app na nuvem gerenciada..."}
                {!["comprehension","discovery","opportunity_discovery","architecture","squad_formation","planning","execution","validation","deep_validation","drift_detection","runtime_validation","preventive_validation","publish","deploy_vercel"].includes(runningStage || "") && `Executando ${runningStage}...`}
              </p>
              <p className="text-xs text-muted-foreground">
                {runningStage === "planning" ? "Isso pode levar ~2 minutos." :
                 runningStage === "execution" ? "Isso pode levar vários minutos dependendo do número de subtasks." :
                 runningStage === "validation" ? "Cada artefato é analisado e corrigido automaticamente. Pode levar alguns minutos." :
                 runningStage === "deep_validation" ? "Análise estática profunda dos arquivos gerados. ~30 seg." :
                 runningStage === "drift_detection" ? "Verificando conformidade arquitetural. ~30 seg." :
                 runningStage === "runtime_validation" ? "Build completo para validar em runtime. ~1 min." :
                 runningStage === "publish" ? "Commitando arquivos no GitHub..." :
                 runningStage === "deploy_vercel" ? "Enviando arquivos para build na nuvem (sem GitHub). Acompanhe os logs ao vivo abaixo." :
                 "Isso pode levar ~30 segundos."}
              </p>
              {liveTraceLabel && (
                <p className="mt-2 text-xs font-medium text-foreground/90 leading-relaxed">
                  Rastreando agora: {liveTraceLabel}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Live Managed Deploy Card (1-Clique) */}
      <DeployLiveCard
        initiative={initiative}
        jobs={jobs}
        runningStage={runningStage}
        onTriggerDirectDeploy={() => onRunStage("deploy_vercel")}
        onTriggerAutoRepair={handleTriggerAutoRepair}
        onStatusSettled={handleDeployStatusSettled}
      />

      {/* Repo & Deploy Actions (optional GitHub export summary) */}
      {repoUrl && (
        <Card className="border-border/50">
          <CardContent className="p-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-3">
                <GitBranch className="h-5 w-5 text-primary" />
                <div>
                  <p className="text-sm font-medium">
                    {publishOutputs?.owner}/{publishOutputs?.repo}
                  </p>
                  <p className="text-[10px] text-muted-foreground">main branch</p>
                </div>
              </div>
              <div className="flex gap-1.5 flex-wrap">
                <a href={repoUrl} target="_blank" rel="noopener noreferrer">
                  <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                    <GitBranch className="h-3.5 w-3.5" /> Repository <ExternalLink className="h-3 w-3" />
                  </Button>
                </a>
                {publishOutputs?.owner && publishOutputs?.repo && (
                  <a
                    href={`https://github.com/${publishOutputs.owner}/${publishOutputs.repo}/archive/refs/heads/${publishOutputs.branch || "main"}.zip`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Button variant="outline" size="sm" className="gap-1.5 text-xs">
                      <Download className="h-3.5 w-3.5" /> ZIP
                    </Button>
                  </a>
                )}
                {deployUrl && (
                  <a href={deployUrl} target="_blank" rel="noopener noreferrer">
                    <Button size="sm" className="gap-1.5 text-xs">
                      <Globe className="h-3.5 w-3.5" /> Open Deploy <ExternalLink className="h-3 w-3" />
                    </Button>
                  </a>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Code & Live Preview */}
      <InitiativeCodePreview initiativeId={initiative.id} organizationId={initiative.organization_id} />

      {/* Human Review Panel for escalated artifacts */}
      <ArtifactReviewPanel initiativeId={initiative.id} />

      {/* Runtime Intelligence Card */}
      {getMacroStageIndex(stageStatus) >= 27 && stageStatus !== "completed" && (
        <Card className="border-success/30 bg-success/5">
          <CardContent className="p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-success/20 flex items-center justify-center">
                  <Cpu className="h-4 w-4 text-success animate-pulse" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-foreground">Runtime Intelligence</p>
                  <p className="text-xs text-muted-foreground">Inteligência autônoma operando em background</p>
                </div>
              </div>
              <Badge variant="default" className="bg-success/20 text-success border-success/30">
                Ativo
              </Badge>
            </div>
            {(() => {
              const runtimeStages = [
                { key: "observability_ready", label: "System Observability", icon: "📡" },
                { key: "observing_product", label: "Observando Produto", icon: "📡", active: true },
                { key: "product_observed", label: "Produto Observado", icon: "📡" },
                { key: "analytics_ready", label: "Product Analytics", icon: "📊" },
                { key: "analyzing_product_metrics", label: "Analisando Métricas", icon: "📊", active: true },
                { key: "product_metrics_analyzed", label: "Métricas Analisadas", icon: "📊" },
                { key: "behavior_analyzed", label: "User Behavior Analysis", icon: "🧠" },
                { key: "analyzing_user_behavior", label: "Analisando Comportamento", icon: "🧠", active: true },
                { key: "user_behavior_analyzed", label: "Comportamento Analisado", icon: "🧠" },
                { key: "optimizing_growth", label: "Otimizando Growth", icon: "🚀", active: true },
                { key: "growth_optimized", label: "Growth Otimizado", icon: "🚀" },
                { key: "evolving_product", label: "Evoluindo Produto", icon: "🔄", active: true },
                { key: "product_evolved", label: "Produto Evoluído", icon: "🔄" },
                { key: "evolving_architecture", label: "Evoluindo Arquitetura", icon: "🏗️", active: true },
                { key: "architecture_evolved", label: "Arquitetura Evoluída", icon: "🏗️" },
                { key: "managing_portfolio", label: "Gerenciando Portfólio", icon: "📁", active: true },
                { key: "portfolio_managed", label: "Portfólio Gerenciado", icon: "📁" },
                { key: "evolving_system", label: "Evoluindo Sistema", icon: "⚡", active: true },
                { key: "system_evolved", label: "Sistema Evoluído", icon: "⚡" },
              ];
              const visiblePhases = [
                { label: "Observability", icon: "📡", keys: ["observability_ready", "observing_product", "product_observed"] },
                { label: "Analytics", icon: "📊", keys: ["analytics_ready", "analyzing_product_metrics", "product_metrics_analyzed"] },
                { label: "Behavior", icon: "🧠", keys: ["behavior_analyzed", "analyzing_user_behavior", "user_behavior_analyzed"] },
                { label: "Growth", icon: "🚀", keys: ["optimizing_growth", "growth_optimized"] },
                { label: "Product Evolution", icon: "🔄", keys: ["evolving_product", "product_evolved"] },
                { label: "Arch Evolution", icon: "🏗️", keys: ["evolving_architecture", "architecture_evolved"] },
                { label: "System Evolution", icon: "⚡", keys: ["evolving_system", "system_evolved"] },
              ];
              return (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Estágio atual: <span className="text-foreground font-medium">{runtimeStages.find(s => s.key === stageStatus)?.label || stageStatus}</span>
                  </p>
                  <div className="grid grid-cols-7 gap-1">
                    {visiblePhases.map((phase) => {
                      const phaseCurrentIdx = runtimeStages.findIndex(s => s.key === stageStatus);
                      const phaseFirstIdx = runtimeStages.findIndex(s => phase.keys.includes(s.key));
                      const phaseLastIdx = runtimeStages.length - 1 - [...runtimeStages].reverse().findIndex(s => phase.keys.includes(s.key));
                      const isCurrent = phase.keys.includes(stageStatus);
                      const isDone = phaseLastIdx < phaseCurrentIdx && phaseFirstIdx >= 0;
                      return (
                        <div key={phase.label} className={`text-center p-1.5 rounded-md border text-[10px] ${
                          isCurrent ? "border-success/50 bg-success/10 text-success" :
                          isDone ? "border-border/30 bg-muted/30 text-muted-foreground" :
                          "border-border/20 bg-background/50 text-muted-foreground/50"
                        }`}>
                          <span className="block text-sm">{phase.icon}</span>
                          <span className="block mt-0.5 leading-tight">{phase.label}</span>
                          {isCurrent && <Loader2 className="h-2.5 w-2.5 animate-spin mx-auto mt-0.5 text-success" />}
                          {isDone && <CheckCircle2 className="h-2.5 w-2.5 mx-auto mt-0.5 text-muted-foreground" />}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
          </CardContent>
        </Card>
      )}

      {/* Discovery Results */}
      {(dp.refined_idea || initiative.refined_idea) && (
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-display flex items-center gap-2">
              <Brain className="h-4 w-4 text-accent" /> Descoberta Inteligente
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <MetricCard
                icon={Layers}
                label="Complexidade"
                value={initiative.complexity}
                className={(initiative.complexity ? RISK_COLORS[initiative.complexity] : undefined) || ""}
              />
              <MetricCard
                icon={AlertTriangle}
                label="Risco"
                value={initiative.risk_level}
                className={(initiative.risk_level ? RISK_COLORS[initiative.risk_level] : undefined) || ""}
              />
              {(dp.initial_estimate?.effort_weeks) && (
                <MetricCard icon={Target} label="Estimativa" value={`${dp.initial_estimate.effort_weeks} sem.`} />
              )}
              {(dp.initial_estimate?.estimated_stories) && (
                <MetricCard icon={BookOpen} label="Stories est." value={dp.initial_estimate.estimated_stories} />
              )}
            </div>
            <Separator />
            <DiscoverySection icon={Sparkles} title="Ideia Refinada" content={dp.refined_idea} />
            <DiscoverySection icon={TrendingUp} title="Modelo de Negócio" content={dp.business_model} />
            <DiscoverySection icon={Target} title="Escopo MVP" content={dp.mvp_scope} />
            <DiscoverySection icon={Shield} title="Análise de Mercado" content={dp.market_analysis} />
            <DiscoverySection icon={Cpu} title="Stack Sugerida" content={dp.suggested_stack} />
            <DiscoverySection icon={Rocket} title="Visão Estratégica" content={dp.strategic_vision} />
            <DiscoverySection icon={AlertTriangle} title="Viabilidade" content={dp.feasibility_analysis} />
          </CardContent>
        </Card>
      )}

      {/* Squad */}
      {(initiative.squads?.length ?? 0) > 0 && (
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-display flex items-center gap-2">
              <Users className="h-4 w-4 text-info" /> Squad
            </CardTitle>
          </CardHeader>
          <CardContent>
            {(() => {
              const members: TooltipItem[] = (initiative.squads?.[0]?.squad_members || []).map(
                (sm, i) => ({
                  id: i,
                  name: sm.agents?.name || "Agent",
                  designation: sm.role_in_squad || sm.agents?.role || "member",
                  image: `https://image.pollinations.ai/prompt/${encodeURIComponent(
                    `${sm.agents?.role || "ai"} AI robot avatar, ${sm.agents?.name || "agent"}, futuristic, minimal`
                  )}?width=128&height=128&nologo=true&seed=${(sm.agents?.name || "x").length}`,
                })
              );
              return members.length > 0 ? (
                <AnimatedTooltip items={members} className="pl-3" />
              ) : (
                <p className="text-xs text-muted-foreground italic">Sem membros</p>
              );
            })()}
          </CardContent>
        </Card>
      )}

      {/* PRD */}
      {initiative.prd_content && (
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-display flex items-center gap-2">
              <FileText className="h-4 w-4 text-primary" /> PRD
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ScrollArea className="max-h-[300px] rounded border border-border/30 bg-muted/20 p-3">
              <pre className="text-xs whitespace-pre-wrap break-words">{initiative.prd_content}</pre>
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      {/* Architecture */}
      {initiative.architecture_content && (
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-display flex items-center gap-2">
              <Cpu className="h-4 w-4 text-accent" /> Arquitetura
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ScrollArea className="max-h-[300px] rounded border border-border/30 bg-muted/20 p-3">
              <pre className="text-xs whitespace-pre-wrap break-words">{initiative.architecture_content}</pre>
            </ScrollArea>
          </CardContent>
        </Card>
      )}

      {/* Stories generated by planning */}
      {(stories.length > 0 || macroIdx >= 2) && (
        <Card className="border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-display flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-info" /> Stories ({stories.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {stories.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                {isLoadingStories
                  ? "Carregando stories..."
                  : "Nenhuma story gerada ainda — elas serão criadas automaticamente na etapa de Planning."}
              </p>
            ) : (
            <div className="space-y-3">
              {stories.map((story) => {
                const phases = story.story_phases || [];
                const allSubtasks = phases.flatMap((p) => p.story_subtasks || []);
                const completed = allSubtasks.filter((s) => s.status === "completed").length;
                const total = allSubtasks.length;
                return (
                  <div key={story.id} className="border border-border/30 rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Badge variant={story.priority === "critical" ? "destructive" : "secondary"} className="text-[10px]">
                          {story.priority}
                        </Badge>
                        <span className="text-sm font-medium">{story.title}</span>
                      </div>
                      <span className="text-[10px] text-muted-foreground">
                        {completed}/{total} subtasks
                      </span>
                    </div>
                    {story.description && (
                      <p className="text-xs text-muted-foreground">{story.description}</p>
                    )}
                    {phases.length > 0 && (
                      <div className="space-y-1.5">
                        {[...phases]
                          .sort((a, b) => a.sort_order - b.sort_order)
                          .map((phase) => (
                          <div key={phase.id}>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{phase.name}</p>
                            <div className="ml-2 space-y-0.5">
                              {[...(phase.story_subtasks || [])]
                                .sort((a, b) => a.sort_order - b.sort_order)
                                .map((st) => (
                                <div key={st.id} className="flex items-center gap-2 text-xs">
                                  <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                    st.status === "completed" ? "bg-success" :
                                    st.status === "in_progress" ? "bg-primary" :
                                    st.status === "failed" ? "bg-destructive" : "bg-muted-foreground/30"
                                  }`} />
                                  <span className="truncate">{st.description}</span>
                                  {st.file_path && (
                                    <code className="text-[10px] text-muted-foreground bg-muted/50 px-1 rounded shrink-0">
                                      {st.file_path}
                                    </code>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Heavy internal engineering & diagnostic panels (collapsed by default when healthy, auto-open on failure/architecting) */}
      <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
        <Card className={failedJobsCount > 0 ? "border-warning/40 bg-warning/5" : "border-border/50"}>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/30 transition-colors rounded-lg"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Wrench className="h-4 w-4 text-muted-foreground shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-display font-medium">Engenharia & Diagnóstico Avançado</p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    Grafo do pipeline, readiness, subjobs de arquitetura, project brain, observabilidade e histórico de jobs
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {failedJobsCount > 0 && (
                  <Badge variant="destructive" className="text-[10px]">
                    {failedJobsCount} {failedJobsCount === 1 ? "falha" : "falhas"}
                  </Badge>
                )}
                {jobs.length > 0 && failedJobsCount === 0 && (
                  <Badge variant="outline" className="text-[10px]">
                    {jobs.length} {jobs.length === 1 ? "job" : "jobs"}
                  </Badge>
                )}
                {advancedOpen ? (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="px-4 pb-4 space-y-4">
            <Separator />

            {/* Pipeline Graph */}
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Pipeline de Entrega</p>
              <PipelineGraphView
                currentMacroIndex={macroIdx}
                runningStage={runningStage}
                onRollbackToStage={onRollbackToStage}
              />
            </div>

            {/* Readiness Evaluation */}
            <ReadinessPanel initiative={initiative} />

            {/* Architecture Subjobs Panel */}
            <ArchitectureSubjobsPanel
              initiativeId={initiative.id}
              jobId={jobs.find((j) => j.stage === "architecture")?.id || null}
            />

            {/* Execution Progress (real-time) */}
            <ExecutionProgress initiativeId={initiative.id} stageStatus={stageStatus} />

            {/* CI / Fix Swarm Status */}
            <CIFixSwarmStatus initiativeId={initiative.id} />

            {/* Architectural Drift Detection */}
            <ArchitecturalDriftStatus initiativeId={initiative.id} />

            {/* Runtime Validation (tsc + vite build) */}
            <RuntimeValidationStatus executionProgress={initiative.execution_progress} initiativeId={initiative.id} />

            {/* Repair Evidence & Routing */}
            <RepairEvidenceCard initiativeId={initiative.id} />
            <RepairRoutingCard initiativeId={initiative.id} />

            {/* Build Health Report */}
            {isBuildHealthReport(publishOutputs?.health_report) && (
              <BuildHealthReport report={publishOutputs.health_report} />
            )}

            {/* Product Metrics / Observability */}
            <InitiativeObservabilityCard initiativeId={initiative.id} />

            {/* Project Brain */}
            <Card className="border-border/50">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-display flex items-center gap-2">
                  <Brain className="h-4 w-4 text-muted-foreground" /> Project Brain
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ProjectBrainPanel initiativeId={initiative.id} />
              </CardContent>
            </Card>

            {/* Chain-of-Agents Timeline */}
            <AgentMessagesTimeline initiativeId={initiative.id} />

            {/* Jobs History */}
            {jobs.length > 0 && (
              <Card className="border-border/50">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-display flex items-center gap-2">
                    <Clock className="h-4 w-4 text-muted-foreground" /> Jobs (Rastreabilidade)
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    {jobs.map((job) => {
                      const jobOutputs = getPublishOutputs(job.outputs);
                      return (
                        <div key={job.id} className="space-y-1 text-xs border border-border/30 rounded-lg p-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge
                                variant={job.status === "success" ? "default" : job.status === "failed" ? "destructive" : "secondary"}
                                className="text-[10px]"
                              >
                                {job.status}
                              </Badge>
                              <span className="font-medium">{job.stage}</span>
                              {job.stage === "rework" && (
                                <span className="text-destructive text-[10px]">⟲ rollback</span>
                              )}
                              {job.stage === "publish" && jobOutputs?.repo_url && (
                                <a href={jobOutputs.repo_url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline flex items-center gap-0.5">
                                  Repo <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              )}
                            </div>
                            <div className="flex items-center gap-3 text-muted-foreground">
                              {job.duration_ms && <span className="flex items-center gap-0.5"><Clock className="h-3 w-3" />{(job.duration_ms / 1000).toFixed(1)}s</span>}
                              {job.cost_usd != null && job.cost_usd > 0 && <span className="flex items-center gap-0.5"><DollarSign className="h-3 w-3" />${Number(job.cost_usd).toFixed(4)}</span>}
                              {job.model && <span>{job.model}</span>}
                            </div>
                          </div>
                          {job.status === "failed" && job.error && (
                            <p className="text-[11px] text-destructive font-mono break-words pt-0.5">
                              {job.error.length > 260 ? `${job.error.slice(0, 257)}...` : job.error}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </div>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  className = "",
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-lg p-2.5 text-center ${className || "bg-muted/30"}`}>
      <Icon className="h-4 w-4 mx-auto mb-1 opacity-70" />
      <p className="text-xs font-bold">{value}</p>
      <p className="text-[10px] text-muted-foreground">{label}</p>
    </div>
  );
}

function DiscoverySection({
  icon: Icon,
  title,
  content,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  content: string | null | undefined;
}) {
  if (!content) return null;
  return (
    <div className="space-y-1">
      <h4 className="text-xs font-semibold flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5" /> {title}
      </h4>
      <p className="text-sm text-foreground/90 whitespace-pre-wrap break-words leading-relaxed">{content}</p>
    </div>
  );
}