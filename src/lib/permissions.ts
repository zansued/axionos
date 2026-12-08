/**
 * permissions.ts
 * Single source of truth for role-based access control.
 * Separates tenant organization roles (`organization_members.role`)
 * from global platform roles (`public.platform_admins.role`).
 *
 * Route namespaces:
 *   /builder/* — Builder Mode (product delivery)
 *   /owner/*   — Owner Mode (workspace `<W>` vs platform `<P>` governance)
 */

import {
  getSidebarRoutes,
  toNavItems,
  type NavItem,
} from "@/lib/routes";
import type { PlatformRole } from "@/contexts/OrgContext";

// Re-export NavItem for consumers
export type { NavItem };

// ─── Canonical role types ──────────────────────────────────────────────────

export type CanonicalRole =
  | "end_user"
  | "operator"
  | "tenant_owner"
  | "platform_reviewer"
  | "platform_admin";

export type RouteSurface = "builder" | "workspace" | "platform";

/**
 * Workspace-scoped `/owner/*` routes (`<W>` in `owner-routes.tsx`).
 * Accessible to `tenant_owner`, `platform_reviewer`, and `platform_admin`.
 * All other `/owner/*` routes are platform-scoped (`<P>`) and require `platform_admins`.
 */
export const WORKSPACE_OWNER_PATHS = new Set<string>([
  "/owner/adoption",
  "/owner/delivery-outcomes",
  "/owner/capabilities",
  "/owner/delivery-governance",
  "/owner/governance-overview",
  "/owner/pending-approvals",
  "/owner/policy-controls",
  "/owner/action-center",
  "/owner/settings",
  "/owner/intelligence-memory",
  "/owner/playbooks",
  "/owner/bounded-operations",
  "/owner/decision-engine",
  "/owner/doctrine-adaptation",
  "/owner/institutional-conflicts",
  "/owner/federated-boundaries",
  "/owner/resilience-continuity",
  "/owner/memory-constitution",
  "/owner/decision-rights",
  "/owner/dependency-sovereignty",
  "/owner/strategic-succession",
  "/owner/multi-horizon-alignment",
  "/owner/tradeoff-arbitration",
  "/owner/mission-integrity",
  "/owner/continuity-simulation",
  "/owner/improvement-ledger",
  "/owner/improvement-candidates",
  "/owner/improvement-benchmarks",
  "/owner/capability-governance",
  "/owner/post-deploy-feedback",
  "/owner/extensions",
  "/owner/audit",
  "/owner/billing",
]);

/**
 * Derive canonical role separating global platform privileges (`platform_admins`)
 * from tenant-level `organization_members.role`.
 * Tenant `owner` and `admin` NEVER gain `platform_admin` implicitly.
 */
export function deriveCanonicalRole(
  orgRole: string | null,
  platformRole: PlatformRole = null
): CanonicalRole {
  if (platformRole === "platform_admin") return "platform_admin";
  if (platformRole === "platform_reviewer") return "platform_reviewer";

  switch (orgRole) {
    case "owner":
    case "admin":
      return "tenant_owner";
    case "editor":
    case "reviewer":
      return "operator";
    case "viewer":
    default:
      return "end_user";
  }
}

// ─── Nav items derived from route registry ─────────────────────────────────

export const BUILDER_NAV: NavItem[] = toNavItems(getSidebarRoutes("builder"));
export const OWNER_NAV: NavItem[] = toNavItems(getSidebarRoutes("owner"));
export const WORKSPACE_OWNER_NAV: NavItem[] = OWNER_NAV.filter((item) =>
  WORKSPACE_OWNER_PATHS.has(item.url)
);

// ─── Nav group builder ─────────────────────────────────────────────────────

export type NavGroups = {
  builder: NavItem[];
  owner: NavItem[];
};

export function getNavGroups(role: CanonicalRole): NavGroups {
  switch (role) {
    case "end_user":
    case "operator":
      return { builder: BUILDER_NAV, owner: [] };
    case "tenant_owner":
      return { builder: BUILDER_NAV, owner: WORKSPACE_OWNER_NAV };
    case "platform_reviewer":
    case "platform_admin":
      return { builder: BUILDER_NAV, owner: OWNER_NAV };
  }
}

// ─── Surface & Route access helpers ────────────────────────────────────────

export function canAccessSurface(role: CanonicalRole, surface: RouteSurface): boolean {
  if (surface === "builder") return true;
  if (surface === "workspace") {
    return (
      role === "tenant_owner" ||
      role === "platform_reviewer" ||
      role === "platform_admin"
    );
  }
  // `platform` surface (`<P>`) strictly requires explicit platform role
  return role === "platform_reviewer" || role === "platform_admin";
}

export function canAccessRoute(role: CanonicalRole, path: string): boolean {
  const normalized = path.split("?")[0].split("#")[0];
  if (normalized.startsWith("/builder")) return canAccessSurface(role, "builder");
  if (normalized.startsWith("/owner")) {
    const surface: RouteSurface = WORKSPACE_OWNER_PATHS.has(normalized)
      ? "workspace"
      : "platform";
    return canAccessSurface(role, surface);
  }
  return true;
}

// ─── UI display helpers ───────────────────────────────────────────────────

export const CANONICAL_ROLE_LABELS: Record<CanonicalRole, string> = {
  end_user:          "Builder",
  operator:          "Operator",
  tenant_owner:      "Owner",
  platform_reviewer: "Reviewer",
  platform_admin:    "Admin",
};

export const CANONICAL_ROLE_BADGE_STYLES: Record<CanonicalRole, string> = {
  end_user:          "bg-primary/20 text-primary border-primary/30",
  operator:          "bg-accent/20 text-accent-foreground border-accent/30",
  tenant_owner:      "bg-secondary/50 text-secondary-foreground border-secondary",
  platform_reviewer: "bg-muted text-muted-foreground border-border",
  platform_admin:    "bg-destructive/20 text-destructive border-destructive/30",
};
