import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AppLayout } from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { motion } from "framer-motion";
import {
  DollarSign,
  Zap,
  FileText,
  Cpu,
  AlertTriangle,
  Settings,
  TrendingUp,
  CheckCircle2,
  Crown,
  Rocket,
  Coins,
  CreditCard,
  ExternalLink,
  History,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  LineChart,
  Line,
} from "recharts";
import { useOrgUsage } from "@/hooks/useOrgUsage";
import {
  CREDIT_PACK_OPTIONS,
  useProductPlans,
  type BillingAccount,
  type BillingInterval,
  type CreditLedgerEntry,
  type CreditPackId,
  type ProductPlan,
} from "@/hooks/useProductPlans";

const tooltipStyle = {
  backgroundColor: "hsl(225, 22%, 11%)",
  border: "1px solid hsl(225, 15%, 18%)",
  borderRadius: "8px",
  color: "hsl(210, 20%, 92%)",
  fontSize: "12px",
};

const STAGE_LABELS: Record<string, string> = {
  discovery: "Discovery",
  squad_formation: "Squad",
  planning: "Planning",
  execution: "Execução",
  validation: "Validação",
  publish: "Publish",
  rework: "Rework",
  reject: "Rejeição",
};

const STAGE_COLORS: Record<string, string> = {
  discovery: "hsl(270, 60%, 60%)",
  squad_formation: "hsl(210, 100%, 52%)",
  planning: "hsl(38, 92%, 50%)",
  execution: "hsl(160, 84%, 39%)",
  validation: "hsl(200, 80%, 50%)",
  publish: "hsl(160, 60%, 45%)",
  rework: "hsl(0, 72%, 51%)",
  reject: "hsl(0, 50%, 40%)",
};

const LEDGER_REASON_LABELS: Record<string, string> = {
  credit_pack_purchase: "Compra de pacote de créditos",
  monthly_plan_allowance: "Renovação mensal do plano",
  charge_refunded: "Estorno / reembolso de cobrança",
};

const item = { hidden: { opacity: 0, y: 20 }, show: { opacity: 1, y: 0 } };
const container = { hidden: {}, show: { transition: { staggerChildren: 0.07 } } };

function formatPtBrDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatPtBrDateShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function BillingStatusBadges({ billingAccount }: { billingAccount: BillingAccount | null }) {
  if (!billingAccount) return null;

  const status = String(billingAccount.billing_status || "").toLowerCase();
  const riskFlag = billingAccount.risk_flag
    ? String(billingAccount.risk_flag).toLowerCase()
    : null;

  const renderStatusBadge = () => {
    switch (status) {
      case "active":
        return (
          <Badge variant="outline" className="border-success/50 text-success text-[10px]">
            Ativa
          </Badge>
        );
      case "trialing":
        return (
          <Badge variant="outline" className="border-primary/50 text-primary text-[10px]">
            Trial
          </Badge>
        );
      case "past_due":
        return (
          <Badge variant="destructive" className="text-[10px]">
            Pagamento Pendente
          </Badge>
        );
      case "canceled":
      case "unpaid":
        return (
          <Badge variant="destructive" className="text-[10px]">
            {status === "canceled" ? "Cancelada" : "Não Pago"}
          </Badge>
        );
      default:
        return status ? (
          <Badge variant="secondary" className="text-[10px]">
            {status}
          </Badge>
        ) : null;
    }
  };

  const renderRiskBadge = () => {
    switch (riskFlag) {
      case "disputed":
        return (
          <Badge variant="destructive" className="text-[10px]">
            <ShieldAlert className="h-3 w-3 mr-1" /> Em Disputa
          </Badge>
        );
      case "fraud_warning":
        return (
          <Badge variant="destructive" className="text-[10px]">
            <ShieldAlert className="h-3 w-3 mr-1" /> Alerta de Fraude
          </Badge>
        );
      case "refunded":
        return (
          <Badge variant="outline" className="border-warning/50 text-warning text-[10px]">
            Reembolsado
          </Badge>
        );
      default:
        return null;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {renderStatusBadge()}
      {billingAccount.cancel_at_period_end && status !== "canceled" && (
        <Badge variant="outline" className="border-warning/50 text-warning text-[10px]">
          Cancela ao fim do período
        </Badge>
      )}
      {renderRiskBadge()}
    </div>
  );
}

interface PlansSectionProps {
  plans: ProductPlan[];
  currentPlan: ProductPlan | undefined;
  billingAccount: BillingAccount | null;
  interval: BillingInterval;
  onIntervalChange: (interval: BillingInterval) => void;
  onStartCheckout: (planId: string, interval: BillingInterval) => void;
  onBuyCreditPack: (packId: CreditPackId) => void;
  onOpenPortal: () => void;
  checkoutPendingPlanId: string | null;
  creditPackPendingId: CreditPackId | null;
  portalPending: boolean;
}

function PlansSection({
  plans,
  currentPlan,
  billingAccount,
  interval,
  onIntervalChange,
  onStartCheckout,
  onBuyCreditPack,
  onOpenPortal,
  checkoutPendingPlanId,
  creditPackPendingId,
  portalPending,
}: PlansSectionProps) {
  const includedMonthlyCredits =
    currentPlan?.monthly_credits ??
    Math.floor((currentPlan?.max_tokens_per_month ?? 500000) / 1000);
  const bonusCredits = Math.max(0, Number(billingAccount?.bonus_credits ?? 0));

  return (
    <div className="space-y-6">
      {/* Credits & Subscription Summary Card */}
      <Card className="border-border/50">
        <CardContent className="pt-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold font-display">
                  {currentPlan ? `Plano ${currentPlan.plan_name}` : "Plano Free (Padrão)"}
                </span>
                <BillingStatusBadges billingAccount={billingAccount} />
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  <strong>{includedMonthlyCredits.toLocaleString("pt-BR")}</strong> créditos mensais
                  inclusos
                </span>
                <span className="flex items-center gap-1.5">
                  <Coins className="h-3.5 w-3.5 text-warning" />
                  <strong>{bonusCredits.toLocaleString("pt-BR")}</strong> créditos extras acumulados
                  ({(bonusCredits * 1000).toLocaleString("pt-BR")} tokens)
                </span>
                {billingAccount?.current_period_end && (
                  <span>
                    Ciclo até {formatPtBrDateShort(billingAccount.current_period_end)}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Monthly / Annual Billing Toggle */}
              <div className="flex items-center gap-2 rounded-lg border border-border/60 px-3 py-1.5 bg-muted/30">
                <span
                  className={`text-xs font-medium ${
                    interval === "monthly" ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  Mensal
                </span>
                <Switch
                  aria-label="Alternar cobrança mensal ou anual"
                  checked={interval === "annual"}
                  onCheckedChange={(checked) => onIntervalChange(checked ? "annual" : "monthly")}
                />
                <span
                  className={`text-xs font-medium ${
                    interval === "annual" ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  Anual
                </span>
                <Badge variant="secondary" className="text-[10px]">
                  ~20% OFF
                </Badge>
              </div>

              {billingAccount?.stripe_customer_id && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onOpenPortal}
                  disabled={portalPending}
                >
                  {portalPending ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <CreditCard className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  Gerenciar Assinatura (Stripe Portal)
                  <ExternalLink className="h-3 w-3 ml-1.5" />
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Plans Grid */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {plans.map((plan) => {
          const isCurrent = currentPlan?.id === plan.id;
          const lowerName = plan.plan_name.trim().toLowerCase();
          const isEnterprise = lowerName === "enterprise";
          const isFree = lowerName === "free" || Number(plan.monthly_price_usd) <= 0;
          const isPlanLoading = checkoutPendingPlanId === plan.id;

          const annualTotal = Number(plan.annual_price_usd ?? 0);
          const showAnnualPrice = interval === "annual" && !isFree && !isEnterprise && annualTotal > 0;
          const effectiveMonthlyPrice = showAnnualPrice
            ? Math.round(annualTotal / 12)
            : Number(plan.monthly_price_usd);

          const monthlyCredits =
            plan.monthly_credits ?? Math.floor(Number(plan.max_tokens_per_month) / 1000);

          const hasStripePriceConfigured = Boolean(
            interval === "annual" ? plan.stripe_price_id_annual : plan.stripe_price_id_monthly,
          );
          const isEnterpriseContactOnly = isEnterprise && !hasStripePriceConfigured;

          return (
            <motion.div key={plan.id} variants={item}>
              <Card
                className={`border-border/50 relative h-full flex flex-col ${
                  isCurrent ? "ring-2 ring-primary" : ""
                }`}
              >
                {isCurrent && (
                  <Badge className="absolute -top-2.5 left-4 bg-primary text-primary-foreground text-[10px]">
                    <Crown className="h-3 w-3 mr-1" /> Plano Atual
                  </Badge>
                )}
                <CardHeader className="pb-2">
                  <CardTitle className="font-display text-lg">{plan.plan_name}</CardTitle>
                  <CardDescription className="text-2xl font-bold font-display text-foreground">
                    {isEnterprise ? "Custom" : `$${effectiveMonthlyPrice}`}
                    {!isEnterprise && (
                      <span className="text-sm font-normal text-muted-foreground">/mês</span>
                    )}
                  </CardDescription>
                  {showAnnualPrice && (
                    <p className="text-[11px] text-muted-foreground">
                      Cobrado ${annualTotal}/ano
                    </p>
                  )}
                </CardHeader>
                <CardContent className="flex-1 flex flex-col">
                  <div className="space-y-2 flex-1">
                    <div className="text-xs text-muted-foreground space-y-1.5">
                      <div className="flex items-center gap-2 text-foreground/90 font-medium">
                        <Sparkles className="h-3 w-3 text-primary" />
                        <span>
                          {monthlyCredits >= 100000 && isEnterprise
                            ? "100.000+ créditos/mês"
                            : `${monthlyCredits.toLocaleString("pt-BR")} créditos/mês`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Zap className="h-3 w-3" />
                        <span>
                          {plan.max_initiatives_per_month >= 999999
                            ? "Ilimitadas"
                            : plan.max_initiatives_per_month}{" "}
                          iniciativas/mês
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Cpu className="h-3 w-3" />
                        <span>
                          {plan.max_tokens_per_month >= 999999999
                            ? "Custom"
                            : plan.max_tokens_per_month >= 1000000
                              ? `${(plan.max_tokens_per_month / 1000000).toFixed(0)}M`
                              : `${(plan.max_tokens_per_month / 1000).toFixed(0)}k`}{" "}
                          tokens
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Rocket className="h-3 w-3" />
                        <span>
                          {plan.max_deployments_per_month >= 999999
                            ? "Ilimitados"
                            : plan.max_deployments_per_month}{" "}
                          deploys/mês
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <FileText className="h-3 w-3" />
                        <span>{plan.max_parallel_runs} runs paralelos</span>
                      </div>
                    </div>

                    {Array.isArray(plan.features) && plan.features.length > 0 && (
                      <div className="pt-3 border-t border-border/30 space-y-1">
                        {plan.features.map((feature, idx) => (
                          <div
                            key={idx}
                            className="flex items-start gap-1.5 text-xs text-muted-foreground"
                          >
                            <CheckCircle2 className="h-3 w-3 text-success mt-0.5 shrink-0" />
                            <span>{feature}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {isEnterpriseContactOnly ? (
                    <Button className="mt-4 w-full" variant="outline" size="sm" asChild>
                      <a href="mailto:vendas@axionos.com?subject=AxionOS%20Enterprise">
                        Contatar Vendas
                      </a>
                    </Button>
                  ) : (
                    <Button
                      className="mt-4 w-full"
                      variant={isCurrent || isFree ? "outline" : "default"}
                      size="sm"
                      disabled={isCurrent || isFree || checkoutPendingPlanId !== null}
                      onClick={() => onStartCheckout(plan.id, interval)}
                    >
                      {isPlanLoading && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                      {isCurrent
                        ? "Plano Atual"
                        : isFree
                          ? "Plano Gratuito"
                          : billingAccount?.stripe_subscription_id
                            ? "Upgrade via Stripe"
                            : "Assinar via Stripe"}
                    </Button>
                  )}
                </CardContent>
              </Card>
            </motion.div>
          );
        })}
      </div>

      {/* Extra Credit Packs */}
      <div className="space-y-3 pt-2">
        <div>
          <h3 className="font-display text-lg font-semibold flex items-center gap-2">
            <Coins className="h-4 w-4 text-warning" /> Pacotes de Créditos Extras
          </h3>
          <p className="text-xs text-muted-foreground">
            Adicione capacidade instantânea à sua cota mensal (1 crédito = 1.000 tokens). Créditos
            extras são liberados automaticamente após confirmação via webhook Stripe.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {CREDIT_PACK_OPTIONS.map((pack) => {
            const isPackLoading = creditPackPendingId === pack.id;
            return (
              <Card key={pack.id} className="border-border/50 relative flex flex-col">
                {pack.badge && (
                  <Badge
                    variant="secondary"
                    className="absolute -top-2.5 right-4 text-[10px]"
                  >
                    {pack.badge}
                  </Badge>
                )}
                <CardHeader className="pb-2">
                  <CardTitle className="font-display text-base">
                    {pack.credits.toLocaleString("pt-BR")} Créditos
                  </CardTitle>
                  <CardDescription className="text-xs">{pack.tokensLabel}</CardDescription>
                </CardHeader>
                <CardContent className="flex-1 flex flex-col justify-between gap-4">
                  <div className="text-2xl font-bold font-display">
                    ${pack.priceUsd}
                    <span className="text-xs font-normal text-muted-foreground ml-1">
                      pagamento único
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    disabled={creditPackPendingId !== null}
                    onClick={() => onBuyCreditPack(pack.id)}
                  >
                    {isPackLoading ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <Coins className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    Comprar Créditos
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function CreditLedgerSection({
  entries,
  loading,
  currentPlan,
  billingAccount,
}: {
  entries: CreditLedgerEntry[];
  loading: boolean;
  currentPlan: ProductPlan | undefined;
  billingAccount: BillingAccount | null;
}) {
  const bonusCredits = Math.max(0, Number(billingAccount?.bonus_credits ?? 0));
  const monthlyCredits =
    currentPlan?.monthly_credits ??
    Math.floor((currentPlan?.max_tokens_per_month ?? 500000) / 1000);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="border-border/50">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Créditos Mensais do Plano
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-display">
              {monthlyCredits.toLocaleString("pt-BR")}
            </div>
            <p className="text-xs text-muted-foreground">
              Equivalente a {(monthlyCredits * 1000).toLocaleString("pt-BR")} tokens/mês
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/50">
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Créditos Extras Disponíveis
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-display text-primary">
              {bonusCredits.toLocaleString("pt-BR")}
            </div>
            <p className="text-xs text-muted-foreground">
              +{(bonusCredits * 1000).toLocaleString("pt-BR")} tokens extras aplicados ao limite
              mensal
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="border-border/50">
        <CardHeader>
          <CardTitle className="font-display text-base flex items-center gap-2">
            <History className="h-4 w-4" /> Extrato de Créditos
          </CardTitle>
          <CardDescription className="text-xs">
            Histórico auditável de renovações mensais, compras de pacotes e estornos processados
            pelo servidor.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Carregando extrato de créditos...
            </div>
          ) : entries.length === 0 ? (
            <div className="text-center py-10 space-y-2">
              <Coins className="h-8 w-8 mx-auto text-muted-foreground/50" />
              <p className="text-sm font-medium">Nenhuma movimentação de créditos registrada</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Quando você assinar um plano, renovar sua fatura ou adquirir um pacote de créditos
                extras, o histórico aparecerá aqui automaticamente.
              </p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Data</TableHead>
                  <TableHead>Motivo</TableHead>
                  <TableHead>Referência</TableHead>
                  <TableHead className="text-right">Créditos</TableHead>
                  <TableHead className="text-right">Saldo após</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => {
                  const isPositive = entry.delta >= 0;
                  const reasonLabel = LEDGER_REASON_LABELS[entry.reason] || entry.reason;
                  const refLabel = entry.ref_id
                    ? `${entry.ref_type ? `${entry.ref_type}: ` : ""}${
                        entry.ref_id.length > 22
                          ? `${entry.ref_id.slice(0, 18)}…`
                          : entry.ref_id
                      }`
                    : "—";

                  return (
                    <TableRow key={entry.id}>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {formatPtBrDate(entry.created_at)}
                      </TableCell>
                      <TableCell className="text-xs font-medium">{reasonLabel}</TableCell>
                      <TableCell className="text-xs text-muted-foreground font-mono">
                        {refLabel}
                      </TableCell>
                      <TableCell
                        className={`text-xs font-semibold text-right whitespace-nowrap ${
                          isPositive ? "text-success" : "text-destructive"
                        }`}
                      >
                        {isPositive ? "+" : ""}
                        {entry.delta.toLocaleString("pt-BR")}
                      </TableCell>
                      <TableCell className="text-xs text-right text-muted-foreground whitespace-nowrap">
                        {entry.balance_after !== null
                          ? entry.balance_after.toLocaleString("pt-BR")
                          : "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function Billing() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { limits, currentUsage, history } = useOrgUsage();
  const {
    plans,
    billingAccount,
    creditLedger,
    creditLedgerLoading,
    currentPlan,
    startCheckout,
    buyCreditPack,
    openCustomerPortal,
  } = useProductPlans();

  const [budget, setBudget] = useState(50);
  const [threshold, setThreshold] = useState(80);
  const [hardLimit, setHardLimit] = useState(false);
  const [billingInterval, setBillingInterval] = useState<BillingInterval>("monthly");

  const checkoutStatus = searchParams.get("checkout");
  const checkoutKind = searchParams.get("kind");

  useEffect(() => {
    if (limits) {
      setBudget(Number(limits.monthly_budget_usd));
      setThreshold(limits.alert_threshold_pct);
      setHardLimit(limits.hard_limit);
    }
  }, [limits]);

  useEffect(() => {
    if (billingAccount?.billing_interval === "annual") {
      setBillingInterval("annual");
    }
  }, [billingAccount?.billing_interval]);

  // Synchronize server state after returning from Stripe Checkout (webhook is the sole source of truth)
  useEffect(() => {
    if (checkoutStatus !== "success") return;

    void queryClient.invalidateQueries({ queryKey: ["billing-account"] });
    void queryClient.invalidateQueries({ queryKey: ["org-credit-ledger"] });

    const followUpTimer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: ["billing-account"] });
      void queryClient.invalidateQueries({ queryKey: ["org-credit-ledger"] });
    }, 3000);

    return () => {
      window.clearTimeout(followUpTimer);
    };
  }, [checkoutStatus, queryClient]);

  const dismissCheckoutBanner = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("checkout");
    next.delete("session_id");
    next.delete("kind");
    setSearchParams(next, { replace: true });
  };

  const usagePct =
    currentUsage && budget > 0 ? Math.min((currentUsage.totalCost / budget) * 100, 100) : 0;

  const isOverThreshold = usagePct >= threshold;
  const isOverBudget = usagePct >= 100;

  const costByStageData = (currentUsage?.costByStage || []).map((s) => ({
    name: STAGE_LABELS[s.stage] || s.stage,
    cost: Number(s.cost.toFixed(4)),
    count: s.count,
    fill: STAGE_COLORS[s.stage] || "hsl(215, 15%, 55%)",
  }));

  const bonusCredits = Math.max(0, Number(billingAccount?.bonus_credits ?? 0));
  const bonusTokensLabel =
    bonusCredits > 0 ? ` (+${(bonusCredits / 1000).toFixed(bonusCredits >= 1000 ? 0 : 1)}M bônus)` : "";
  const baseTokenQuotaLabel = currentPlan
    ? currentPlan.max_tokens_per_month >= 1000000
      ? `de ${(currentPlan.max_tokens_per_month / 1000000).toFixed(0)}M${bonusTokensLabel}`
      : `de ${(currentPlan.max_tokens_per_month / 1000).toFixed(0)}k${bonusTokensLabel}`
    : "este mês";

  const metricCards = [
    {
      title: "Custo Mês Atual",
      value: `$${(currentUsage?.totalCost || 0).toFixed(4)}`,
      subtitle: `de $${budget.toFixed(2)} budget`,
      icon: DollarSign,
      color: isOverBudget ? "text-destructive" : isOverThreshold ? "text-warning" : "text-success",
    },
    {
      title: "Jobs Executados",
      value: currentUsage?.totalJobs || 0,
      subtitle: "este mês",
      icon: Zap,
      color: "text-primary",
    },
    {
      title: "Tokens Consumidos",
      value: (currentUsage?.totalTokens || 0).toLocaleString(),
      subtitle: baseTokenQuotaLabel,
      icon: Cpu,
      color: "text-info",
    },
    {
      title: "Artefatos Gerados",
      value: currentUsage?.totalArtifacts || 0,
      subtitle: "este mês",
      icon: FileText,
      color: "text-accent",
    },
  ];

  const isDisputed = String(billingAccount?.risk_flag || "").toLowerCase() === "disputed";
  const isPastDueOrCanceled = ["past_due", "canceled", "unpaid"].includes(
    String(billingAccount?.billing_status || "").toLowerCase(),
  );

  const checkoutPendingPlanId = startCheckout.isPending
    ? (startCheckout.variables?.planId ?? null)
    : null;
  const creditPackPendingId = buyCreditPack.isPending
    ? (buyCreditPack.variables ?? null)
    : null;

  return (
    <AppLayout>
      <motion.div className="space-y-8" variants={container} initial="hidden" animate="show">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight">Billing & Usage</h1>
            <p className="text-muted-foreground mt-1">
              Planos, créditos, consumo, limites e histórico de gastos
            </p>
          </div>
          <BillingStatusBadges billingAccount={billingAccount} />
        </div>

        {/* Stripe Checkout Return Status Banners (informational only — never grants access client-side) */}
        {checkoutStatus === "success" && (
          <Alert className="border-success/50 bg-success/5">
            <CheckCircle2 className="h-4 w-4 text-success" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <AlertTitle>Checkout concluído no Stripe</AlertTitle>
                <AlertDescription className="text-xs mt-1">
                  {checkoutKind === "credit_pack"
                    ? "Recebemos o retorno da compra de créditos. Seu saldo extra é creditado automaticamente pelo servidor assim que o webhook do Stripe confirmar o pagamento."
                    : "Recebemos o retorno da sua assinatura. O plano e as cotas são atualizados automaticamente pelo servidor assim que o webhook do Stripe confirmar o pagamento."}
                </AlertDescription>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                onClick={dismissCheckoutBanner}
                aria-label="Fechar aviso"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </Alert>
        )}

        {checkoutStatus === "canceled" && (
          <Alert className="border-warning/50 bg-warning/5">
            <AlertTriangle className="h-4 w-4 text-warning" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <AlertTitle>Checkout cancelado</AlertTitle>
                <AlertDescription className="text-xs mt-1">
                  Nenhuma cobrança foi realizada. Você pode escolher outro plano ou pacote de
                  créditos quando desejar.
                </AlertDescription>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                onClick={dismissCheckoutBanner}
                aria-label="Fechar aviso"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </Alert>
        )}

        {/* Account Risk / Payment Health Banner */}
        {(isDisputed || isPastDueOrCanceled) && (
          <Alert variant="destructive">
            <ShieldAlert className="h-4 w-4" />
            <AlertTitle>
              {isDisputed
                ? "Conta em disputa de pagamento"
                : "Atenção ao status da sua assinatura"}
            </AlertTitle>
            <AlertDescription className="text-xs mt-1 flex flex-wrap items-center justify-between gap-3">
              <span>
                {isDisputed
                  ? "Novas execuções de pipeline estão temporariamente suspensas devido a uma disputa aberta no Stripe. Entre em contato com o suporte para regularização."
                  : "Há uma pendência financeira ou cancelamento na sua assinatura. Regularize seu método de pagamento no Portal do Cliente Stripe."}
              </span>
              {billingAccount?.stripe_customer_id && !isDisputed && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openCustomerPortal.mutate()}
                  disabled={openCustomerPortal.isPending}
                >
                  Abrir Stripe Portal
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        <Tabs defaultValue="usage" className="space-y-6">
          <TabsList>
            <TabsTrigger value="usage">Consumo</TabsTrigger>
            <TabsTrigger value="plans">Planos</TabsTrigger>
            <TabsTrigger value="credits">Extrato de Créditos</TabsTrigger>
            <TabsTrigger value="settings">Configurações</TabsTrigger>
          </TabsList>

          <TabsContent value="usage" className="space-y-6">
            {/* Usage gauge */}
            <motion.div variants={item}>
              <Card className="border-border/50">
                <CardHeader className="pb-2">
                  <CardTitle className="font-display text-base flex flex-wrap items-center gap-2">
                    Consumo do Mês
                    {currentPlan && (
                      <Badge variant="outline" className="text-[10px] font-normal">
                        <Crown className="h-3 w-3 mr-1" /> {currentPlan.plan_name}
                      </Badge>
                    )}
                    <BillingStatusBadges billingAccount={billingAccount} />
                    {isOverBudget && (
                      <Badge variant="destructive" className="text-[10px]">
                        Acima do Budget
                      </Badge>
                    )}
                    {isOverThreshold && !isOverBudget && (
                      <Badge
                        variant="outline"
                        className="border-warning/50 text-warning text-[10px]"
                      >
                        <AlertTriangle className="h-3 w-3 mr-1" /> Alerta
                      </Badge>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <Progress value={usagePct} className="h-3" />
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>${(currentUsage?.totalCost || 0).toFixed(4)} utilizado</span>
                    <span>{usagePct.toFixed(1)}% do budget</span>
                    <span>${budget.toFixed(2)} limite</span>
                  </div>
                </CardContent>
              </Card>
            </motion.div>

            {/* Metric cards */}
            <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
              {metricCards.map((card) => (
                <motion.div key={card.title} variants={item}>
                  <Card className="border-border/50 h-full">
                    <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-4">
                      <CardTitle className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider leading-tight">
                        {card.title}
                      </CardTitle>
                      <card.icon className={`h-3.5 w-3.5 ${card.color} shrink-0`} />
                    </CardHeader>
                    <CardContent className="px-4 pb-3">
                      <div className="text-lg font-bold font-display">{card.value}</div>
                      <p className="text-[10px] text-muted-foreground">{card.subtitle}</p>
                    </CardContent>
                  </Card>
                </motion.div>
              ))}
            </div>

            {/* Charts */}
            <div className="grid gap-6 md:grid-cols-2">
              {costByStageData.length > 0 && (
                <motion.div variants={item}>
                  <Card className="border-border/50">
                    <CardHeader>
                      <CardTitle className="font-display text-base">
                        Custo por Stage (Mês Atual)
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ResponsiveContainer width="100%" height={240}>
                        <BarChart
                          data={costByStageData}
                          margin={{ top: 5, right: 10, left: -5, bottom: 5 }}
                        >
                          <XAxis
                            dataKey="name"
                            tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            contentStyle={tooltipStyle}
                            formatter={(value: number) => [`$${value}`, "Custo"]}
                          />
                          <Bar dataKey="cost" radius={[6, 6, 0, 0]}>
                            {costByStageData.map((entry, idx) => (
                              <Cell key={idx} fill={entry.fill} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </CardContent>
                  </Card>
                </motion.div>
              )}

              {(currentUsage?.costByDay || []).length > 0 && (
                <motion.div variants={item}>
                  <Card className="border-border/50">
                    <CardHeader>
                      <CardTitle className="font-display text-base">Custo Diário</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ResponsiveContainer width="100%" height={240}>
                        <LineChart
                          data={currentUsage?.costByDay}
                          margin={{ top: 5, right: 10, left: -5, bottom: 5 }}
                        >
                          <XAxis
                            dataKey="day"
                            tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={(v: string) => v.slice(5)}
                          />
                          <YAxis
                            tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            contentStyle={tooltipStyle}
                            formatter={(value: number) => [`$${value}`, "Custo"]}
                          />
                          <Line
                            type="monotone"
                            dataKey="cost"
                            stroke="hsl(var(--primary))"
                            strokeWidth={2}
                            dot={{ r: 3 }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </CardContent>
                  </Card>
                </motion.div>
              )}
            </div>

            {/* Historical */}
            {history.length > 0 && (
              <motion.div variants={item}>
                <Card className="border-border/50">
                  <CardHeader>
                    <CardTitle className="font-display text-base flex items-center gap-2">
                      <TrendingUp className="h-4 w-4" /> Histórico Mensal
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={200}>
                      <BarChart
                        data={history.map((h) => ({
                          month: h.month_start.slice(0, 7),
                          cost: Number(Number(h.total_cost_usd).toFixed(4)),
                          jobs: h.total_jobs,
                        }))}
                        margin={{ top: 5, right: 10, left: -5, bottom: 5 }}
                      >
                        <XAxis
                          dataKey="month"
                          tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fill: "hsl(215, 15%, 55%)", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={tooltipStyle}
                          formatter={(value: number) => [`$${value}`, "Custo"]}
                        />
                        <Bar dataKey="cost" fill="hsl(var(--primary))" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </motion.div>
            )}
          </TabsContent>

          <TabsContent value="plans" className="space-y-6">
            <motion.div variants={item}>
              <h2 className="font-display text-xl font-semibold mb-4">Escolha seu Plano</h2>
              <PlansSection
                plans={plans}
                currentPlan={currentPlan}
                billingAccount={billingAccount}
                interval={billingInterval}
                onIntervalChange={setBillingInterval}
                onStartCheckout={(planId, interval) =>
                  startCheckout.mutate({ planId, interval })
                }
                onBuyCreditPack={(packId) => buyCreditPack.mutate(packId)}
                onOpenPortal={() => openCustomerPortal.mutate()}
                checkoutPendingPlanId={checkoutPendingPlanId}
                creditPackPendingId={creditPackPendingId}
                portalPending={openCustomerPortal.isPending}
              />
            </motion.div>
          </TabsContent>

          <TabsContent value="credits" className="space-y-6">
            <motion.div variants={item}>
              <CreditLedgerSection
                entries={creditLedger}
                loading={creditLedgerLoading}
                currentPlan={currentPlan}
                billingAccount={billingAccount}
              />
            </motion.div>
          </TabsContent>

          <TabsContent value="settings" className="space-y-6">
            <motion.div variants={item}>
              <Card className="border-border/50">
                <CardHeader>
                  <CardTitle className="font-display text-base flex items-center gap-2">
                    <Settings className="h-4 w-4" /> Configurações de Limites
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Somente leitura — os tetos de uso e budget são gerenciados pelo servidor
                    conforme o seu plano ativo.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 md:grid-cols-3">
                    <div className="space-y-2">
                      <Label htmlFor="budget" className="text-xs">
                        Budget Mensal (USD)
                      </Label>
                      <Input
                        id="budget"
                        type="number"
                        min={0}
                        step={1}
                        value={budget}
                        disabled
                        readOnly
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="threshold" className="text-xs">
                        Alerta em (%)
                      </Label>
                      <Input
                        id="threshold"
                        type="number"
                        min={1}
                        max={100}
                        value={threshold}
                        disabled
                        readOnly
                      />
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs">Hard Limit</Label>
                      <div className="flex items-center gap-2 pt-1">
                        <Switch checked={hardLimit} disabled />
                        <span className="text-xs text-muted-foreground">
                          {hardLimit ? "Bloqueia execuções ao atingir budget" : "Apenas alerta"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <Button disabled size="sm" variant="outline">
                    Gerenciado pelo plano
                  </Button>
                </CardContent>
              </Card>
            </motion.div>
          </TabsContent>
        </Tabs>
      </motion.div>
    </AppLayout>
  );
}
