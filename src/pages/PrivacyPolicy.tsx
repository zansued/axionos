import { Link } from "react-router-dom";
import { useI18n } from "@/contexts/I18nContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ArrowLeft, ShieldCheck } from "lucide-react";

export default function PrivacyPolicy() {
  const { locale } = useI18n();
  const isPt = locale === "pt-BR";

  return (
    <div className="min-h-screen bg-background text-foreground py-12 px-4">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex items-center justify-between">
          <Button asChild variant="ghost" size="sm">
            <Link to="/">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {isPt ? "Voltar" : "Back"}
            </Link>
          </Button>
          <span className="text-xs text-muted-foreground">
            {isPt ? "Versão 2026-12 · LGPD (Lei 13.709/2018)" : "Version 2026-12 · Privacy & LGPD"}
          </span>
        </div>

        <Card className="border-border/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-display text-2xl">
              <ShieldCheck className="h-6 w-6 text-primary" />
              {isPt ? "Política de Privacidade — AxionOS" : "Privacy Policy — AxionOS"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 text-sm leading-relaxed text-muted-foreground">
            {isPt ? (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">1. Dados Coletados e Finalidade</h2>
                  <p>
                    O AxionOS trata dados pessoais estritamente necessários para operar a plataforma SaaS:
                    identificação de conta (nome, e-mail, provedor OAuth), dados organizacionais e de papéis
                    (RBAC), prompts/iniciativas enviadas ao pipeline de engenharia, métricas de uso/créditos e
                    trilhas de auditoria de segurança.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">2. Bases Legais (LGPD)</h2>
                  <p>
                    O tratamento fundamenta-se na execução de contrato (Art. 7º, V), cumprimento de obrigação
                    legal/fiscal (Art. 7º, II), legítimo interesse para prevenção a fraudes e segurança da
                    infraestrutura (Art. 7º, IX) e consentimento quando aplicável (Art. 7º, I).
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">3. Suboperadores e Transferência Internacional</h2>
                  <p>
                    Para execução do serviço, utilizamos infraestrutura e provedores especializados com
                    criptografia em trânsito (TLS) e isolamento multi-tenant: <strong>Supabase / Lovable Cloud</strong>{" "}
                    (banco de dados e autenticação), <strong>OpenAI</strong> e <strong>DeepSeek</strong> (inferência de IA),{" "}
                    <strong>Stripe</strong> (pagamentos e assinaturas) e <strong>GitHub</strong> (quando conectado pelo cliente).
                    Tokens de integração GitHub são armazenados com acesso restrito exclusivamente ao backend.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">4. Retenção e Segurança</h2>
                  <p>
                    Os dados permanecem armazenados enquanto a conta estiver ativa ou pelo prazo legal exigido
                    para obrigações fiscais e de auditoria. Adotamos Row-Level Security (RLS), isolamento por
                    organização, validação criptográfica de webhooks e cabeçalhos HTTP restritivos (HSTS/CSP).
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">5. Direitos do Titular (Art. 18 da LGPD)</h2>
                  <p>
                    Você pode exportar seus dados em formato JSON diretamente em{" "}
                    <Link to="/owner/settings" className="text-primary hover:underline">
                      Configurações → Privacidade (LGPD)
                    </Link>
                    , bem como solicitar correção, revogação de consentimento ou eliminação definitiva da conta
                    pelo canal do Encarregado (DPO): <strong>privacidade@axionos.com</strong>.
                  </p>
                </section>
              </>
            ) : (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">1. Data Collected & Purpose</h2>
                  <p>
                    AxionOS processes personal data strictly required to operate the SaaS platform: account
                    identifiers (name, email, OAuth provider), organization memberships and roles, user-submitted
                    project prompts/initiatives, credit/usage telemetry, and security audit logs.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">2. Legal Bases (LGPD / GDPR)</h2>
                  <p>
                    Processing relies on contract performance, legal/tax compliance, legitimate interest for
                    platform security and fraud prevention, and explicit consent where required.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">3. Subprocessors</h2>
                  <p>
                    We rely on encrypted infrastructure and subprocessors: <strong>Supabase / Lovable Cloud</strong>{" "}
                    (database & auth), <strong>OpenAI</strong> and <strong>DeepSeek</strong> (AI inference),{" "}
                    <strong>Stripe</strong> (billing & subscriptions), and <strong>GitHub</strong> (when connected by the user).
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">4. Your Rights & Data Export</h2>
                  <p>
                    You can export your personal data in JSON format from{" "}
                    <Link to="/owner/settings" className="text-primary hover:underline">
                      Settings → Privacy (LGPD)
                    </Link>{" "}
                    or contact our Data Protection Officer at <strong>privacidade@axionos.com</strong> for
                    correction or deletion requests.
                  </p>
                </section>
              </>
            )}

            <div className="pt-4 border-t border-border/40 flex gap-4 text-xs">
              <Link to="/terms" className="text-primary hover:underline">
                {isPt ? "Ler Termos de Uso" : "Read Terms of Service"}
              </Link>
              <Link to="/auth" className="text-muted-foreground hover:text-foreground">
                {isPt ? "Acessar conta" : "Sign in"}
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
