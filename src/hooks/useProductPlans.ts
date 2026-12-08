import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrg } from "@/contexts/OrgContext";
import { useToast } from "@/hooks/use-toast";

export interface ProductPlan {
  id: string;
  plan_name: string;
  monthly_price_usd: number;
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
  billing_email: string | null;
  billing_status: string;
  current_period_start: string;
  current_period_end: string;
}

export function useProductPlans() {
  const { currentOrg } = useOrg();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const plansQuery = useQuery({
    queryKey: ["product-plans"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("product_plans")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true });
      if (error) throw error;
      return (data || []) as ProductPlan[];
    },
  });

  const billingQuery = useQuery({
    queryKey: ["billing-account", currentOrg?.id],
    queryFn: async () => {
      if (!currentOrg) return null;
      const { data, error } = await (supabase as any)
        .from("billing_accounts")
        .select("*")
        .eq("organization_id", currentOrg.id)
        .maybeSingle();
      if (error) throw error;
      return data as BillingAccount | null;
    },
    enabled: !!currentOrg,
  });

  // Client-side direct upserts to billing_accounts are blocked by RLS (Phase 0).
  // Plan upgrades are processed strictly via server-side Stripe checkout/webhook.
  const selectPlan = useMutation({
    mutationFn: async (_planId: string) => {
      throw new Error(
        "A troca de plano requer checkout seguro via Stripe (em breve). Entre em contato com o suporte para upgrade."
      );
    },
    onError: (err: any) => {
      toast({
        title: "Checkout em breve",
        description: err.message,
      });
    },
  });

  const currentPlan = plansQuery.data?.find(
    (p) => p.id === billingQuery.data?.plan_id
  );

  return {
    plans: plansQuery.data || [],
    plansLoading: plansQuery.isLoading,
    billingAccount: billingQuery.data,
    currentPlan,
    selectPlan,
  };
}
