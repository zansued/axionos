import { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { SYSTEM_USER_ID, type OrgRole } from "./auth.ts";
import { isValidUuid } from "./url-safety.ts";

export interface AuditEntry {
  organization_id: string;
  actor_id: string;
  function_name: string;
  action: string;
  outcome?: string;
  context?: Record<string, unknown>;
}

/**
 * Log a security-sensitive action to the audit trail.
 * Fire-and-forget — does not throw on failure.
 */
export async function logSecurityAudit(
  serviceClient: SupabaseClient,
  entry: AuditEntry
): Promise<void> {
  try {
    await serviceClient.from("security_audit_events").insert({
      organization_id: entry.organization_id,
      actor_id: entry.actor_id,
      function_name: entry.function_name,
      action: entry.action,
      outcome: entry.outcome ?? "success",
      context: entry.context ?? {},
    });
  } catch (err) {
    console.error("[SecurityAudit] Failed to log:", err);
  }
}

/**
 * Resolve the user's organization from their membership.
 * If org_id is provided in the payload, validates it against actual membership.
 * Returns { orgId, error }.
 */
export async function resolveAndValidateOrg(
  serviceClient: SupabaseClient,
  userId: string,
  payloadOrgId?: string,
  allowedRoles?: OrgRole[]
): Promise<{ orgId: string | null; error: string | null }> {
  // Internal service_role calls bypass membership lookup but MUST supply a valid org UUID
  if (userId === SYSTEM_USER_ID) {
    if (!payloadOrgId || !isValidUuid(payloadOrgId)) {
      return { orgId: null, error: "Valid organization_id is required" };
    }
    return { orgId: payloadOrgId, error: null };
  }

  if (payloadOrgId && !isValidUuid(payloadOrgId)) {
    return { orgId: null, error: "Organization access denied" };
  }

  const { data: memberships, error } = await serviceClient
    .from("organization_members")
    .select("organization_id, role")
    .eq("user_id", userId);

  if (error || !memberships || memberships.length === 0) {
    // Sprint 199: Generic error — do not reveal whether user has no memberships
    return { orgId: null, error: "Organization access denied" };
  }

  if (payloadOrgId) {
    const match = memberships.find((m: any) => m.organization_id === payloadOrgId);
    if (!match) {
      // Sprint 199: Same generic error — do not reveal whether org exists
      return { orgId: null, error: "Organization access denied" };
    }
    if (allowedRoles && !allowedRoles.includes(match.role as OrgRole)) {
      return { orgId: null, error: "Insufficient role permissions" };
    }
    return { orgId: payloadOrgId, error: null };
  }

  const first = memberships[0];
  if (allowedRoles && !allowedRoles.includes(first.role as OrgRole)) {
    return { orgId: null, error: "Insufficient role permissions" };
  }
  return { orgId: first.organization_id, error: null };
}
