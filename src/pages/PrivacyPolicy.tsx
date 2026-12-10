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
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <Button asChild variant="ghost" size="sm">
            <Link to="/">
              <ArrowLeft className="mr-2 h-4 w-4" />
              {isPt ? "Voltar" : "Back"}
            </Link>
          </Button>
          <span className="text-xs text-muted-foreground">
            {isPt
              ? "Versão 2026-12 · LGPD (Lei 13.709/2018) & Google API Services User Data Policy"
              : "Version 2026-12 · LGPD & Google API Services User Data Policy"}
          </span>
        </div>

        <Card className="border-border/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-display text-2xl">
              <ShieldCheck className="h-6 w-6 text-primary" />
              {isPt
                ? "Política de Privacidade — AxionOS (TechStore Brasil)"
                : "Privacy Policy — AxionOS (TechStore Brasil)"}
            </CardTitle>
            <p className="text-xs text-muted-foreground pt-1">
              {isPt
                ? "Controlador: TechStore Brasil (https://techstorebrasil.com) · Aplicativo: AxionOS (https://aios.techstorebrasil.com)"
                : "Data Controller: TechStore Brasil (https://techstorebrasil.com) · Application: AxionOS (https://aios.techstorebrasil.com)"}
            </p>
          </CardHeader>
          <CardContent className="space-y-5 text-sm leading-relaxed text-muted-foreground">
            {isPt ? (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">1. Sobre o Aplicativo</h2>
                  <p>
                    O <strong>AxionOS</strong> é uma plataforma SaaS operada pela{" "}
                    <strong>TechStore Brasil</strong> para planejamento, geração, preview isolado e
                    publicação assistida de aplicações de software.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    2. Dados Coletados e Google OAuth
                  </h2>
                  <p>
                    Ao utilizar o login com <strong>Google OAuth</strong>, o AxionOS solicita apenas
                    os escopos básicos de autenticação (<code>openid</code>, <code>email</code> e{" "}
                    <code>profile</code>), coletando exclusivamente <strong>nome completo</strong>,{" "}
                    <strong>endereço de e-mail</strong>, <strong>foto de perfil</strong> e
                    identificador único Google (<code>sub</code>). Não acessamos Gmail, Google Drive,
                    Agenda ou quaisquer outros escopos sensíveis ou restritos.
                  </p>
                  <p>
                    Para operar o serviço SaaS, tratamos ainda dados organizacionais e de papéis
                    (RBAC), prompts/iniciativas enviadas ao pipeline de engenharia, métricas de
                    uso/créditos, identificadores de assinatura Stripe (sem armazenar dados de cartão),
                    tokens GitHub criptografados quando conectados voluntariamente pelo usuário e
                    trilhas de auditoria de segurança.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    3. Finalidade e Uso Limitado (Google API Services User Data Policy)
                  </h2>
                  <p>
                    Os dados coletados — incluindo os dados obtidos via Google OAuth — são usados
                    estritamente para autenticar sua conta, gerenciar sua organização/workspace,
                    executar o pipeline solicitado, processar assinaturas e proteger a plataforma
                    contra fraudes. <strong>Não vendemos dados pessoais</strong>,{" "}
                    <strong>não exibimos anúncios direcionados</strong> e{" "}
                    <strong>
                      não utilizamos dados de perfil Google para treinar modelos de inteligência
                      artificial
                    </strong>
                    .
                  </p>
                  <blockquote className="rounded-md border-l-2 border-primary bg-primary/5 px-3 py-2 text-xs text-foreground">
                    AxionOS&apos;s use and transfer to any other app of information received from
                    Google APIs will adhere to the{" "}
                    <a
                      href="https://developers.google.com/terms/api-services-user-data-policy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      Google API Services User Data Policy
                    </a>
                    , including the Limited Use requirements.
                  </blockquote>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    4. Suboperadores e Transferência Internacional
                  </h2>
                  <p>
                    Utilizamos provedores especializados sob criptografia em trânsito (HTTPS/TLS):{" "}
                    <strong>Supabase / Lovable Cloud</strong> (banco PostgreSQL e autenticação),{" "}
                    <strong>Stripe</strong> (pagamentos e assinaturas), <strong>Vercel</strong>{" "}
                    (hospedagem e deploy gerenciado), <strong>OpenAI</strong> e{" "}
                    <strong>DeepSeek</strong> (exclusivamente para prompts técnicos enviados pelo
                    usuário — dados Google OAuth não são enviados a provedores de IA) e{" "}
                    <strong>GitHub</strong> (apenas quando conectado pelo cliente).
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    5. Segurança, Retenção e Revogação de Acesso
                  </h2>
                  <p>
                    Adotamos Row-Level Security (RLS) multi-tenant, criptografia{" "}
                    <strong>AES-256-GCM em repouso</strong> para tokens GitHub, validação HMAC de
                    webhooks e cabeçalhos HSTS/CSP. Os dados são mantidos enquanto a conta estiver
                    ativa ou pelo prazo legal exigido. Você pode revogar o acesso do AxionOS à sua
                    conta Google a qualquer momento em{" "}
                    <a
                      href="https://myaccount.google.com/permissions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      myaccount.google.com/permissions
                    </a>
                    .
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    6. Bases Legais, Direitos (Art. 18 da LGPD) e Contato
                  </h2>
                  <p>
                    O tratamento baseia-se na execução de contrato (Art. 7º, V), obrigação legal
                    (Art. 7º, II), legítimo interesse de segurança (Art. 7º, IX) e consentimento
                    (Art. 7º, I). Você pode exportar seus dados em JSON em{" "}
                    <Link to="/owner/settings" className="text-primary hover:underline">
                      Configurações → Privacidade (LGPD)
                    </Link>{" "}
                    ou solicitar correção e exclusão definitiva em até 15 dias pelo canal da{" "}
                    <strong>TechStore Brasil</strong>:{" "}
                    <a
                      href="mailto:contato@techstorebrasil.com"
                      className="text-primary hover:underline font-medium"
                    >
                      contato@techstorebrasil.com
                    </a>
                    .
                  </p>
                </section>
              </>
            ) : (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    1. Application Overview
                  </h2>
                  <p>
                    <strong>AxionOS</strong> is a SaaS software engineering platform operated by{" "}
                    <strong>TechStore Brasil</strong> for planning, generating, previewing, and
                    deploying web applications.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    2. Data Collected &amp; Google User Data
                  </h2>
                  <p>
                    When you sign in with <strong>Google OAuth</strong>, AxionOS requests only basic
                    authentication scopes (<code>openid</code>, <code>email</code>,{" "}
                    <code>profile</code>) and collects solely your <strong>name</strong>,{" "}
                    <strong>email address</strong>, <strong>profile picture</strong>, and Google
                    account identifier (<code>sub</code>). AxionOS never accesses Gmail, Google
                    Drive, Calendar, or any sensitive/restricted Google scopes.
                  </p>
                  <p>
                    We also process workspace/organization memberships and roles, user-submitted
                    engineering prompts and generated code, credit/usage telemetry, Stripe billing
                    identifiers (no card numbers stored), encrypted GitHub OAuth tokens when
                    voluntarily connected, and security audit logs.
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    3. Data Use &amp; Google API Limited Use Compliance
                  </h2>
                  <p>
                    Collected data — including Google user data — is used exclusively to
                    authenticate your account, manage your workspace, execute requested pipelines,
                    process subscriptions, and secure the service. We never sell personal data,
                    never use Google user data for advertising, and never use Google profile data to
                    train AI/ML models.
                  </p>
                  <blockquote className="rounded-md border-l-2 border-primary bg-primary/5 px-3 py-2 text-xs text-foreground">
                    AxionOS&apos;s use and transfer to any other app of information received from
                    Google APIs will adhere to the{" "}
                    <a
                      href="https://developers.google.com/terms/api-services-user-data-policy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      Google API Services User Data Policy
                    </a>
                    , including the Limited Use requirements.
                  </blockquote>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    4. Subprocessors &amp; Security
                  </h2>
                  <p>
                    We rely on encrypted infrastructure and subprocessors under HTTPS/TLS:{" "}
                    <strong>Supabase / Lovable Cloud</strong> (database with multi-tenant RLS &amp;
                    auth), <strong>Stripe</strong> (billing &amp; subscriptions),{" "}
                    <strong>Vercel</strong> (managed hosting/deployments), <strong>OpenAI</strong>{" "}
                    and <strong>DeepSeek</strong> (user engineering prompts only; Google OAuth
                    profile data is not sent to AI providers), and <strong>GitHub</strong> (only
                    when connected by the user, with <strong>AES-256-GCM encryption at rest</strong>
                    ).
                  </p>
                </section>

                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">
                    5. Retention, Deletion &amp; Revoking Google Access
                  </h2>
                  <p>
                    You may export your personal data in JSON format from{" "}
                    <Link to="/owner/settings" className="text-primary hover:underline">
                      Settings → Privacy (LGPD)
                    </Link>
                    , revoke AxionOS&apos;s Google access anytime at{" "}
                    <a
                      href="https://myaccount.google.com/permissions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      myaccount.google.com/permissions
                    </a>
                    , or request complete account deletion within 15 days by emailing{" "}
                    <strong>TechStore Brasil</strong> at{" "}
                    <a
                      href="mailto:contato@techstorebrasil.com"
                      className="text-primary hover:underline font-medium"
                    >
                      contato@techstorebrasil.com
                    </a>
                    .
                  </p>
                </section>
              </>
            )}

            <div className="pt-4 border-t border-border/40 flex flex-wrap gap-4 text-xs">
              <a href="/privacy-policy.html" className="text-primary hover:underline">
                {isPt ? "Versão HTML estática" : "Static HTML version"}
              </a>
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
