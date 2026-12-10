import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import {
  DeployErrorParser,
  type DeployErrorSuggestionUnified,
} from "./DeployErrorParser";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Rocket,
  RotateCcw,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";

export interface DeployBuildLogEntry {
  timestamp?: number;
  level?: string;
  text: string;
}

type VercelReadyState =
  | "QUEUED"
  | "INITIALIZING"
  | "BUILDING"
  | "READY"
  | "ERROR"
  | "CANCELED";

interface DeployStatusPollResponse {
  initiative_id?: string;
  deploy_status?: string | null;
  ready_state?: string | null;
  deployment_id?: string | null;
  deploy_url?: string | null;
  health_status?: string | null;
  logs?: unknown;
  error_code?: string | null;
  error_message?: string | null;
  error_suggestions?: unknown;
  auto_repair_triggered?: boolean;
  auto_repair_count?: number;
}

export interface DeployLiveCardProps {
  initiative: {
    id: string;
    organization_id?: string;
    stage_status?: string | null;
    deploy_status?: string | null;
    deploy_url?: string | null;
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
  };
  jobs?: Array<Record<string, unknown>>;
  runningStage?: string | null;
  onTriggerDirectDeploy: () => void;
  onTriggerAutoRepair?: (buildLog?: string) => Promise<void> | void;
  onStatusSettled?: () => void;
}

const POLL_INTERVAL_MS = 4000;
const MAX_BACKOFF_MS = 32000;
const MAX_CONSECUTIVE_POLL_FAILURES = 5;

const BUILD_STEPS: ReadonlyArray<{
  key: Exclude<VercelReadyState, "ERROR" | "CANCELED">;
  label: string;
}> = [
  { key: "QUEUED", label: "Enviando arquivos" },
  { key: "INITIALIZING", label: "Instalando pacotes" },
  { key: "BUILDING", label: "Compilando Vite" },
  { key: "READY", label: "Publicando HTTPS" },
];

function getSafeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLogs(raw: unknown): DeployBuildLogEntry[] {
  if (!raw) return [];

  if (typeof raw === "string") {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
      .map((text) => ({ text }));
  }

  if (isRecord(raw) && Array.isArray(raw.logs)) {
    return normalizeLogs(raw.logs);
  }

  if (!Array.isArray(raw)) return [];

  const entries: DeployBuildLogEntry[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      if (item.trim().length > 0) {
        entries.push({ text: item });
      }
      continue;
    }
    if (isRecord(item)) {
      const textCandidate =
        typeof item.text === "string"
          ? item.text
          : typeof item.message === "string"
            ? item.message
            : typeof item.payload === "string"
              ? item.payload
              : "";
      if (!textCandidate.trim()) continue;
      const timestamp =
        typeof item.timestamp === "number" && Number.isFinite(item.timestamp)
          ? item.timestamp
          : undefined;
      const level = typeof item.level === "string" ? item.level : undefined;
      entries.push({ timestamp, level, text: textCandidate });
    }
  }
  return entries;
}

function normalizeSuggestions(raw: unknown): DeployErrorSuggestionUnified[] {
  if (!Array.isArray(raw)) return [];
  const results: DeployErrorSuggestionUnified[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const errorPattern = typeof item.error_pattern === "string" ? item.error_pattern : null;
    const title = typeof item.title === "string" ? item.title : null;
    const suggestion = typeof item.suggestion === "string" ? item.suggestion : null;
    if (!errorPattern || !title || !suggestion) continue;
    const docUrl = typeof item.doc_url === "string" ? item.doc_url : null;
    const severity =
      item.severity === "error" || item.severity === "warning" || item.severity === "info"
        ? item.severity
        : "error";
    results.push({
      error_pattern: errorPattern,
      title,
      suggestion,
      doc_url: docUrl,
      severity,
    });
  }
  return results;
}

function extractJobErrorSuggestions(
  jobs?: Array<Record<string, unknown>>
): DeployErrorSuggestionUnified[] {
  if (!jobs || jobs.length === 0) return [];
  for (const job of jobs) {
    if (job.stage !== "deploy" && job.stage !== "deploy_vercel") continue;
    if (!isRecord(job.outputs)) continue;
    const parsed = normalizeSuggestions(job.outputs.error_suggestions);
    if (parsed.length > 0) return parsed;
  }
  return [];
}

function normalizeReadyState(raw: string | null | undefined): VercelReadyState | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (
    upper === "QUEUED" ||
    upper === "INITIALIZING" ||
    upper === "BUILDING" ||
    upper === "READY" ||
    upper === "ERROR" ||
    upper === "CANCELED"
  ) {
    return upper;
  }
  return null;
}

function formatLogTimestamp(ts?: number): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  const ms = ts > 1_000_000_000_000 ? ts : ts * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function classifyLogLine(entry: DeployBuildLogEntry): "error" | "warning" | "normal" {
  const lvl = (entry.level || "").toLowerCase();
  if (lvl === "error" || lvl === "fatal" || lvl === "stderr") return "error";
  if (lvl === "warn" || lvl === "warning") return "warning";
  if (
    /\b(error|err!|failed|ts\d{4}|cannot find module|syntaxerror|typeerror|referenceerror|exit code [1-9])\b/i.test(
      entry.text
    )
  ) {
    return "error";
  }
  if (/\b(warn|warning|deprecated)\b/i.test(entry.text)) {
    return "warning";
  }
  return "normal";
}

function getStepState(
  stepIndex: number,
  readyState: VercelReadyState | null,
  effectiveStatus: string | null,
  isDeploying: boolean
): "done" | "active" | "error" | "pending" {
  if (effectiveStatus === "deployed" || readyState === "READY") {
    return "done";
  }
  if (effectiveStatus === "deploy_failed" || readyState === "ERROR" || readyState === "CANCELED") {
    if (stepIndex < 2) return "done";
    if (stepIndex === 2) return "error";
    return "pending";
  }
  if (!isDeploying && !readyState) {
    return "pending";
  }

  let activeIdx = 0;
  if (readyState === "INITIALIZING") activeIdx = 1;
  else if (readyState === "BUILDING") activeIdx = 2;
  else if (readyState === "QUEUED" || !readyState) activeIdx = 0;

  if (stepIndex < activeIdx) return "done";
  if (stepIndex === activeIdx) return "active";
  return "pending";
}

export function DeployLiveCard({
  initiative,
  jobs,
  runningStage,
  onTriggerDirectDeploy,
  onTriggerAutoRepair,
  onStatusSettled,
}: DeployLiveCardProps) {
  const { toast } = useToast();

  const [polledStatus, setPolledStatus] = useState<string | null>(null);
  const [polledReadyState, setPolledReadyState] = useState<VercelReadyState | null>(null);
  const [polledDeploymentId, setPolledDeploymentId] = useState<string | null>(null);
  const [polledUrl, setPolledUrl] = useState<string | null>(null);
  const [polledHealth, setPolledHealth] = useState<string | null>(null);
  const [polledLogs, setPolledLogs] = useState<DeployBuildLogEntry[]>([]);
  const [polledErrorCode, setPolledErrorCode] = useState<string | null>(null);
  const [polledErrorMessage, setPolledErrorMessage] = useState<string | null>(null);
  const [polledSuggestions, setPolledSuggestions] = useState<DeployErrorSuggestionUnified[]>([]);
  const [autoRepairActive, setAutoRepairActive] = useState(false);
  const [autoRepairCount, setAutoRepairCount] = useState<number>(
    initiative.deploy_auto_repair_count ?? 0
  );
  const [isPolling, setIsPolling] = useState(false);
  const [pollFailureCount, setPollFailureCount] = useState(0);
  const [pollPausedByErrors, setPollPausedByErrors] = useState(false);
  const [pollRestartTick, setPollRestartTick] = useState(0);
  const [isRepairingManually, setIsRepairingManually] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [logsToggleOverride, setLogsToggleOverride] = useState<boolean | null>(null);

  const mountedRef = useRef(true);
  const settledKeysRef = useRef<Set<string>>(new Set());
  const polledDeploymentIdRef = useRef<string | null>(null);
  const prevBaseDeployStatusRef = useRef<string | null>(initiative.deploy_status ?? null);
  const logsContainerRef = useRef<HTMLDivElement | null>(null);
  const onStatusSettledRef = useRef(onStatusSettled);
  const toastRef = useRef(toast);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onStatusSettledRef.current = onStatusSettled;
  }, [onStatusSettled]);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  // Reset polled state ONLY when switching initiatives
  useEffect(() => {
    polledDeploymentIdRef.current = null;
    setPolledStatus(null);
    setPolledReadyState(null);
    setPolledDeploymentId(null);
    setPolledUrl(null);
    setPolledHealth(null);
    setPolledLogs([]);
    setPolledErrorCode(null);
    setPolledErrorMessage(null);
    setPolledSuggestions([]);
    setAutoRepairActive(false);
    setAutoRepairCount(0);
    setPollFailureCount(0);
    setPollPausedByErrors(false);
    setLogsToggleOverride(null);
    setCopiedUrl(false);
    setCopiedLogs(false);
  }, [initiative.id]);

  // Keep autoRepairCount in sync with persisted initiative metadata without resetting polling state
  useEffect(() => {
    if (typeof initiative.deploy_auto_repair_count === "number") {
      setAutoRepairCount((prev) => Math.max(prev, initiative.deploy_auto_repair_count ?? 0));
    }
  }, [initiative.deploy_auto_repair_count]);

  // Reset stale polled outcome when a new deployment starts
  useEffect(() => {
    const incomingDeploymentId = initiative.deploy_deployment_id ?? null;
    if (
      incomingDeploymentId &&
      polledDeploymentIdRef.current &&
      incomingDeploymentId !== polledDeploymentIdRef.current
    ) {
      polledDeploymentIdRef.current = incomingDeploymentId;
      setPolledStatus(null);
      setPolledReadyState(null);
      setPolledDeploymentId(incomingDeploymentId);
      setPolledErrorCode(null);
      setPolledErrorMessage(null);
      setPolledSuggestions([]);
      setPollFailureCount(0);
      setPollPausedByErrors(false);
    }
  }, [initiative.deploy_deployment_id]);

  // Clear stale settled result when user triggers a fresh direct deploy
  useEffect(() => {
    if (runningStage === "deploy_vercel") {
      setPolledStatus("deploying");
      setPolledReadyState("QUEUED");
      setPolledErrorCode(null);
      setPolledErrorMessage(null);
      setPolledSuggestions([]);
      setAutoRepairActive(false);
      setPollFailureCount(0);
      setPollPausedByErrors(false);
    }
  }, [runningStage]);

  // Sync if DB transitions from deploying -> settled via Realtime
  useEffect(() => {
    const prev = prevBaseDeployStatusRef.current;
    const next = initiative.deploy_status ?? null;
    prevBaseDeployStatusRef.current = next;
    if (
      prev === "deploying" &&
      (next === "deployed" || next === "deploy_failed") &&
      !autoRepairActive
    ) {
      setPolledStatus(next);
      if (next === "deployed") {
        setPolledReadyState("READY");
      }
    }
  }, [initiative.deploy_status, autoRepairActive]);

  const stageStatus = initiative.stage_status ?? "";
  const baseDeployStatus = initiative.deploy_status ?? null;
  const activeDeploymentId = polledDeploymentId ?? initiative.deploy_deployment_id ?? null;

  const isDeployingBase =
    baseDeployStatus === "deploying" || stageStatus === "deploying";
  const hasPolledSettled =
    !autoRepairActive &&
    (polledStatus === "deployed" || polledStatus === "deploy_failed");

  const shouldPoll = Boolean(
    !hasPolledSettled &&
      !pollPausedByErrors &&
      !isRepairingManually &&
      activeDeploymentId &&
      (isDeployingBase || autoRepairActive)
  );

  // Live polling effect for `deploy-status` every 4000ms with exponential backoff
  useEffect(() => {
    if (!shouldPoll) {
      setIsPolling(false);
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let consecutiveFailures = 0;

    const scheduleNext = (delayMs: number) => {
      if (cancelled || !mountedRef.current) return;
      timerId = setTimeout(() => {
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (cancelled || !mountedRef.current) return;
      setIsPolling(true);
      try {
        const { data, error } =
          await supabase.functions.invoke<DeployStatusPollResponse>("deploy-status", {
            body: {
              initiativeId: initiative.id,
              auto_repair: true,
            },
          });

        if (cancelled || !mountedRef.current) return;

        if (error || !data) {
          throw new Error(error?.message || "Falha ao consultar status do deploy.");
        }

        consecutiveFailures = 0;
        setPollFailureCount(0);
        setPollPausedByErrors(false);

        const nextReadyState = normalizeReadyState(data.ready_state);
        const nextDeploymentId = data.deployment_id ?? activeDeploymentId;
        if (nextDeploymentId) {
          polledDeploymentIdRef.current = nextDeploymentId;
          setPolledDeploymentId(nextDeploymentId);
        }
        if (nextReadyState) {
          setPolledReadyState(nextReadyState);
        }
        if (typeof data.deploy_status === "string") {
          setPolledStatus(data.deploy_status);
        }
        if (typeof data.deploy_url === "string" && data.deploy_url.trim()) {
          setPolledUrl(data.deploy_url);
        }
        if (typeof data.health_status === "string") {
          setPolledHealth(data.health_status);
        }

        const nextLogs = normalizeLogs(data.logs);
        if (nextLogs.length > 0) {
          setPolledLogs(nextLogs);
        }

        if (data.error_code !== undefined) {
          setPolledErrorCode(data.error_code ?? null);
        }
        if (data.error_message !== undefined) {
          setPolledErrorMessage(data.error_message ?? null);
        }
        const nextSuggestions = normalizeSuggestions(data.error_suggestions);
        if (nextSuggestions.length > 0) {
          setPolledSuggestions(nextSuggestions);
        }

        if (typeof data.auto_repair_count === "number") {
          setAutoRepairCount(data.auto_repair_count);
        }

        // If auto-repair was triggered, keep watching for the new redeploy
        if (data.auto_repair_triggered) {
          setAutoRepairActive(true);
          setAutoRepairCount((prev) =>
            typeof data.auto_repair_count === "number"
              ? data.auto_repair_count
              : Math.max(1, prev)
          );
          onStatusSettledRef.current?.();
          scheduleNext(POLL_INTERVAL_MS);
          return;
        }

        // Settle cleanly when build finishes (deployed or deploy_failed)
        if (data.deploy_status === "deployed" || data.deploy_status === "deploy_failed") {
          setAutoRepairActive(false);
          setIsPolling(false);
          const settledKey = `${initiative.id}:${nextDeploymentId || "unknown"}:${data.deploy_status}`;
          if (!settledKeysRef.current.has(settledKey)) {
            settledKeysRef.current.add(settledKey);
            const safeUrl = getSafeHttpsUrl(data.deploy_url ?? initiative.deploy_url);
            if (data.deploy_status === "deployed") {
              toastRef.current({
                title: "🚀 App publicado online!",
                description: safeUrl
                  ? `Disponível em ${safeUrl}`
                  : "Build concluído e publicado com HTTPS.",
              });
            } else {
              toastRef.current({
                variant: "destructive",
                title: "❌ Deploy falhou",
                description:
                  data.error_message ||
                  "Verifique os logs do build ou acione a correção automática com IA.",
              });
            }
            onStatusSettledRef.current?.();
          }
          return;
        }

        // Still deploying — continue polling every 4000ms
        scheduleNext(POLL_INTERVAL_MS);
      } catch {
        if (cancelled || !mountedRef.current) return;
        consecutiveFailures += 1;
        setPollFailureCount(consecutiveFailures);
        if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          setPollPausedByErrors(true);
          setIsPolling(false);
          return;
        }
        const backoffDelay = Math.min(
          POLL_INTERVAL_MS * Math.pow(2, consecutiveFailures - 1),
          MAX_BACKOFF_MS
        );
        scheduleNext(backoffDelay);
      }
    };

    void pollOnce();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      setIsPolling(false);
    };
  }, [
    shouldPoll,
    initiative.id,
    initiative.deploy_url,
    activeDeploymentId,
    pollRestartTick,
  ]);

  const savedLogs = useMemo(
    () => normalizeLogs(initiative.deploy_build_logs),
    [initiative.deploy_build_logs]
  );
  const logs = polledLogs.length > 0 ? polledLogs : savedLogs;

  const jobSuggestions = useMemo(() => extractJobErrorSuggestions(jobs), [jobs]);
  const effectiveSuggestions =
    polledSuggestions.length > 0 ? polledSuggestions : jobSuggestions;

  const effectiveStatus =
    runningStage === "deploy_vercel"
      ? "deploying"
      : polledStatus ??
        baseDeployStatus ??
        (["deploying", "deployed", "deploy_failed"].includes(stageStatus)
          ? stageStatus
          : null);

  const isDeploying =
    effectiveStatus === "deploying" ||
    runningStage === "deploy_vercel" ||
    autoRepairActive;
  const isDeployed = !isDeploying && effectiveStatus === "deployed";
  const isFailed = !isDeploying && effectiveStatus === "deploy_failed";

  const safeDeployUrl = getSafeHttpsUrl(polledUrl ?? initiative.deploy_url);
  const effectiveHealth = polledHealth ?? initiative.health_status ?? null;
  const effectiveErrorCode = polledErrorCode ?? initiative.deploy_error_code ?? null;
  const effectiveErrorMessage =
    polledErrorMessage ?? initiative.deploy_error_message ?? null;

  const plainBuildLog = useMemo(
    () => logs.map((entry) => entry.text).join("\n"),
    [logs]
  );

  // Default terminal open while deploying or on failure; closed when deployed
  const defaultLogsOpen = isDeploying || isFailed;
  const logsOpen = logsToggleOverride ?? defaultLogsOpen;

  // Auto-scroll live build log terminal to newest line while deploying
  useEffect(() => {
    if (!logsOpen || !isDeploying || !logsContainerRef.current) return;
    logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
  }, [logs.length, logsOpen, isDeploying]);

  const shouldRender = Boolean(
    runningStage === "deploy_vercel" ||
      effectiveStatus ||
      activeDeploymentId ||
      safeDeployUrl ||
      ["deploying", "deployed", "deploy_failed"].includes(stageStatus)
  );

  if (!shouldRender) {
    return null;
  }

  const handleCopyUrl = async () => {
    if (!safeDeployUrl) return;
    try {
      await navigator.clipboard.writeText(safeDeployUrl);
      setCopiedUrl(true);
      toast({ title: "URL copiada para a área de transferência" });
      setTimeout(() => {
        if (mountedRef.current) setCopiedUrl(false);
      }, 2000);
    } catch {
      toast({
        variant: "destructive",
        title: "Não foi possível copiar a URL",
        description: safeDeployUrl,
      });
    }
  };

  const handleCopyLogs = async () => {
    if (!plainBuildLog) return;
    try {
      await navigator.clipboard.writeText(plainBuildLog);
      setCopiedLogs(true);
      setTimeout(() => {
        if (mountedRef.current) setCopiedLogs(false);
      }, 2000);
    } catch {
      toast({
        variant: "destructive",
        title: "Não foi possível copiar os logs",
      });
    }
  };

  const handleManualAutoRepair = async () => {
    if (!onTriggerAutoRepair || isRepairingManually) return;
    setIsRepairingManually(true);
    setAutoRepairActive(true);
    setAutoRepairCount((prev) => Math.max(1, prev + 1));
    try {
      await onTriggerAutoRepair(plainBuildLog || effectiveErrorMessage || undefined);
      setPolledStatus("deploying");
      setPolledReadyState("QUEUED");
      setPollPausedByErrors(false);
      setPollFailureCount(0);
      setPollRestartTick((t) => t + 1);
    } catch {
      if (mountedRef.current) {
        setAutoRepairActive(false);
      }
    } finally {
      if (mountedRef.current) {
        setIsRepairingManually(false);
      }
    }
  };

  const handleResumePolling = () => {
    setPollPausedByErrors(false);
    setPollFailureCount(0);
    setPollRestartTick((t) => t + 1);
  };

  const cardToneClass = isDeployed
    ? "border-success/30 bg-success/5"
    : isFailed
      ? "border-destructive/30 bg-destructive/5"
      : isDeploying
        ? "border-warning/30 bg-warning/5"
        : "border-border/50";

  const showProgressStepper = isDeploying || isFailed || polledReadyState !== null;
  const effectiveRepairAttempt = Math.min(2, Math.max(1, autoRepairCount || 1));

  return (
    <Card className={cardToneClass}>
      <CardContent className="p-4 space-y-3.5">
        {/* Header Row */}
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${
                isDeployed
                  ? "bg-success/15 text-success"
                  : isFailed
                    ? "bg-destructive/15 text-destructive"
                    : isDeploying
                      ? "bg-warning/15 text-warning"
                      : "bg-muted/50 text-muted-foreground"
              }`}
            >
              {isDeploying ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : isDeployed ? (
                <Globe className="h-5 w-5" />
              ) : isFailed ? (
                <XCircle className="h-5 w-5" />
              ) : (
                <Cloud className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm font-semibold text-foreground">
                  {isDeployed && "App publicado online"}
                  {isFailed && "Deploy falhou"}
                  {isDeploying && "Publicando app na nuvem..."}
                  {!isDeployed && !isFailed && !isDeploying && `Deploy: ${effectiveStatus || "pendente"}`}
                </p>
                {initiative.deploy_mode === "direct" && (
                  <Badge variant="outline" className="text-[10px] gap-1 font-normal">
                    <Cloud className="h-2.5 w-2.5" />
                    Managed Cloud
                  </Badge>
                )}
                {autoRepairActive && (
                  <Badge
                    variant="outline"
                    className="text-[10px] gap-1 border-amber-500/40 bg-amber-500/15 text-amber-400 animate-pulse"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    Auto-repair IA em andamento (tentativa {effectiveRepairAttempt}/2)...
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {initiative.deploy_target
                  ? `Destino: ${initiative.deploy_target}`
                  : "Build gerenciado em nuvem (sem GitHub)"}
                {activeDeploymentId ? ` • ID ${activeDeploymentId.slice(0, 12)}` : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isPolling && (
              <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-warning animate-ping" />
                ao vivo
              </span>
            )}
            <Badge
              variant={
                isDeployed
                  ? "default"
                  : isFailed
                    ? "destructive"
                    : "secondary"
              }
              className="text-[10px] uppercase tracking-wide"
            >
              {polledReadyState && isDeploying
                ? polledReadyState
                : effectiveStatus || stageStatus}
            </Badge>
          </div>
        </div>

        {/* 4-Step Live Build Progress Indicator */}
        {showProgressStepper && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {BUILD_STEPS.map((step, index) => {
              const state = getStepState(
                index,
                polledReadyState,
                effectiveStatus,
                isDeploying
              );
              const tone =
                state === "done"
                  ? "border-success/40 bg-success/10 text-success"
                  : state === "active"
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : state === "error"
                      ? "border-destructive/50 bg-destructive/10 text-destructive"
                      : "border-border/40 bg-muted/20 text-muted-foreground";

              return (
                <div
                  key={step.key}
                  className={`rounded-md border px-2.5 py-2 flex items-center gap-2 transition-colors ${tone}`}
                >
                  <div className="shrink-0">
                    {state === "done" && <CheckCircle2 className="h-3.5 w-3.5" />}
                    {state === "active" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {state === "error" && <XCircle className="h-3.5 w-3.5" />}
                    {state === "pending" && (
                      <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-current text-[9px] font-semibold">
                        {index + 1}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium leading-tight truncate">
                      {step.label}
                    </p>
                    <p className="text-[9px] opacity-75 font-mono leading-tight">
                      {step.key}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Polling Paused Warning */}
        {pollPausedByErrors && isDeploying && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
            <span className="flex items-center gap-2 text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Falha temporária ao sincronizar logs ({pollFailureCount} tentativas).
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1.5"
              onClick={handleResumePolling}
            >
              <RefreshCw className="h-3 w-3" />
              Atualizar status
            </Button>
          </div>
        )}

        {/* Deployed Online Actions */}
        {isDeployed && (
          <div className="rounded-md border border-success/30 bg-background/60 p-3 space-y-2.5">
            {safeDeployUrl && (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <a
                  href={safeDeployUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs sm:text-sm font-mono text-primary hover:underline flex items-center gap-1.5 min-w-0 truncate"
                >
                  <Globe className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{safeDeployUrl}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              {safeDeployUrl && (
                <a href={safeDeployUrl} target="_blank" rel="noopener noreferrer">
                  <Button size="sm" className="gap-1.5 text-xs">
                    <ExternalLink className="h-3.5 w-3.5" />
                    Abrir App Online
                  </Button>
                </a>
              )}
              {safeDeployUrl && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={() => void handleCopyUrl()}
                >
                  {copiedUrl ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedUrl ? "Copiado" : "Copiar URL"}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="gap-1.5 text-xs"
                onClick={onTriggerDirectDeploy}
                disabled={Boolean(runningStage)}
              >
                {runningStage === "deploy_vercel" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Rocket className="h-3.5 w-3.5" />
                )}
                Redeploy (1 clique)
              </Button>
            </div>
          </div>
        )}

        {/* Failed State — Error Parser + AI Auto-Repair & Retry */}
        {isFailed && (
          <div className="space-y-3">
            {(effectiveErrorCode || effectiveErrorMessage || effectiveSuggestions.length > 0) && (
              <DeployErrorParser
                errorSuggestions={
                  effectiveSuggestions.length > 0 ? effectiveSuggestions : undefined
                }
                errorCode={effectiveErrorCode}
                errorMessage={effectiveErrorMessage}
                buildLog={plainBuildLog || undefined}
              />
            )}
            <div className="flex items-center gap-2 flex-wrap">
              {onTriggerAutoRepair && (
                <Button
                  size="sm"
                  className="gap-1.5 text-xs"
                  onClick={() => void handleManualAutoRepair()}
                  disabled={Boolean(runningStage) || isRepairingManually}
                >
                  {isRepairingManually ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {isRepairingManually
                    ? "Corrigindo com IA..."
                    : "Corrigir com IA & Redeploy"}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 text-xs"
                onClick={onTriggerDirectDeploy}
                disabled={Boolean(runningStage) || isRepairingManually}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Tentar novamente
              </Button>
            </div>
          </div>
        )}

        {/* Collapsible Live Build Log Terminal */}
        {(logs.length > 0 || isDeploying) && (
          <div className="rounded-md border border-border/60 overflow-hidden bg-zinc-950/90">
            <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900/90 border-b border-zinc-800">
              <button
                type="button"
                onClick={() => setLogsToggleOverride(!logsOpen)}
                className="flex items-center gap-2 text-xs font-medium text-zinc-200 hover:text-white transition-colors"
              >
                <Terminal className="h-3.5 w-3.5 text-primary" />
                <span>
                  Logs do build{logs.length > 0 ? ` (${logs.length} linhas)` : ""}
                </span>
                {logsOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                )}
              </button>
              {logs.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[10px] text-zinc-300 hover:text-white hover:bg-zinc-800 gap-1"
                  onClick={() => void handleCopyLogs()}
                >
                  {copiedLogs ? (
                    <Check className="h-3 w-3 text-success" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedLogs ? "Copiado" : "Copiar"}
                </Button>
              )}
            </div>

            {logsOpen && (
              <div
                ref={logsContainerRef}
                className="p-3 max-h-64 overflow-y-auto font-mono text-[11px] leading-relaxed space-y-0.5 text-zinc-200"
              >
                {logs.length === 0 ? (
                  <p className="text-zinc-400 italic flex items-center gap-2">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Aguardando logs do servidor de build...
                  </p>
                ) : (
                  logs.map((entry, idx) => {
                    const kind = classifyLogLine(entry);
                    const timeStr = formatLogTimestamp(entry.timestamp);
                    const lineTone =
                      kind === "error"
                        ? "text-red-400 bg-red-950/40 px-1.5 py-0.5 rounded"
                        : kind === "warning"
                          ? "text-amber-300"
                          : "text-zinc-200";
                    return (
                      <div
                        key={`${entry.timestamp ?? idx}-${idx}`}
                        className={`whitespace-pre-wrap break-words ${lineTone}`}
                      >
                        {timeStr && (
                          <span className="text-zinc-500 mr-2 select-none">
                            [{timeStr}]
                          </span>
                        )}
                        <span>{entry.text}</span>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {/* Health + Timestamps Footer */}
        <div className="flex items-center gap-3 flex-wrap pt-0.5">
          {effectiveHealth && (
            <Badge
              variant={
                effectiveHealth === "healthy"
                  ? "default"
                  : effectiveHealth === "unhealthy"
                    ? "destructive"
                    : "secondary"
              }
              className="text-[10px]"
            >
              Health: {effectiveHealth}
            </Badge>
          )}
          {initiative.deployed_at && (
            <span className="text-[10px] text-muted-foreground">
              Publicado: {new Date(initiative.deployed_at).toLocaleString()}
            </span>
          )}
          {initiative.last_deploy_check_at && (
            <span className="text-[10px] text-muted-foreground">
              Última verificação:{" "}
              {new Date(initiative.last_deploy_check_at).toLocaleString()}
            </span>
          )}
          {initiative.commit_hash && (
            <span className="text-[10px] text-muted-foreground font-mono">
              {initiative.commit_hash.slice(0, 7)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
