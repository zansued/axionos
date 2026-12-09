import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  Lock,
  Mail,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/AppLayout";
import { useAuth } from "@/contexts/AuthContext";
import { useOrg } from "@/contexts/OrgContext";
import { supabase } from "@/integrations/supabase/client";
import {
  BRAND_COLOR_PRESETS,
  isSafeLogoUrl,
  isValidHslTriplet,
  parseBrandConfig,
  type BrandConfig,
} from "@/lib/brand-theme";
import { SLAConfigPanel } from "@/components/governance/SLAConfigPanel";
import { GatePermissionsPanel } from "@/components/governance/GatePermissionsPanel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type OrgRole = "owner" | "admin" | "editor" | "reviewer" | "viewer";
type InvitableRole = Exclude<OrgRole, "owner">;

interface EnrichedOrgMember {
  id: string;
  organization_id: string;
  user_id: string;
  role: OrgRole;
  created_at: string;
  updated_at: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
}

interface OrgInvitation {
  id: string;
  organization_id: string;
  email: string;
  role: OrgRole;
  invited_by: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  expires_at: string;
  accepted_by: string | null;
  accepted_at: string | null;
  created_at: string;
}

interface CreateInviteResult {
  invitation: OrgInvitation;
  invite_url: string;
  email_sent: boolean;
}

interface UserConsentRecord {
  id: string;
  consent_type: string;
  version: string;
  accepted_at: string;
  user_agent: string | null;
}

const ROLE_COLORS: Record<OrgRole, string> = {
  owner: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
  admin: "bg-red-500/20 text-red-300 border-red-500/30",
  editor: "bg-blue-500/20 text-blue-300 border-blue-500/30",
  reviewer: "bg-purple-500/20 text-purple-300 border-purple-500/30",
  viewer: "bg-muted text-muted-foreground border-border",
};

const INVITE_STATUS_STYLES: Record<OrgInvitation["status"], { label: string; className: string }> = {
  pending: {
    label: "Pendente",
    className: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  accepted: {
    label: "Aceito",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  revoked: {
    label: "Revogado",
    className: "bg-muted text-muted-foreground border-border",
  },
  expired: {
    label: "Expirado",
    className: "bg-destructive/15 text-destructive border-destructive/30",
  },
};

const INVITABLE_ROLE_OPTIONS: { value: InvitableRole; label: string; hint: string }[] = [
  { value: "admin", label: "Admin", hint: "Gerencia membros, branding e governança" },
  { value: "editor", label: "Editor", hint: "Cria e edita iniciativas e workspaces" },
  { value: "reviewer", label: "Reviewer", hint: "Revisa e aprova entregas" },
  { value: "viewer", label: "Viewer", hint: "Acesso somente leitura" },
];

const ALL_ROLE_OPTIONS: OrgRole[] = ["owner", "admin", "editor", "reviewer", "viewer"];

function toSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = (error as { message: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

async function invokeOrgInvitations<T>(payload: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T & { error?: string }>(
    "org-invitations",
    { body: payload }
  );

  if (error) {
    let detailed = error.message || "Erro na operação de organização.";
    if ("context" in error && error.context instanceof Response) {
      try {
        const json = (await error.context.clone().json()) as { error?: unknown };
        if (typeof json.error === "string" && json.error.trim()) {
          detailed = json.error.trim();
        }
      } catch {
        // Keep fallback error message
      }
    }
    throw new Error(detailed);
  }

  if (!data) {
    throw new Error("Resposta vazia do servidor.");
  }

  if (typeof data.error === "string" && data.error.trim()) {
    throw new Error(data.error.trim());
  }

  return data;
}

function getMemberInitials(member: EnrichedOrgMember): string {
  const source = member.full_name || member.email || member.user_id;
  const parts = source.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export default function OrgSettings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const {
    currentOrg,
    currentWorkspace,
    workspaces,
    members: fallbackMembers,
    userRole,
    organizations,
    brandConfig,
    loading,
    setCurrentOrg,
    setCurrentWorkspace,
    createOrganization,
    createWorkspace,
    updateBrandConfig,
    refreshOrgs,
  } = useOrg();

  const isOwner = userRole === "owner";
  const isAdminOrOwner = userRole === "owner" || userRole === "admin";
  const canCreateWorkspace =
    userRole === "owner" || userRole === "admin" || userRole === "editor";

  // ── New Organization Dialog state ──────────────────────────────────────────
  const [newOrgOpen, setNewOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgSlug, setNewOrgSlug] = useState("");
  const [orgSlugTouched, setOrgSlugTouched] = useState(false);
  const [creatingOrg, setCreatingOrg] = useState(false);

  // ── Workspace form state ───────────────────────────────────────────────────
  const [newWsName, setNewWsName] = useState("");
  const [newWsDesc, setNewWsDesc] = useState("");
  const [creatingWs, setCreatingWs] = useState(false);

  // ── Invite & member state ──────────────────────────────────────────────────
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitableRole>("editor");
  const [latestInvite, setLatestInvite] = useState<CreateInviteResult | null>(null);
  const [sessionInviteUrls, setSessionInviteUrls] = useState<Record<string, string>>({});
  const [memberToRemove, setMemberToRemove] = useState<EnrichedOrgMember | null>(null);

  // ── Branding form state ────────────────────────────────────────────────────
  const [appName, setAppName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [primaryHsl, setPrimaryHsl] = useState("");
  const [accentHsl, setAccentHsl] = useState("");
  const [supportEmail, setSupportEmail] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [hidePoweredBy, setHidePoweredBy] = useState(false);
  const [savingBrand, setSavingBrand] = useState(false);
  const [previewLogoFailed, setPreviewLogoFailed] = useState(false);

  // ── LGPD export state ──────────────────────────────────────────────────────
  const [exportingLgpd, setExportingLgpd] = useState(false);

  // Sync branding form whenever active org or saved brandConfig changes
  useEffect(() => {
    setAppName(brandConfig.app_name ?? "");
    setLogoUrl(brandConfig.logo_url ?? "");
    setPrimaryHsl(brandConfig.primary_hsl ?? "");
    setAccentHsl(brandConfig.accent_hsl ?? "");
    setSupportEmail(brandConfig.support_email ?? "");
    setCustomDomain(brandConfig.custom_domain ?? "");
    setHidePoweredBy(Boolean(brandConfig.hide_powered_by));
    setPreviewLogoFailed(false);
  }, [currentOrg?.id, brandConfig]);

  // Reset latest invite banner when org changes
  useEffect(() => {
    setLatestInvite(null);
    setSessionInviteUrls({});
  }, [currentOrg?.id]);

  // ── React Query: Enriched Members ──────────────────────────────────────────
  const membersQuery = useQuery({
    queryKey: ["org-members", currentOrg?.id],
    enabled: Boolean(currentOrg?.id),
    queryFn: async () => {
      const res = await invokeOrgInvitations<{ members: EnrichedOrgMember[] }>({
        action: "list_members",
        organization_id: currentOrg?.id,
      });
      return res.members ?? [];
    },
  });

  // ── React Query: Invitations (admin/owner only) ────────────────────────────
  const invitationsQuery = useQuery({
    queryKey: ["org-invitations", currentOrg?.id],
    enabled: Boolean(currentOrg?.id) && isAdminOrOwner,
    queryFn: async () => {
      const res = await invokeOrgInvitations<{ invitations: OrgInvitation[] }>({
        action: "list",
        organization_id: currentOrg?.id,
      });
      return res.invitations ?? [];
    },
  });

  const enrichedMembers = useMemo<EnrichedOrgMember[]>(() => {
    if (membersQuery.data && membersQuery.data.length > 0) {
      return membersQuery.data;
    }
    return fallbackMembers.map((m) => ({
      ...m,
      created_at: "",
      updated_at: "",
      email: null,
      full_name: null,
      avatar_url: null,
    }));
  }, [membersQuery.data, fallbackMembers]);

  const ownerCount = useMemo(
    () => enrichedMembers.filter((m) => m.role === "owner").length,
    [enrichedMembers]
  );

  // ── Mutations ──────────────────────────────────────────────────────────────
  const createInviteMutation = useMutation({
    mutationFn: async (params: { email: string; role: InvitableRole }) => {
      if (!currentOrg) throw new Error("Nenhuma organização selecionada.");
      return invokeOrgInvitations<CreateInviteResult>({
        action: "create",
        organization_id: currentOrg.id,
        email: params.email,
        role: params.role,
      });
    },
    onSuccess: (res) => {
      setLatestInvite(res);
      setSessionInviteUrls((prev) => ({
        ...prev,
        [res.invitation.id]: res.invite_url,
      }));
      setInviteEmail("");
      toast.success(
        res.email_sent
          ? `Convite enviado por e-mail para ${res.invitation.email}!`
          : `Link de convite gerado para ${res.invitation.email}!`
      );
      void queryClient.invalidateQueries({ queryKey: ["org-invitations", currentOrg?.id] });
    },
    onError: (err: unknown) => {
      toast.error(getErrorMessage(err, "Erro ao enviar convite."));
    },
  });

  const revokeInviteMutation = useMutation({
    mutationFn: async (invitationId: string) => {
      if (!currentOrg) throw new Error("Nenhuma organização selecionada.");
      return invokeOrgInvitations<{ invitation: OrgInvitation }>({
        action: "revoke",
        organization_id: currentOrg.id,
        invitation_id: invitationId,
      });
    },
    onSuccess: (_res, invitationId) => {
      setSessionInviteUrls((prev) => {
        const next = { ...prev };
        delete next[invitationId];
        return next;
      });
      if (latestInvite?.invitation.id === invitationId) {
        setLatestInvite(null);
      }
      toast.success("Convite revogado.");
      void queryClient.invalidateQueries({ queryKey: ["org-invitations", currentOrg?.id] });
    },
    onError: (err: unknown) => {
      toast.error(getErrorMessage(err, "Erro ao revogar convite."));
    },
  });

  const updateRoleMutation = useMutation({
    mutationFn: async (params: { memberId: string; role: OrgRole }) => {
      if (!currentOrg) throw new Error("Nenhuma organização selecionada.");
      return invokeOrgInvitations<{ member: EnrichedOrgMember }>({
        action: "update_role",
        organization_id: currentOrg.id,
        member_id: params.memberId,
        role: params.role,
      });
    },
    onSuccess: () => {
      toast.success("Papel do membro atualizado!");
      void queryClient.invalidateQueries({ queryKey: ["org-members", currentOrg?.id] });
      void refreshOrgs();
    },
    onError: (err: unknown) => {
      toast.error(getErrorMessage(err, "Não foi possível atualizar o papel."));
    },
  });

  const removeMemberMutation = useMutation({
    mutationFn: async (memberId: string) => {
      if (!currentOrg) throw new Error("Nenhuma organização selecionada.");
      return invokeOrgInvitations<{ removed: boolean }>({
        action: "remove_member",
        organization_id: currentOrg.id,
        member_id: memberId,
      });
    },
    onSuccess: () => {
      setMemberToRemove(null);
      toast.success("Membro removido da organização.");
      void queryClient.invalidateQueries({ queryKey: ["org-members", currentOrg?.id] });
      void refreshOrgs();
    },
    onError: (err: unknown) => {
      toast.error(getErrorMessage(err, "Não foi possível remover o membro."));
    },
  });

  // ── Handlers ───────────────────────────────────────────────────────────────
  const handleCopyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link de convite copiado!");
    } catch {
      toast.error("Não foi possível copiar automaticamente. Copie o link manualmente.");
    }
  };

  const handleCreateOrg = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = newOrgName.trim();
    const cleanSlug = toSlug(newOrgSlug || cleanName);
    if (cleanName.length < 2 || cleanSlug.length < 2) {
      toast.error("Informe um nome e slug válidos (mínimo 2 caracteres).");
      return;
    }

    setCreatingOrg(true);
    try {
      await createOrganization(cleanName, cleanSlug);
      toast.success(`Organização "${cleanName}" criada!`);
      setNewOrgOpen(false);
      setNewOrgName("");
      setNewOrgSlug("");
      setOrgSlugTouched(false);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao criar organização."));
    } finally {
      setCreatingOrg(false);
    }
  };

  const handleCreateWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = newWsName.trim();
    if (!cleanName) return;

    setCreatingWs(true);
    try {
      const slug = toSlug(cleanName) || `ws-${Date.now().toString(36)}`;
      const created = await createWorkspace(cleanName, slug, newWsDesc.trim() || undefined);
      setCurrentWorkspace(created);
      toast.success(`Workspace "${cleanName}" criado e ativado!`);
      setNewWsName("");
      setNewWsDesc("");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao criar workspace."));
    } finally {
      setCreatingWs(false);
    }
  };

  const handleSendInvite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanEmail = inviteEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      toast.error("Informe um endereço de e-mail válido.");
      return;
    }
    createInviteMutation.mutate({ email: cleanEmail, role: inviteRole });
  };

  const primaryHslValid = !primaryHsl.trim() || isValidHslTriplet(primaryHsl.trim());
  const accentHslValid = !accentHsl.trim() || isValidHslTriplet(accentHsl.trim());
  const logoUrlValid = !logoUrl.trim() || isSafeLogoUrl(logoUrl.trim());
  const supportEmailValid =
    !supportEmail.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(supportEmail.trim());

  const handleSaveBrand = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isAdminOrOwner) return;

    if (!logoUrlValid) {
      toast.error("URL do logo inválida. Use uma URL pública HTTPS válida.");
      return;
    }
    if (!primaryHslValid) {
      toast.error('Cor primária inválida. Use formato HSL como "198 100% 50%".');
      return;
    }
    if (!accentHslValid) {
      toast.error('Cor de destaque inválida. Use formato HSL como "271 76% 53%".');
      return;
    }
    if (!supportEmailValid) {
      toast.error("E-mail de suporte inválido.");
      return;
    }

    const draft: BrandConfig = parseBrandConfig({
      app_name: appName.trim() || undefined,
      logo_url: logoUrl.trim() || undefined,
      primary_hsl: primaryHsl.trim() || undefined,
      accent_hsl: accentHsl.trim() || undefined,
      support_email: supportEmail.trim() || undefined,
      custom_domain: customDomain.trim() || undefined,
      hide_powered_by: hidePoweredBy,
    });

    setSavingBrand(true);
    try {
      await updateBrandConfig(draft);
      toast.success("Tema e branding whitelabel salvos!");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao salvar branding."));
    } finally {
      setSavingBrand(false);
    }
  };

  const handleResetBrand = async () => {
    if (!isAdminOrOwner) return;
    setSavingBrand(true);
    try {
      await updateBrandConfig({});
      setAppName("");
      setLogoUrl("");
      setPrimaryHsl("");
      setAccentHsl("");
      setSupportEmail("");
      setCustomDomain("");
      setHidePoweredBy(false);
      setPreviewLogoFailed(false);
      toast.success("Tema restaurado para o padrão AxionOS.");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao restaurar branding padrão."));
    } finally {
      setSavingBrand(false);
    }
  };

  const handleExportLgpdData = async () => {
    if (!user || !currentOrg) return;
    setExportingLgpd(true);

    try {
      const consentsQuery = Promise.resolve(
        (
          supabase as unknown as {
            from: (table: "user_consents") => {
              select: (cols: string) => {
                eq: (
                  col: "user_id",
                  val: string
                ) => {
                  order: (
                    col: string,
                    opts: { ascending: boolean }
                  ) => PromiseLike<{ data: UserConsentRecord[] | null; error: unknown }>;
                };
              };
            };
          }
        )
          .from("user_consents")
          .select("id, consent_type, version, accepted_at, user_agent")
          .eq("user_id", user.id)
          .order("accepted_at", { ascending: false })
      ).catch(() => ({ data: [] as UserConsentRecord[], error: null }));

      const [profileRes, membershipsRes, consentsRes, initiativesRes] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        supabase
          .from("organization_members")
          .select("id, organization_id, role, created_at, updated_at")
          .eq("user_id", user.id),
        consentsQuery,
        supabase
          .from("initiatives")
          .select(
            "id, title, description, status, stage_status, organization_id, workspace_id, created_at, updated_at"
          )
          .eq("organization_id", currentOrg.id)
          .order("created_at", { ascending: false })
          .limit(500),
      ]);

      const orgLookup = new Map(organizations.map((o) => [o.id, { name: o.name, slug: o.slug }]));

      const exportPayload = {
        exported_at: new Date().toISOString(),
        lgpd_legal_basis: "Lei nº 13.709/2018 (LGPD) — Art. 18, II e V (Acesso e Portabilidade)",
        account: {
          id: user.id,
          email: user.email ?? null,
          created_at: user.created_at ?? null,
          last_sign_in_at: user.last_sign_in_at ?? null,
          user_metadata: user.user_metadata ?? {},
        },
        profile: profileRes.data ?? null,
        organization_memberships: (membershipsRes.data ?? []).map((m) => ({
          ...m,
          organization: orgLookup.get(m.organization_id) ?? null,
        })),
        consents: consentsRes.data ?? [],
        active_organization: {
          id: currentOrg.id,
          name: currentOrg.name,
          slug: currentOrg.slug,
        },
        organization_initiatives: initiativesRes.data ?? [],
      };

      const dateTag = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `axionos-dados-lgpd-${dateTag}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      toast.success("Exportação de dados LGPD baixada com sucesso!");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Erro ao exportar seus dados."));
    } finally {
      setExportingLgpd(false);
    }
  };

  if (loading) {
    return (
      <AppLayout>
        <div className="flex min-h-[50vh] items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      </AppLayout>
    );
  }

  if (!currentOrg) return null;

  const previewPrimary =
    primaryHsl.trim() && primaryHslValid ? primaryHsl.trim() : "198 100% 50%";
  const previewAccent =
    accentHsl.trim() && accentHslValid ? accentHsl.trim() : "271 76% 53%";
  const previewBrandName = appName.trim() || "AxionOS";
  const showPreviewLogo = Boolean(logoUrl.trim()) && logoUrlValid && !previewLogoFailed;
  const activeRoleKey = (userRole || "viewer") as OrgRole;

  return (
    <AppLayout>
      <div className="space-y-6 p-6 max-w-6xl mx-auto">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-bold tracking-tight">{currentOrg.name}</h1>
              <Badge className={ROLE_COLORS[activeRoleKey] ?? ROLE_COLORS.viewer}>
                {activeRoleKey}
              </Badge>
            </div>
            <p className="text-muted-foreground text-sm mt-1">
              Gerencie organização, equipe, workspaces, branding whitelabel, governança e LGPD.
            </p>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setNewOrgName("");
              setNewOrgSlug("");
              setOrgSlugTouched(false);
              setNewOrgOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" />
            Nova Organização
          </Button>
        </div>

        <Tabs defaultValue="general" className="space-y-6">
          <TabsList className="flex h-auto flex-wrap justify-start gap-1 bg-muted/40 p-1">
            <TabsTrigger value="general" className="gap-1.5 text-xs sm:text-sm">
              <Building2 className="h-3.5 w-3.5" />
              Geral
            </TabsTrigger>
            <TabsTrigger value="members" className="gap-1.5 text-xs sm:text-sm">
              <Users className="h-3.5 w-3.5" />
              Membros & Convites
              <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">
                {enrichedMembers.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="workspaces" className="gap-1.5 text-xs sm:text-sm">
              <FolderOpen className="h-3.5 w-3.5" />
              Workspaces
              <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">
                {workspaces.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="branding" className="gap-1.5 text-xs sm:text-sm">
              <Palette className="h-3.5 w-3.5" />
              Branding
            </TabsTrigger>
            <TabsTrigger value="governance" className="gap-1.5 text-xs sm:text-sm">
              <Shield className="h-3.5 w-3.5" />
              Governança
            </TabsTrigger>
            <TabsTrigger value="privacy" className="gap-1.5 text-xs sm:text-sm">
              <ShieldCheck className="h-3.5 w-3.5" />
              Privacidade (LGPD)
            </TabsTrigger>
          </TabsList>

          {/* ── TAB 1: GERAL ─────────────────────────────────────────────────── */}
          <TabsContent value="general" className="space-y-6">
            <div className="grid gap-6 md:grid-cols-2">
              <Card className="border-border/50 bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Building2 className="h-5 w-5 text-primary" />
                    Detalhes da Organização
                  </CardTitle>
                  <CardDescription>
                    Identificação do tenant ativo e permissões da sua conta.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-lg border border-border/40 bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Nome</p>
                      <p className="font-medium truncate mt-0.5">{currentOrg.name}</p>
                    </div>
                    <div className="rounded-lg border border-border/40 bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Slug</p>
                      <p className="font-mono text-xs truncate mt-1">/{currentOrg.slug}</p>
                    </div>
                    <div className="rounded-lg border border-border/40 bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Workspace ativo</p>
                      <p className="font-medium truncate mt-0.5">
                        {currentWorkspace?.name ?? "—"}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border/40 bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Seu papel</p>
                      <div className="mt-1">
                        <Badge className={ROLE_COLORS[activeRoleKey] ?? ROLE_COLORS.viewer}>
                          {activeRoleKey}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-border/40 bg-muted/10 px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">Organization ID</span>
                    <span className="font-mono text-[11px] text-muted-foreground truncate">
                      {currentOrg.id}
                    </span>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-border/50 bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Sparkles className="h-5 w-5 text-primary" />
                    Alternar ou Criar Organização
                  </CardTitle>
                  <CardDescription>
                    Você participa de {organizations.length}{" "}
                    {organizations.length === 1 ? "organização" : "organizações"}.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {organizations.length > 1 ? (
                    <div className="space-y-2">
                      <Label htmlFor="general-org-select" className="text-xs text-muted-foreground">
                        Organização ativa
                      </Label>
                      <Select
                        value={currentOrg.id}
                        onValueChange={(id) => {
                          const org = organizations.find((o) => o.id === id);
                          if (org) {
                            setCurrentOrg(org);
                            toast.success(`Organização alterada para ${org.name}`);
                          }
                        }}
                      >
                        <SelectTrigger id="general-org-select">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {organizations.map((org) => (
                            <SelectItem key={org.id} value={org.id}>
                              {org.name} (/{org.slug})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Crie organizações adicionais para separar clientes, squads ou projetos com
                      isolamento completo de dados, permissões e branding whitelabel.
                    </p>
                  )}

                  <Button
                    type="button"
                    onClick={() => {
                      setNewOrgName("");
                      setNewOrgSlug("");
                      setOrgSlugTouched(false);
                      setNewOrgOpen(true);
                    }}
                    className="w-full sm:w-auto"
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Nova Organização
                  </Button>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* ── TAB 2: MEMBROS & CONVITES ────────────────────────────────────── */}
          <TabsContent value="members" className="space-y-6">
            {/* Invite form for admins/owners */}
            {isAdminOrOwner && (
              <Card className="border-border/50 bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <UserPlus className="h-5 w-5 text-primary" />
                    Convidar Membro
                  </CardTitle>
                  <CardDescription>
                    Envie um convite seguro com validade de 7 dias. O link só pode ser aceito pelo
                    e-mail convidado.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <form onSubmit={handleSendInvite} className="flex flex-col gap-3 sm:flex-row">
                    <div className="flex-1">
                      <Input
                        type="email"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="colega@empresa.com"
                        required
                      />
                    </div>
                    <Select
                      value={inviteRole}
                      onValueChange={(v) => setInviteRole(v as InvitableRole)}
                    >
                      <SelectTrigger className="w-full sm:w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {INVITABLE_ROLE_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="submit"
                      disabled={createInviteMutation.isPending || !inviteEmail.trim()}
                    >
                      {createInviteMutation.isPending ? (
                        <>
                          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          Gerando...
                        </>
                      ) : (
                        <>
                          <Mail className="mr-1.5 h-4 w-4" />
                          Convidar
                        </>
                      )}
                    </Button>
                  </form>

                  {latestInvite && (
                    <div className="rounded-lg border border-primary/30 bg-primary/5 p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                          <Link2 className="h-4 w-4 text-primary shrink-0" />
                          <span>
                            Link de convite para{" "}
                            <span className="font-mono">{latestInvite.invitation.email}</span>
                          </span>
                        </div>
                        <Badge variant="outline" className="text-[10px]">
                          {latestInvite.email_sent
                            ? "E-mail enviado automaticamente"
                            : "Compartilhe o link manualmente"}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2">
                        <Input
                          readOnly
                          value={latestInvite.invite_url}
                          className="h-8 font-mono text-xs bg-background/70"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-8 shrink-0"
                          onClick={() => void handleCopyLink(latestInvite.invite_url)}
                        >
                          <Copy className="mr-1 h-3.5 w-3.5" />
                          Copiar
                        </Button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Por segurança, o token bruto não é armazenado no banco de dados. Copie o
                        link agora caso precise reenviá-lo.
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Members list */}
            <Card className="border-border/50 bg-card/80 backdrop-blur">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Users className="h-5 w-5 text-primary" />
                  Membros da Equipe ({enrichedMembers.length})
                </CardTitle>
                <CardDescription>
                  Gerencie papéis e acessos dos membros ativos em {currentOrg.name}.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {membersQuery.isLoading ? (
                  <div className="flex items-center justify-center py-6">
                    <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  </div>
                ) : (
                  enrichedMembers.map((member) => {
                    const isSelf = member.user_id === user?.id;
                    const isSoleOwner = member.role === "owner" && ownerCount <= 1;
                    const canManageTarget =
                      isAdminOrOwner && (member.role !== "owner" || isOwner) && !isSoleOwner;
                    const roleChoices = isOwner
                      ? ALL_ROLE_OPTIONS
                      : ALL_ROLE_OPTIONS.filter((r) => r !== "owner");

                    return (
                      <div
                        key={member.id}
                        className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-border/40 bg-muted/20 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border/60 bg-primary/10 text-xs font-semibold text-primary">
                            {getMemberInitials(member)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium truncate">
                                {member.full_name || member.email || `${member.user_id.slice(0, 8)}...`}
                              </p>
                              {isSelf && (
                                <Badge variant="outline" className="text-[10px] h-4 px-1.5">
                                  você
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground truncate">
                              {member.email || `ID: ${member.user_id.slice(0, 8)}...`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 self-end sm:self-center">
                          {canManageTarget ? (
                            <Select
                              value={member.role}
                              disabled={updateRoleMutation.isPending}
                              onValueChange={(nextRole) =>
                                updateRoleMutation.mutate({
                                  memberId: member.id,
                                  role: nextRole as OrgRole,
                                })
                              }
                            >
                              <SelectTrigger className="h-8 w-32 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {roleChoices.map((roleOpt) => (
                                  <SelectItem key={roleOpt} value={roleOpt}>
                                    <span className="capitalize">{roleOpt}</span>
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <Badge className={ROLE_COLORS[member.role]}>{member.role}</Badge>
                          )}

                          {isAdminOrOwner && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              disabled={!canManageTarget || removeMemberMutation.isPending}
                              title={
                                isSoleOwner
                                  ? "Não é possível remover o único owner"
                                  : member.role === "owner" && !isOwner
                                    ? "Apenas owners podem remover outro owner"
                                    : "Remover membro"
                              }
                              aria-label="Remover membro"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => setMemberToRemove(member)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>

            {/* Pending & recent invitations (admin/owner) */}
            {isAdminOrOwner && (
              <Card className="border-border/50 bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Mail className="h-5 w-5 text-primary" />
                    Convites Pendentes e Recentes
                  </CardTitle>
                  <CardDescription>
                    Acompanhe o status dos convites emitidos e revogue links pendentes quando
                    necessário.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {invitationsQuery.isLoading ? (
                    <div className="flex items-center justify-center py-6">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                    </div>
                  ) : (invitationsQuery.data?.length ?? 0) === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-6">
                      Nenhum convite emitido para esta organização ainda.
                    </p>
                  ) : (
                    (invitationsQuery.data ?? []).map((inv) => {
                      const statusMeta = INVITE_STATUS_STYLES[inv.status];
                      const sessionUrl = sessionInviteUrls[inv.id];
                      const isPending = inv.status === "pending";
                      return (
                        <div
                          key={inv.id}
                          className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-lg border border-border/40 bg-muted/15 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-medium truncate">{inv.email}</span>
                              <Badge className={ROLE_COLORS[inv.role]}>{inv.role}</Badge>
                              <Badge variant="outline" className={statusMeta.className}>
                                {statusMeta.label}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              Expira em{" "}
                              {new Date(inv.expires_at).toLocaleDateString("pt-BR", {
                                day: "2-digit",
                                month: "short",
                                year: "numeric",
                              })}
                            </p>
                          </div>

                          {isPending && (
                            <div className="flex items-center gap-1.5 self-end sm:self-center">
                              {sessionUrl && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 text-xs"
                                  onClick={() => void handleCopyLink(sessionUrl)}
                                >
                                  <Copy className="mr-1 h-3 w-3" />
                                  Copiar link
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={revokeInviteMutation.isPending}
                                className="h-7 text-xs text-destructive hover:text-destructive"
                                onClick={() => revokeInviteMutation.mutate(inv.id)}
                              >
                                <XCircle className="mr-1 h-3.5 w-3.5" />
                                Revogar
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* ── TAB 3: WORKSPACES ────────────────────────────────────────────── */}
          <TabsContent value="workspaces" className="space-y-6">
            <Card className="border-border/50 bg-card/80 backdrop-blur">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <FolderOpen className="h-5 w-5 text-primary" />
                  Workspaces ({workspaces.length})
                </CardTitle>
                <CardDescription>
                  Clique em um workspace para ativá-lo como contexto atual.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {workspaces.map((ws) => {
                    const isActive = ws.id === currentWorkspace?.id;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => {
                          if (!isActive) {
                            setCurrentWorkspace(ws);
                            toast.success(`Workspace "${ws.name}" ativado!`);
                          }
                        }}
                        className={`text-left rounded-lg border p-4 transition-all ${
                          isActive
                            ? "border-primary/60 bg-primary/10 shadow-sm"
                            : "border-border/50 bg-muted/20 hover:border-primary/30 hover:bg-muted/35"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-medium text-sm truncate">{ws.name}</h3>
                          {isActive ? (
                            <Badge className="bg-primary/20 text-primary border-primary/30 text-[10px] shrink-0">
                              <Check className="mr-1 h-3 w-3" />
                              Ativo
                            </Badge>
                          ) : (
                            <span className="text-[11px] text-primary shrink-0">Ativar</span>
                          )}
                        </div>
                        <p className="text-xs font-mono text-muted-foreground mt-1">/{ws.slug}</p>
                        {ws.description && (
                          <p className="mt-2 text-xs text-muted-foreground line-clamp-2">
                            {ws.description}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>

                {canCreateWorkspace && (
                  <>
                    <Separator className="bg-border/40" />
                    <form onSubmit={handleCreateWorkspace} className="space-y-3">
                      <p className="text-sm font-medium">Criar novo workspace</p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Input
                          placeholder="Nome do workspace (ex.: Produto Core)"
                          value={newWsName}
                          onChange={(e) => setNewWsName(e.target.value)}
                          maxLength={80}
                          className="sm:max-w-xs"
                          required
                        />
                        <Input
                          placeholder="Descrição opcional"
                          value={newWsDesc}
                          onChange={(e) => setNewWsDesc(e.target.value)}
                          maxLength={160}
                          className="flex-1"
                        />
                        <Button
                          type="submit"
                          disabled={creatingWs || !newWsName.trim()}
                          size="sm"
                          className="h-10 px-4"
                        >
                          {creatingWs ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          ) : (
                            <Plus className="mr-1.5 h-4 w-4" />
                          )}
                          Criar
                        </Button>
                      </div>
                    </form>
                  </>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ── TAB 4: BRANDING (WHITELABEL) ─────────────────────────────────── */}
          <TabsContent value="branding" className="space-y-6">
            <Card className="border-border/50 bg-card/80 backdrop-blur">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Palette className="h-5 w-5 text-primary" />
                  Branding & Whitelabel
                </CardTitle>
                <CardDescription>
                  Personalize nome, logo, paleta de cores e domínio para esta organização.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {!isAdminOrOwner && (
                  <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground">
                    <Lock className="h-4 w-4 shrink-0" />
                    Apenas proprietários (owner) ou administradores (admin) podem editar o branding
                    da organização.
                  </div>
                )}

                {/* Live preview strip */}
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Pré-visualização ao vivo</Label>
                  <div className="rounded-xl border border-border/60 bg-background/90 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3 flex-wrap border-b border-border/40 pb-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {showPreviewLogo ? (
                          <img
                            src={logoUrl.trim()}
                            alt={previewBrandName}
                            onError={() => setPreviewLogoFailed(true)}
                            className="h-7 w-7 rounded-md object-contain bg-muted/40 p-0.5"
                          />
                        ) : (
                          <div
                            className="flex h-7 w-7 items-center justify-center rounded-md text-xs font-bold text-black"
                            style={{ backgroundColor: `hsl(${previewPrimary})` }}
                          >
                            {previewBrandName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold truncate">{previewBrandName}</p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {customDomain.trim() || "app.axionos.com"}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className="inline-flex items-center rounded-md px-2.5 py-1 text-xs font-medium text-black"
                          style={{ backgroundColor: `hsl(${previewPrimary})` }}
                        >
                          Ação Primária
                        </span>
                        <span
                          className="inline-flex items-center rounded-md px-2.5 py-1 text-xs font-medium text-white"
                          style={{ backgroundColor: `hsl(${previewAccent})` }}
                        >
                          Destaque
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>
                        Suporte: {supportEmail.trim() || "suporte@axionos.com"}
                      </span>
                      {!hidePoweredBy && <span>Powered by AxionOS</span>}
                    </div>
                  </div>
                </div>

                {/* Preset color swatches */}
                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Paletas rápidas</Label>
                  <div className="flex flex-wrap gap-2">
                    {BRAND_COLOR_PRESETS.map((preset) => {
                      const isSelected =
                        primaryHsl.trim() === preset.primary_hsl &&
                        accentHsl.trim() === preset.accent_hsl;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          disabled={!isAdminOrOwner}
                          onClick={() => {
                            setPrimaryHsl(preset.primary_hsl);
                            setAccentHsl(preset.accent_hsl);
                          }}
                          className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors disabled:opacity-50 ${
                            isSelected
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground hover:bg-muted/40"
                          }`}
                        >
                          <span className="flex items-center -space-x-1">
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-background"
                              style={{ backgroundColor: `hsl(${preset.primary_hsl})` }}
                            />
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-background"
                              style={{ backgroundColor: `hsl(${preset.accent_hsl})` }}
                            />
                          </span>
                          <span>{preset.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <form onSubmit={handleSaveBrand} className="space-y-4">
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="brand-app-name">Nome da aplicação</Label>
                      <Input
                        id="brand-app-name"
                        value={appName}
                        onChange={(e) => setAppName(e.target.value)}
                        placeholder="AxionOS"
                        maxLength={80}
                        disabled={!isAdminOrOwner}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="brand-logo-url">URL do Logo (HTTPS)</Label>
                      <Input
                        id="brand-logo-url"
                        type="url"
                        value={logoUrl}
                        onChange={(e) => {
                          setLogoUrl(e.target.value);
                          setPreviewLogoFailed(false);
                        }}
                        placeholder="https://suaempresa.com/logo.png"
                        disabled={!isAdminOrOwner}
                      />
                      {!logoUrlValid && (
                        <p className="text-[11px] text-destructive">
                          Use uma URL pública HTTPS válida (endereços locais ou data: são
                          bloqueados).
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="brand-primary-hsl">Cor Primária (HSL)</Label>
                      <div className="flex items-center gap-2">
                        <span
                          className="h-9 w-9 shrink-0 rounded-md border border-border"
                          style={{ backgroundColor: `hsl(${previewPrimary})` }}
                        />
                        <Input
                          id="brand-primary-hsl"
                          value={primaryHsl}
                          onChange={(e) => setPrimaryHsl(e.target.value)}
                          placeholder="198 100% 50%"
                          className="font-mono text-xs"
                          disabled={!isAdminOrOwner}
                        />
                      </div>
                      {!primaryHslValid && (
                        <p className="text-[11px] text-destructive">
                          Formato esperado: H S% L% (ex.: 210 100% 52%).
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="brand-accent-hsl">Cor de Destaque (HSL)</Label>
                      <div className="flex items-center gap-2">
                        <span
                          className="h-9 w-9 shrink-0 rounded-md border border-border"
                          style={{ backgroundColor: `hsl(${previewAccent})` }}
                        />
                        <Input
                          id="brand-accent-hsl"
                          value={accentHsl}
                          onChange={(e) => setAccentHsl(e.target.value)}
                          placeholder="271 76% 53%"
                          className="font-mono text-xs"
                          disabled={!isAdminOrOwner}
                        />
                      </div>
                      {!accentHslValid && (
                        <p className="text-[11px] text-destructive">
                          Formato esperado: H S% L% (ex.: 271 76% 53%).
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="brand-support-email">E-mail de suporte</Label>
                      <Input
                        id="brand-support-email"
                        type="email"
                        value={supportEmail}
                        onChange={(e) => setSupportEmail(e.target.value)}
                        placeholder="suporte@suaempresa.com"
                        disabled={!isAdminOrOwner}
                      />
                      {!supportEmailValid && (
                        <p className="text-[11px] text-destructive">
                          Informe um e-mail válido.
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="brand-custom-domain">Domínio personalizado</Label>
                      <Input
                        id="brand-custom-domain"
                        value={customDomain}
                        onChange={(e) => setCustomDomain(e.target.value)}
                        placeholder="app.suaempresa.com"
                        className="font-mono text-xs"
                        disabled={!isAdminOrOwner}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-border/40 bg-muted/20 px-4 py-3">
                    <div className="space-y-0.5 pr-4">
                      <Label htmlFor="brand-hide-powered" className="text-sm font-medium">
                        Ocultar selo &quot;Powered by AxionOS&quot;
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Remove a atribuição da plataforma na barra lateral e rodapés whitelabel.
                      </p>
                    </div>
                    <Switch
                      id="brand-hide-powered"
                      checked={hidePoweredBy}
                      onCheckedChange={setHidePoweredBy}
                      disabled={!isAdminOrOwner}
                    />
                  </div>

                  {isAdminOrOwner && (
                    <div className="flex items-center gap-2 pt-2">
                      <Button
                        type="submit"
                        disabled={
                          savingBrand ||
                          !logoUrlValid ||
                          !primaryHslValid ||
                          !accentHslValid ||
                          !supportEmailValid
                        }
                      >
                        {savingBrand ? (
                          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                        ) : (
                          <Save className="mr-1.5 h-4 w-4" />
                        )}
                        Salvar Branding
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={savingBrand}
                        onClick={() => void handleResetBrand()}
                      >
                        <RotateCcw className="mr-1.5 h-4 w-4" />
                        Restaurar Padrão
                      </Button>
                    </div>
                  )}
                </form>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ── TAB 5: GOVERNANÇA ────────────────────────────────────────────── */}
          <TabsContent value="governance" className="space-y-6">
            {isAdminOrOwner ? (
              <>
                <SLAConfigPanel />
                <GatePermissionsPanel />
              </>
            ) : (
              <Card className="border-border/50 bg-card/80 backdrop-blur">
                <CardContent className="flex items-center gap-3 py-8 text-sm text-muted-foreground">
                  <Lock className="h-5 w-5 shrink-0 text-muted-foreground" />
                  <span>
                    As políticas de SLA e permissões de gates do pipeline são gerenciadas apenas
                    por proprietários (owner) e administradores (admin).
                  </span>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* ── TAB 6: PRIVACIDADE (LGPD) ────────────────────────────────────── */}
          <TabsContent value="privacy" className="space-y-6">
            <Card className="border-border/50 bg-card/80 backdrop-blur">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <ShieldCheck className="h-5 w-5 text-primary" />
                  Portabilidade e Acesso a Dados (LGPD)
                </CardTitle>
                <CardDescription>
                  Em conformidade com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018), você
                  pode exportar uma cópia estruturada em JSON dos seus dados pessoais e vínculos
                  organizacionais.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-lg border border-border/40 bg-muted/20 p-4 text-xs text-muted-foreground space-y-1.5">
                  <p className="font-medium text-foreground">O arquivo exportado inclui:</p>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>Dados da conta autenticada e perfil (`profiles`).</li>
                    <li>Vínculos e papéis em organizações (`organization_members`).</li>
                    <li>Registros de consentimento registrados (`user_consents`).</li>
                    <li>Resumo das iniciativas da organização ativa (`initiatives`).</li>
                  </ul>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    onClick={() => void handleExportLgpdData()}
                    disabled={exportingLgpd}
                  >
                    {exportingLgpd ? (
                      <>
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                        Gerando arquivo...
                      </>
                    ) : (
                      <>
                        <Download className="mr-1.5 h-4 w-4" />
                        Exportar meus dados (JSON)
                      </>
                    )}
                  </Button>

                  <Button variant="ghost" size="sm" asChild>
                    <Link to="/privacy">
                      Política de Privacidade
                      <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                  <Button variant="ghost" size="sm" asChild>
                    <Link to="/terms">
                      Termos de Uso
                      <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="border-destructive/30 bg-card/80 backdrop-blur">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base text-destructive">
                  <AlertTriangle className="h-4 w-4" />
                  Eliminação de Conta e Encarregado (DPO)
                </CardTitle>
                <CardDescription>
                  Solicitações de exclusão definitiva de conta ou revogação de tratamento de dados.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground space-y-2 leading-relaxed">
                <p>
                  Para solicitar a exclusão permanente da sua conta, anonimização de registros ou
                  exercer outros direitos previstos no Art. 18 da LGPD, envie uma solicitação a
                  partir do seu e-mail cadastrado ({user?.email || "seu e-mail"}) para{" "}
                  <a
                    href={`mailto:${brandConfig.support_email || "privacidade@axionos.com"}?subject=Solicita%C3%A7%C3%A3o%20LGPD%20-%20Exclus%C3%A3o%20de%20Conta`}
                    className="font-medium text-primary underline underline-offset-4"
                  >
                    {brandConfig.support_email || "privacidade@axionos.com"}
                  </a>
                  .
                </p>
                <p>
                  Se você for o único proprietário (owner) de uma organização com outros membros,
                  transfira a titularidade para outro membro antes de encerrar sua conta.
                </p>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* ── New Organization Dialog ──────────────────────────────────────────── */}
      <Dialog open={newOrgOpen} onOpenChange={setNewOrgOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              Nova Organização
            </DialogTitle>
            <DialogDescription>
              Crie um novo tenant isolado. Você será definido automaticamente como owner.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateOrg} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="settings-org-name">Nome da organização</Label>
              <Input
                id="settings-org-name"
                value={newOrgName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewOrgName(val);
                  if (!orgSlugTouched) {
                    setNewOrgSlug(toSlug(val));
                  }
                }}
                placeholder="Ex.: Nova Empresa"
                maxLength={80}
                required
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="settings-org-slug">Slug</Label>
              <Input
                id="settings-org-slug"
                value={newOrgSlug}
                onChange={(e) => {
                  setOrgSlugTouched(true);
                  setNewOrgSlug(toSlug(e.target.value));
                }}
                placeholder="nova-empresa"
                maxLength={48}
                className="font-mono text-xs"
                required
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setNewOrgOpen(false)}
                disabled={creatingOrg}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={creatingOrg || !newOrgName.trim()}>
                {creatingOrg ? (
                  <>
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    Criando...
                  </>
                ) : (
                  <>
                    <Plus className="mr-1.5 h-4 w-4" />
                    Criar Organização
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Remove Member Confirmation Dialog ────────────────────────────────── */}
      <AlertDialog
        open={Boolean(memberToRemove)}
        onOpenChange={(open) => {
          if (!open) setMemberToRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover membro da organização?</AlertDialogTitle>
            <AlertDialogDescription>
              {memberToRemove?.full_name || memberToRemove?.email || memberToRemove?.user_id} perderá
              imediatamente o acesso a {currentOrg.name} e aos seus workspaces.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeMemberMutation.isPending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={removeMemberMutation.isPending}
              onClick={() => {
                if (memberToRemove) {
                  removeMemberMutation.mutate(memberToRemove.id);
                }
              }}
            >
              {removeMemberMutation.isPending ? "Removendo..." : "Remover membro"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
}
