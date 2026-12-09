import { useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import { useToast } from "@/hooks/use-toast";

export type BillingInterval = "monthly" | "annual";
export type CreditPackId = "pack_1000" | "pack_5000" | "pack_20000";

export interface ProductPlan {
  id: string;
  plan_name: string;
  monthly_price_usd: number;
  annual_price_usd?: number | null;
  monthly_credits?: number;
  stripe_price_id_monthly?: string | null;
  stripe_price_id_annual?: string | null;
  max_initiatives_per_month: number;
  max_tokens_per_month: number;
  max_deployments_per_month: number;
  max_parallel_runs: number;
  features: string[];
  is_active: boolean;
  sort_order: number;
}

export interface BillingAccount {
  id: string;
  organization_id: string;
  plan_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id?: string | null;
  billing_email: string | null;
  billing_status: string;
  billing_interval?: BillingInterval | string;
  cancel_at_period_end?: boolean;
  bonus_credits?: number;
  risk_flag?: string | null;
  current_period_start: string;
  current_period_end: string;
}

export interface CreditLedgerEntry {
  id: string;
  organization_id: string;
  delta: number;
  balance_after: number | null;
  reason: string;
  ref_type: string | null;
  ref_id: string | null;
  created_at: string;
}

export interface CreditPackOption {
  id: CreditPackId;
  credits: number;
  tokensLabel: string;
  priceUsd: number;
  badge?: string;
}

export const CREDIT_PACK_OPTIONS: readonly CreditPackOption[] = [
  {
    id: "pack_1000",
    credits: 1000,
    tokensLabel: "+1M tokens",
    priceUsd: 15,
  },
  {
    id: "pack_5000",
    credits: 5000,
    tokensLabel: "+5M tokens",
    priceUsd: 59,
    badge: "Popular",
  },
  {
    id: "pack_20000",
    credits: 20000,
    tokensLabel: "+20M tokens",
    priceUsd: 199,
    badge: "Melhor valor",
  },
] as const;

interface CheckoutInvokeResponse {
  url?: string;
  session_id?: string;
  error?: string;
}

interface PortalInvokeResponse {
  url?: string;
  error?: string;
}

interface CreditLedgerQueryClient {
  from: (table: "org_credit_ledger") => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        order: (column: string, opts: { ascending: boolean }) => {
          limit: (count: number) => PromiseLike<{
            data: CreditLedgerEntry[] | null;
            error: { code?: string; message?: string } | null;
          }>;
        };
      };
    };
  };
}

async function extractFunctionError(error: unknown, fallback: string): Promise<string> {
  if (error && typeof error === "object" && "context" in error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      try {
        const body = (await context.clone().json()) as { error?: unknown; message?: unknown };
        if (typeof body.error === "string" && body.error.trim().length > 0) {
          return body.error;
        }
        if (typeof body.message === "string" && body.message.trim().length > 0) {
          return body.message;
        }
      } catch {
        // Fallback to error.message below
      }
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

function redirectToStripeUrl(url: unknown): void {
  if (typeof url !== "string" || !url.startsWith("https://")) {
    throw new Error("URL de redirecionamento Stripe inválida.");
  }
  window.location.assign(url);
}

function normalizeFeatures(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === "string");
}

function isMissingLedgerTableError(error: { code?: string; message?: string }): boolean {
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message || "").toLowerCase();
  return (
    message.includes("org_credit_ledger") &&
    (message.includes("does not exist") || message.includes("not find"))
  );
}

export function useProductPlans() {
  const { currentOrg } = useOrg();
  const { toast } = useToast();

  const plansQuery = useQuery<ProductPlan[]>({
    queryKey: ["product-plans"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_plans")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true });

      if (error) throw error;

      const rawPlans = (data ?? []) as unknown as ProductPlan[];
      return rawPlans.map((plan) => ({
        ...plan,
        monthly_price_usd: Number(plan.monthly_price_usd ?? 0),
        annual_price_usd:
          plan.annual_price_usd !== undefined && plan.annual_price_usd !== null
            ? Number(plan.annual_price_usd)
            : null,
        monthly_credits:
          plan.monthly_credits !== undefined && plan.monthly_credits !== null
            ? Number(plan.monthly_credits)
            : Math.max(0, Math.floor(Number(plan.max_tokens_per_month ?? 0) / 1000)),
        features: normalizeFeatures(plan.features),
      }));
    },
  });

  const billingQuery = useQuery<BillingAccount | null>({
    queryKey: ["billing-account", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) return null;
      const { data, error } = await supabase
        .from("billing_accounts")
        .select("*")
        .eq("organization_id", currentOrg.id)
        .maybeSingle();

      if (error) throw error;
      if (!data) return null;

      const raw = data as unknown as BillingAccount;
      return {
        ...raw,
        bonus_credits: Number(raw.bonus_credits ?? 0),
        cancel_at_period_end: Boolean(raw.cancel_at_period_end),
      };
    },
    enabled: !!currentOrg,
  });

  const creditLedgerQuery = useQuery<CreditLedgerEntry[]>({
    queryKey: ["org-credit-ledger", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) return [];
      try {
        const ledgerClient = supabase as unknown as CreditLedgerQueryClient;
        const { data, error } = await ledgerClient
          .from("org_credit_ledger")
          .select("id, organization_id, delta, balance_after, reason, ref_type, ref_id, created_at")
          .eq("organization_id", currentOrg.id)
          .order("created_at", { ascending: false })
          .limit(100);

        if (error) {
          if (isMissingLedgerTableError(error)) {
            return [];
          }
          throw new Error(error.message || "Falha ao carregar extrato de créditos.");
        }

        return data ?? [];
      } catch (err) {
        if (
          err &&
          typeof err === "object" &&
          isMissingLedgerTableError(err as { code?: string; message?: string })
        ) {
          return [];
        }
        return [];
      }
    },
    enabled: !!currentOrg,
  });

  const invokeSubscriptionCheckout = async ({
    planId,
    interval,
  }: {
    planId: string;
    interval: BillingInterval;
  }): Promise<void> => {
    if (!currentOrg) {
      throw new Error("Selecione uma organização antes de assinar um plano.");
    }

    const { data, error } = await supabase.functions.invoke<CheckoutInvokeResponse>(
      "stripe-checkout",
      {
        body: {
          organization_id: currentOrg.id,
          kind: "subscription",
          plan_id: planId,
          interval,
          origin: window.location.origin,
        },
      },
    );

    if (error) {
      const message = await extractFunctionError(
        error,
        "Não foi possível iniciar o checkout da assinatura.",
      );
      throw new Error(message);
    }

    if (data?.error) {
      throw new Error(data.error);
    }

    redirectToStripeUrl(data?.url);
  };

  const startCheckout = useMutation({
    mutationFn: invokeSubscriptionCheckout,
    onError: (err: Error) => {
      toast({
        variant: "destructive",
        title: "Erro ao iniciar checkout",
        description: err.message,
      });
    },
  });

  const buyCreditPack = useMutation({
    mutationFn: async (packId: CreditPackId) => {
      if (!currentOrg) {
        throw new Error("Selecione uma organização antes de comprar créditos.");
      }

      const { data, error } = await supabase.functions.invoke<CheckoutInvokeResponse>(
        "stripe-checkout",
        {
          body: {
            organization_id: currentOrg.id,
            kind: "credit_pack",
            pack_id: packId,
            origin: window.location.origin,
          },
        },
      );

      if (error) {
        const message = await extractFunctionError(
          error,
          "Não foi possível iniciar a compra de créditos.",
        );
        throw new Error(message);
      }

      if (data?.error) {
        throw new Error(data.error);
      }

      redirectToStripeUrl(data?.url);
    },
    onError: (err: Error) => {
      toast({
        variant: "destructive",
        title: "Erro ao comprar créditos",
        description: err.message,
      });
    },
  });

  const openCustomerPortal = useMutation({
    mutationFn: async () => {
      if (!currentOrg) {
        throw new Error("Selecione uma organização para gerenciar a assinatura.");
      }

      const { data, error } = await supabase.functions.invoke<PortalInvokeResponse>(
        "stripe-portal",
        {
          body: {
            organization_id: currentOrg.id,
            origin: window.location.origin,
          },
        },
      );

      if (error) {
        const message = await extractFunctionError(
          error,
          "Não foi possível abrir o Portal do Cliente Stripe.",
        );
        throw new Error(message);
      }

      if (data?.error) {
        throw new Error(data.error);
      }

      redirectToStripeUrl(data?.url);
    },
    onError: (err: Error) => {
      toast({
        variant: "destructive",
        title: "Portal de assinatura indisponível",
        description: err.message,
      });
    },
  });

  // Backwards-compatible alias delegating to real Stripe monthly checkout
  const selectPlan = useMutation({
    mutationFn: async (planId: string) => {
      await invokeSubscriptionCheckout({ planId, interval: "monthly" });
    },
    onError: (err: Error) => {
      toast({
        variant: "destructive",
        title: "Erro ao selecionar plano",
        description: err.message,
      });
    },
  });

  const currentPlan = plansQuery.data?.find(
    (p) => p.id === billingQuery.data?.plan_id,
  );

  return {
    plans: plansQuery.data ?? [],
    plansLoading: plansQuery.isLoading,
    billingAccount: billingQuery.data ?? null,
    billingLoading: billingQuery.isLoading,
    creditLedger: creditLedgerQuery.data ?? [],
    creditLedgerLoading: creditLedgerQuery.isLoading,
    currentPlan,
    startCheckout,
    buyCreditPack,
    openCustomerPortal,
    selectPlan,
  };
}
