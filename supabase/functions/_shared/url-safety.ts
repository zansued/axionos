// Pure security helpers (no Deno-specific imports — directly testable via Vitest).
// Provides constant-time secret comparison, SSRF URL guards, and input validators.

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GITHUB_SEGMENT_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;
const SCHEMA_NAME_REGEX = /^app_[0-9a-f]{8}$/;

/**
 * Constant-time string comparison over UTF-8 bytes to mitigate timing attacks.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);

  // Always compare against equal length to avoid early-return length leak
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Validate a provided secret against an expected server-side secret.
 * Rejects null, undefined, or empty strings on either side.
 */
export function isValidSecret(
  provided: string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (!provided || !expected) return false;
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Extract bearer token from an Authorization header without throwing.
 */
export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

/** Validate standard RFC-4122-shaped UUID string. */
export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

/** Validate a GitHub owner or repository name segment (no traversal or query chars). */
export function isValidGitHubSegment(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value === "." || value === ".." || value.includes("..")) return false;
  return GITHUB_SEGMENT_REGEX.test(value);
}

/** Validate a repository-relative file path (no traversal, null bytes, or leading slash). */
export function isValidGitHubPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) return false;
  if (trimmed.includes("\0") || trimmed.includes("\\")) return false;
  const segments = trimmed.split("/");
  return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

/** Validate generated tenant schema identifier (`app_<8 hex chars>`). */
export function isValidSchemaName(value: unknown): value is string {
  return typeof value === "string" && SCHEMA_NAME_REGEX.test(value);
}

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0) return true; // 192.0.0.0/16 reserved
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!clean.includes(":")) return false;
  if (clean === "::" || clean === "::1") return true;
  if (clean.startsWith("fe80:") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) {
    return true; // link-local fe80::/10
  }
  if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // ULA fc00::/7
  if (clean.startsWith("ff")) return true; // multicast
  if (clean.startsWith("::ffff:")) {
    const mapped = clean.slice(7);
    if (isPrivateOrReservedIpv4(mapped)) return true;
    // Also reject hex-encoded IPv4-mapped IPv6 addresses to prevent bypasses
    return /^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped);
  }
  return false;
}

/**
 * Validate an external URL against SSRF vectors.
 * Requires HTTPS, rejects embedded credentials, localhost, internal TLDs, and private/metadata IPs.
 */
export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL format");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "metadata"
  ) {
    throw new Error("Internal or loopback hosts are not allowed");
  }

  // Reject decimal/octal/hex single-token numeric IP literals (e.g., 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    throw new Error("Numeric IP literals are not allowed");
  }

  if (isPrivateOrReservedIpv4(host) || isPrivateOrReservedIpv6(host)) {
    throw new Error("Private or reserved IP addresses are not allowed");
  }

  return parsed;
}

/**
 * Strictly verify that a URL points to the official GitHub REST API (`https://api.github.com/...`).
 * Use before attaching a user/org `github_token`.
 */
export function assertGitHubApiUrl(rawUrl: string): URL {
  const parsed = assertSafeExternalUrl(rawUrl);
  if (parsed.hostname.toLowerCase() !== "api.github.com") {
    throw new Error("URL must target api.github.com");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("Non-standard port is not allowed for api.github.com");
  }
  return parsed;
}

/**
 * Check whether a target Supabase URL matches the platform's own Supabase origin.
 * Prevents leaking the platform's SUPABASE_SERVICE_ROLE_KEY to external/attacker-controlled URLs.
 */
export function isSamePlatformSupabaseUrl(
  targetUrl: string | null | undefined,
  platformUrl: string | null | undefined
): boolean {
  if (!targetUrl || !platformUrl) return false;
  try {
    const t = new URL(targetUrl);
    const p = new URL(platformUrl);
    return t.protocol === "https:" && t.origin.toLowerCase() === p.origin.toLowerCase();
  } catch {
    return false;
  }
}
