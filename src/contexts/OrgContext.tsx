import { createContext, useContext, useEffect, useState, ReactNode, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { setObservabilityUser } from "@/lib/observability";

export type PlatformRole = "platform_admin" | "platform_reviewer" | null;

interface Organization {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
}

interface Workspace {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
}

interface OrgMember {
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
  loading: boolean;
  setCurrentOrg: (org: Organization) => void;
  setCurrentWorkspace: (ws: Workspace) => void;
  createOrganization: (name: string, slug: string) => Promise<Organization>;
  createWorkspace: (name: string, slug: string, description?: string) => Promise<Workspace>;
  refreshOrgs: () => Promise<void>;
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

    const orgs = orgsRes.data;

    if (orgs && orgs.length > 0) {
      setOrganizations(orgs);
      const savedOrgId = localStorage.getItem("aios_current_org");
      const found = orgs.find((o) => o.id === savedOrgId);
      setMemberLoading(true);
      setCurrentOrgState(found || orgs[0]);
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

        if (refreshedOrgs && refreshedOrgs.length > 0) {
          setOrganizations(refreshedOrgs);
          setMemberLoading(true);
          setCurrentOrgState(refreshedOrgs[0]);
        }
      } catch (e) {
        console.error("Org setup error:", e);
      }
    }
    setLoading(false);
  }, [user, authLoading, toast]);

  // Fetch workspaces and members when org changes (with cancellation guard)
  useEffect(() => {
    if (!currentOrg || !user) {
      setWorkspaces([]);
      setCurrentWorkspace(null);
      setMembers([]);
      setUserRole(null);
      setMemberLoading(false);
      return;
    }

    let cancelled = false;
    setMemberLoading(true);
    localStorage.setItem("aios_current_org", currentOrg.id);
    setObservabilityUser(user.id, currentOrg.id);

    const loadOrgData = async () => {
      const [wsRes, memRes] = await Promise.all([
        supabase
          .from("workspaces")
          .select("*")
          .eq("organization_id", currentOrg.id)
          .order("created_at"),
        supabase
          .from("organization_members")
          .select("*")
          .eq("organization_id", currentOrg.id),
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
  }, [currentOrg, user]);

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
    await fetchOrgs();
    return data as unknown as Organization;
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
        loading: authLoading || loading || memberLoading,
        setCurrentOrg,
        setCurrentWorkspace,
        createOrganization,
        createWorkspace,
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
