import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  handleCors,
  jsonResponse,
  errorResponse,
  notFoundOrForbiddenResponse,
} from "../_shared/cors.ts";
import {
  authenticateWithRateLimit,
  requireCronOrServiceRole,
  requireOrgMembership,
} from "../_shared/auth.ts";
import {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
} from "../_shared/token-crypto.ts";
import {
  assertGitHubApiUrl,
  isValidGitHubSegment,
  isValidUuid,
  timingSafeEqual,
} from "../_shared/url-safety.ts";

const GITHUB_API = "https://api.github.com";
const GITHUB_OAUTH_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_AGENT = "AxionOS";
const GITHUB_TIMEOUT_MS = 10_000;
const STATE_TTL_SECONDS = 10 * 60; // 10 minutes
const ALLOWED_MANAGE_ROLES = ["owner", "admin", "editor"] as const;

const FALLBACK_ALLOWED_ORIGINS = [
  "https://axionos.com",
  "https://synkraios.lovable.app",
  "https://axionos.vercel.app",
  "https://id-preview--ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovable.app",
  "https://ccef78df-1438-43ec-94d2-4ad01c14fb3a.lovableproject.com",
  "https://aios.techstorebrasil.com",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

interface OAuthStatePayload {
  user_id: string;
  organization_id: string;
  workspace_id: string;
  origin: string;
  exp: number;
  nonce: string;
}

interface GitHubTarget {
  login: string;
  type: "user" | "org";
  avatar_url: string;
}

interface GitHubTokenResponse {
  access_token?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  login?: string;
  avatar_url?: string;
}

interface GitHubOrgResponse {
  login?: string;
  avatar_url?: string;
}

interface ExistingGitConnectionRow {
  id: string;
  workspace_id: string;
  repo_name: string;
  default_branch: string;
  status: string;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    if (parsed.protocol !== "https:" && !isLocalHttp) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedOrigins(): string[] {
  const seen = new Set<string>();
  const origins: string[] = [];

  const envOrigins = Deno.env.get("ALLOWED_ORIGINS");
  if (envOrigins) {
    for (const entry of envOrigins.split(",")) {
      const normalized = normalizeOrigin(entry);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        origins.push(normalized);
      }
    }
  }

  for (const fallback of FALLBACK_ALLOWED_ORIGINS) {
    const normalized = normalizeOrigin(fallback);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      origins.push(normalized);
    }
  }

  return origins;
}

function getDefaultOrigin(): string {
  return getAllowedOrigins()[0] ?? "https://axionos.com";
}

function validateAllowedOrigin(candidate: unknown): string | null {
  if (typeof candidate !== "string" || !candidate.trim()) return null;
  const normalized = normalizeOrigin(candidate);
  if (!normalized) return null;
  const allowed = getAllowedOrigins();
  return allowed.includes(normalized) ? normalized : null;
}

function getGitHubOAuthConfig(): { clientId: string; clientSecret: string } {
  return {
    clientId: Deno.env.get("GITHUB_OAUTH_CLIENT_ID")?.trim() || "",
    clientSecret: Deno.env.get("GITHUB_OAUTH_CLIENT_SECRET")?.trim() || "",
  };
}

function getStateSecret(): string | null {
  const secret =
    Deno.env.get("AXIONOS_WEBHOOK_SECRET")?.trim() ||
    Deno.env.get("GITHUB_OAUTH_CLIENT_SECRET")?.trim() ||
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() ||
    "";
  return secret.length > 0 ? secret : null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padLen = (4 - (input.length % 4)) % 4;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signHmacSha256(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToBase64Url(new Uint8Array(sigBuffer));
}

async function createOAuthState(payload: OAuthStatePayload, secret: string): Promise<string> {
  const encodedPayload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await signHmacSha256(secret, encodedPayload);
  return `${encodedPayload}.${signature}`;
}

async function verifyOAuthState(
  token: string,
  secret: string
): Promise<{ ok: true; payload: OAuthStatePayload } | { ok: false; reason: string }> {
  if (!token || token.length > 2048) {
    return { ok: false, reason: "invalid_state" };
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "invalid_state" };
  }

  const [encodedPayload, providedSignature] = parts;
  const expectedSignature = await signHmacSha256(secret, encodedPayload);
  if (!timingSafeEqual(providedSignature, expectedSignature)) {
    return { ok: false, reason: "invalid_state" };
  }

  const payloadBytes = base64UrlToBytes(encodedPayload);
  if (!payloadBytes) {
    return { ok: false, reason: "invalid_state" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return { ok: false, reason: "invalid_state" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "invalid_state" };
  }

  const rec = parsed as Record<string, unknown>;
  const { user_id, organization_id, workspace_id, origin, exp, nonce } = rec;

  if (!isValidUuid(user_id) || !isValidUuid(organization_id) || !isValidUuid(workspace_id)) {
    return { ok: false, reason: "invalid_state" };
  }

  const validatedOrigin = validateAllowedOrigin(origin);
  if (!validatedOrigin) {
    return { ok: false, reason: "invalid_origin" };
  }

  if (typeof nonce !== "string" || nonce.length < 16 || nonce.length > 128) {
    return { ok: false, reason: "invalid_state" };
  }

  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return { ok: false, reason: "invalid_state" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec > exp) {
    return { ok: false, reason: "state_expired" };
  }
  if (exp > nowSec + STATE_TTL_SECONDS + 60) {
    return { ok: false, reason: "invalid_state" };
  }

  return {
    ok: true,
    payload: {
      user_id,
      organization_id,
      workspace_id,
      origin: validatedOrigin,
      exp,
      nonce,
    },
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = GITHUB_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function redirectToConnections(origin: string, params: Record<string, string>): Response {
  const safeOrigin = validateAllowedOrigin(origin) ?? getDefaultOrigin();
  const target = new URL("/builder/connections", safeOrigin);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function sanitizeReason(reason: string): string {
  return reason.replace(/[\r\n]+/g, " ").trim().slice(0, 200) || "oauth_error";
}

async function handleOAuthCallback(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const oauthError = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");
  const code = url.searchParams.get("code")?.trim() || "";
  const state = url.searchParams.get("state")?.trim() || "";

  const stateSecret = getStateSecret();
  const defaultOrigin = getDefaultOrigin();

  // Handle user cancellation or provider error returned by GitHub
  if (oauthError) {
    let redirectOrigin = defaultOrigin;
    if (state && stateSecret) {
      const verified = await verifyOAuthState(state, stateSecret);
      if (verified.ok) {
        redirectOrigin = verified.payload.origin;
      }
    }
    const reason = sanitizeReason(errorDescription || oauthError);
    return redirectToConnections(redirectOrigin, { github: "error", reason });
  }

  if (!code || !state) {
    return redirectToConnections(defaultOrigin, {
      github: "error",
      reason: "missing_oauth_params",
    });
  }

  if (!stateSecret) {
    return redirectToConnections(defaultOrigin, {
      github: "error",
      reason: "server_config_error",
    });
  }

  const verified = await verifyOAuthState(state, stateSecret);
  if (!verified.ok) {
    return redirectToConnections(defaultOrigin, {
      github: "error",
      reason: verified.reason,
    });
  }

  const { user_id, organization_id, workspace_id, origin } = verified.payload;

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim().replace(/\/+$/, "") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() || "";
  const { clientId, clientSecret } = getGitHubOAuthConfig();

  if (!supabaseUrl || !serviceRoleKey) {
    return redirectToConnections(origin, {
      github: "error",
      reason: "server_config_error",
    });
  }

  if (!clientId || !clientSecret) {
    return redirectToConnections(origin, {
      github: "error",
      reason: "oauth_not_configured",
    });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  // Re-verify organization membership and RBAC before exchanging code
  const { data: membership, error: memberErr } = await serviceClient
    .from("organization_members")
    .select("role")
    .eq("organization_id", organization_id)
    .eq("user_id", user_id)
    .maybeSingle();

  const role = membership && typeof membership.role === "string" ? membership.role : "";
  if (memberErr || !ALLOWED_MANAGE_ROLES.includes(role as (typeof ALLOWED_MANAGE_ROLES)[number])) {
    return redirectToConnections(origin, {
      github: "error",
      reason: "insufficient_permissions",
    });
  }

  // Verify workspace belongs to organization
  const { data: workspace, error: wsErr } = await serviceClient
    .from("workspaces")
    .select("id")
    .eq("id", workspace_id)
    .eq("organization_id", organization_id)
    .maybeSingle();

  if (wsErr || !workspace) {
    return redirectToConnections(origin, {
      github: "error",
      reason: "invalid_workspace",
    });
  }

  // Exchange authorization code for GitHub OAuth access token
  const redirectUri = `${supabaseUrl}/functions/v1/github-oauth-connect`;
  let accessToken = "";
  try {
    const tokenResp = await fetchWithTimeout(
      GITHUB_OAUTH_TOKEN_URL,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": GITHUB_USER_AGENT,
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      },
      GITHUB_TIMEOUT_MS
    );

    if (!tokenResp.ok) {
      return redirectToConnections(origin, {
        github: "error",
        reason: "token_exchange_failed",
      });
    }

    const tokenJson = (await tokenResp.json()) as GitHubTokenResponse;
    if (!tokenJson.access_token || typeof tokenJson.access_token !== "string") {
      const reason = sanitizeReason(
        tokenJson.error_description || tokenJson.error || "token_exchange_failed"
      );
      return redirectToConnections(origin, { github: "error", reason });
    }
    accessToken = tokenJson.access_token.trim();
  } catch (err) {
    console.error("GitHub OAuth token exchange error:", err);
    return redirectToConnections(origin, {
      github: "error",
      reason: "token_exchange_timeout",
    });
  }

  // Fetch authenticated GitHub user login
  let login = "";
  try {
    const userUrl = assertGitHubApiUrl(`${GITHUB_API}/user`).toString();
    const userResp = await fetchWithTimeout(
      userUrl,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": GITHUB_USER_AGENT,
        },
      },
      GITHUB_TIMEOUT_MS
    );

    if (!userResp.ok) {
      return redirectToConnections(origin, {
        github: "error",
        reason: "github_user_fetch_failed",
      });
    }

    const ghUser = (await userResp.json()) as GitHubUserResponse;
    login = typeof ghUser.login === "string" ? ghUser.login.trim() : "";
    if (!isValidGitHubSegment(login)) {
      return redirectToConnections(origin, {
        github: "error",
        reason: "github_user_fetch_failed",
      });
    }
  } catch (err) {
    console.error("GitHub user fetch error:", err);
    return redirectToConnections(origin, {
      github: "error",
      reason: "github_user_fetch_failed",
    });
  }

  // Update existing active row for (organization_id, repo_owner) if present,
  // or reactivate matching OAuth placeholder row, otherwise insert a new active row.
  const { data: existingRows, error: existingErr } = await serviceClient
    .from("git_connections")
    .select("id, workspace_id, repo_name, default_branch, status")
    .eq("organization_id", organization_id)
    .eq("repo_owner", login)
    .order("updated_at", { ascending: false });

  if (existingErr) {
    console.error("Failed to query existing git_connections:", existingErr);
    return redirectToConnections(origin, {
      github: "error",
      reason: "db_error",
    });
  }

  const rows = (existingRows ?? []) as ExistingGitConnectionRow[];
  const existingActive =
    rows.find((r) => r.status === "active" && r.repo_name === "") ??
    rows.find((r) => r.status === "active");
  const existingInactiveSlot = !existingActive
    ? rows.find((r) => r.workspace_id === workspace_id && r.repo_name === "")
    : undefined;
  const rowToUpdate = existingActive ?? existingInactiveSlot;

  let storedToken: string;
  try {
    storedToken = await encryptSecret(accessToken);
  } catch (encErr) {
    console.error("Failed to encrypt GitHub OAuth token:", encErr);
    return redirectToConnections(origin, {
      github: "error",
      reason: "server_config_error",
    });
  }

  let savedConnectionId: string | null = null;
  let persistenceMode: "updated" | "created" = "created";

  if (rowToUpdate) {
    persistenceMode = "updated";
    const { data: updated, error: updateErr } = await serviceClient
      .from("git_connections")
      .update({
        connected_by: user_id,
        provider: "github",
        default_branch: rowToUpdate.default_branch || "main",
        github_token: storedToken,
        status: "active",
      })
      .eq("id", rowToUpdate.id)
      .eq("organization_id", organization_id)
      .select("id")
      .single();

    if (updateErr || !updated) {
      console.error("Failed to update git_connection:", updateErr);
      return redirectToConnections(origin, {
        github: "error",
        reason: "db_error",
      });
    }
    savedConnectionId = String(updated.id);
  } else {
    const { data: inserted, error: insertErr } = await serviceClient
      .from("git_connections")
      .insert({
        organization_id,
        workspace_id,
        connected_by: user_id,
        provider: "github",
        repo_owner: login,
        repo_name: "",
        default_branch: "main",
        github_token: storedToken,
        status: "active",
      })
      .select("id")
      .single();

    if (insertErr || !inserted) {
      console.error("Failed to insert git_connection:", insertErr);
      return redirectToConnections(origin, {
        github: "error",
        reason: "db_error",
      });
    }
    savedConnectionId = String(inserted.id);
  }

  // Record audit log entry (best-effort — never block redirect on audit logging failure)
  try {
    await serviceClient.from("audit_logs").insert({
      user_id,
      organization_id,
      action: "github_oauth_connected",
      category: "integrations",
      severity: "info",
      entity_type: "git_connections",
      entity_id: savedConnectionId,
      message: `Conta GitHub @${login} conectada via OAuth 1-clique`,
      metadata: {
        provider: "github",
        repo_owner: login,
        workspace_id,
        mode: persistenceMode,
        encrypted: isEncryptedSecret(storedToken),
      },
    });
  } catch (auditErr) {
    console.error("Failed to write github_oauth_connected audit log:", auditErr);
  }

  return redirectToConnections(origin, {
    github: "connected",
    account: login,
  });
}

function isValidBranchName(branch: string): boolean {
  return branch.length > 0 && branch.length <= 255 && !/[\s\r\n\0]/.test(branch);
}

async function handleEncryptExisting(
  serviceClient: SupabaseClient,
  req: Request
): Promise<Response> {
  const encryptionKey = Deno.env.get("TOKEN_ENCRYPTION_KEY")?.trim() || "";
  if (!encryptionKey) {
    return errorResponse(
      "TOKEN_ENCRYPTION_KEY is not configured. Configure TOKEN_ENCRYPTION_KEY in Secrets before encrypting existing tokens.",
      422,
      req
    );
  }

  const pageSize = 500;
  let offset = 0;
  let scanned = 0;
  let encryptedCount = 0;
  let alreadyEncrypted = 0;

  while (true) {
    const { data: rows, error: scanErr } = await serviceClient
      .from("git_connections")
      .select("id, github_token")
      .not("github_token", "is", null)
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (scanErr) {
      console.error("Failed to scan git_connections for encryption:", scanErr);
      return errorResponse("Failed to scan git_connections", 500, req);
    }

    const batch = (rows ?? []) as Array<{ id: string; github_token: string | null }>;
    if (batch.length === 0) break;

    for (const row of batch) {
      if (typeof row.github_token !== "string") continue;
      scanned++;
      if (isEncryptedSecret(row.github_token)) {
        alreadyEncrypted++;
        continue;
      }

      const trimmed = row.github_token.trim();
      if (!trimmed) continue;

      const ciphertext = await encryptSecret(trimmed);
      if (!isEncryptedSecret(ciphertext)) {
        return errorResponse("Failed to encrypt git_connection token", 500, req);
      }

      const { error: updErr } = await serviceClient
        .from("git_connections")
        .update({ github_token: ciphertext })
        .eq("id", row.id);

      if (updErr) {
        console.error("Failed to persist encrypted git_connection:", row.id, updErr);
        return errorResponse("Failed to persist encrypted token", 500, req);
      }

      encryptedCount++;
    }

    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return jsonResponse(
    {
      scanned,
      encrypted_count: encryptedCount,
      already_encrypted: alreadyEncrypted,
    },
    200,
    req
  );
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method === "GET") {
    return await handleOAuthCallback(req);
  }

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  try {
    const auth = await authenticateWithRateLimit(req, "github-oauth-connect");
    if (auth instanceof Response) {
      const cronAuth = requireCronOrServiceRole(req);
      if (cronAuth instanceof Response) {
        return auth;
      }

      let rawCronBody: unknown;
      try {
        rawCronBody = await req.json();
      } catch {
        return errorResponse("Invalid JSON body", 400, req);
      }

      if (!rawCronBody || typeof rawCronBody !== "object") {
        return errorResponse("Invalid request payload", 400, req);
      }

      const cronBody = rawCronBody as Record<string, unknown>;
      const cronAction = typeof cronBody.action === "string" ? cronBody.action.trim() : "";
      if (cronAction === "encrypt_existing") {
        return await handleEncryptExisting(cronAuth.serviceClient, req);
      }

      return errorResponse("Unauthorized", 401, req);
    }
    const { user, serviceClient } = auth;

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return errorResponse("Invalid JSON body", 400, req);
    }

    if (!rawBody || typeof rawBody !== "object") {
      return errorResponse("Invalid request payload", 400, req);
    }

    const body = rawBody as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "status") {
      const { clientId, clientSecret } = getGitHubOAuthConfig();
      return jsonResponse(
        { oauth_configured: Boolean(clientId && clientSecret) },
        200,
        req
      );
    }

    if (action === "start") {
      const organizationId = typeof body.organization_id === "string" ? body.organization_id.trim() : "";
      const workspaceId = typeof body.workspace_id === "string" ? body.workspace_id.trim() : "";

      const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
        allowedRoles: ["owner", "admin", "editor"],
        req,
      });
      if (denied) return denied;

      const { clientId, clientSecret } = getGitHubOAuthConfig();
      if (!clientId || !clientSecret) {
        return jsonResponse(
          {
            configured: false,
            error:
              "GitHub OAuth App não configurado no servidor (defina GITHUB_OAUTH_CLIENT_ID e GITHUB_OAUTH_CLIENT_SECRET nos Secrets do Lovable Cloud).",
          },
          422,
          req
        );
      }

      if (!isValidUuid(workspaceId)) {
        return errorResponse("Valid workspace_id is required", 400, req);
      }

      const { data: workspace, error: wsErr } = await serviceClient
        .from("workspaces")
        .select("id")
        .eq("id", workspaceId)
        .eq("organization_id", organizationId)
        .maybeSingle();

      if (wsErr || !workspace) {
        return notFoundOrForbiddenResponse("Workspace", req);
      }

      const originCandidate =
        typeof body.origin === "string" && body.origin.trim()
          ? body.origin.trim()
          : req.headers.get("Origin");
      const validatedOrigin = validateAllowedOrigin(originCandidate);
      if (!validatedOrigin) {
        return errorResponse("Origin not allowed for OAuth redirect", 400, req);
      }

      const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim().replace(/\/+$/, "") || "";
      const stateSecret = getStateSecret();
      if (!supabaseUrl || !stateSecret) {
        return errorResponse("Server configuration error", 500, req);
      }

      const state = await createOAuthState(
        {
          user_id: user.id,
          organization_id: organizationId,
          workspace_id: workspaceId,
          origin: validatedOrigin,
          exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS,
          nonce: generateNonce(),
        },
        stateSecret
      );

      const redirectUri = `${supabaseUrl}/functions/v1/github-oauth-connect`;
      const authorizeUrl = new URL(GITHUB_OAUTH_AUTHORIZE_URL);
      authorizeUrl.searchParams.set("client_id", clientId);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri);
      authorizeUrl.searchParams.set("scope", "repo");
      authorizeUrl.searchParams.set("state", state);

      return jsonResponse(
        {
          configured: true,
          authorize_url: authorizeUrl.toString(),
        },
        200,
        req
      );
    }

    if (action === "list_targets") {
      const organizationId = typeof body.organization_id === "string" ? body.organization_id.trim() : "";
      const connectionId = typeof body.connection_id === "string" ? body.connection_id.trim() : "";

      const denied = await requireOrgMembership(serviceClient, user.id, organizationId, { req });
      if (denied) return denied;

      if (!isValidUuid(connectionId)) {
        return errorResponse("Valid connection_id is required", 400, req);
      }

      const { data: conn, error: connErr } = await serviceClient
        .from("git_connections")
        .select("id, github_token, repo_owner, status")
        .eq("id", connectionId)
        .eq("organization_id", organizationId)
        .maybeSingle();

      if (connErr || !conn) {
        return notFoundOrForbiddenResponse("Git connection", req);
      }

      const rawToken =
        typeof conn.github_token === "string" ? conn.github_token.trim() : "";
      let decryptedToken: string | null = null;
      try {
        decryptedToken = await decryptSecret(rawToken);
      } catch (decErr) {
        console.error("Failed to decrypt GitHub token for list_targets:", decErr);
        return errorResponse(
          "Não foi possível descriptografar o token GitHub no servidor",
          500,
          req
        );
      }
      const githubToken = decryptedToken?.trim() || "";
      if (!githubToken) {
        return errorResponse("Git connection does not have a configured token", 400, req);
      }

      const ghHeaders = {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": GITHUB_USER_AGENT,
      };

      const userUrl = assertGitHubApiUrl(`${GITHUB_API}/user`).toString();
      const orgsUrl = assertGitHubApiUrl(`${GITHUB_API}/user/orgs?per_page=100`).toString();

      let userResp: Response;
      let orgsResp: Response;
      try {
        [userResp, orgsResp] = await Promise.all([
          fetchWithTimeout(userUrl, { method: "GET", headers: ghHeaders }, GITHUB_TIMEOUT_MS),
          fetchWithTimeout(orgsUrl, { method: "GET", headers: ghHeaders }, GITHUB_TIMEOUT_MS),
        ]);
      } catch (err) {
        console.error("GitHub list_targets timeout/network error:", err);
        return errorResponse("Tempo limite excedido ao consultar o GitHub", 504, req);
      }

      if (!userResp.ok) {
        const status = userResp.status === 401 || userResp.status === 403 ? 401 : 502;
        return errorResponse(
          status === 401
            ? "Token GitHub expirado ou revogado. Reconecte sua conta GitHub."
            : `GitHub retornou status ${userResp.status}`,
          status,
          req
        );
      }

      const ghUser = (await userResp.json()) as GitHubUserResponse;
      const userLogin = typeof ghUser.login === "string" ? ghUser.login.trim() : "";
      const userAvatar = typeof ghUser.avatar_url === "string" ? ghUser.avatar_url : "";
      if (!userLogin) {
        return errorResponse("Não foi possível identificar o usuário GitHub", 502, req);
      }

      const targets: GitHubTarget[] = [
        { login: userLogin, type: "user", avatar_url: userAvatar },
      ];
      const seen = new Set<string>([userLogin.toLowerCase()]);

      if (orgsResp.ok) {
        try {
          const rawOrgs = (await orgsResp.json()) as unknown;
          if (Array.isArray(rawOrgs)) {
            for (const item of rawOrgs) {
              if (!item || typeof item !== "object") continue;
              const org = item as GitHubOrgResponse;
              const orgLogin = typeof org.login === "string" ? org.login.trim() : "";
              if (!orgLogin || seen.has(orgLogin.toLowerCase())) continue;
              seen.add(orgLogin.toLowerCase());
              targets.push({
                login: orgLogin,
                type: "org",
                avatar_url: typeof org.avatar_url === "string" ? org.avatar_url : "",
              });
            }
          }
        } catch {
          // Ignore org parse errors and return user target
        }
      }

      return jsonResponse({ user_login: userLogin, targets }, 200, req);
    }

    if (action === "save_pat") {
      const organizationId =
        typeof body.organization_id === "string" ? body.organization_id.trim() : "";

      const denied = await requireOrgMembership(serviceClient, user.id, organizationId, {
        allowedRoles: ["owner", "admin", "editor"],
        req,
      });
      if (denied) return denied;

      const hasConnectionId =
        body.connection_id !== undefined &&
        body.connection_id !== null &&
        String(body.connection_id).trim() !== "";
      const connectionId =
        typeof body.connection_id === "string" ? body.connection_id.trim() : "";
      if (hasConnectionId && !isValidUuid(connectionId)) {
        return errorResponse("Valid connection_id is required", 400, req);
      }

      const hasWorkspaceId =
        body.workspace_id !== undefined &&
        body.workspace_id !== null &&
        String(body.workspace_id).trim() !== "";
      const workspaceId =
        typeof body.workspace_id === "string" ? body.workspace_id.trim() : "";

      if (!hasConnectionId || hasWorkspaceId) {
        if (!isValidUuid(workspaceId)) {
          return errorResponse("Valid workspace_id is required", 400, req);
        }
        const { data: workspace, error: wsErr } = await serviceClient
          .from("workspaces")
          .select("id")
          .eq("id", workspaceId)
          .eq("organization_id", organizationId)
          .maybeSingle();

        if (wsErr || !workspace) {
          return notFoundOrForbiddenResponse("Workspace", req);
        }
      }

      const hasRepoOwner =
        body.repo_owner !== undefined &&
        body.repo_owner !== null &&
        String(body.repo_owner).trim() !== "";
      const repoOwner =
        typeof body.repo_owner === "string" ? body.repo_owner.trim() : "";
      if (!hasConnectionId || hasRepoOwner) {
        if (!isValidGitHubSegment(repoOwner)) {
          return errorResponse("Valid repo_owner is required", 400, req);
        }
      }

      const hasRepoName = body.repo_name !== undefined && body.repo_name !== null;
      if (hasRepoName && typeof body.repo_name !== "string") {
        return errorResponse("Invalid repo_name", 400, req);
      }
      const repoName = typeof body.repo_name === "string" ? body.repo_name.trim() : "";
      if (repoName !== "" && !isValidGitHubSegment(repoName)) {
        return errorResponse("Invalid repo_name", 400, req);
      }

      const hasDefaultBranch =
        body.default_branch !== undefined &&
        body.default_branch !== null &&
        String(body.default_branch).trim() !== "";
      if (hasDefaultBranch && typeof body.default_branch !== "string") {
        return errorResponse("Invalid default_branch", 400, req);
      }
      const defaultBranch = hasDefaultBranch
        ? (body.default_branch as string).trim()
        : "main";
      if (!isValidBranchName(defaultBranch)) {
        return errorResponse("Invalid default_branch", 400, req);
      }

      if (
        body.github_token !== undefined &&
        body.github_token !== null &&
        typeof body.github_token !== "string"
      ) {
        return errorResponse("Invalid github_token", 400, req);
      }
      const trimmedToken =
        typeof body.github_token === "string" ? body.github_token.trim() : "";
      if (trimmedToken.length > 4096) {
        return errorResponse("Invalid github_token length", 400, req);
      }

      let encryptedToken: string | null = null;
      if (trimmedToken.length > 0) {
        encryptedToken = await encryptSecret(trimmedToken);
      }

      let savedId: string;
      let savedWorkspaceId = workspaceId;
      let savedRepoOwner = repoOwner;
      let savedRepoName = repoName;
      let finalHasToken = Boolean(encryptedToken);
      let finalEncrypted = isEncryptedSecret(encryptedToken);

      if (hasConnectionId) {
        const updatePayload: Record<string, unknown> = {
          connected_by: user.id,
          provider: "github",
          status: "active",
        };
        if (encryptedToken !== null) {
          updatePayload.github_token = encryptedToken;
        }
        if (hasRepoOwner) {
          updatePayload.repo_owner = repoOwner;
        }
        if (hasRepoName) {
          updatePayload.repo_name = repoName;
        }
        if (hasDefaultBranch) {
          updatePayload.default_branch = defaultBranch;
        }
        if (hasWorkspaceId) {
          updatePayload.workspace_id = workspaceId;
        }

        const { data: updated, error: updateErr } = await serviceClient
          .from("git_connections")
          .update(updatePayload)
          .eq("id", connectionId)
          .eq("organization_id", organizationId)
          .select("id, workspace_id, repo_owner, repo_name, github_token")
          .maybeSingle();

        if (updateErr) {
          if (updateErr.code === "23505") {
            return errorResponse(
              "Já existe uma conexão GitHub para este repositório neste workspace.",
              409,
              req
            );
          }
          console.error("Failed to update git_connection via save_pat:", updateErr);
          return errorResponse("Erro ao atualizar conexão GitHub", 500, req);
        }

        if (!updated) {
          return notFoundOrForbiddenResponse("Git connection", req);
        }

        savedId = String(updated.id);
        savedWorkspaceId = String(updated.workspace_id ?? savedWorkspaceId);
        savedRepoOwner = String(updated.repo_owner ?? savedRepoOwner);
        savedRepoName = String(updated.repo_name ?? savedRepoName);
        const persistedToken =
          typeof updated.github_token === "string" ? updated.github_token.trim() : "";
        finalHasToken =
          encryptedToken !== null ? true : persistedToken.length > 0;
        finalEncrypted =
          encryptedToken !== null
            ? isEncryptedSecret(encryptedToken)
            : isEncryptedSecret(persistedToken);
      } else {
        const { data: inserted, error: insertErr } = await serviceClient
          .from("git_connections")
          .insert({
            organization_id: organizationId,
            workspace_id: workspaceId,
            connected_by: user.id,
            provider: "github",
            repo_owner: repoOwner,
            repo_name: repoName,
            default_branch: defaultBranch,
            github_token: encryptedToken,
            status: "active",
          })
          .select("id")
          .single();

        if (insertErr || !inserted) {
          if (insertErr?.code === "23505") {
            return errorResponse(
              "Já existe uma conexão GitHub para este repositório neste workspace.",
              409,
              req
            );
          }
          console.error("Failed to insert git_connection via save_pat:", insertErr);
          return errorResponse("Erro ao salvar conexão GitHub", 500, req);
        }

        savedId = String(inserted.id);
      }

      try {
        await serviceClient.from("audit_logs").insert({
          user_id: user.id,
          organization_id: organizationId,
          action: "git_connection_pat_saved",
          category: "integrations",
          severity: "info",
          entity_type: "git_connections",
          entity_id: savedId,
          message: savedRepoName
            ? `Conexão GitHub ${savedRepoOwner}/${savedRepoName} salva via PAT`
            : `Conexão GitHub @${savedRepoOwner} salva via PAT`,
          metadata: {
            provider: "github",
            repo_owner: savedRepoOwner,
            repo_name: savedRepoName,
            workspace_id: savedWorkspaceId,
            mode: hasConnectionId ? "updated" : "created",
            has_token: finalHasToken,
            encrypted: finalEncrypted,
          },
        });
      } catch (auditErr) {
        console.error("Failed to write git_connection_pat_saved audit log:", auditErr);
      }

      return jsonResponse(
        {
          id: savedId,
          has_token: finalHasToken,
          encrypted: finalEncrypted,
        },
        200,
        req
      );
    }

    if (action === "encrypt_existing") {
      const cronOrService = requireCronOrServiceRole(req);
      let isAuthorized = !(cronOrService instanceof Response);

      if (!isAuthorized) {
        const { data: platformAdmin, error: paErr } = await serviceClient
          .from("platform_admins")
          .select("role")
          .eq("user_id", user.id)
          .maybeSingle();

        if (!paErr && platformAdmin?.role === "platform_admin") {
          isAuthorized = true;
        }
      }

      if (!isAuthorized) {
        return errorResponse(
          "Forbidden — platform_admin or service role required",
          403,
          req
        );
      }

      return await handleEncryptExisting(serviceClient, req);
    }

    return errorResponse("Unsupported action", 400, req);
  } catch (err) {
    console.error("github-oauth-connect error:", err);
    return errorResponse("Erro interno ao processar conexão GitHub", 500, req);
  }
});
