import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { LanguageToggle } from "@/components/LanguageToggle";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import axionLogo from "@/assets/axion-logo.png";
import {
  CheckCircle2,
  Sparkles,
  Rocket,
  Cpu,
  Zap,
  ArrowRight,
  ShieldCheck,
  Coins,
  Building2,
} from "lucide-react";

interface PublicPlan {
  id: string;
  plan_name: string;
  monthly_price_usd: number;
  annual_price_usd: number | null;
  max_initiatives_per_month: number;
  max_tokens_per_month: number;
  max_deployments_per_month: number;
  max_parallel_runs: number;
  monthly_credits: number;
  features: string[];
  sort_order: number;
}

const FALLBACK_PLANS: PublicPlan[] = [
  {
    id: "fallback-free",
    plan_name: "Free",
    monthly_price_usd: 0,
    annual_price_usd: 0,
    max_initiatives_per_month: 5,
    max_tokens_per_month: 500_000,
    max_deployments_per_month: 3,
    max_parallel_runs: 2,
    monthly_credits: 500,
    sort_order: 0,
    features: [
      "500 créditos/mês (500k tokens)",
      "Até 5 iniciativas/mês",
      "Deploy 1-clique com URL HTTPS",
      "Download .ZIP e Live Preview isolado",
    ],
  },
  {
    id: "fallback-starter",
    plan_name: "Starter",
    monthly_price_usd: 29,
    annual_price_usd: 278,
    max_initiatives_per_month: 20,
    max_tokens_per_month: 2_000_000,
    max_deployments_per_month: 10,
    max_parallel_runs: 2,
    monthly_credits: 2_000,
    sort_order: 1,
    features: [
      "2.000 créditos/mês (2M tokens)",
      "Auto-repair automático no build",
      "Exportação GitHub em 1 clique",
      "Observabilidade real de pipeline",
    ],
  },
  {
    id: "fallback-pro",
    plan_name: "Pro",
    monthly_price_usd: 99,
    annual_price_usd: 950,
    max_initiatives_per_month: 100,
    max_tokens_per_month: 10_000_000,
    max_deployments_per_month: 50,
    max_parallel_runs: 6,
    monthly_credits: 10_000,
    sort_order: 2,
    features: [
      "10.000 créditos/mês (10M tokens)",
      "Workspaces e equipe multi-usuário",
      "Branding Whitelabel por organização",
      "Fila server-side AUTO_CHAIN e prioridade",
    ],
  },
  {
    id: "fallback-enterprise",
    plan_name: "Enterprise",
    monthly_price_usd: 0,
    annual_price_usd: 0,
    max_initiatives_per_month: 999_999,
    max_tokens_per_month: 999_999_999,
    max_deployments_per_month: 999_999,
    max_parallel_runs: 20,
    monthly_credits: 100_000,
    sort_order: 3,
    features: [
      "Créditos e limites sob medida",
      "Licença comercial Whitelabel dedicada",
      "Domínio wildcard próprio (*.suaempresa.com)",
      "SLA e suporte de engenharia dedicado",
    ],
  },
];

const EXTRA_CREDIT_PACKS = [
  { id: "pack_1000", credits: "1.000", tokens: "1M tokens", priceUsd: 15 },
  { id: "pack_5000", credits: "5.000", tokens: "5M tokens", priceUsd: 59 },
  { id: "pack_20000", credits: "20.000", tokens: "20M tokens", priceUsd: 199 },
];

export default function Pricing() {
  const { user } = useAuth();
  const { locale } = useI18n();
  const navigate = useNavigate();
  const [interval, setInterval] = useState<"monthly" | "annual">("monthly");
  const isPt = locale === "pt-BR";

  const { data: plans = FALLBACK_PLANS } = useQuery<PublicPlan[]>({
    queryKey: ["public-product-plans"],
    staleTime: 1000 * 60 * 10,
    retry: 0,
    queryFn: async () => {
      try {
        const res = await (
          supabase as unknown as {
            from: (table: string) => {
              select: (cols: string) => {
                order: (
                  col: string,
                  opts: { ascending: boolean }
                ) => PromiseLike<{ data: unknown[] | null; error: unknown }>;
              };
            };
          }
        )
          .from("public_product_plans")
          .select("*")
          .order("sort_order", { ascending: true });

        if (res.error || !Array.isArray(res.data) || res.data.length === 0) {
          return FALLBACK_PLANS;
        }
        return res.data.map((row) => {
          const r = row as Record<string, unknown>;
          return {
            id: String(r.id ?? ""),
            plan_name: String(r.plan_name ?? ""),
            monthly_price_usd: Number(r.monthly_price_usd ?? 0),
            annual_price_usd: r.annual_price_usd != null ? Number(r.annual_price_usd) : null,
            max_initiatives_per_month: Number(r.max_initiatives_per_month ?? 0),
            max_tokens_per_month: Number(r.max_tokens_per_month ?? 0),
            max_deployments_per_month: Number(r.max_deployments_per_month ?? 0),
            max_parallel_runs: Number(r.max_parallel_runs ?? 2),
            monthly_credits: Number(r.monthly_credits ?? 0),
            features: Array.isArray(r.features) ? r.features.map(String) : [],
            sort_order: Number(r.sort_order ?? 0),
          };
        });
      } catch {
        return FALLBACK_PLANS;
      }
    },
  });

  const handlePlanCta = (planName: string) => {
    if (planName.toLowerCase() === "enterprise") {
      window.location.href = "mailto:comercial@axionos.com?subject=AxionOS%20Enterprise%20%2F%20Whitelabel";
      return;
    }
    if (user) {
      navigate("/owner/billing");
    } else {
      navigate("/auth?redirect=%2Fowner%2Fbilling");
    }
  };

  const faqItems = isPt
    ? [
        {
          q: "O código gerado pelo AxionOS pertence a mim?",
          a: "Sim, 100%. Todo o código-fonte, artefatos e repositórios gerados para a sua organização pertencem integralmente ao cliente — você pode baixar o .ZIP ou exportar para seu próprio GitHub a qualquer momento.",
        },
        {
          q: "Preciso ter conta no GitHub ou na Vercel para publicar meu app?",
          a: "Não. O Deploy 1-Clique Gerenciado do AxionOS compila seu projeto na nuvem com logs ao vivo, auto-repair automático e entrega uma URL HTTPS pública pronta. Conectar seu GitHub é 100% opcional (e feito em 1 clique via OAuth).",
        },
        {
          q: "Como funcionam os créditos inclusos e pacotes avulsos?",
          a: "Cada plano inclui uma franquia mensal de créditos (1 crédito = 1.000 tokens de inferência IA). Se precisar de capacidade extra em um mês de pico, basta adicionar um pacote avulso sem trocar de plano.",
        },
        {
          q: "Posso cancelar ou trocar de plano a qualquer momento?",
          a: "Sim. Upgrades, downgrades, faturas e cancelamento são gerenciados diretamente pelo Portal do Cliente Stripe em Configurações → Planos e Uso, sem burocracia.",
        },
      ]
    : [
        {
          q: "Do I own the source code generated by AxionOS?",
          a: "Yes, 100%. All source code and artifacts generated for your organization belong solely to you. Download the .ZIP archive or export to your GitHub anytime.",
        },
        {
          q: "Do I need a GitHub or Vercel account to deploy?",
          a: "No. AxionOS Managed 1-Click Deploy builds your app in the cloud with live build logs, automatic AI build repair, and gives you a public HTTPS URL out of the box. Connecting GitHub is 100% optional.",
        },
        {
          q: "How do included monthly credits and extra packs work?",
          a: "Every tier includes a monthly credit allowance (1 credit = 1,000 AI tokens). Need extra capacity during a busy sprint? Add one-time credit packs anytime.",
        },
        {
          q: "Can I upgrade, downgrade, or cancel anytime?",
          a: "Yes. Self-service plan changes, invoices, and cancellation are available anytime through the Stripe Customer Portal.",
        },
      ];

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-border/50 bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Link to="/" className="flex items-center gap-2.5">
            <img src={axionLogo} alt="AxionOS" className="h-8 w-8" />
            <span className="font-display text-lg font-bold tracking-tight">
              Axion<span className="font-normal text-muted-foreground">OS</span>
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm text-muted-foreground">
            <Link to="/" className="hover:text-foreground transition-colors">
              {isPt ? "Início" : "Home"}
            </Link>
            <Link to="/pricing" className="text-foreground font-medium">
              {isPt ? "Preços" : "Pricing"}
            </Link>
            <Link to="/privacy" className="hover:text-foreground transition-colors">
              {isPt ? "Privacidade" : "Privacy"}
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <LanguageToggle compact />
            {user ? (
              <Button size="sm" onClick={() => navigate("/builder/dashboard")}>
                {isPt ? "Abrir Painel" : "Open App"}
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Button>
            ) : (
              <>
                <Button variant="ghost" size="sm" onClick={() => navigate("/auth")}>
                  {isPt ? "Entrar" : "Sign in"}
                </Button>
                <Button size="sm" onClick={() => navigate("/auth")}>
                  {isPt ? "Começar Grátis" : "Start Free"}
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-16 space-y-20">
        {/* Hero */}
        <section className="text-center space-y-5 max-w-2xl mx-auto">
          <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary px-3 py-1">
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            {isPt ? "Créditos inclusos · Deploy 1-clique incluso" : "Included credits · 1-click deploy included"}
          </Badge>
          <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight">
            {isPt ? "Planos transparentes para tirar ideias do papel" : "Transparent plans to ship software faster"}
          </h1>
          <p className="text-muted-foreground text-base sm:text-lg">
            {isPt
              ? "Comece grátis com 500 créditos mensais e escale para equipes, whitelabel e deploys de produção com Stripe Checkout seguro."
              : "Start free with 500 monthly credits and scale to teams, whitelabel branding, and production deployments."}
          </p>

          {/* Monthly / Annual toggle */}
          <div className="inline-flex items-center rounded-full border border-border/60 bg-card/60 p-1">
            <button
              type="button"
              onClick={() => setInterval("monthly")}
              className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                interval === "monthly"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {isPt ? "Mensal" : "Monthly"}
            </button>
            <button
              type="button"
              onClick={() => setInterval("annual")}
              className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors flex items-center gap-1.5 ${
                interval === "annual"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {isPt ? "Anual" : "Annual"}
              <span className="rounded bg-success/20 px-1.5 py-0.5 text-[10px] text-success font-semibold">
                -20%
              </span>
            </button>
          </div>
        </section>

        {/* Plan Grid */}
        <section className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((plan) => {
            const nameLower = plan.plan_name.toLowerCase();
            const isEnterprise = nameLower === "enterprise";
            const isPro = nameLower === "pro";
            const isFree = nameLower === "free" || (!isEnterprise && plan.monthly_price_usd === 0);

            const monthlyDisplay =
              interval === "annual" && plan.annual_price_usd && plan.annual_price_usd > 0
                ? Math.round(plan.annual_price_usd / 12)
                : plan.monthly_price_usd;

            return (
              <Card
                key={plan.id}
                className={`relative flex flex-col border-border/50 bg-card/70 ${
                  isPro ? "ring-2 ring-primary shadow-[0_0_32px_rgba(20,136,252,0.18)]" : ""
                }`}
              >
                {isPro && (
                  <Badge className="absolute -top-3 left-1/2 -translate-x-1/2 bg-primary text-primary-foreground text-[10px]">
                    {isPt ? "Mais Popular" : "Most Popular"}
                  </Badge>
                )}
                <CardHeader className="pb-3">
                  <CardTitle className="font-display text-lg flex items-center justify-between">
                    <span>{plan.plan_name}</span>
                    {isEnterprise && <Building2 className="h-4 w-4 text-muted-foreground" />}
                  </CardTitle>
                  <CardDescription className="pt-2">
                    {isEnterprise ? (
                      <span className="text-3xl font-bold font-display text-foreground">
                        {isPt ? "Sob consulta" : "Custom"}
                      </span>
                    ) : (
                      <span className="flex items-baseline gap-1">
                        <span className="text-3xl font-bold font-display text-foreground">
                          ${monthlyDisplay}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          /{isPt ? "mês" : "mo"}
                        </span>
                      </span>
                    )}
                    {interval === "annual" && !isEnterprise && !isFree && plan.annual_price_usd ? (
                      <span className="block text-[11px] text-muted-foreground mt-1">
                        {isPt
                          ? `Cobrado $${plan.annual_price_usd}/ano`
                          : `Billed $${plan.annual_price_usd}/year`}
                      </span>
                    ) : (
                      <span className="block text-[11px] text-muted-foreground mt-1">
                        {isFree
                          ? isPt
                            ? "Sem cartão de crédito"
                            : "No credit card required"
                          : isEnterprise
                            ? isPt
                              ? "Contrato SaaS ou Whitelabel"
                              : "SaaS or Whitelabel license"
                            : "USD · Adaptive Pricing"}
                      </span>
                    )}
                  </CardDescription>
                </CardHeader>

                <CardContent className="flex-1 flex flex-col justify-between space-y-5">
                  <div className="space-y-4">
                    <div className="rounded-lg border border-border/40 bg-muted/20 p-3 space-y-1.5 text-xs">
                      <div className="flex items-center gap-2 font-medium text-foreground">
                        <Coins className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>
                          {isEnterprise
                            ? isPt
                              ? "Créditos sob medida"
                              : "Custom credits"
                            : `${plan.monthly_credits.toLocaleString()} ${isPt ? "créditos/mês" : "credits/mo"}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <Zap className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {plan.max_initiatives_per_month >= 999_999
                            ? isPt
                              ? "Iniciativas ilimitadas"
                              : "Unlimited initiatives"
                            : `${plan.max_initiatives_per_month} ${isPt ? "iniciativas/mês" : "initiatives/mo"}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <Rocket className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {plan.max_deployments_per_month >= 999_999
                            ? isPt
                              ? "Deploys ilimitados"
                              : "Unlimited deploys"
                            : `${plan.max_deployments_per_month} ${isPt ? "deploys/mês" : "deploys/mo"}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <Cpu className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {plan.max_parallel_runs}{" "}
                          {isPt ? "execuções paralelas" : "parallel runs"}
                        </span>
                      </div>
                    </div>

                    <ul className="space-y-2">
                      {plan.features.map((feat, idx) => (
                        <li key={idx} className="flex items-start gap-2 text-xs text-muted-foreground">
                          <CheckCircle2 className="h-3.5 w-3.5 text-success mt-0.5 shrink-0" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <Button
                    className="w-full"
                    variant={isPro ? "default" : "outline"}
                    onClick={() => handlePlanCta(plan.plan_name)}
                  >
                    {isEnterprise
                      ? isPt
                        ? "Falar com Vendas"
                        : "Contact Sales"
                      : isFree
                        ? isPt
                          ? "Começar Grátis"
                          : "Start Free"
                        : isPt
                          ? `Escolher ${plan.plan_name}`
                          : `Choose ${plan.plan_name}`}
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </section>

        {/* Extra credit packs */}
        <section className="rounded-2xl border border-border/50 bg-card/50 p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-bold flex items-center gap-2">
                <Coins className="h-5 w-5 text-primary" />
                {isPt ? "Pacotes Avulsos de Créditos" : "Extra Credit Packs"}
              </h2>
              <p className="text-sm text-muted-foreground mt-1">
                {isPt
                  ? "Precisa de mais poder de geração neste mês? Compre créditos avulsos a qualquer hora dentro do painel."
                  : "Need extra generation capacity this month? Top up one-time credits anytime inside Billing."}
              </p>
            </div>
            <Badge variant="outline" className="w-fit text-xs">
              <ShieldCheck className="mr-1.5 h-3.5 w-3.5 text-success" />
              Stripe Checkout
            </Badge>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {EXTRA_CREDIT_PACKS.map((pack) => (
              <div
                key={pack.id}
                className="flex items-center justify-between rounded-xl border border-border/40 bg-background/60 p-4"
              >
                <div>
                  <p className="font-semibold text-sm">
                    +{pack.credits} {isPt ? "créditos" : "credits"}
                  </p>
                  <p className="text-xs text-muted-foreground">{pack.tokens}</p>
                </div>
                <span className="font-display text-lg font-bold">${pack.priceUsd}</span>
              </div>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section className="max-w-3xl mx-auto space-y-6">
          <h2 className="font-display text-2xl font-bold text-center">
            {isPt ? "Perguntas Frequentes" : "Frequently Asked Questions"}
          </h2>
          <Accordion type="single" collapsible className="w-full">
            {faqItems.map((item, idx) => (
              <AccordionItem key={idx} value={`faq-${idx}`}>
                <AccordionTrigger className="text-left text-sm font-medium">
                  {item.q}
                </AccordionTrigger>
                <AccordionContent className="text-sm text-muted-foreground leading-relaxed">
                  {item.a}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      </main>

      <footer className="border-t border-border/40 py-8 px-4 text-center text-xs text-muted-foreground">
        <div className="mx-auto max-w-6xl flex flex-col sm:flex-row items-center justify-between gap-4">
          <span>© {new Date().getFullYear()} AxionOS. {isPt ? "Todos os direitos reservados." : "All rights reserved."}</span>
          <div className="flex items-center gap-4">
            <Link to="/" className="hover:text-foreground">
              {isPt ? "Início" : "Home"}
            </Link>
            <Link to="/terms" className="hover:text-foreground">
              {isPt ? "Termos de Uso" : "Terms of Service"}
            </Link>
            <Link to="/privacy" className="hover:text-foreground">
              {isPt ? "Privacidade (LGPD)" : "Privacy Policy"}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
