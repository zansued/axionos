import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AppLayout } from "@/components/AppLayout";
import { useOrg } from "@/contexts/OrgContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  GitBranch,
  Github,
  KeyRound,
  Plus,
  Rocket,
  Trash2,
  Loader2,
  CheckCircle2,
  ExternalLink,
  Plug,
  Database,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";

interface GitConnection {
  id: string;
  repo_owner: string;
  repo_name: string;
  default_branch: string;
  has_token: boolean;
  status: string;
  provider: string;
  workspace_id: string;
  created_at: string;
}

interface SupabaseConnection {
  id: string;
  label: string;
  supabase_url: string;
  supabase_anon_key: string;
  status: string;
  workspace_id: string;
  created_at: string;
}

interface OAuthStatusResponse {
  oauth_configured: boolean;
}

interface OAuthStartResponse {
  configured?: boolean;
  authorize_url?: string;
  error?: string;
}

interface SavePatResponse {
  id?: string;
  has_token?: boolean;
  encrypted?: boolean;
  error?: string;
}

interface GitConnectionsSafeClient {
  from(table: "git_connections_safe"): {
    select(columns: string): {
      eq(column: string, value: string): {
        order(
          column: string,
          options: { ascending: boolean }
        ): Promise<{
          data: GitConnection[] | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
}

const GITHUB_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Autorização cancelada no GitHub.",
  state_expired: "A sessão de autenticação expirou (limite de 10 minutos). Tente conectar novamente.",
  invalid_state: "Estado OAuth inválido ou corrompido. Inicie a conexão novamente.",
  invalid_origin: "Origem de redirecionamento não autorizada.",
  insufficient_permissions: "Você não tem permissão (owner/admin/editor) nesta organização para conectar o GitHub.",
  oauth_not_configured: "GitHub OAuth App não está configurado no servidor.",
  token_exchange_failed: "Não foi possível trocar o código de autorização com o GitHub.",
  token_exchange_timeout: "Tempo limite excedido ao comunicar com o GitHub. Tente novamente.",
  github_user_fetch_failed: "Não foi possível obter os dados da sua conta GitHub.",
  missing_oauth_params: "Parâmetros OAuth ausentes no retorno do GitHub.",
  invalid_workspace: "Workspace não encontrado para esta organização.",
  db_error: "Não foi possível salvar a conexão GitHub. Tente novamente.",
  server_config_error: "Configuração do servidor incompleta para OAuth.",
};

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (err && typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) {
      return msg;
    }
  }
  return fallback;
}

async function extractOAuthStartPayload(
  data: OAuthStartResponse | null,
  error: unknown
): Promise<OAuthStartResponse> {
  if (data && typeof data === "object") {
    return data;
  }

  if (error && typeof error === "object" && "context" in error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const parsed = (await ctx.clone().json()) as unknown;
        if (parsed && typeof parsed === "object") {
          return parsed as OAuthStartResponse;
        }
      } catch {
        // Ignore non-JSON error body
      }
    }
  }

  return {};
}

async function extractFunctionErrorMessage(
  data: { error?: string } | null | undefined,
  error: unknown,
  fallback: string
): Promise<string> {
  if (data?.error && data.error.trim()) {
    return data.error;
  }

  if (error && typeof error === "object" && "context" in error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const parsed = (await ctx.clone().json()) as unknown;
        if (parsed && typeof parsed === "object" && "error" in parsed) {
          const msg = (parsed as { error?: unknown }).error;
          if (typeof msg === "string" && msg.trim()) {
            return msg;
          }
        }
      } catch {
        // Ignore non-JSON error body
      }
    }
  }

  return getErrorMessage(error, fallback);
}

function isSafeGitHubAuthorizeUrl(rawUrl: string): boolean {
  if (!rawUrl.startsWith("https://github.com/")) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && parsed.hostname === "github.com";
  } catch {
    return false;
  }
}

export default function Connections() {
  const { currentOrg, workspaces, userRole, loading: orgLoading } = useOrg();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const handledCallbackRef = useRef<string | null>(null);

  const [addGitOpen, setAddGitOpen] = useState(false);
  const [addSupabaseOpen, setAddSupabaseOpen] = useState(false);
  const [oauthStarting, setOauthStarting] = useState(false);
  const [testingConnectionId, setTestingConnectionId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, "ok" | "fail">>({});
  const [gitForm, setGitForm] = useState({
    repo_owner: "",
    repo_name: "",
    default_branch: "main",
    github_token: "",
  });
  const [sbForm, setSbForm] = useState({
    label: "",
    supabase_url: "",
    supabase_anon_key: "",
  });

  // Handle GitHub OAuth redirect callback query parameters
  useEffect(() => {
    const githubStatus = searchParams.get("github");
    if (!githubStatus) return;

    const account = searchParams.get("account");
    const reason = searchParams.get("reason");
    const callbackKey = `${githubStatus}:${account ?? ""}:${reason ?? ""}`;

    if (handledCallbackRef.current !== callbackKey) {
      handledCallbackRef.current = callbackKey;

      if (githubStatus === "connected") {
        toast.success(
          account
            ? `Conta GitHub @${account} conectada com sucesso!`
            : "Conta GitHub conectada com sucesso!"
        );
        void queryClient.invalidateQueries({ queryKey: ["git-connections"] });
      } else if (githubStatus === "error") {
        const message = reason
          ? GITHUB_ERROR_MESSAGES[reason] ?? reason
          : "Não foi possível concluir a conexão com o GitHub.";
        toast.error(`Falha ao conectar GitHub: ${message}`);
      }
    }

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("github");
    nextParams.delete("account");
    nextParams.delete("reason");
    setSearchParams(nextParams, { replace: true });
  }, [searchParams, setSearchParams, queryClient]);

  const testSupabaseConnection = async (url: string, anonKey: string, connId?: string) => {
    if (connId) setTestingConnectionId(connId);
    try {
      // Validate URL format
      if (!url.match(/^https?:\/\/.+/)) {
        toast.error("URL inválida. Informe uma URL válida (ex: https://xxxxx.supabase.co ou domínio próprio)");
        return false;
      }
      // Try to reach the Supabase REST endpoint
      const resp = await fetch(`${url}/rest/v1/`, {
        method: "GET",
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
      });
      if (resp.ok || resp.status === 200) {
        toast.success("✅ Conexão válida! Supabase respondeu com sucesso.");
        if (connId) setTestResults((prev) => ({ ...prev, [connId]: "ok" }));
        return true;
      } else if (resp.status === 401) {
        toast.error("❌ Anon Key inválida ou expirada.");
        if (connId) setTestResults((prev) => ({ ...prev, [connId]: "fail" }));
        return false;
      } else {
        toast.error(`❌ Supabase retornou status ${resp.status}`);
        if (connId) setTestResults((prev) => ({ ...prev, [connId]: "fail" }));
        return false;
      }
    } catch (err: unknown) {
      toast.error(`❌ Não foi possível conectar: ${getErrorMessage(err, "Erro de rede")}`);
      if (connId) setTestResults((prev) => ({ ...prev, [connId]: "fail" }));
      return false;
    } finally {
      setTestingConnectionId(null);
    }
  };

  const { data: oauthStatus } = useQuery({
    queryKey: ["github-oauth-status", currentOrg?.id],
    queryFn: async (): Promise<OAuthStatusResponse> => {
      const { data, error } = await supabase.functions.invoke<OAuthStatusResponse>(
        "github-oauth-connect",
        { body: { action: "status" } }
      );
      if (error || !data) {
        return { oauth_configured: false };
      }
      return { oauth_configured: Boolean(data.oauth_configured) };
    },
    enabled: !!currentOrg,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const { data: gitConnections = [], isLoading: gitLoading } = useQuery({
    queryKey: ["git-connections", currentOrg?.id],
    queryFn: async (): Promise<GitConnection[]> => {
      if (!currentOrg) return [];
      const safeClient = supabase as unknown as GitConnectionsSafeClient;
      const { data, error } = await safeClient
        .from("git_connections_safe")
        .select("id, repo_owner, repo_name, default_branch, has_token, status, provider, workspace_id, created_at")
        .eq("organization_id", currentOrg.id)
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!currentOrg,
  });

  const { data: sbConnections = [], isLoading: sbLoading } = useQuery({
    queryKey: ["supabase-connections-page", currentOrg?.id],
    queryFn: async (): Promise<SupabaseConnection[]> => {
      if (!currentOrg) return [];
      const { data, error } = await supabase
        .from("supabase_connections")
        .select("*")
        .eq("organization_id", currentOrg.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as SupabaseConnection[];
    },
    enabled: !!currentOrg,
  });

  const handleGitHubOAuthStart = async () => {
    if (!currentOrg) {
      toast.error("Nenhuma organização ativa selecionada.");
      return;
    }
    const wsId = workspaces[0]?.id;
    if (!wsId) {
      toast.error("Nenhum workspace disponível nesta organização.");
      return;
    }

    setOauthStarting(true);
    try {
      const { data, error } = await supabase.functions.invoke<OAuthStartResponse>(
        "github-oauth-connect",
        {
          body: {
            action: "start",
            organization_id: currentOrg.id,
            workspace_id: wsId,
            origin: window.location.origin,
          },
        }
      );

      const payload = await extractOAuthStartPayload(data ?? null, error);

      if (payload.configured === false) {
        toast.info(
          "GitHub OAuth App ainda não configurado no servidor.",
          {
            description:
              payload.error ||
              "Defina GITHUB_OAUTH_CLIENT_ID e GITHUB_OAUTH_CLIENT_SECRET nos Secrets do Lovable Cloud ou conecte agora usando Token manual (Avançado).",
            action: {
              label: "Token manual",
              onClick: () => setAddGitOpen(true),
            },
            duration: 8000,
          }
        );
        return;
      }

      if (error || !payload.authorize_url) {
        toast.error(
          payload.error ||
            getErrorMessage(error, "Não foi possível iniciar a autorização com o GitHub.")
        );
        return;
      }

      if (!isSafeGitHubAuthorizeUrl(payload.authorize_url)) {
        toast.error("URL de autorização do GitHub inválida. Conexão bloqueada por segurança.");
        return;
      }

      window.location.assign(payload.authorize_url);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao iniciar conexão 1-clique com o GitHub."));
    } finally {
      setOauthStarting(false);
    }
  };

  const addGitMutation = useMutation({
    mutationFn: async () => {
      if (!currentOrg || !user) throw new Error("Sem organização");
      const wsId = workspaces[0]?.id;
      if (!wsId) throw new Error("Nenhum workspace disponível");
      const trimmedToken = gitForm.github_token.trim();
      const { data, error } = await supabase.functions.invoke<SavePatResponse>(
        "github-oauth-connect",
        {
          body: {
            action: "save_pat",
            organization_id: currentOrg.id,
            workspace_id: wsId,
            repo_owner: gitForm.repo_owner.trim(),
            repo_name: gitForm.repo_name.trim(),
            default_branch: gitForm.default_branch.trim() || "main",
            github_token: trimmedToken || undefined,
          },
        }
      );
      if (error || data?.error) {
        const message = await extractFunctionErrorMessage(
          data,
          error,
          "Erro ao salvar conexão GitHub"
        );
        throw new Error(message);
      }
      return data;
    },
    onSuccess: () => {
      toast.success("Conexão Git adicionada!");
      void queryClient.invalidateQueries({ queryKey: ["git-connections"] });
      setAddGitOpen(false);
      setGitForm({ repo_owner: "", repo_name: "", default_branch: "main", github_token: "" });
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, "Erro ao salvar")),
  });

  const addSbMutation = useMutation({
    mutationFn: async () => {
      if (!currentOrg || !user) throw new Error("Sem organização");
      const wsId = workspaces[0]?.id;
      if (!wsId) throw new Error("Nenhum workspace disponível");
      const { error } = await supabase.from("supabase_connections").insert({
        organization_id: currentOrg.id,
        workspace_id: wsId,
        connected_by: user.id,
        label: sbForm.label.trim() || "Supabase",
        supabase_url: sbForm.supabase_url.trim(),
        supabase_anon_key: sbForm.supabase_anon_key.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Conexão Supabase adicionada!");
      void queryClient.invalidateQueries({ queryKey: ["supabase-connections-page"] });
      setAddSupabaseOpen(false);
      setSbForm({ label: "", supabase_url: "", supabase_anon_key: "" });
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, "Erro ao salvar")),
  });

  const deleteGitMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("git_connections").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Conexão removida");
      void queryClient.invalidateQueries({ queryKey: ["git-connections"] });
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, "Erro ao remover")),
  });

  const deleteSbMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("supabase_connections").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Conexão removida");
      void queryClient.invalidateQueries({ queryKey: ["supabase-connections-page"] });
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, "Erro ao remover")),
  });

  const canManage = userRole === "owner" || userRole === "admin" || userRole === "editor";

  if (orgLoading) {
    return (
      <AppLayout>
        <div className="flex min-h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="space-y-6 p-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Conexões</h1>
          <p className="text-muted-foreground text-sm">
            Publicação gerenciada ativa por padrão. Conecte GitHub ou Supabase apenas se quiser exportar código ou usar infraestrutura própria.
          </p>
        </div>

        {/* Managed Hosting Banner Card */}
        <Card className="border-emerald-500/30 bg-gradient-to-br from-emerald-500/10 via-card/90 to-card backdrop-blur">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  <Rocket className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle className="text-base font-semibold">
                    Hospedagem Gerenciada AxionOS (Deploy 1-Clique)
                  </CardTitle>
                  <CardDescription className="mt-1 text-sm text-foreground/80">
                    Você e seus clientes <strong>não precisam conectar GitHub nem Vercel</strong> para publicar seus apps — o Deploy 1-Clique compila e hospeda direto pela plataforma.
                  </CardDescription>
                </div>
              </div>
              <Badge
                variant="secondary"
                className="bg-emerald-500/15 text-emerald-400 border-emerald-500/30 gap-1 shrink-0"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Ativo • Pronto
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground">
              Todas as integrações abaixo são opcionais: conecte o GitHub quando desejar exportar o código-fonte para um repositório próprio ou o Supabase para usar um projeto externo.
            </p>
          </CardContent>
        </Card>

        <Tabs defaultValue="git" className="w-full">
          <div className="flex items-center justify-between">
            <TabsList>
              <TabsTrigger value="git" className="gap-1.5">
                <GitBranch className="h-4 w-4" /> GitHub (Opcional — Exportar Código)
              </TabsTrigger>
              <TabsTrigger value="supabase" className="gap-1.5">
                <Database className="h-4 w-4" /> Supabase
              </TabsTrigger>
            </TabsList>
          </div>

          {/* GitHub Tab */}
          <TabsContent value="git" className="mt-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {oauthStatus?.oauth_configured === true && (
                  <Badge
                    variant="secondary"
                    className="bg-primary/10 text-primary border-primary/20 font-normal"
                  >
                    OAuth 1-Clique pronto
                  </Badge>
                )}
                <span>Conecte sua conta GitHub para exportar projetos com 1 clique ou configure um token manual.</span>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => void handleGitHubOAuthStart()}
                    disabled={oauthStarting || !workspaces[0]?.id}
                    className="gap-1.5"
                  >
                    {oauthStarting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Github className="h-4 w-4" />
                    )}
                    Conectar GitHub em 1 clique
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setAddGitOpen(true)}
                    className="gap-1.5"
                  >
                    <KeyRound className="h-4 w-4" /> Token manual (Avançado)
                  </Button>
                </div>
              )}
            </div>

            {gitLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : gitConnections.length === 0 ? (
              <Card className="border-dashed border-2 border-border/50">
                <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                  <Plug className="h-10 w-10 text-muted-foreground/50 mb-3" />
                  <h3 className="font-semibold text-lg">Nenhuma conexão GitHub</h3>
                  <p className="text-sm text-muted-foreground mt-1 max-w-md">
                    Opcional — seus apps já podem ser publicados via Deploy 1-Clique sem GitHub. Conecte apenas se quiser exportar ou sincronizar o código-fonte.
                  </p>
                  {canManage && (
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <Button
                        onClick={() => void handleGitHubOAuthStart()}
                        disabled={oauthStarting || !workspaces[0]?.id}
                        className="gap-1.5"
                      >
                        {oauthStarting ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Github className="h-4 w-4" />
                        )}
                        Conectar GitHub em 1 clique
                      </Button>
                      <Button
                        onClick={() => setAddGitOpen(true)}
                        variant="outline"
                        className="gap-1.5"
                      >
                        <KeyRound className="h-4 w-4" /> Token manual (Avançado)
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {gitConnections.map((conn) => {
                  const hasRepoName = Boolean(conn.repo_name?.trim());
                  const displayTitle = hasRepoName
                    ? `${conn.repo_owner}/${conn.repo_name}`
                    : `@${conn.repo_owner}`;
                  const githubHref = hasRepoName
                    ? `https://github.com/${encodeURIComponent(conn.repo_owner)}/${encodeURIComponent(conn.repo_name)}`
                    : `https://github.com/${encodeURIComponent(conn.repo_owner)}`;

                  return (
                    <Card key={conn.id} className="border-border/50 bg-card/80 backdrop-blur">
                      <CardHeader className="pb-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <GitBranch className="h-5 w-5 text-primary shrink-0" />
                            <div className="min-w-0">
                              <CardTitle className="text-sm font-semibold truncate">
                                {displayTitle}
                              </CardTitle>
                              <CardDescription className="text-xs mt-0.5">
                                {hasRepoName
                                  ? `Branch: ${conn.default_branch}`
                                  : `Conta OAuth • Branch padrão: ${conn.default_branch}`}
                              </CardDescription>
                            </div>
                          </div>
                          <Badge
                            variant="secondary"
                            className={
                              conn.status === "active"
                                ? "bg-green-500/15 text-green-400 border-green-500/30 shrink-0"
                                : "bg-muted text-muted-foreground shrink-0"
                            }
                          >
                            {conn.status === "active" ? (
                              <><CheckCircle2 className="h-3 w-3 mr-1" /> Ativo</>
                            ) : conn.status}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span>
                            Token: {conn.has_token ? "•••••••• (armazenado no servidor)" : "Não configurado"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <a
                            href={githubHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-primary hover:underline flex items-center gap-1"
                          >
                            <ExternalLink className="h-3 w-3" /> Ver no GitHub
                          </a>
                          {canManage && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="ml-auto text-destructive hover:text-destructive h-7 px-2"
                              onClick={() => deleteGitMutation.mutate(conn.id)}
                              disabled={deleteGitMutation.isPending}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* Supabase Tab */}
          <TabsContent value="supabase" className="mt-4 space-y-4">
            <div className="flex justify-end">
              {canManage && (
                <Button onClick={() => setAddSupabaseOpen(true)} className="gap-1.5">
                  <Plus className="h-4 w-4" /> Nova Conexão Supabase
                </Button>
              )}
            </div>
            {sbLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : sbConnections.length === 0 ? (
              <Card className="border-dashed border-2 border-border/50">
                <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                  <Database className="h-10 w-10 text-muted-foreground/50 mb-3" />
                  <h3 className="font-semibold text-lg">Nenhuma conexão Supabase</h3>
                  <p className="text-sm text-muted-foreground mt-1 max-w-md">
                    Conecte um projeto Supabase externo para usar como backend dos sistemas gerados.
                  </p>
                  {canManage && (
                    <Button onClick={() => setAddSupabaseOpen(true)} variant="outline" className="mt-4 gap-1.5">
                      <Plus className="h-4 w-4" /> Adicionar
                    </Button>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {sbConnections.map((conn) => (
                  <Card key={conn.id} className="border-border/50 bg-card/80 backdrop-blur">
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-2">
                          <Database className="h-5 w-5 text-primary shrink-0" />
                          <div>
                            <CardTitle className="text-sm font-semibold">
                              {conn.label || "Supabase"}
                            </CardTitle>
                            <CardDescription className="text-xs mt-0.5 truncate max-w-[180px]">
                              {conn.supabase_url}
                            </CardDescription>
                          </div>
                        </div>
                        <Badge
                          variant="secondary"
                          className={
                            conn.status === "active"
                              ? "bg-green-500/15 text-green-400 border-green-500/30"
                              : "bg-muted text-muted-foreground"
                          }
                        >
                          {conn.status === "active" ? (
                            <><CheckCircle2 className="h-3 w-3 mr-1" /> Ativo</>
                          ) : conn.status}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span>Anon Key: ••••••••</span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs gap-1"
                          onClick={() => void testSupabaseConnection(conn.supabase_url, conn.supabase_anon_key, conn.id)}
                          disabled={testingConnectionId === conn.id}
                        >
                          {testingConnectionId === conn.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Wifi className="h-3 w-3" />
                          )}
                          Testar
                        </Button>
                        {testResults[conn.id] === "ok" && (
                          <Badge className="bg-green-500/15 text-green-400 border-green-500/30 gap-1 text-[10px]">
                            <CheckCircle2 className="h-3 w-3" /> OK
                          </Badge>
                        )}
                        {testResults[conn.id] === "fail" && (
                          <Badge variant="destructive" className="gap-1 text-[10px]">
                            <WifiOff className="h-3 w-3" /> Fail
                          </Badge>
                        )}
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="ml-auto text-destructive hover:text-destructive h-7 px-2"
                            onClick={() => deleteSbMutation.mutate(conn.id)}
                            disabled={deleteSbMutation.isPending}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Add Git Connection Dialog (Manual PAT Fallback) */}
      <Dialog open={addGitOpen} onOpenChange={setAddGitOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-primary" />
              Token manual GitHub (Avançado)
            </DialogTitle>
            <DialogDescription>
              Configure manualmente um repositório e Personal Access Token do GitHub para exportar código.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Owner / Org</Label>
                <Input
                  placeholder="minha-org"
                  value={gitForm.repo_owner}
                  onChange={(e) => setGitForm((f) => ({ ...f, repo_owner: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Repositório</Label>
                <Input
                  placeholder="meu-repo"
                  value={gitForm.repo_name}
                  onChange={(e) => setGitForm((f) => ({ ...f, repo_name: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Branch padrão</Label>
              <Input
                placeholder="main"
                value={gitForm.default_branch}
                onChange={(e) => setGitForm((f) => ({ ...f, default_branch: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">GitHub Token (PAT)</Label>
              <Input
                type="password"
                placeholder="ghp_..."
                value={gitForm.github_token}
                onChange={(e) => setGitForm((f) => ({ ...f, github_token: e.target.value }))}
              />
              <p className="text-[10px] text-muted-foreground">
                Personal Access Token com permissão de escrita no repositório (escopo repo).
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddGitOpen(false)}>Cancelar</Button>
            <Button
              onClick={() => addGitMutation.mutate()}
              disabled={!gitForm.repo_owner.trim() || !gitForm.repo_name.trim() || addGitMutation.isPending}
            >
              {addGitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Supabase Connection Dialog */}
      <Dialog open={addSupabaseOpen} onOpenChange={setAddSupabaseOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Database className="h-5 w-5 text-primary" />
              Nova Conexão Supabase
            </DialogTitle>
            <DialogDescription>
              Conecte um projeto Supabase externo para usar como backend.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs">Nome / Label</Label>
              <Input
                placeholder="Meu Projeto Supabase"
                value={sbForm.label}
                onChange={(e) => setSbForm((f) => ({ ...f, label: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Supabase URL</Label>
              <Input
                placeholder="https://xxxxx.supabase.co"
                value={sbForm.supabase_url}
                onChange={(e) => setSbForm((f) => ({ ...f, supabase_url: e.target.value }))}
              />
              <p className="text-[10px] text-muted-foreground">
                Encontre em Settings → API no dashboard do Supabase.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Anon / Public Key</Label>
              <Input
                type="password"
                placeholder="eyJhbGciOiJI..."
                value={sbForm.supabase_anon_key}
                onChange={(e) => setSbForm((f) => ({ ...f, supabase_anon_key: e.target.value }))}
              />
              <p className="text-[10px] text-muted-foreground">
                Chave pública (anon key) do projeto Supabase.
              </p>
            </div>
          </div>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              variant="secondary"
              onClick={() => void testSupabaseConnection(sbForm.supabase_url.trim(), sbForm.supabase_anon_key.trim())}
              disabled={!sbForm.supabase_url.trim() || !sbForm.supabase_anon_key.trim() || testingConnectionId !== null}
              className="gap-1.5"
            >
              {testingConnectionId !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
              Testar Conexão
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setAddSupabaseOpen(false)}>Cancelar</Button>
              <Button
                onClick={() => addSbMutation.mutate()}
                disabled={!sbForm.supabase_url.trim() || !sbForm.supabase_anon_key.trim() || addSbMutation.isPending}
              >
                {addSbMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Salvar
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}
