import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
  useCallback,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { setObservabilityUser } from "@/lib/observability";
import {
  applyBrandTheme,
  parseBrandConfig,
  resetBrandTheme,
  type BrandConfig,
} from "@/lib/brand-theme";

export type PlatformRole = "platform_admin" | "platform_reviewer" | null;

export interface Organization {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  brand_config?: BrandConfig | null;
}

export interface Workspace {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
}

export interface OrgMember {
  id: string;
  user_id: string;
  role: "owner" | "admin" | "editor" | "reviewer" | "viewer";
  organization_id: string;
}

interface OrgContextType {
  organizations: Organization[];
  currentOrg: Organization | null;
  currentWorkspace: Workspace | null;
  workspaces: Workspace[];
  members: OrgMember[];
  userRole: string | null;
  platformRole: PlatformRole;
  isPlatformAdmin: boolean;
  brandConfig: BrandConfig;
  loading: boolean;
  setCurrentOrg: (org: Organization) => void;
  setCurrentWorkspace: (ws: Workspace) => void;
  createOrganization: (name: string, slug: string) => Promise<Organization>;
  createWorkspace: (name: string, slug: string, description?: string) => Promise<Workspace>;
  updateBrandConfig: (config: BrandConfig) => Promise<void>;
  refreshOrgs: () => Promise<void>;
}

function normalizeOrganization(raw: Record<string, unknown>): Organization {
  const parsedBrand = parseBrandConfig(raw.brand_config);
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    slug: String(raw.slug ?? ""),
    logo_url: typeof raw.logo_url === "string" ? raw.logo_url : null,
    brand_config: Object.keys(parsedBrand).length > 0 ? parsedBrand : null,
  };
}

const OrgContext = createContext<OrgContextType | undefined>(undefined);

export function OrgProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [currentOrg, setCurrentOrgState] = useState<Organization | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [platformRole, setPlatformRole] = useState<PlatformRole>(null);
  const [loading, setLoading] = useState(true);
  const [memberLoading, setMemberLoading] = useState(false);
  const [orgDataVersion, setOrgDataVersion] = useState(0);

  const brandConfig = useMemo<BrandConfig>(
    () => parseBrandConfig(currentOrg?.brand_config),
    [currentOrg?.brand_config]
  );

  const setCurrentOrg = useCallback(
    (org: Organization) => {
      setCurrentOrgState(org);
      queryClient.invalidateQueries();
    },
    [queryClient]
  );

  const fetchOrgs = useCallback(async () => {
    if (authLoading) return;

    if (!user) {
      setOrganizations([]);
      setCurrentOrgState(null);
      setWorkspaces([]);
      setCurrentWorkspace(null);
      setMembers([]);
      setUserRole(null);
      setPlatformRole(null);
      setMemberLoading(false);
      setLoading(false);
      setObservabilityUser(undefined, undefined);
      resetBrandTheme();
      return;
    }

    setLoading(true);

    // Fetch orgs and global platform role in parallel (platform_admins fails safe to null)
    const platformAdminsQuery = Promise.resolve(
      (
        supabase as unknown as {
          from: (table: string) => {
            select: (cols: string) => {
              eq: (col: string, val: string) => {
                maybeSingle: () => PromiseLike<{ data: { role?: string } | null; error: unknown }>;
              };
            };
          };
        }
      )
        .from("platform_admins")
        .select("role")
        .eq("user_id", user.id)
        .maybeSingle()
    ).catch(() => ({ data: null, error: null }));

    const [orgsRes, platformRes] = await Promise.all([
      supabase.from("organizations").select("*").order("created_at", { ascending: true }),
      platformAdminsQuery,
    ]);

    const resolvedPlatformRole =
      platformRes?.data?.role === "platform_admin" ||
      platformRes?.data?.role === "platform_reviewer"
        ? (platformRes.data.role as PlatformRole)
        : null;
    setPlatformRole(resolvedPlatformRole);

    // Do NOT auto-create a duplicate org on transient network/auth errors
    if (orgsRes.error) {
      console.error("Failed to fetch organizations:", orgsRes.error);
      setLoading(false);
      return;
    }

    const orgs = (orgsRes.data ?? []).map((row) =>
      normalizeOrganization(row as unknown as Record<string, unknown>)
    );

    if (orgs.length > 0) {
      setOrganizations(orgs);
      const savedOrgId = localStorage.getItem("aios_current_org");
      const found = orgs.find((o) => o.id === savedOrgId);
      setCurrentOrgState(found || orgs[0]);
      setOrgDataVersion((v) => v + 1);
    } else {
      // Auto-create default org for new users using atomic RPC
      try {
        const { error: rpcErr } = await supabase.rpc(
          "create_organization_with_owner",
          { _name: "Minha Organização", _slug: `org-${user.id.slice(0, 8)}` }
        );

        if (rpcErr) {
          console.error("Failed to create org:", rpcErr);
          toast({
            variant: "destructive",
            title: "Erro ao criar organização",
            description: "Não foi possível configurar sua conta. Recarregue a página ou entre em contato com o suporte.",
          });
          setLoading(false);
          return;
        }

        const { data: refreshedOrgs } = await supabase
          .from("organizations")
          .select("*")
          .order("created_at", { ascending: true });

        const normalizedRefreshed = (refreshedOrgs ?? []).map((row) =>
          normalizeOrganization(row as unknown as Record<string, unknown>)
        );

        if (normalizedRefreshed.length > 0) {
          setOrganizations(normalizedRefreshed);
          setCurrentOrgState(normalizedRefreshed[0]);
          setOrgDataVersion((v) => v + 1);
        }
      } catch (e) {
        console.error("Org setup error:", e);
      }
    }
    setLoading(false);
  }, [user, authLoading, toast]);

  // Apply whitelabel brand theme whenever currentOrg / brandConfig or auth state changes
  useEffect(() => {
    if (!user) {
      resetBrandTheme();
      return;
    }
    if (currentOrg) {
      applyBrandTheme(brandConfig);
    } else {
      resetBrandTheme();
    }
  }, [user, currentOrg, brandConfig]);

  // Fetch workspaces and members when active org ID changes (with cancellation guard)
  const currentOrgId = currentOrg?.id ?? null;
  useEffect(() => {
    if (!currentOrgId || !user) {
      setWorkspaces([]);
      setCurrentWorkspace(null);
      setMembers([]);
      setUserRole(null);
      setMemberLoading(false);
      return;
    }

    let cancelled = false;
    setMemberLoading(true);
    localStorage.setItem("aios_current_org", currentOrgId);
    setObservabilityUser(user.id, currentOrgId);

    const loadOrgData = async () => {
      const [wsRes, memRes] = await Promise.all([
        supabase
          .from("workspaces")
          .select("*")
          .eq("organization_id", currentOrgId)
          .order("created_at"),
        supabase
          .from("organization_members")
          .select("*")
          .eq("organization_id", currentOrgId),
      ]);

      if (cancelled) return;

      if (wsRes.data) {
        setWorkspaces(wsRes.data);
        const savedWsId = localStorage.getItem("aios_current_ws");
        const found = wsRes.data.find((w) => w.id === savedWsId);
        setCurrentWorkspace(found || wsRes.data[0] || null);
      }

      if (memRes.data) {
        setMembers(memRes.data as OrgMember[]);
        const myMembership = memRes.data.find((m) => m.user_id === user.id);
        setUserRole(myMembership?.role || null);
      }

      setMemberLoading(false);
    };

    loadOrgData();
    return () => {
      cancelled = true;
    };
  }, [currentOrgId, user, orgDataVersion]);

  useEffect(() => {
    if (currentWorkspace) {
      localStorage.setItem("aios_current_ws", currentWorkspace.id);
    }
  }, [currentWorkspace]);

  useEffect(() => {
    fetchOrgs();
  }, [fetchOrgs]);

  const createOrganization = async (name: string, slug: string) => {
    const { data, error } = await supabase.rpc("create_organization_with_owner", {
      _name: name,
      _slug: slug,
    });
    if (error) throw error;
    const created = data as unknown as Organization;
    if (created && typeof created.id === "string" && created.id.length > 0) {
      localStorage.setItem("aios_current_org", created.id);
    }
    await fetchOrgs();
    return created;
  };

  const createWorkspace = async (name: string, slug: string, description?: string) => {
    if (!currentOrg) throw new Error("No organization selected");
    const { data, error } = await supabase
      .from("workspaces")
      .insert({ organization_id: currentOrg.id, name, slug, description })
      .select()
      .single();
    if (error) throw error;

    setWorkspaces((prev) => [...prev, data]);
    return data;
  };

  const updateBrandConfig = useCallback(
    async (config: BrandConfig) => {
      if (!currentOrg) throw new Error("Nenhuma organização selecionada");
      const sanitized = parseBrandConfig(config);
      const nextBrand = Object.keys(sanitized).length > 0 ? sanitized : null;

      const orgBrandUpdater = supabase as unknown as {
        from: (table: "organizations") => {
          update: (values: { brand_config: BrandConfig }) => {
            eq: (
              col: "id",
              val: string
            ) => PromiseLike<{ error: { message?: string } | null }>;
          };
        };
      };

      const { error } = await orgBrandUpdater
        .from("organizations")
        .update({ brand_config: sanitized })
        .eq("id", currentOrg.id);

      if (error) {
        throw new Error(error.message || "Não foi possível salvar o branding da organização.");
      }

      setOrganizations((prev) =>
        prev.map((org) =>
          org.id === currentOrg.id ? { ...org, brand_config: nextBrand } : org
        )
      );
      setCurrentOrgState((prev) =>
        prev && prev.id === currentOrg.id ? { ...prev, brand_config: nextBrand } : prev
      );
      applyBrandTheme(sanitized);
    },
    [currentOrg]
  );

  return (
    <OrgContext.Provider
      value={{
        organizations,
        currentOrg,
        currentWorkspace,
        workspaces,
        members,
        userRole,
        platformRole,
        isPlatformAdmin: platformRole === "platform_admin",
        brandConfig,
        loading: authLoading || loading || memberLoading,
        setCurrentOrg,
        setCurrentWorkspace,
        createOrganization,
        createWorkspace,
        updateBrandConfig,
        refreshOrgs: fetchOrgs,
      }}
    >
      {children}
    </OrgContext.Provider>
  );
}

export function useOrg() {
  const context = useContext(OrgContext);
  if (!context) throw new Error("useOrg must be used within OrgProvider");
  return context;
}
