/**
 * frontend-errors — Sprint 2
 * Lightweight ingestion endpoint for client-side error reports.
 * Stores to frontend_error_reports table.
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { authenticate, requireOrgMembership } from "../_shared/auth.ts";
import { checkRateLimit, checkIpRateLimit } from "../_shared/rate-limit.ts";
import { extractBearerToken, isValidUuid } from "../_shared/url-safety.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const VALID_SOURCES = ["runtime", "promise", "render", "lazy", "manual"];
const VALID_SEVERITIES = ["info", "warning", "error", "fatal"];
const MAX_METADATA_BYTES = 8192;

function sanitizeMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  try {
    const serialized = JSON.stringify(raw);
    const byteLength = new TextEncoder().encode(serialized).byteLength;
    if (byteLength > MAX_METADATA_BYTES) {
      return { truncated: true };
    }
    return raw as Record<string, unknown>;
  } catch {
    return { truncated: true };
  }
}

Deno.serve(async (req) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  try {
    // Optional auth: verify Bearer token if present; otherwise apply anonymous IP rate limit
    let resolvedUserId: string | null = null;
    let resolvedOrgId: string | null = null;
    let supabase: SupabaseClient;
    let isAuthenticated = false;

    const bearer = extractBearerToken(req.headers.get("Authorization"));
    if (bearer) {
      const auth = await authenticate(req);
      if (!(auth instanceof Response)) {
        isAuthenticated = true;
        supabase = auth.serviceClient;
        resolvedUserId = auth.user.id;
        if (!auth.isServiceRole) {
          const { allowed } = await checkRateLimit(auth.user.id, "frontend-errors");
          if (!allowed) {
            return errorResponse("Rate limit exceeded", 429, req);
          }
        }
      } else {
        // Invalid/expired token — fall back to unauthenticated telemetry with strict IP rate limit
        const { allowed } = await checkIpRateLimit(req, "frontend-errors", 20);
        if (!allowed) {
          return errorResponse("Rate limit exceeded", 429, req);
        }
        supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      }
    } else {
      const { allowed } = await checkIpRateLimit(req, "frontend-errors", 20);
      if (!allowed) {
        return errorResponse("Rate limit exceeded", 429, req);
      }
      supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    }

    const body = await req.json();

    // Basic validation
    if (!body.message || typeof body.message !== "string") {
      return errorResponse("message is required", 400, req);
    }

    // Only attribute organization_id when authenticated user passes membership verification
    if (isAuthenticated && resolvedUserId && isValidUuid(body.organization_id)) {
      const denied = await requireOrgMembership(supabase, resolvedUserId, body.organization_id, { req });
      if (!denied) {
        resolvedOrgId = body.organization_id;
      }
    }

    const report = {
      message: String(body.message).slice(0, 1000),
      stack: body.stack ? String(body.stack).slice(0, 4000) : null,
      severity: VALID_SEVERITIES.includes(body.severity) ? body.severity : "error",
      source: VALID_SOURCES.includes(body.source) ? body.source : "manual",
      route: body.route ? String(body.route).slice(0, 500) : null,
      user_agent: body.user_agent ? String(body.user_agent).slice(0, 500) : null,
      user_id: resolvedUserId,
      organization_id: resolvedOrgId,
      component: body.component ? String(body.component).slice(0, 200) : null,
      metadata: sanitizeMetadata(body.metadata),
      reported_at: body.timestamp || new Date().toISOString(),
    };

    const { error } = await supabase.from("frontend_error_reports").insert(report);

    if (error) {
      console.error("[frontend-errors] Insert failed:", error.message);
      return errorResponse("Failed to store report", 500, req);
    }

    return jsonResponse({ ok: true }, 200, req);
  } catch (err) {
    console.error("[frontend-errors] Unexpected error:", err);
    return errorResponse("Internal error", 500, req);
  }
});
