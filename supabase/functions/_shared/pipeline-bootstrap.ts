// Shared bootstrap for all pipeline stage functions
// Handles: CORS, auth, rate limiting, initiative fetch, tenant membership, RBAC, usage limits

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";
import { checkRateLimit } from "./rate-limit.ts";
import { handleCors, errorResponse, notFoundOrForbiddenResponse } from "./cors.ts";
import { PipelineContext } from "./pipeline-helpers.ts";
import { enforceUsageLimits } from "./usage-limit-enforcer.ts";
import { SYSTEM_USER_ID, type OrgRole } from "./auth.ts";
import { extractBearerToken, isValidSecret, isValidUuid } from "./url-safety.ts";

export interface PipelineRequest {
  user: { id: string; email?: string };
  initiative: Record<string, any>;
  ctx: PipelineContext;
  serviceClient: SupabaseClient;
  body: Record<string, any>;
  apiKey: string;
  isServiceRole?: boolean;
}

export interface BootstrapOptions {
  /** Restrict invocation to specific org roles (service_role bypasses). */
  allowedRoles?: OrgRole[];
  /** When true, return 500 if none of OPENAI_API_KEY / DEEPSEEK_API_KEY / LOVABLE_API_KEY is configured. */
  requireAIKey?: boolean;
}

/**
 * Bootstrap a pipeline stage function.
 * Returns either a PipelineRequest (success) or a Response (error/CORS).
 */
export async function bootstrapPipeline(
  req: Request,
  functionName = "pipeline",
  options?: BootstrapOptions
): Promise<PipelineRequest | Response> {
  // Handle CORS preflight
  const cors = handleCors(req);
  if (cors) return cors;

  // Auth check
  const token = extractBearerToken(req.headers.get("Authorization"));
  if (!token) {
    return errorResponse("Unauthorized", 401, req);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  let user: { id: string; email?: string };
  let isServiceRole = false;

  // Allow internal service-to-service calls using exact service_role key (timing-safe)
  if (isValidSecret(token, serviceRoleKey)) {
    user = { id: SYSTEM_USER_ID, email: "system@internal" };
    isServiceRole = true;
  } else {
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!anonKey) {
      return errorResponse("Server configuration error", 500, req);
    }
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    const { data: { user: authUser }, error: userError } = await userClient.auth.getUser();
    if (userError || !authUser) {
      return errorResponse("Unauthorized", 401, req);
    }
    user = authUser;
  }

  // Rate limiting (skip for internal service-to-service orchestrator calls)
  if (!isServiceRole) {
    const { allowed } = await checkRateLimit(user.id, functionName);
    if (!allowed) {
      return errorResponse("Rate limit exceeded", 429, req);
    }
  }

  // Parse body safely
  let body: Record<string, any>;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", 400, req);
  }

  const { initiativeId } = body || {};
  if (!isValidUuid(initiativeId)) {
    return errorResponse("Valid initiativeId is required", 400, req);
  }

  // AI API Key — decoupled from LOVABLE_API_KEY; prefer OpenAI / DeepSeek, fallback to Lovable Gateway
  const apiKey =
    Deno.env.get("OPENAI_API_KEY") ||
    Deno.env.get("DEEPSEEK_API_KEY") ||
    Deno.env.get("LOVABLE_API_KEY") ||
    "";
  if (options?.requireAIKey && !apiKey) {
    return errorResponse(
      "No AI provider API key configured (OPENAI_API_KEY, DEEPSEEK_API_KEY, or LOVABLE_API_KEY)",
      500,
      req
    );
  }

  // Fetch initiative
  const { data: initiative, error: initErr } = await serviceClient
    .from("initiatives")
    .select("*")
    .eq("id", initiativeId)
    .maybeSingle();
  if (initErr || !initiative) {
    // Sprint 199: Generic error to prevent cross-tenant existence inference
    return notFoundOrForbiddenResponse("Initiative", req);
  }

  // Sprint 199: Validate user is a member of the initiative's organization
  // Internal service_role calls are exempt so orchestrator auto-continuation & CI webhooks work.
  if (!isServiceRole) {
    const { data: membership } = await serviceClient
      .from("organization_members")
      .select("role")
      .eq("organization_id", initiative.organization_id)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!membership) {
      // Same generic error — do not reveal initiative exists in another org
      return notFoundOrForbiddenResponse("Initiative", req);
    }
    if (options?.allowedRoles && !options.allowedRoles.includes(membership.role as OrgRole)) {
      return errorResponse("Insufficient role permissions", 403, req);
    }
  }

  // Build context
  const ctx: PipelineContext = {
    serviceClient,
    userId: user.id,
    initiativeId,
    organizationId: initiative.organization_id,
  };

  // ── Usage limit enforcement (fail-closed) ──
  try {
    const usageCheck = await enforceUsageLimits(serviceClient, initiative.organization_id, functionName);
    if (!usageCheck.allowed) {
      await serviceClient.from("audit_logs").insert({
        user_id: user.id,
        action: "usage_limit_blocked",
        category: "billing",
        entity_type: "initiatives",
        entity_id: initiativeId,
        message: usageCheck.reason || "Usage limit exceeded",
        severity: "warning",
        organization_id: initiative.organization_id,
        metadata: { error_code: usageCheck.error_code, current: usageCheck.current, limits: usageCheck.limits },
      });
      return errorResponse(
        JSON.stringify({
          error: usageCheck.reason,
          error_code: usageCheck.error_code,
          current: usageCheck.current,
          limits: usageCheck.limits,
        }),
        402,
        req
      );
    }
  } catch (e) {
    console.error("Usage limit check failed (fail-closed):", e);
    return errorResponse("Unable to verify usage limits. Please retry shortly.", 503, req);
  }

  return { user, initiative, ctx, serviceClient, body, apiKey, isServiceRole };
}
