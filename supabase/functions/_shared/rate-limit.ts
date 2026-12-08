import { createClient } from "npm:@supabase/supabase-js@2";

const DEFAULT_MAX_REQUESTS_PER_HOUR = 30;

/** Per-function rate limit overrides */
const FUNCTION_LIMITS: Record<string, number> = {
  "analyze-artifact": 120,
  "rework-artifact": 60,
  "canon-learning": 600,
  "canon-learning-read": 2400,
  "canon-learning-write": 240,
  "purple-learning": 600,
  "purple-learning-read": 2400,
  "purple-learning-write": 240,
  "canon-ingestion-agent": 300,
  "canon-promotion-pipeline": 120,
  "canon-review-engine": 120,
  "canon-candidate-review-engine": 120,
  "canon-evolution-engine": 120,
  "canon-evolution-control": 120,
  "deep-repo-absorber-engine": 90,
  "source-discovery-agent": 60,
  "skill-extraction-engine": 600,
  "skill-extraction-engine-read": 2400,
  "skill-extraction-engine-write": 240,
  "nervous-system-engine": 600,
  "nervous-system-engine-read": 2400,
  "nervous-system-engine-write": 240,
};

/**
 * Check and record rate limit for a user+function combo.
 * Returns { allowed: boolean, remaining: number }
 */
export async function checkRateLimit(
  userId: string,
  functionName: string
): Promise<{ allowed: boolean; remaining: number }> {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const maxRequests = FUNCTION_LIMITS[functionName] || DEFAULT_MAX_REQUESTS_PER_HOUR;

  // Count recent requests
  const { count, error } = await supabase
    .from("ai_rate_limits")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("function_name", functionName)
    .gte("requested_at", oneHourAgo);

  if (error) {
    console.error("Rate limit check error (fail-closed):", error);
    return { allowed: false, remaining: 0 };
  }

  const used = count || 0;
  const remaining = Math.max(0, maxRequests - used);

  if (used >= maxRequests) {
    return { allowed: false, remaining: 0 };
  }

  // Record this request
  await supabase.from("ai_rate_limits").insert({
    user_id: userId,
    function_name: functionName,
  });

  return { allowed: true, remaining: remaining - 1 };
}

/**
 * Convert a hashed client IP into a deterministic synthetic UUID-shaped identifier
 * so anonymous endpoints (e.g. pre-login frontend error telemetry) can be rate limited
 * in `ai_rate_limits` without storing raw IP addresses.
 */
export async function checkIpRateLimit(
  req: Request,
  functionName: string,
  maxRequestsPerHour = 20
): Promise<{ allowed: boolean; remaining: number }> {
  const rawIp =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`ip-rl:${functionName}:${rawIp}`)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  // UUID v4-shaped deterministic identifier derived from SHA-256 of IP
  const ipUserId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const { count, error } = await supabase
    .from("ai_rate_limits")
    .select("*", { count: "exact", head: true })
    .eq("user_id", ipUserId)
    .eq("function_name", functionName)
    .gte("requested_at", oneHourAgo);

  if (error) {
    console.error("IP rate limit check error (fail-closed):", error);
    return { allowed: false, remaining: 0 };
  }

  const used = count || 0;
  if (used >= maxRequestsPerHour) {
    return { allowed: false, remaining: 0 };
  }

  await supabase.from("ai_rate_limits").insert({
    user_id: ipUserId,
    function_name: functionName,
  });

  return { allowed: true, remaining: Math.max(0, maxRequestsPerHour - used - 1) };
}
