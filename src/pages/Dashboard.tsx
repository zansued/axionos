import React, { useState, useRef, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { AppLayout } from "@/components/AppLayout";
import { OperationalDashboard } from "@/components/dashboard/OperationalDashboard";
import { LanguageToggle } from "@/components/LanguageToggle";
import {
  ArrowRight,
  Settings,
  Zap,
  Bot,
  BarChart3,
  Rocket,
  ShieldCheck,
  Eye,
  GitBranch,
  Building2,
  Wrench,
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import { motion } from "framer-motion";
import axionLogo from "@/assets/axion-logo.png";
import { GlowingEffect } from "@/components/ui/GlowingEffect";
import NeuralBackground from "@/components/ui/NeuralBackground";

const IDEA_KEY = "axion_initial_idea";

const QUICK_IDEAS_PT: Record<string, string[]> = {
  "API REST": [
    "Construir uma API REST para gestão de usuários com auth JWT",
    "Criar uma API CRUD para rastreamento de inventário com rate limiting",
    "Projetar uma API REST com webhooks para processamento de pagamentos",
    "Construir uma API REST multi-tenant com controle de acesso baseado em roles",
  ],
  "Automação": [
    "Automatizar pipeline de deploy com rollback em falha",
    "Construir um workflow que sincroniza dados do CRM a cada hora",
    "Criar um pipeline orientado a eventos que processa pedidos recebidos",
    "Automatizar escalonamento de infraestrutura baseado em padrões de tráfego",
  ],
  "Agente IA": [
    "Construir um agente IA que faz triagem de tickets de suporte",
    "Criar um agente autônomo de code review com guardrails de segurança",
    "Projetar um agente de pesquisa multi-etapas que resume descobertas",
    "Construir um agente IA que monitora logs e sugere correções",
  ],
  "Dashboard": [
    "Criar um dashboard de analytics em tempo real para métricas SaaS",
    "Construir um dashboard de monitoramento DevOps com gestão de alertas",
    "Projetar um dashboard executivo com KPIs e análise de tendências",
    "Criar um dashboard de gestão de frota com rastreamento GPS ao vivo",
  ],
};

const QUICK_IDEAS_EN: Record<string, string[]> = {
  "REST API": [
    "Build a REST API for user management with JWT auth",
    "Create a CRUD API for inventory tracking with rate limiting",
    "Design a webhook-driven REST API for payment processing",
    "Build a multi-tenant REST API with role-based access control",
  ],
  "Automation": [
    "Automate deployment pipeline with rollback on failure",
    "Build a workflow that syncs CRM data every hour",
    "Create an event-driven pipeline that processes incoming orders",
    "Automate infrastructure scaling based on traffic patterns",
  ],
  "AI Agent": [
    "Build an AI agent that triages customer support tickets",
    "Create an autonomous code review agent with safety guardrails",
    "Design a multi-step research agent that summarizes findings",
    "Build an AI agent that monitors logs and suggests fixes",
  ],
  "Dashboard": [
    "Create a real-time analytics dashboard for SaaS metrics",
    "Build a DevOps monitoring dashboard with alert management",
    "Design an executive dashboard with KPIs and trend analysis",
    "Create a fleet management dashboard with live GPS tracking",
  ],
};

const QUICK_IDEA_ICONS_PT: Record<string, React.ReactNode> = {
  "API REST": <Settings className="size-4" />,
  "Automação": <Zap className="size-4" />,
  "Agente IA": <Bot className="size-4" />,
  "Dashboard": <BarChart3 className="size-4" />,
};

const QUICK_IDEA_ICONS_EN: Record<string, React.ReactNode> = {
  "REST API": <Settings className="size-4" />,
  "Automation": <Zap className="size-4" />,
  "AI Agent": <Bot className="size-4" />,
  "Dashboard": <BarChart3 className="size-4" />,
};

function LandingPage() {
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const [message, setMessage] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isPt = locale === "pt-BR";
  const quickIdeas = isPt ? QUICK_IDEAS_PT : QUICK_IDEAS_EN;
  const quickIdeaIcons = isPt ? QUICK_IDEA_ICONS_PT : QUICK_IDEA_ICONS_EN;

  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }
  }, [message]);

  const handleSubmit = () => {
    if (!message.trim()) return;
    sessionStorage.setItem(IDEA_KEY, message);
    navigate("/auth");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleQuickIdea = (category: string) => {
    const ideas = quickIdeas[category];
    const randomIdea = ideas[Math.floor(Math.random() * ideas.length)];
    setMessage(randomIdea);
    textareaRef.current?.focus();
  };

  const howItWorksSteps = isPt
    ? [
        {
          step: "01",
          title: "Descreva sua ideia",
          desc: "Escreva em português ou inglês o que deseja construir — API, dashboard, automação ou SaaS completo.",
        },
        {
          step: "02",
          title: "IA arquiteta, gera e repara",
          desc: "Agentes especializados criam arquitetura, código TypeScript/React, validam segurança e auto-corrigem erros de build.",
        },
        {
          step: "03",
          title: "Publique em 1 clique",
          desc: "Hospedagem HTTPS gerenciada com logs ao vivo — sem precisar configurar GitHub ou Vercel. Baixe o .ZIP quando quiser.",
        },
      ]
    : [
        {
          step: "01",
          title: "Describe your idea",
          desc: "Write what you want to build in plain language — API, SaaS dashboard, internal tool, or workflow.",
        },
        {
          step: "02",
          title: "AI architects, builds & repairs",
          desc: "Specialized agents design the architecture, generate typed code, run security checks, and auto-repair build errors.",
        },
        {
          step: "03",
          title: "Deploy in 1 click",
          desc: "Managed HTTPS hosting with live build logs — zero GitHub or Vercel setup required. Export .ZIP or GitHub anytime.",
        },
      ];

  const featureHighlights = isPt
    ? [
        {
          icon: Rocket,
          title: "Deploy 1-Clique sem GitHub",
          desc: "Compilação real na nuvem com URL HTTPS pública pronta em segundos — zero tokens manuais para o usuário.",
        },
        {
          icon: Wrench,
          title: "Auto-Repair Automático",
          desc: "Se o build falhar, o AxionOS lê o erro exato, corrige os arquivos automaticamente e faz redeploy.",
        },
        {
          icon: Eye,
          title: "Live Preview Isolado",
          desc: "Inspecione telas em Desktop, Tablet e Mobile dentro de iframe sandboxed com console de erros.",
        },
        {
          icon: GitBranch,
          title: "Código 100% Seu (.ZIP & GitHub)",
          desc: "Exporte em .ZIP padrão ou conecte seu GitHub em 1 clique via OAuth com criptografia AES-256-GCM.",
        },
        {
          icon: Building2,
          title: "Multi-Tenant & Whitelabel",
          desc: "Convide sua equipe com papéis RBAC, gerencie workspaces e personalize logo e cores da organização.",
        },
        {
          icon: ShieldCheck,
          title: "Segurança Enterprise & LGPD",
          desc: "Row-Level Security por tenant, webhooks assinados, trilha de auditoria e exportação LGPD integrada.",
        },
      ]
    : [
        {
          icon: Rocket,
          title: "1-Click Managed Deploy",
          desc: "Real cloud builds with instant public HTTPS URLs — zero GitHub or Vercel setup required.",
        },
        {
          icon: Wrench,
          title: "Autonomous Build Repair",
          desc: "When builds fail, AxionOS reads exact compiler logs, patches code automatically, and redeploys.",
        },
        {
          icon: Eye,
          title: "Sandboxed Live Preview",
          desc: "Inspect responsive Desktop, Tablet, and Mobile views inside an isolated sandbox iframe.",
        },
        {
          icon: GitBranch,
          title: "100% Code Ownership",
          desc: "Download standard .ZIP archives or connect GitHub in 1 click via OAuth with AES-256-GCM encryption.",
        },
        {
          icon: Building2,
          title: "Multi-Tenant & Whitelabel",
          desc: "Invite teams with fine-grained RBAC, switch workspaces, and customize brand logo and theme.",
        },
        {
          icon: ShieldCheck,
          title: "Enterprise Security & LGPD",
          desc: "Strict tenant RLS isolation, signed webhooks, audit logs, and built-in data export.",
        },
      ];

  const pricingPreview = [
    {
      name: "Free",
      price: "$0",
      credits: isPt ? "500 créditos/mês" : "500 credits/mo",
      summary: isPt ? "Para testar ideias e publicar até 3 apps." : "Try ideas and deploy up to 3 apps.",
    },
    {
      name: "Starter",
      price: "$29",
      credits: isPt ? "2.000 créditos/mês" : "2,000 credits/mo",
      summary: isPt ? "Para criadores solo lançando produtos reais." : "For solo builders shipping real apps.",
    },
    {
      name: "Pro",
      price: "$99",
      credits: isPt ? "10.000 créditos/mês" : "10,000 credits/mo",
      summary: isPt ? "Equipes, Whitelabel e 6 execuções paralelas." : "Teams, Whitelabel, and 6 parallel runs.",
      highlight: true,
    },
  ];

  return (
    <div className="relative flex flex-col min-h-screen w-full overflow-x-hidden bg-background text-foreground">
      {/* Top sticky navigation */}
      <header className="sticky top-0 z-30 w-full border-b border-border/40 bg-background/75 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2">
            <img src={axionLogo} alt="AxionOS" className="h-7 w-7" />
            <span className="font-display text-base font-bold tracking-tight">
              Axion<span className="font-normal text-muted-foreground">OS</span>
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-muted-foreground">
            <a href="#como-funciona" className="hover:text-foreground transition-colors">
              {isPt ? "Como Funciona" : "How It Works"}
            </a>
            <a href="#recursos" className="hover:text-foreground transition-colors">
              {isPt ? "Recursos" : "Features"}
            </a>
            <Link to="/pricing" className="hover:text-foreground transition-colors">
              {isPt ? "Preços" : "Pricing"}
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <LanguageToggle compact />
            <button
              onClick={() => navigate("/auth")}
              className="px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              {t("landing.signIn")}
            </button>
            <button
              onClick={() => navigate("/auth")}
              className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              {isPt ? "Começar Grátis" : "Start Free"}
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative flex flex-col items-center justify-center min-h-[calc(100vh-3.5rem)] w-full overflow-hidden py-16">
        {/* Neural particle background */}
        <div className="absolute inset-0 z-0">
          <NeuralBackground
            color="hsl(198, 100%, 50%)"
            trailOpacity={0.08}
            particleCount={500}
            speed={0.2}
          />
        </div>

        {/* Planet / Sun-rise effect */}
        <div
          className="absolute left-1/2 w-[1600px] h-[1600px] sm:w-[3043px] sm:h-[2865px] pointer-events-none z-[2]"
          style={{ bottom: "-2500px", transform: "translateX(-50%)" }}
        >
          <div className="absolute w-full h-full rounded-full" style={{ background: "radial-gradient(43.89% 25.74% at 50.02% 2.76%, hsl(var(--surface-deep)) 0%, hsl(var(--background)) 100%)", border: "2px solid rgba(255,255,255,0.9)", boxShadow: "0 0 40px 8px rgba(255,255,255,0.25), 0 0 80px 20px rgba(20, 136, 252, 0.3)", zIndex: 5 }} />
          <div className="absolute w-full h-full rounded-full bg-background mt-[2px]" style={{ border: "12px solid #b7d7f6", zIndex: 4 }} />
          <div className="absolute w-full h-full rounded-full bg-background mt-[4px]" style={{ border: "12px solid #8fc1f2", zIndex: 3 }} />
          <div className="absolute w-full h-full rounded-full bg-background mt-[6px]" style={{ border: "12px solid #64acf6", zIndex: 2 }} />
          <div className="absolute w-full h-full rounded-full bg-background mt-[8px]" style={{ border: "10px solid #1172e2", boxShadow: "0 0 30px 10px rgba(17, 114, 226, 0.5)", zIndex: 1 }} />
        </div>

        {/* Radial glow above planet */}
        <div
          className="absolute left-1/2 -translate-x-1/2 w-[4000px] h-[1800px] pointer-events-none z-[3]"
          style={{
            bottom: 0,
            background:
              "radial-gradient(circle at center 100%, rgba(20, 136, 252, 0.8) 0%, rgba(20, 136, 252, 0.35) 8%, rgba(20, 136, 252, 0.18) 12%, rgba(20, 136, 252, 0.08) 16%, transparent 22%)",
          }}
        />

        {/* Main hero content */}
        <div className="relative z-10 flex flex-col items-center w-full px-4">
          {/* Logo */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
            className="mb-4"
          >
            <img
              src={axionLogo}
              alt="AxionOS Logo"
              className="h-14 w-14 drop-shadow-[0_0_32px_hsl(198_100%_50%_/_0.35)]"
            />
          </motion.div>

          {/* Title */}
          <motion.h1
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.1 }}
            className="text-6xl sm:text-7xl font-bold font-display tracking-tight mb-3"
          >
            <span
              className="bg-clip-text text-transparent"
              style={{
                backgroundImage:
                  "linear-gradient(180deg, #ffffff 0%, #4da5fc 100%)",
              }}
            >
              Axion
            </span>
            <span className="text-foreground font-bold">OS</span>
          </motion.h1>

          {/* Tagline */}
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.18 }}
            className="text-[11px] sm:text-xs uppercase tracking-[0.25em] text-muted-foreground font-medium mb-6 text-center"
          >
            {t("landing.tagline")}
          </motion.p>

          {/* Subtitle */}
          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.25 }}
            className="text-base sm:text-lg text-muted-foreground/80 mb-12 text-center max-w-lg"
          >
            {t("landing.subtitle")}
          </motion.p>

          {/* Chat input */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.35 }}
            className="w-full max-w-[680px]"
          >
            <div className="relative rounded-2xl bg-card ring-1 ring-border shadow-[0_2px_24px_rgba(0,0,0,0.4)]">
              <GlowingEffect
                spread={40}
                glow
                disabled={false}
                proximity={64}
                inactiveZone={0.01}
                borderWidth={2}
              />
              <textarea
                ref={textareaRef}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t("landing.placeholder")}
                className="w-full resize-none bg-transparent text-[15px] text-foreground placeholder:text-muted-foreground/50 px-5 pt-5 pb-3 focus:outline-none min-h-[80px] max-h-[200px] rounded-2xl"
                style={{ height: "80px" }}
              />

              <div className="flex items-center justify-between px-4 pb-4 pt-1">
                <span className="text-[11px] text-muted-foreground/70 hidden sm:inline">
                  {isPt ? "500 créditos grátis · Sem cartão de crédito" : "500 free credits · No credit card"}
                </span>
                <button
                  onClick={handleSubmit}
                  disabled={!message.trim()}
                  className="ml-auto flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-primary/90 hover:bg-primary text-primary-foreground transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed active:scale-95 glow-primary"
                >
                  <span>{t("landing.createProject")}</span>
                  <ArrowRight className="size-4" />
                </button>
              </div>
            </div>
          </motion.div>

          {/* Quick idea chips */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.45 }}
            className="flex flex-wrap items-center justify-center gap-2 mt-6"
          >
            {Object.keys(quickIdeas).map((category) => (
              <button
                key={category}
                onClick={() => handleQuickIdea(category)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border border-border bg-card/50 hover:bg-card text-muted-foreground hover:text-foreground transition-all duration-200 active:scale-95"
              >
                {quickIdeaIcons[category]}
                <span>{category}</span>
              </button>
            ))}
          </motion.div>
        </div>
      </section>

      {/* How it works */}
      <section id="como-funciona" className="relative z-10 border-t border-border/40 bg-background py-20 px-4">
        <div className="mx-auto max-w-6xl space-y-12">
          <div className="text-center max-w-2xl mx-auto space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-[11px] font-medium text-primary">
              <Sparkles className="h-3 w-3" />
              {isPt ? "Da ideia ao ar em minutos" : "From idea to live URL in minutes"}
            </span>
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
              {isPt ? "Como o AxionOS funciona" : "How AxionOS works"}
            </h2>
          </div>

          <div className="grid gap-6 md:grid-cols-3">
            {howItWorksSteps.map((s) => (
              <div
                key={s.step}
                className="rounded-2xl border border-border/50 bg-card/50 p-6 space-y-3"
              >
                <span className="font-mono text-xs font-bold text-primary">{s.step}</span>
                <h3 className="font-display text-lg font-semibold">{s.title}</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features Bento Grid */}
      <section id="recursos" className="relative z-10 border-t border-border/40 bg-card/20 py-20 px-4">
        <div className="mx-auto max-w-6xl space-y-12">
          <div className="text-center max-w-2xl mx-auto space-y-3">
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
              {isPt ? "Engenharia pronta para produção, não apenas protótipos" : "Production-grade engineering, not throwaway demos"}
            </h2>
            <p className="text-sm sm:text-base text-muted-foreground">
              {isPt
                ? "Tudo que você precisa para criar, validar, publicar e operar software comercial com segurança multi-tenant."
                : "Everything you need to generate, validate, deploy, and operate commercial software safely."}
            </p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {featureHighlights.map((f) => {
              const Icon = f.icon;
              return (
                <div
                  key={f.title}
                  className="rounded-2xl border border-border/50 bg-card/70 p-6 space-y-3 hover:border-primary/40 transition-colors"
                >
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="font-display text-base font-semibold">{f.title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{f.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Compact Pricing Preview */}
      <section className="relative z-10 border-t border-border/40 bg-background py-20 px-4">
        <div className="mx-auto max-w-5xl space-y-10">
          <div className="text-center space-y-3">
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
              {isPt ? "Comece grátis, escale conforme cresce" : "Start free, scale as you grow"}
            </h2>
            <p className="text-sm sm:text-base text-muted-foreground">
              {isPt
                ? "Créditos mensais inclusos em todos os planos e pacotes avulsos sob demanda."
                : "Monthly credits included in every plan plus on-demand credit packs."}
            </p>
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            {pricingPreview.map((tier) => (
              <div
                key={tier.name}
                className={`rounded-2xl border p-6 flex flex-col justify-between space-y-5 ${
                  tier.highlight
                    ? "border-primary/60 bg-primary/[0.04] ring-1 ring-primary/30"
                    : "border-border/50 bg-card/50"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-lg font-bold">{tier.name}</h3>
                    <span className="font-display text-2xl font-bold">
                      {tier.price}
                      <span className="text-xs font-normal text-muted-foreground">
                        /{isPt ? "mês" : "mo"}
                      </span>
                    </span>
                  </div>
                  <p className="text-xs font-medium text-primary flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {tier.credits}
                  </p>
                  <p className="text-sm text-muted-foreground pt-1">{tier.summary}</p>
                </div>
                <button
                  onClick={() => navigate("/pricing")}
                  className={`w-full rounded-lg py-2 text-xs font-medium transition-colors ${
                    tier.highlight
                      ? "bg-primary text-primary-foreground hover:bg-primary/90"
                      : "border border-border hover:bg-muted/50"
                  }`}
                >
                  {isPt ? "Ver detalhes" : "See details"}
                </button>
              </div>
            ))}
          </div>

          <div className="text-center">
            <Link
              to="/pricing"
              className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
            >
              {isPt ? "Ver comparativo completo, plano Enterprise e FAQ" : "View full comparison, Enterprise & FAQ"}
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* Commercial Footer */}
      <footer className="relative z-10 border-t border-border/40 bg-card/30 py-8 px-4">
        <div className="mx-auto max-w-6xl flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <img src={axionLogo} alt="AxionOS" className="h-5 w-5" />
            <span>
              © {new Date().getFullYear()} AxionOS · TechStore Brasil.{" "}
              {isPt ? "Todos os direitos reservados." : "All rights reserved."}
            </span>
          </div>
          <div className="flex items-center gap-5">
            <Link to="/pricing" className="hover:text-foreground transition-colors">
              {isPt ? "Preços" : "Pricing"}
            </Link>
            <a href="/terms-of-service.html" className="hover:text-foreground transition-colors">
              {isPt ? "Termos de Uso" : "Terms of Service"}
            </a>
            <a href="/privacy-policy.html" className="hover:text-foreground transition-colors">
              {isPt ? "Política de Privacidade" : "Privacy Policy"}
            </a>
            <Link to="/auth" className="hover:text-foreground transition-colors">
              {t("landing.signIn")}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  React.useEffect(() => {
    if (!loading && user) {
      const saved = sessionStorage.getItem(IDEA_KEY);
      if (saved && saved.trim()) {
        // Forward pending idea captured on LandingPage to Projects wizard (consumed there)
        navigate("/builder/projects", { replace: true });
      }
    }
  }, [user, loading, navigate]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    );
  }

  if (user) {
    return (
      <AppLayout>
        <OperationalDashboard />
      </AppLayout>
    );
  }

  return <LandingPage />;
}
