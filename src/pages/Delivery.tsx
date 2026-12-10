import { useState, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AppLayout } from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOneClickDelivery } from "@/hooks/useOneClickDelivery";
import { useOrg } from "@/contexts/OrgContext";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import {
  Rocket,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Shield,
  ArrowRight,
  RotateCcw,
  Eye,
  Gauge,
  Loader2,
  XCircle,
  Clock,
  Terminal,
  Globe,
} from "lucide-react";

type IconComponent = ComponentType<{ className?: string }>;

interface DeliveryOverviewItem {
  initiative_id: string;
  title?: string | null;
  stage_status?: string | null;
  readiness_score: number;
  is_ready: boolean;
  blocker_count: number;
  deploy_url?: string | null;
}

interface DeliveryBlocker {
  description?: string;
  remediation_hint?: string;
}

interface DeliveryFrictionSignal {
  severity?: string;
  description?: string;
  remediation_hint?: string;
}

interface DeliveryDetail {
  readiness?: {
    is_ready?: boolean;
    deploy_readiness_score?: number;
    validation_gate_score?: number;
    blocker_score?: number;
    readiness_rationale?: string;
    blockers?: DeliveryBlocker[];
  };
  assurance?: {
    deploy_confidence_score?: number;
    delivery_assurance_quality_score?: number;
    deploy_success_clarity_score?: number;
    one_click_friction_score?: number;
    final_mile_coherence_score?: number;
    confidence_rationale?: string;
  };
  outputs?: {
    deploy_url?: string | null;
    preview_url?: string | null;
    repo_url?: string | null;
    output_accessibility_score?: number;
    delivery_visibility_score?: number;
  };
  handoff?: {
    handoff_label?: string;
  };
  recovery?: {
    recovery_state?: string;
    rollback_available?: boolean;
    recovery_readiness_score?: number;
    recovery_rationale?: string;
    recovery_action_label?: string;
  };
  friction?: {
    signals?: DeliveryFrictionSignal[];
  };
  summary?: string;
  next_action?: string;
}

interface DeployEngineResponse {
  initiative_id?: string;
  deploy_status?: "deploying" | "deployed" | "deploy_failed" | string;
  deployment_id?: string | null;
  deploy_url?: string | null;
  ready_state?: string | null;
  health_status?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

const DEPLOYABLE_STAGES = new Set<string>([
  "ready_to_publish",
  "build_repaired",
  "published",
  "deployed",
  "deploy_failed",
  "runtime_active",
  "completed",
]);

const stateIcons: Record<string, IconComponent> = {
  deployed: CheckCircle2,
  ready: Rocket,
  blocked: AlertTriangle,
  failed: XCircle,
  deploying: Loader2,
  not_started: Clock,
};

const stateColors: Record<string, string> = {
  deployed: "text-green-400",
  ready: "text-primary",
  blocked: "text-destructive",
  failed: "text-destructive",
  deploying: "text-amber-400",
  not_started: "text-muted-foreground",
};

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

export default function Delivery() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { currentOrg } = useOrg();
  const { toast } = useToast();
  const { overview, explain } = useOneClickDelivery();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [deployingIds, setDeployingIds] = useState<Record<string, boolean>>({});
  const [localDeployUrls, setLocalDeployUrls] = useState<Record<string, string>>({});
  const [localStatuses, setLocalStatuses] = useState<Record<string, string>>({});

  const items: DeliveryOverviewItem[] = Array.isArray(overview.data)
    ? (overview.data as DeliveryOverviewItem[])
    : [];

  const readyCount = items.filter((i) => i.is_ready).length;
  const blockedCount = items.filter((i) => i.blocker_count > 0).length;
  const deployedCount = items.filter(
    (i) => Boolean(localDeployUrls[i.initiative_id] || i.deploy_url)
  ).length;

  const selectedItem = selectedId
    ? items.find((i) => i.initiative_id === selectedId) ?? null
    : null;

  const loadDetail = async (id: string) => {
    setSelectedId(id);
    setActiveTab("detail");
    setLoadingDetail(true);
    try {
      const data = (await explain(id)) as DeliveryDetail | null;
      setDetail(data ?? null);
    } catch {
      setDetail(null);
    }
    setLoadingDetail(false);
  };

  const handleDirectDeploy = async (
    initiativeId: string,
    title?: string | null
  ) => {
    if (!currentOrg?.id || deployingIds[initiativeId]) return;

    setDeployingIds((prev) => ({ ...prev, [initiativeId]: true }));
    setLocalStatuses((prev) => ({ ...prev, [initiativeId]: "deploying" }));

    try {
      const { data, error } =
        await supabase.functions.invoke<DeployEngineResponse>(
          "initiative-deploy-engine",
          {
            body: {
              initiativeId,
              organizationId: currentOrg.id,
              deploy_mode: "direct",
              deploy_target: "vercel",
              auto_repair: true,
            },
          }
        );

      if (error) {
        let message = error.message || "Erro ao iniciar deploy gerenciado.";
        const ctx = (
          error as { context?: { json?: () => Promise<{ error?: string }> } }
        ).context;
        if (ctx && typeof ctx.json === "function") {
          const errJson = await ctx.json().catch(() => null);
          if (errJson?.error) message = errJson.error;
        }
        throw new Error(message);
      }

      const deployStatus = data?.deploy_status ?? "deploying";
      setLocalStatuses((prev) => ({ ...prev, [initiativeId]: deployStatus }));

      const safeUrl = getSafeHttpsUrl(data?.deploy_url);
      if (safeUrl) {
        setLocalDeployUrls((prev) => ({ ...prev, [initiativeId]: safeUrl }));
      }

      const suffix = title ? ` (${title})` : "";

      if (deployStatus === "deploy_failed") {
        toast({
          variant: "destructive",
          title: `❌ Deploy falhou${suffix}`,
          description:
            data?.error_message ||
            "Abra os detalhes do projeto para inspecionar os logs e corrigir com IA.",
        });
      } else if (deployStatus === "deployed") {
        toast({
          title: `🚀 App publicado online${suffix}!`,
          description: safeUrl
            ? `Disponível em ${safeUrl}`
            : "Deploy concluído com sucesso na nuvem.",
        });
      } else {
        toast({
          title: `🚀 Build iniciado na nuvem${suffix}!`,
          description:
            "Abra o projeto para acompanhar o progresso e os logs do build ao vivo.",
        });
      }

      await queryClient.invalidateQueries({
        queryKey: ["one-click-delivery-overview"],
      });
      await queryClient.invalidateQueries({ queryKey: ["initiatives"] });

      if (selectedId === initiativeId) {
        void loadDetail(initiativeId);
      }
    } catch (err: unknown) {
      setLocalStatuses((prev) => ({ ...prev, [initiativeId]: "deploy_failed" }));
      const message =
        err instanceof Error ? err.message : "Não foi possível iniciar o deploy.";
      toast({
        variant: "destructive",
        title: "Erro ao publicar",
        description: message,
      });
    } finally {
      setDeployingIds((prev) => {
        const next = { ...prev };
        delete next[initiativeId];
        return next;
      });
    }
  };

  const selectedSafeDeployUrl = getSafeHttpsUrl(
    (selectedId ? localDeployUrls[selectedId] : null) ??
      detail?.outputs?.deploy_url ??
      selectedItem?.deploy_url
  );
  const selectedStatus = selectedId
    ? localStatuses[selectedId] ?? selectedItem?.stage_status ?? null
    : null;
  const selectedIsDeploying = Boolean(
    selectedId &&
      (deployingIds[selectedId] || selectedStatus === "deploying")
  );
  const selectedIsRedeploy = Boolean(
    selectedSafeDeployUrl ||
      selectedStatus === "deployed" ||
      selectedStatus === "deploy_failed"
  );
  const selectedCanDeploy = Boolean(
    selectedId &&
      currentOrg?.id &&
      (detail?.readiness?.is_ready ||
        selectedItem?.is_ready ||
        (selectedItem?.stage_status &&
          DEPLOYABLE_STAGES.has(selectedItem.stage_status)) ||
        selectedSafeDeployUrl)
  );

  return (
    <AppLayout>
      <div className="p-6 space-y-6 max-w-7xl mx-auto">
        {/* Header */}
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Rocket className="h-6 w-6 text-primary" /> One-Click Delivery
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Governed, confidence-aware delivery from validated code to deployed
            software — direto na nuvem gerenciada, sem precisar de GitHub.
          </p>
        </div>

        {/* Summary Cards */}
        <div className="grid gap-4 md:grid-cols-4">
          <SummaryCard label="Total Initiatives" value={items.length} icon={Eye} />
          <SummaryCard
            label="Ready to Deploy"
            value={readyCount}
            icon={CheckCircle2}
            color="text-green-400"
          />
          <SummaryCard
            label="Blocked"
            value={blockedCount}
            icon={AlertTriangle}
            color="text-destructive"
          />
          <SummaryCard
            label="Deployed"
            value={deployedCount}
            icon={Rocket}
            color="text-primary"
          />
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="overview" className="text-xs gap-1">
              <Eye className="h-3 w-3" /> Overview
            </TabsTrigger>
            <TabsTrigger value="detail" className="text-xs gap-1">
              <Gauge className="h-3 w-3" /> Detail
            </TabsTrigger>
          </TabsList>

          {/* Overview Tab */}
          <TabsContent value="overview" className="mt-4">
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {items.map((item) => {
                const effectiveUrl = getSafeHttpsUrl(
                  localDeployUrls[item.initiative_id] ?? item.deploy_url
                );
                const effectiveStatus =
                  localStatuses[item.initiative_id] ?? item.stage_status ?? "";
                const isDeploying = Boolean(
                  deployingIds[item.initiative_id] ||
                    effectiveStatus === "deploying"
                );
                const isRedeploy = Boolean(
                  effectiveUrl ||
                    effectiveStatus === "deployed" ||
                    effectiveStatus === "deploy_failed"
                );
                const canDeploy = Boolean(
                  currentOrg?.id &&
                    (item.is_ready ||
                      DEPLOYABLE_STAGES.has(effectiveStatus) ||
                      Boolean(effectiveUrl))
                );

                const stateKey = isDeploying
                  ? "deploying"
                  : effectiveStatus === "deploy_failed"
                    ? "failed"
                    : effectiveUrl
                      ? "deployed"
                      : item.is_ready
                        ? "ready"
                        : item.blocker_count > 0
                          ? "blocked"
                          : "not_started";
                const Icon = stateIcons[stateKey] ?? Clock;
                const color = stateColors[stateKey] ?? stateColors.not_started;

                return (
                  <Card
                    key={item.initiative_id}
                    className="border-border/50 cursor-pointer hover:border-primary/30 transition-colors flex flex-col justify-between"
                    onClick={() => void loadDetail(item.initiative_id)}
                  >
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center justify-between gap-2">
                        <span className="truncate">
                          {item.title || item.initiative_id}
                        </span>
                        <Icon
                          className={`h-4 w-4 shrink-0 ${color} ${
                            isDeploying ? "animate-spin" : ""
                          }`}
                        />
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">Readiness</span>
                          <span className="font-mono">
                            {Math.round(item.readiness_score * 100)}%
                          </span>
                        </div>
                        <Progress
                          value={item.readiness_score * 100}
                          className="h-1.5"
                        />
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isDeploying && (
                          <Badge className="text-[10px] bg-amber-500/20 text-amber-400 border-amber-500/30">
                            Building na nuvem...
                          </Badge>
                        )}
                        {!isDeploying && effectiveStatus === "deploy_failed" && (
                          <Badge variant="destructive" className="text-[10px]">
                            Deploy Failed
                          </Badge>
                        )}
                        {!isDeploying && item.blocker_count > 0 && !effectiveUrl && (
                          <Badge variant="destructive" className="text-[10px]">
                            {item.blocker_count} blocker(s)
                          </Badge>
                        )}
                        {!isDeploying && effectiveUrl && (
                          <Badge className="text-[10px] bg-primary/20 text-primary">
                            Deployed
                          </Badge>
                        )}
                        {!isDeploying && item.is_ready && !effectiveUrl && (
                          <Badge className="text-[10px] bg-green-500/20 text-green-400">
                            Ready
                          </Badge>
                        )}
                      </div>

                      {/* Direct 1-click deploy & live logs action row */}
                      <div
                        className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-border/40"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button
                          size="sm"
                          variant={isRedeploy ? "secondary" : "default"}
                          className="h-7 px-2.5 text-xs gap-1.5"
                          disabled={isDeploying || !canDeploy}
                          title={
                            canDeploy
                              ? "Publicar direto na nuvem gerenciada (sem GitHub)"
                              : "Conclua a validação antes de publicar"
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDirectDeploy(
                              item.initiative_id,
                              item.title
                            );
                          }}
                        >
                          {isDeploying ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : isRedeploy ? (
                            <RotateCcw className="h-3 w-3" />
                          ) : (
                            <Rocket className="h-3 w-3" />
                          )}
                          {isDeploying
                            ? "Publicando..."
                            : isRedeploy
                              ? "🔄 Redeploy"
                              : "🚀 Publicar (1 clique)"}
                        </Button>

                        {effectiveUrl && (
                          <a
                            href={effectiveUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-xs gap-1"
                            >
                              <Globe className="h-3 w-3" />
                              App
                              <ExternalLink className="h-2.5 w-2.5" />
                            </Button>
                          </a>
                        )}

                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs gap-1 ml-auto text-muted-foreground hover:text-foreground"
                          title="Abrir projeto para acompanhar logs ao vivo"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/builder/projects/${item.initiative_id}`);
                          }}
                        >
                          <Terminal className="h-3 w-3" />
                          Logs
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
              {items.length === 0 && (
                <div className="col-span-full text-center py-12 text-muted-foreground text-sm">
                  No initiatives found. Create an initiative to get started.
                </div>
              )}
            </div>
          </TabsContent>

          {/* Detail Tab */}
          <TabsContent value="detail" className="mt-4">
            {!selectedId && (
              <div className="text-center py-12 text-muted-foreground text-sm">
                Select an initiative from the Overview tab to see delivery
                details.
              </div>
            )}
            {loadingDetail && (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            )}
            {detail && !loadingDetail && selectedId && (
              <div className="space-y-4">
                {/* Detail Tab Header — Direct 1-Click Deploy + Live URL + Build Logs */}
                <Card className="border-border/50">
                  <CardContent className="py-4 flex items-center justify-between gap-4 flex-wrap">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-base font-semibold truncate">
                          {selectedItem?.title || selectedId}
                        </h2>
                        {selectedStatus && (
                          <Badge variant="outline" className="text-[10px]">
                            {selectedStatus}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Publicação direta gerenciada na nuvem (zero-GitHub) com
                        logs de build ao vivo.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Button
                        size="sm"
                        disabled={selectedIsDeploying || !selectedCanDeploy}
                        className="gap-1.5"
                        onClick={() =>
                          void handleDirectDeploy(selectedId, selectedItem?.title)
                        }
                      >
                        {selectedIsDeploying ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : selectedIsRedeploy ? (
                          <RotateCcw className="h-3.5 w-3.5" />
                        ) : (
                          <Rocket className="h-3.5 w-3.5" />
                        )}
                        {selectedIsDeploying
                          ? "Publicando..."
                          : selectedIsRedeploy
                            ? "🔄 Redeploy"
                            : "🚀 Publicar (1 clique)"}
                      </Button>

                      {selectedSafeDeployUrl && (
                        <a
                          href={selectedSafeDeployUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <Button size="sm" variant="outline" className="gap-1.5">
                            <Globe className="h-3.5 w-3.5" />
                            Abrir App Online
                            <ExternalLink className="h-3 w-3" />
                          </Button>
                        </a>
                      )}

                      <Button
                        size="sm"
                        variant="secondary"
                        className="gap-1.5"
                        onClick={() => navigate(`/builder/projects/${selectedId}`)}
                      >
                        <Terminal className="h-3.5 w-3.5" />
                        Ver Logs ao Vivo
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                {/* Readiness & Assurance */}
                <div className="grid gap-4 md:grid-cols-2">
                  <Card className="border-border/50">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2">
                        <Shield className="h-4 w-4" /> Deploy Readiness
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <MetricBar
                        label="Readiness"
                        value={detail.readiness?.deploy_readiness_score}
                      />
                      <MetricBar
                        label="Validation Gate"
                        value={detail.readiness?.validation_gate_score}
                      />
                      <MetricBar
                        label="Blockers"
                        value={detail.readiness?.blocker_score}
                        invert
                      />
                      <p className="text-xs text-muted-foreground mt-2">
                        {detail.readiness?.readiness_rationale}
                      </p>
                      {(detail.readiness?.blockers?.length ?? 0) > 0 && (
                        <div className="mt-2 space-y-1">
                          {detail.readiness?.blockers?.map((b, i) => (
                            <div key={i} className="flex items-start gap-2 text-xs">
                              <AlertTriangle className="h-3 w-3 text-destructive shrink-0 mt-0.5" />
                              <div>
                                <span className="font-medium">
                                  {b.description}
                                </span>
                                <span className="text-muted-foreground block">
                                  {b.remediation_hint}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <Card className="border-border/50">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2">
                        <Gauge className="h-4 w-4" /> Deploy Assurance
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <MetricBar
                        label="Confidence"
                        value={detail.assurance?.deploy_confidence_score}
                      />
                      <MetricBar
                        label="Assurance Quality"
                        value={detail.assurance?.delivery_assurance_quality_score}
                      />
                      <MetricBar
                        label="Success Clarity"
                        value={detail.assurance?.deploy_success_clarity_score}
                      />
                      <MetricBar
                        label="Friction"
                        value={detail.assurance?.one_click_friction_score}
                        invert
                      />
                      <MetricBar
                        label="Final Mile"
                        value={detail.assurance?.final_mile_coherence_score}
                      />
                      <p className="text-xs text-muted-foreground mt-2">
                        {detail.assurance?.confidence_rationale}
                      </p>
                    </CardContent>
                  </Card>
                </div>

                {/* Outputs & Recovery */}
                <div className="grid gap-4 md:grid-cols-2">
                  <Card className="border-border/50">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2">
                        <ExternalLink className="h-4 w-4" /> Delivery Outputs
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <OutputRow
                        label="Deploy URL"
                        value={selectedSafeDeployUrl ?? detail.outputs?.deploy_url}
                      />
                      <OutputRow
                        label="Preview URL"
                        value={detail.outputs?.preview_url}
                      />
                      <OutputRow
                        label="Repo URL"
                        value={detail.outputs?.repo_url}
                      />
                      <div className="flex items-center justify-between text-xs mt-2">
                        <span className="text-muted-foreground">Handoff</span>
                        <Badge variant="outline" className="text-[10px]">
                          {detail.handoff?.handoff_label}
                        </Badge>
                      </div>
                      <MetricBar
                        label="Accessibility"
                        value={detail.outputs?.output_accessibility_score}
                      />
                      <MetricBar
                        label="Visibility"
                        value={detail.outputs?.delivery_visibility_score}
                      />
                    </CardContent>
                  </Card>

                  <Card className="border-border/50">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2">
                        <RotateCcw className="h-4 w-4" /> Recovery & Rollback
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">
                          Recovery State
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {detail.recovery?.recovery_state}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">
                          Rollback Available
                        </span>
                        <span>
                          {detail.recovery?.rollback_available ? "✅ Yes" : "❌ No"}
                        </span>
                      </div>
                      <MetricBar
                        label="Recovery Readiness"
                        value={detail.recovery?.recovery_readiness_score}
                      />
                      <p className="text-xs text-muted-foreground mt-2">
                        {detail.recovery?.recovery_rationale}
                      </p>
                      <p className="text-xs font-medium mt-1">
                        {detail.recovery?.recovery_action_label}
                      </p>
                    </CardContent>
                  </Card>
                </div>

                {/* Friction */}
                {(detail.friction?.signals?.length ?? 0) > 0 && (
                  <Card className="border-border/50">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4" /> Delivery Friction
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-2">
                        {detail.friction?.signals?.map((s, i) => (
                          <div key={i} className="flex items-start gap-2 text-xs">
                            <AlertTriangle
                              className={`h-3 w-3 shrink-0 mt-0.5 ${
                                s.severity === "high"
                                  ? "text-destructive"
                                  : "text-yellow-400"
                              }`}
                            />
                            <div>
                              <span className="font-medium">
                                {s.description}
                              </span>
                              <span className="text-muted-foreground block">
                                {s.remediation_hint}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                )}

                {/* Summary */}
                <Card className="border-primary/30 bg-primary/5">
                  <CardContent className="py-4">
                    <div className="flex items-center justify-between gap-4 flex-wrap">
                      <div>
                        <p className="text-sm font-medium">{detail.summary}</p>
                        <p className="text-xs text-muted-foreground mt-1">
                          Next: {detail.next_action}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() =>
                            navigate(`/builder/projects/${selectedId}`)
                          }
                        >
                          <Terminal className="h-3.5 w-3.5" />
                          Logs ao Vivo
                        </Button>
                        <Button
                          size="sm"
                          disabled={selectedIsDeploying || !selectedCanDeploy}
                          className="gap-1.5"
                          onClick={() =>
                            void handleDirectDeploy(
                              selectedId,
                              selectedItem?.title
                            )
                          }
                        >
                          {selectedIsDeploying ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Rocket className="h-3.5 w-3.5" />
                          )}
                          {selectedIsDeploying
                            ? "Publicando..."
                            : selectedIsRedeploy
                              ? "🔄 Redeploy"
                              : "🚀 Publicar (1 clique)"}
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}

function SummaryCard({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string;
  value: number;
  icon: IconComponent;
  color?: string;
}) {
  return (
    <Card className="border-border/50">
      <CardContent className="py-4 flex items-center gap-3">
        <Icon className={`h-5 w-5 ${color ?? "text-muted-foreground"}`} />
        <div>
          <p className="text-2xl font-bold">{value}</p>
          <p className="text-xs text-muted-foreground">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function MetricBar({
  label,
  value,
  invert = false,
}: {
  label: string;
  value?: number;
  invert?: boolean;
}) {
  const pct = Math.round((value ?? 0) * 100);
  const color = invert
    ? pct > 30
      ? "text-destructive"
      : pct > 10
        ? "text-yellow-400"
        : "text-green-400"
    : pct > 70
      ? "text-green-400"
      : pct > 40
        ? "text-yellow-400"
        : "text-destructive";
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-mono font-medium ${color}`}>{pct}%</span>
    </div>
  );
}

function OutputRow({ label, value }: { label: string; value?: string | null }) {
  const safeUrl = getSafeHttpsUrl(value);
  return (
    <div className="flex items-center justify-between text-xs">
      <span className="text-muted-foreground">{label}</span>
      {safeUrl ? (
        <a
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline flex items-center gap-1 truncate max-w-48"
        >
          <ExternalLink className="h-3 w-3 shrink-0" />
          <span className="truncate">{safeUrl}</span>
        </a>
      ) : (
        <span className="text-muted-foreground italic">—</span>
      )}
    </div>
  );
}
