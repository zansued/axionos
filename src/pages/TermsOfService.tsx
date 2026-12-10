import { Link } from "react-router-dom";
import { useI18n } from "@/contexts/I18nContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ArrowLeft, FileText } from "lucide-react";

export default function TermsOfService() {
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
            {isPt ? "Versão 2026-12 · SaaS Proprietário" : "Version 2026-12 · Commercial SaaS Terms"}
          </span>
        </div>

        <Card className="border-border/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-display text-2xl">
              <FileText className="h-6 w-6 text-primary" />
              {isPt ? "Termos de Uso — AxionOS (TechStore Brasil)" : "Terms of Service — AxionOS (TechStore Brasil)"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 text-sm leading-relaxed text-muted-foreground">
            {isPt ? (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">1. Objeto e Licença de Uso</h2>
                  <p>
                    O AxionOS é um software proprietário fornecido como serviço (SaaS) pela{" "}
                    <strong>TechStore Brasil</strong> para planejamento, geração, validação e
                    publicação assistida de software. Concedemos à sua organização uma licença
                    limitada, não exclusiva e revogável para acessar a plataforma conforme o plano
                    contratado. O uso whitelabel ou revenda requer contrato comercial específico.
                    Dúvidas podem ser enviadas para{" "}
                    <a href="mailto:contato@techstorebrasil.com" className="text-primary hover:underline">
                      contato@techstorebrasil.com
                    </a>
                    .
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">2. Titularidade do Código Gerado</h2>
                  <p>
                    Todo o código-fonte, artefatos e repositórios gerados especificamente a partir das
                    iniciativas da sua organização pertencem integralmente ao cliente, preservados os direitos
                    de propriedade intelectual exclusivos do AxionOS sobre a plataforma, prompts internos,
                    orquestradores e interface.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">3. Assinaturas, Créditos Inclusos e Cancelamento</h2>
                  <p>
                    Os planos pagos incluem franquia mensal de créditos/tokens e limites operacionais, renovados
                    automaticamente via Stripe até o cancelamento pelo Portal do Cliente. Pacotes avulsos de
                    créditos são adicionados ao saldo da organização mediante confirmação de pagamento.
                    Contestações (chargebacks) ou inadimplência podem suspender temporariamente novas
                    execuções do pipeline.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">4. Uso Aceitável e Responsabilidade</h2>
                  <p>
                    É proibido utilizar a plataforma para gerar código malicioso, burlar controles de acesso ou
                    executar ataques automatizados. O cliente é responsável por revisar, testar e validar
                    qualquer código gerado antes de colocá-lo em produção crítica.
                  </p>
                </section>
              </>
            ) : (
              <>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">1. Service & License</h2>
                  <p>
                    AxionOS is proprietary software provided as a service (SaaS) by{" "}
                    <strong>TechStore Brasil</strong>. We grant your organization a limited,
                    non-exclusive, revocable right to use the platform under your active plan.
                    Whitelabeling or resale requires a separate written commercial agreement.
                    Contact{" "}
                    <a href="mailto:contato@techstorebrasil.com" className="text-primary hover:underline">
                      contato@techstorebrasil.com
                    </a>{" "}
                    for inquiries.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">2. Ownership of Generated Code</h2>
                  <p>
                    All source code and artifacts generated for your organization&apos;s initiatives belong
                    exclusively to you. AxionOS retains all intellectual property rights in the underlying
                    platform, orchestrators, prompts, and UI.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">3. Subscriptions, Credits & Billing</h2>
                  <p>
                    Paid plans include monthly credit allowances and renew automatically through Stripe until
                    canceled via the Customer Portal. Extra credit packs are applied upon confirmed payment.
                    Disputed charges or unpaid invoices may pause pipeline executions until resolved.
                  </p>
                </section>
                <section className="space-y-2">
                  <h2 className="text-base font-semibold text-foreground">4. Acceptable Use</h2>
                  <p>
                    You may not use AxionOS to produce malicious software or bypass security boundaries. You
                    remain responsible for reviewing and validating generated code prior to production deployment.
                  </p>
                </section>
              </>
            )}

            <div className="pt-4 border-t border-border/40 flex gap-4 text-xs">
              <Link to="/privacy" className="text-primary hover:underline">
                {isPt ? "Ler Política de Privacidade (LGPD)" : "Read Privacy Policy"}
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
