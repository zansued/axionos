// Shared authentication & authorization helpers for Edge Functions

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";
import { errorResponse, notFoundOrForbiddenResponse } from "./cors.ts";
import { checkRateLimit } from "./rate-limit.ts";
import { extractBearerToken, isValidSecret, isValidUuid } from "./url-safety.ts";

export const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";

export type OrgRole = "owner" | "admin" | "editor" | "reviewer" | "viewer";

export interface AuthContext {
  user: { id: string; email?: string };
  userClient: SupabaseClient;
  serviceClient: SupabaseClient;
  isServiceRole?: boolean;
}

export interface MembershipOptions {
  allowedRoles?: OrgRole[];
  req?: Request;
}

function getSupabaseEnv(): { url: string; serviceRoleKey: string; anonKey: string } {
  return {
    url: Deno.env.get("SUPABASE_URL") || "",
    serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") || "",
  };
}

/**
 * Authenticate request and return clients.
 * Supports either a valid Supabase user JWT or exact service_role key (timing-safe).
 * Returns AuthContext on success, or a Response (error) on failure.
 */
export async function authenticate(req: Request): Promise<AuthContext | Response> {
  const authHeader = req.headers.get("Authorization");
  const token = extractBearerToken(authHeader);
  if (!token) {
    return errorResponse("Unauthorized", 401, req);
  }

  const { url, serviceRoleKey, anonKey } = getSupabaseEnv();
  if (!url || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  const serviceClient = createClient(url, serviceRoleKey);

  // Allow internal service-to-service calls using exact service_role key (timing-safe)
  if (isValidSecret(token, serviceRoleKey)) {
    const systemUser = { id: SYSTEM_USER_ID, email: "system@internal" };
    return { user: systemUser, userClient: serviceClient, serviceClient, isServiceRole: true };
  }

  if (!anonKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data: { user }, error } = await userClient.auth.getUser();
  if (error || !user) {
    return errorResponse("Unauthorized", 401, req);
  }

  return { user, userClient, serviceClient, isServiceRole: false };
}

/**
 * Authenticate + rate limit in one call (service_role bypasses per-user rate limit).
 * Returns AuthContext on success, or a Response (error) on failure.
 */
export async function authenticateWithRateLimit(
  req: Request,
  functionName: string
): Promise<AuthContext | Response> {
  const result = await authenticate(req);
  if (result instanceof Response) return result;

  if (!result.isServiceRole) {
    const { allowed } = await checkRateLimit(result.user.id, functionName);
    if (!allowed) {
      return errorResponse("Limite de requisições excedido. Tente novamente em breve.", 429, req);
    }
  }

  return result;
}

/**
 * Strictly require internal `service_role` Bearer token (timing-safe).
 */
export function requireServiceRole(
  req: Request
): { serviceClient: SupabaseClient } | Response {
  const token = extractBearerToken(req.headers.get("Authorization"));
  const { url, serviceRoleKey } = getSupabaseEnv();
  if (!url || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }
  if (!isValidSecret(token, serviceRoleKey)) {
    return errorResponse("Unauthorized — internal access only", 401, req);
  }
  return { serviceClient: createClient(url, serviceRoleKey) };
}

/**
 * Require either `x-cron-secret` matching non-empty `CRON_SECRET` OR `Bearer <service_role>`.
 * NEVER accepts `SUPABASE_ANON_KEY`.
 */
export function requireCronOrServiceRole(
  req: Request
): { serviceClient: SupabaseClient } | Response {
  const { url, serviceRoleKey } = getSupabaseEnv();
  if (!url || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  const cronHeader = req.headers.get("x-cron-secret");
  const expectedCron = Deno.env.get("CRON_SECRET");
  const bearer = extractBearerToken(req.headers.get("Authorization"));

  const okCron = isValidSecret(cronHeader, expectedCron);
  const okService = isValidSecret(bearer, serviceRoleKey);

  if (!okCron && !okService) {
    return errorResponse("Unauthorized", 401, req);
  }

  return { serviceClient: createClient(url, serviceRoleKey) };
}

/**
 * Require either webhook secret (`AXIONOS_WEBHOOK_SECRET`, or legacy `SYNKRAIOS_WEBHOOK_SECRET`
 * during transition) OR exact `SUPABASE_SERVICE_ROLE_KEY` in `Authorization: Bearer <token>`.
 */
export function requireWebhookOrServiceRole(
  req: Request
): { serviceClient: SupabaseClient; source: "webhook" | "service_role" } | Response {
  const { url, serviceRoleKey } = getSupabaseEnv();
  if (!url || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  const bearer = extractBearerToken(req.headers.get("Authorization"));
  const primaryWebhookSecret = Deno.env.get("AXIONOS_WEBHOOK_SECRET");
  const legacyWebhookSecret = Deno.env.get("SYNKRAIOS_WEBHOOK_SECRET");

  if (
    isValidSecret(bearer, primaryWebhookSecret) ||
    isValidSecret(bearer, legacyWebhookSecret)
  ) {
    return { serviceClient: createClient(url, serviceRoleKey), source: "webhook" };
  }

  if (isValidSecret(bearer, serviceRoleKey)) {
    return { serviceClient: createClient(url, serviceRoleKey), source: "service_role" };
  }

  return errorResponse("Unauthorized — invalid credentials", 401, req);
}

/**
 * Verify that the authenticated user is a member of the given organization.
 * Internal `service_role` calls (`SYSTEM_USER_ID`) are exempt from membership table lookup.
 * Optionally enforces `allowedRoles` for RBAC.
 * Returns a 400/403 Response on failure, or void on success.
 */
export async function requireOrgMembership(
  serviceClient: SupabaseClient,
  userId: string,
  organizationId: string,
  options?: MembershipOptions
): Promise<Response | void> {
  if (!isValidUuid(organizationId)) {
    return errorResponse("Valid organization_id is required", 400, options?.req);
  }

  if (userId === SYSTEM_USER_ID) {
    return;
  }

  const { data } = await serviceClient
    .from("organization_members")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .maybeSingle();

  if (!data) {
    // Sprint 199: Generic error to prevent org existence inference
    return errorResponse("Organization access denied", 403, options?.req);
  }

  if (options?.allowedRoles && !options.allowedRoles.includes(data.role as OrgRole)) {
    return errorResponse("Insufficient role permissions", 403, options?.req);
  }
}

/**
 * Look up an initiative and verify the authenticated user belongs to its organization.
 * Returns `{ initiative, organizationId }` on success or a 400/403/404 Response on failure.
 */
export async function requireInitiativeMembership(
  serviceClient: SupabaseClient,
  userId: string,
  initiativeId: string,
  options?: MembershipOptions
): Promise<{ organizationId: string; initiative: Record<string, unknown> } | Response> {
  if (!isValidUuid(initiativeId)) {
    return errorResponse("Valid initiativeId is required", 400, options?.req);
  }

  const { data: initiative, error } = await serviceClient
    .from("initiatives")
    .select("*")
    .eq("id", initiativeId)
    .maybeSingle();

  if (error || !initiative) {
    return notFoundOrForbiddenResponse("Initiative", options?.req);
  }

  const denied = await requireOrgMembership(
    serviceClient,
    userId,
    initiative.organization_id as string,
    options
  );
  if (denied) {
    // Preserve inference resistance when user is not a member at all (vs role check)
    if (denied.status === 403 && !options?.allowedRoles) {
      return notFoundOrForbiddenResponse("Initiative", options?.req);
    }
    return denied;
  }

  return { organizationId: initiative.organization_id as string, initiative };
}
