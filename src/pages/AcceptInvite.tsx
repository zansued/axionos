import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Loader2,
  LogOut,
  MailCheck,
} from "lucide-react";
import axionLogo from "@/assets/axion-logo.png";
import { useAuth } from "@/contexts/AuthContext";
import { useOrg } from "@/contexts/OrgContext";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface AcceptInviteResponse {
  organization_id?: string;
  organization_name?: string | null;
  role?: string;
  error?: string;
}

type InviteStatus = "idle" | "accepting" | "success" | "error";

async function extractFunctionError(
  error: unknown,
  data: AcceptInviteResponse | null
): Promise<string> {
  if (data?.error && typeof data.error === "string") {
    return data.error;
  }

  if (error && typeof error === "object" && "context" in error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const cloned = ctx.clone();
        const json = (await cloned.json()) as { error?: unknown };
        if (typeof json.error === "string" && json.error.trim()) {
          return json.error.trim();
        }
      } catch {
        // Ignore non-JSON body
      }
    }
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Não foi possível aceitar o convite. Verifique o link ou solicite um novo convite.";
}

export default function AcceptInvite() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, loading: authLoading, signOut } = useAuth();
  const { refreshOrgs } = useOrg();

  const [status, setStatus] = useState<InviteStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [acceptedInfo, setAcceptedInfo] = useState<{
    organizationId: string;
    organizationName: string | null;
    role: string;
  } | null>(null);

  const attemptedTokenRef = useRef<string | null>(null);
  const redirectTimerRef = useRef<number | null>(null);

  // Redirect unauthenticated users to /auth preserving the invite destination
  useEffect(() => {
    if (!authLoading && !user) {
      const target = token ? `/invite/${token}` : "/builder/dashboard";
      navigate(`/auth?redirect=${encodeURIComponent(target)}`, { replace: true });
    }
  }, [authLoading, user, token, navigate]);

  const acceptInvite = useCallback(async () => {
    if (!token || token.trim().length < 16) {
      setStatus("error");
      setErrorMessage("Link de convite inválido ou incompleto.");
      return;
    }

    setStatus("accepting");
    setErrorMessage(null);

    try {
      const { data, error } = await supabase.functions.invoke<AcceptInviteResponse>(
        "org-invitations",
        {
          body: { action: "accept", token: token.trim() },
        }
      );

      if (error || !data?.organization_id) {
        const msg = await extractFunctionError(error, data ?? null);
        setStatus("error");
        setErrorMessage(msg);
        return;
      }

      localStorage.setItem("aios_current_org", data.organization_id);
      await refreshOrgs();

      setAcceptedInfo({
        organizationId: data.organization_id,
        organizationName: data.organization_name ?? null,
        role: data.role ?? "editor",
      });
      setStatus("success");

      redirectTimerRef.current = window.setTimeout(() => {
        navigate("/builder/dashboard", { replace: true });
      }, 1600);
    } catch (err: unknown) {
      const msg = await extractFunctionError(err, null);
      setStatus("error");
      setErrorMessage(msg);
    }
  }, [token, refreshOrgs, navigate]);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (authLoading || !user || !token) return;
    if (attemptedTokenRef.current === token) return;
    attemptedTokenRef.current = token;
    void acceptInvite();
  }, [authLoading, user, token, acceptInvite]);

  const handleSwitchAccount = async () => {
    try {
      await signOut();
    } finally {
      const target = token ? `/invite/${token}` : "/builder/dashboard";
      navigate(`/auth?redirect=${encodeURIComponent(target)}`, { replace: true });
    }
  };

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md border-border/60 bg-card/90 backdrop-blur">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-10">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">
              {authLoading ? "Verificando sua sessão..." : "Redirecionando para o login..."}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-4">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,hsl(var(--primary)/0.14),transparent_55%)]" />

      <div className="relative z-10 w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <img src={axionLogo} alt="AxionOS" className="mb-3 h-11 w-11" />
          <span className="font-display text-xl font-bold tracking-tight">AxionOS</span>
        </div>

        <Card className="border-border/60 bg-card/90 backdrop-blur-xl shadow-lg">
          <CardHeader className="text-center pb-3">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-border/60 bg-muted/40">
              {status === "accepting" || status === "idle" ? (
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              ) : status === "success" ? (
                <CheckCircle2 className="h-6 w-6 text-emerald-400" />
              ) : (
                <AlertCircle className="h-6 w-6 text-destructive" />
              )}
            </div>

            <CardTitle className="text-lg">
              {status === "success"
                ? "Convite aceito com sucesso!"
                : status === "error"
                  ? "Não foi possível aceitar o convite"
                  : "Processando seu convite"}
            </CardTitle>

            <CardDescription className="text-xs">
              {status === "success"
                ? "Sua conta foi vinculada à organização. Redirecionando para o painel..."
                : status === "error"
                  ? "Verifique os detalhes abaixo antes de tentar novamente."
                  : "Validando token e configurando suas permissões na organização..."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <MailCheck className="h-3.5 w-3.5 text-primary" />
                Conta autenticada
              </span>
              <span className="font-mono text-foreground truncate max-w-[210px]">
                {user.email}
              </span>
            </div>

            {status === "success" && acceptedInfo && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <Building2 className="h-4 w-4 text-emerald-400 shrink-0" />
                    {acceptedInfo.organizationName || "Organização"}
                  </span>
                  <Badge variant="outline" className="border-emerald-500/40 text-emerald-300">
                    {acceptedInfo.role}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Organização selecionada automaticamente como contexto ativo.
                </p>
              </div>
            )}

            {status === "error" && errorMessage && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3.5 text-xs text-destructive leading-relaxed">
                {errorMessage}
              </div>
            )}
          </CardContent>

          <CardFooter className="flex flex-col gap-2 pt-2">
            {status === "success" && (
              <Button
                className="w-full"
                onClick={() => navigate("/builder/dashboard", { replace: true })}
              >
                Ir para o Dashboard
                <ArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            )}

            {status === "error" && (
              <>
                <div className="flex w-full gap-2">
                  <Button
                    variant="outline"
                    className="flex-1"
                    onClick={() => void acceptInvite()}
                  >
                    Tentar novamente
                  </Button>
                  <Button
                    variant="secondary"
                    className="flex-1"
                    onClick={handleSwitchAccount}
                  >
                    <LogOut className="mr-1.5 h-3.5 w-3.5" />
                    Trocar conta
                  </Button>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full text-xs text-muted-foreground"
                  onClick={() => navigate("/builder/dashboard", { replace: true })}
                >
                  Voltar ao Dashboard
                </Button>
              </>
            )}
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}
