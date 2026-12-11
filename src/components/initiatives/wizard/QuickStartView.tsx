import { useState, useMemo, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sparkles, ChevronDown, ChevronUp, Loader2, Globe, Users, FileText, Brain, Zap, BarChart3, Rocket,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { GENERATION_INTENTS } from "./types";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/contexts/I18nContext";

interface ExpressCreateExtra {
  referenceUrl?: string;
  competitor?: string;
  additionalContext?: string;
}

interface Props {
  onAnalyze: (idea: string, referenceUrl?: string, competitor?: string, additionalContext?: string, depth?: string) => void;
  onExpressCreate?: (idea: string, depth?: string, extra?: ExpressCreateExtra) => Promise<unknown> | void;
  onManualCreate?: (idea: string, depth?: string) => void;
  initialIdea?: string;
  analysisFailed?: boolean;
  isAnalyzing: boolean;
  isSubmitting?: boolean;
}

// --- Lightweight heuristic engine (no AI call, instant) ---

const PRODUCT_PATTERNS: { pattern: RegExp; typeEn: string; typePt: string; complexity: "Low" | "Medium" | "High"; competitors: string[] }[] = [
  { pattern: /\b(saas|subscription|recurring|monthly plan|assinatura|recorrente|mensalidade)\b/i, typeEn: "SaaS platform", typePt: "Plataforma SaaS", complexity: "High", competitors: [] },
  { pattern: /\b(dashboard|analytics|metrics|kpi|report|painel|métricas|relatório)\b/i, typeEn: "Analytics dashboard", typePt: "Dashboard analítico", complexity: "Medium", competitors: ["Metabase", "Grafana", "Mixpanel"] },
  { pattern: /\b(appointment|booking|schedule|calendar|reservation|agendamento|agenda|consulta|reserva)\b/i, typeEn: "Booking system", typePt: "Sistema de agendamento", complexity: "Medium", competitors: ["Calendly", "Cal.com", "Acuity"] },
  { pattern: /\b(e-?commerce|shop|store|cart|checkout|product catalog|loja|carrinho|catálogo)\b/i, typeEn: "E-commerce platform", typePt: "Plataforma de e-commerce", complexity: "High", competitors: ["Shopify", "WooCommerce", "Stripe"] },
  { pattern: /\b(crm|customer relationship|lead|pipeline|sales|vendas|funil|clientes)\b/i, typeEn: "CRM system", typePt: "Sistema CRM", complexity: "High", competitors: ["HubSpot", "Salesforce", "Pipedrive"] },
  { pattern: /\b(marketplace|two.?sided|buyer.*seller|vendor|vendedores|anunciantes)\b/i, typeEn: "Marketplace", typePt: "Marketplace", complexity: "High", competitors: ["Sharetribe", "Arcadier"] },
  { pattern: /\b(chat|messaging|real.?time|notification|mensagens|atendimento|whatsapp)\b/i, typeEn: "Messaging platform", typePt: "Plataforma de mensagens", complexity: "Medium", competitors: ["Slack", "Discord", "Intercom"] },
  { pattern: /\b(project management|task|kanban|sprint|agile|tarefas|projetos)\b/i, typeEn: "Project management tool", typePt: "Gestão de projetos", complexity: "Medium", competitors: ["Linear", "Jira", "Asana"] },
  { pattern: /\b(clinic|patient|medical|health|ehr|hospital|clínica|paciente|médic[oa]|saúde|prontuário|odontológic[ao])\b/i, typeEn: "Healthcare platform", typePt: "Plataforma de saúde", complexity: "High", competitors: ["SimplePractice", "Doctolib", "Jane App"] },
  { pattern: /\b(education|course|learning|lms|student|curso|aluno|ensino|escola|aula)\b/i, typeEn: "EdTech platform", typePt: "Plataforma EdTech", complexity: "Medium", competitors: ["Teachable", "Thinkific", "Udemy"] },
  { pattern: /\b(landing|page|waitlist|launch|coming soon|página de captura|lista de espera)\b/i, typeEn: "Landing page", typePt: "Landing page", complexity: "Low", competitors: [] },
  { pattern: /\b(crud|admin|internal tool|back.?office|ferramenta interna|administrativo)\b/i, typeEn: "Internal tool", typePt: "Ferramenta interna", complexity: "Low", competitors: ["Retool", "Appsmith"] },
  { pattern: /\b(social|feed|post|follow|community|forum|comunidade|fórum|rede social)\b/i, typeEn: "Social platform", typePt: "Plataforma social", complexity: "High", competitors: ["Circle", "Discord", "Mighty Networks"] },
  { pattern: /\b(fintech|payment|invoice|billing|wallet|pagamento|fatura|cobrança|financeiro|pix)\b/i, typeEn: "Fintech application", typePt: "Aplicação financeira", complexity: "High", competitors: ["Stripe", "Square", "PayPal"] },
  { pattern: /\b(ai|artificial intelligence|machine learning|gpt|llm|chatbot|ia|inteligência artificial|agente)\b/i, typeEn: "AI-powered product", typePt: "Produto com IA", complexity: "High", competitors: [] },
];

const COMPLEXITY_META: Record<"Low" | "Medium" | "High", {
  labelEn: string;
  labelPt: string;
  stagesEn: string;
  stagesPt: string;
  duration: string;
  costEn: string;
  costPt: string;
}> = {
  Low: { labelEn: "Low", labelPt: "Baixa", stagesEn: "~12 stages", stagesPt: "~12 etapas", duration: "~3 min", costEn: "Low", costPt: "Baixo" },
  Medium: { labelEn: "Medium", labelPt: "Média", stagesEn: "~24 stages", stagesPt: "~24 etapas", duration: "~5 min", costEn: "Medium", costPt: "Médio" },
  High: { labelEn: "High", labelPt: "Alta", stagesEn: "32 stages", stagesPt: "32 etapas", duration: "~7 min", costEn: "Medium", costPt: "Médio" },
};

function detectIntent(text: string) {
  if (text.trim().length < 15) return null;

  let bestMatch: (typeof PRODUCT_PATTERNS)[number] | null = null;
  const allCompetitors: string[] = [];

  for (const p of PRODUCT_PATTERNS) {
    if (p.pattern.test(text)) {
      if (!bestMatch) bestMatch = p;
      allCompetitors.push(...p.competitors);
    }
  }

  if (!bestMatch) {
    if (text.trim().length > 40) {
      return {
        typeEn: "Custom product",
        typePt: "Produto sob medida",
        complexity: "Medium" as const,
        competitors: [] as string[],
        meta: COMPLEXITY_META.Medium,
      };
    }
    return null;
  }

  const uniqueCompetitors = [...new Set(allCompetitors)].slice(0, 3);
  return {
    typeEn: bestMatch.typeEn,
    typePt: bestMatch.typePt,
    complexity: bestMatch.complexity,
    competitors: uniqueCompetitors,
    meta: COMPLEXITY_META[bestMatch.complexity],
  };
}

export function QuickStartView({
  onAnalyze,
  onExpressCreate,
  onManualCreate,
  initialIdea = "",
  analysisFailed = false,
  isAnalyzing,
  isSubmitting = false,
}: Props) {
  const { locale } = useI18n();
  const en = locale === "en-US";
  const [idea, setIdea] = useState(initialIdea);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [referenceUrl, setReferenceUrl] = useState("");
  const [competitor, setCompetitor] = useState("");
  const [additionalContext, setAdditionalContext] = useState("");
  const [depth, setDepth] = useState("full_pipeline");

  useEffect(() => {
    if (initialIdea && !idea) {
      setIdea(initialIdea);
    }
  }, [initialIdea, idea]);

  const prediction = useMemo(() => detectIntent(idea), [idea]);

  const handleAnalyzeSubmit = () => {
    if (!idea.trim()) return;
    onAnalyze(
      idea.trim(),
      referenceUrl.trim() || undefined,
      competitor.trim() || undefined,
      additionalContext.trim() || undefined,
      depth,
    );
  };

  const handleExpressSubmit = () => {
    const clean = idea.trim();
    if (!clean) return;
    if (onExpressCreate) {
      void onExpressCreate(clean, depth, {
        referenceUrl: referenceUrl.trim() || undefined,
        competitor: competitor.trim() || undefined,
        additionalContext: additionalContext.trim() || undefined,
      });
    } else if (onManualCreate) {
      onManualCreate(clean, depth);
    } else {
      handleAnalyzeSubmit();
    }
  };

  if (isAnalyzing) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-4">
        <div className="relative">
          <div className="absolute inset-0 rounded-full bg-primary/10 animate-ping" />
          <div className="relative flex items-center justify-center w-14 h-14 rounded-full bg-primary/10">
            <Sparkles className="h-6 w-6 text-primary animate-pulse" />
          </div>
        </div>
        <div className="text-center space-y-1.5">
          <p className="text-sm font-medium">
            {en ? "Analyzing your idea..." : "Analisando sua ideia..."}
          </p>
          <p className="text-xs text-muted-foreground max-w-xs">
            {en
              ? "AxionOS is researching the market, identifying pain points, analyzing competitors, and generating your initiative blueprint."
              : "O AxionOS está pesquisando o mercado, mapeando dores, analisando concorrentes e gerando o blueprint da sua iniciativa."}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground/60 font-mono">
          <Loader2 className="h-3 w-3 animate-spin" />
          {en ? "Running AI analysis..." : "Executando análise com IA..."}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Textarea
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
          onInput={(e) => setIdea(e.currentTarget.value)}
          placeholder={
            en
              ? "Describe what you want to build...\n\nExample: A SaaS platform for small clinics to manage appointments, patients, and billing. It should have a dashboard for clinic owners, automated email reminders, and payment integration."
              : "Descreva o que você quer construir...\n\nExemplo: Uma plataforma SaaS para clínicas pequenas gerenciarem agendamentos, pacientes e cobranças, com painel administrativo, lembretes automáticos e pagamentos."
          }
          className="min-h-[140px] text-sm resize-none"
          autoFocus
        />
        <p className="text-[10px] text-muted-foreground">
          {en
            ? "Describe your product idea in plain language. AxionOS automatically plans, builds, validates, and prepares 1-click deploy."
            : "Descreva sua ideia em linguagem natural. O AxionOS planeja, constrói, valida e prepara o deploy em 1 clique automaticamente."}
        </p>
      </div>

      {analysisFailed && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
          {en
            ? "AI pre-analysis is unavailable right now — click \"Create & Build Now\" below to start the build pipeline immediately."
            : "A pré-análise de IA está indisponível no momento — clique em \"Criar e Construir Agora\" abaixo para iniciar a construção imediatamente."}
        </div>
      )}

      {/* Live AI prediction */}
      {prediction && (
        <div className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2.5 animate-in fade-in-0 slide-in-from-top-1 duration-300 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono">
            <Brain className="h-3 w-3 text-primary animate-pulse" />
            {en ? "AxionOS is analyzing..." : "AxionOS analisando..."}
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-0.5">
              <span className="text-[9px] text-muted-foreground uppercase tracking-wider">
                {en ? "Detected type" : "Tipo detectado"}
              </span>
              <p className="text-xs font-medium">{en ? prediction.typeEn : prediction.typePt}</p>
            </div>
            <div className="space-y-0.5">
              <span className="text-[9px] text-muted-foreground uppercase tracking-wider">
                {en ? "Complexity" : "Complexidade"}
              </span>
              <p className="text-xs font-medium flex items-center gap-1">
                <Zap className="h-3 w-3" />
                {en ? prediction.meta.labelEn : prediction.meta.labelPt}
              </p>
            </div>
            <div className="space-y-0.5">
              <span className="text-[9px] text-muted-foreground uppercase tracking-wider">
                {en ? "Pipeline" : "Pipeline"}
              </span>
              <p className="text-xs font-medium flex items-center gap-1">
                <BarChart3 className="h-3 w-3" />
                {en ? prediction.meta.stagesEn : prediction.meta.stagesPt}
              </p>
            </div>
          </div>
          {prediction.competitors.length > 0 && (
            <div className="flex items-center gap-1.5 pt-0.5 flex-wrap">
              <span className="text-[9px] text-muted-foreground">
                {en ? "Similar products:" : "Referências:"}
              </span>
              {prediction.competitors.map((c) => (
                <Badge key={c} variant="outline" className="text-[9px] h-4 px-1.5 font-normal">{c}</Badge>
              ))}
            </div>
          )}
          <div className="flex items-center gap-3 text-[9px] text-muted-foreground/70 font-mono pt-0.5">
            <span>⏱ {prediction.meta.duration}</span>
            <span>💰 {en ? `Cost: ${prediction.meta.costEn}` : `Custo: ${prediction.meta.costPt}`}</span>
          </div>
        </div>
      )}

      {/* Intent selector */}
      <div className="space-y-2">
        <Label className="text-xs text-muted-foreground">
          {en ? "How should AxionOS help you?" : "Como o AxionOS deve ajudar você?"}
        </Label>
        <div className="grid gap-2 grid-cols-2">
          {GENERATION_INTENTS.map((intent) => (
            <button
              key={intent.value}
              type="button"
              onClick={() => setDepth(intent.value)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-all text-xs",
                depth === intent.value
                  ? "border-foreground bg-accent"
                  : "border-border hover:border-muted-foreground/40"
              )}
            >
              <div className="flex items-center gap-1.5 font-medium w-full">
                <span>{intent.icon}</span>
                <span>{en ? intent.label : intent.labelPt}</span>
                {"badge" in intent && intent.badge && (
                  <Badge variant="secondary" className="text-[9px] ml-auto">
                    {en ? intent.badge : intent.badgePt}
                  </Badge>
                )}
              </div>
              <span className="text-[10px] text-muted-foreground">
                {en ? intent.description : intent.descriptionPt}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Advanced options toggle */}
      <button
        type="button"
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
      >
        {showAdvanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {en ? "Additional context (optional)" : "Contexto adicional (opcional)"}
      </button>

      {showAdvanced && (
        <div className={cn("space-y-3 rounded-lg border border-border/50 bg-muted/30 p-3 animate-in fade-in-0 slide-in-from-top-1 duration-200")}>
          <div className="space-y-1.5">
            <Label className="text-xs flex items-center gap-1.5">
              <Globe className="h-3 w-3" /> {en ? "Reference URL" : "URL de Referência"}
            </Label>
            <Input
              value={referenceUrl}
              onChange={(e) => setReferenceUrl(e.target.value)}
              placeholder={en ? "https://competitor.com or inspiration site" : "https://concorrente.com ou site de inspiração"}
              className="h-8 text-xs"
              type="url"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs flex items-center gap-1.5">
              <Users className="h-3 w-3" /> {en ? "Known Competitor" : "Concorrente Conhecido"}
            </Label>
            <Input
              value={competitor}
              onChange={(e) => setCompetitor(e.target.value)}
              placeholder={en ? "e.g. Calendly, Doctolib" : "ex.: Calendly, Doctoralia"}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs flex items-center gap-1.5">
              <FileText className="h-3 w-3" /> {en ? "Additional Context" : "Contexto Adicional"}
            </Label>
            <Textarea
              value={additionalContext}
              onChange={(e) => setAdditionalContext(e.target.value)}
              onInput={(e) => setAdditionalContext(e.currentTarget.value)}
              placeholder={en ? "Any extra requirements, constraints, or preferences..." : "Requisitos extras, restrições ou preferências..."}
              className="min-h-[50px] text-xs"
            />
          </div>
        </div>
      )}

      <div className="space-y-2 pt-1">
        <Button
          type="button"
          className="w-full gap-2 font-semibold"
          onClick={handleExpressSubmit}
          disabled={!idea.trim() || isSubmitting}
          size="lg"
        >
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
          {isSubmitting
            ? (en ? "Creating & starting pipeline..." : "Criando e iniciando construção...")
            : (en ? "Create & Build Now" : "Criar e Construir Agora")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full gap-2 text-xs"
          onClick={handleAnalyzeSubmit}
          disabled={!idea.trim() || isSubmitting}
          size="sm"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {en ? "Analyze & Simulate (Advanced)" : "Analisar e Simular (Modo Avançado)"}
        </Button>
        {analysisFailed && onManualCreate && (
          <Button
            type="button"
            variant="ghost"
            className="w-full text-xs text-muted-foreground"
            size="sm"
            disabled={!idea.trim() || isSubmitting}
            onClick={() => onManualCreate(idea.trim(), depth)}
          >
            {en ? "Configure details manually before building" : "Configurar detalhes manualmente antes de construir"}
          </Button>
        )}
      </div>
    </div>
  );
}
