/**
 * Provider-Agnostic Deployment Contract Layer
 *
 * Abstracts deployment into a contract with pluggable provider adapters.
 * Supports both:
 *  - Zero-friction Managed Direct Deploy on Vercel (files uploaded directly via REST API, no GitHub required)
 *  - Legacy / optional GitHub-linked Vercel Deploy
 * Also exposes build status polling, build log retrieval + secret redaction, and safe health checks.
 */

import type { HealthStatus } from "./deploy-contract.schema.ts";
import { assertSafeExternalUrl } from "../url-safety.ts";

// ══════════════════════════════════════════════════
//  PROVIDER ADAPTER INTERFACE
// ══════════════════════════════════════════════════

export type DeployProviderName = "vercel" | "netlify" | "aws" | "docker" | "custom";

export interface DeployProviderConfig {
  framework: string;
  install_command: string;
  build_command: string;
  output_directory: string;
  environment_variables?: Record<string, string>;
  rewrites?: Array<{ source: string; destination: string }>;
  extra?: Record<string, unknown>;
}

export interface DeployProviderResult {
  deploy_url: string | null;
  health_status: HealthStatus;
  error_code: string | null;
  error_message: string | null;
  deployment_id?: string | null;
  ready_state?: string | null;
  inspector_url?: string | null;
  custom_domain?: string | null;
  provider_metadata?: Record<string, unknown>;
}

export interface DeployErrorSuggestion {
  error_pattern: string;
  title: string;
  suggestion: string;
  doc_url: string | null;
  severity: "error" | "warning" | "info";
}

export interface SanitizedBuildLogEntry {
  timestamp: number;
  level: "info" | "warn" | "error";
  text: string;
}

export interface VercelDeploymentStatusResult {
  id: string;
  readyState: string;
  url: string | null;
  alias: string[];
  inspectorUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number | null;
  ready: number | null;
}

export interface IDeployProviderAdapter {
  readonly name: DeployProviderName;

  /** Generate provider-specific config from initiative metadata */
  generateConfig(initiative: DeployInitiativeContext): DeployProviderConfig;

  /** Validate config before deployment */
  validateConfig(config: DeployProviderConfig): { valid: boolean; errors: string[] };

  /** Execute the deployment */
  deploy(initiative: DeployInitiativeContext, config: DeployProviderConfig): Promise<DeployProviderResult>;

  /** Parse provider-specific errors into suggestions */
  parseError(errorCode: string, errorMessage: string): DeployErrorSuggestion[];

  /** Perform health check on deployed URL */
  healthCheck(url: string): Promise<HealthStatus>;
}

// ══════════════════════════════════════════════════
//  INITIATIVE CONTEXT FOR DEPLOY
// ══════════════════════════════════════════════════

export interface DeployInitiativeContext {
  initiative_id: string;
  repo_url?: string | null;
  commit_hash?: string | null;
  framework: string;
  branch?: string;
  deploy_mode?: "direct" | "github";
  project_slug?: string;
  organization_id?: string;
  files?: Array<{ path: string; content: string }>;
}

// ══════════════════════════════════════════════════
//  HELPERS — NAMING, LOG SANITIZATION, TIMEOUTS, SHA-1
// ══════════════════════════════════════════════════

const INLINE_UPLOAD_LIMIT_BYTES = 2_500_000;
const VERCEL_DEPLOY_TIMEOUT_MS = 30_000;
const VERCEL_STATUS_TIMEOUT_MS = 15_000;
const VERCEL_FILE_UPLOAD_CONCURRENCY = 8;
const HEALTH_CHECK_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, "TimeoutError"));
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sha1Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", data as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeDeployFilePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .trim();
}

function maskSecretsInLine(line: string): string {
  return line
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?/g, "[REDACTED_JWT]")
    .replace(/\beyJ[A-Za-z0-9_-]{20,}/g, "[REDACTED_JWT]")
    .replace(/\b(?:sk|rk)_[A-Za-z0-9_-]{8,}/g, "[REDACTED_KEY]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "[REDACTED_KEY]")
    .replace(/\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{10,}/g, "[REDACTED_GH_TOKEN]")
    .replace(/\b(?:sbp|vcp|vercel)_[A-Za-z0-9_-]{10,}/gi, "[REDACTED_TOKEN]")
    .replace(/((?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)\s*[=:]\s*)[^\s'"]{8,}/gi, "$1[REDACTED]");
}

function detectLogLevel(rawType: string, rawLevel: string, text: string): "info" | "warn" | "error" {
  const t = rawType.toLowerCase();
  const lvl = rawLevel.toLowerCase();
  if (
    lvl === "error" ||
    t === "stderr" ||
    t === "error" ||
    t === "fatal" ||
    /\b(error|ERR!|ELIFECYCLE|SyntaxError|TypeError|ReferenceError|Cannot find module|Could not resolve|Build failed|Command .* exited with [1-9]|TS\d{4})\b/i.test(text)
  ) {
    return "error";
  }
  if (lvl === "warn" || lvl === "warning" || t === "warning" || /\b(warn|warning|deprecated)\b/i.test(text)) {
    return "warn";
  }
  return "info";
}

/**
 * Extracts readable build log lines from Vercel `/v3/deployments/{id}/events`
 * and masks any secret-like tokens (`sk_`, `rk_`, `ghp_`, `Bearer ...`, `eyJ...`).
 */
export function sanitizeBuildLogs(
  rawEvents: unknown[],
  maxLines = 80,
): SanitizedBuildLogEntry[] {
  if (!Array.isArray(rawEvents) || maxLines <= 0) return [];

  const entries: SanitizedBuildLogEntry[] = [];

  for (const item of rawEvents) {
    if (item == null) continue;

    let rawText = "";
    let rawType = "";
    let rawLevel = "";
    let timestamp = Date.now();

    if (typeof item === "string") {
      rawText = item;
    } else if (typeof item === "object") {
      const ev = item as Record<string, unknown>;
      const payload = (ev.payload && typeof ev.payload === "object"
        ? (ev.payload as Record<string, unknown>)
        : null);

      rawType = typeof ev.type === "string" ? ev.type : "";
      rawLevel = typeof ev.level === "string" ? ev.level : "";

      const candidateTs =
        ev.created ?? ev.date ?? ev.timestamp ?? payload?.date ?? payload?.created;
      if (typeof candidateTs === "number" && Number.isFinite(candidateTs) && candidateTs > 0) {
        timestamp = candidateTs;
      } else if (typeof candidateTs === "string") {
        const parsedTs = Date.parse(candidateTs);
        if (!Number.isNaN(parsedTs)) timestamp = parsedTs;
      }

      if (typeof ev.text === "string") {
        rawText = ev.text;
      } else if (payload && typeof payload.text === "string") {
        rawText = payload.text;
      } else if (typeof ev.message === "string") {
        rawText = ev.message;
      } else if (payload && typeof payload.message === "string") {
        rawText = payload.message;
      }
    }

    if (!rawText) continue;

    for (const rawLine of rawText.split(/\r?\n/)) {
      const masked = maskSecretsInLine(rawLine).trim();
      if (!masked) continue;
      const truncated = masked.length > 500 ? `${masked.slice(0, 497)}...` : masked;
      entries.push({
        timestamp,
        level: detectLogLevel(rawType, rawLevel, truncated),
        text: truncated,
      });
    }
  }

  entries.sort((a, b) => a.timestamp - b.timestamp);
  return entries.slice(-maxLines);
}

/**
 * Generates a deterministic, Vercel-safe managed project name:
 * `axion-${orgShort}-${cleanSlug}` using `[a-z0-9-]`, max 90 characters.
 */
export function buildManagedProjectName(
  organizationId: string | undefined,
  slug: string,
  initiativeId: string,
): string {
  const cleanId = (initiativeId || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const initShort = cleanId.slice(0, 8) || "project";

  const cleanOrg = (organizationId || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const orgShort = cleanOrg.slice(0, 8) || initShort;

  const cleanSlug = (slug || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "") || `app-${initShort}`;

  const rawName = `axion-${orgShort}-${cleanSlug}`
    .replace(/-+/g, "-")
    .slice(0, 90)
    .replace(/-+$/g, "");

  return rawName || `axion-${orgShort}-${initShort}`;
}

function getVercelCredentials(): {
  token: string | null;
  teamId: string | null;
  scopeQuery: string;
  managedDomain: string | null;
} {
  const token = Deno.env.get("VERCEL_TOKEN")?.trim() || null;
  const teamId = Deno.env.get("VERCEL_TEAM_ID")?.trim() || null;
  const scopeQuery = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
  const rawDomain = Deno.env.get("MANAGED_DEPLOY_DOMAIN")?.trim() || "";
  const managedDomain = rawDomain
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/^\.+|\.+$/g, "")
    .toLowerCase() || null;
  return { token, teamId, scopeQuery, managedDomain };
}

/**
 * Fetch current Vercel deployment status (`GET /v13/deployments/{id}`) with 15s timeout.
 */
export async function getVercelDeploymentStatus(
  deploymentId: string,
): Promise<VercelDeploymentStatusResult> {
  const { token, scopeQuery } = getVercelCredentials();
  if (!token) {
    throw new Error("VERCEL_TOKEN is not configured in the backend.");
  }

  const res = await fetchWithTimeout(
    `https://api.vercel.com/v13/deployments/${encodeURIComponent(deploymentId)}${scopeQuery}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    },
    VERCEL_STATUS_TIMEOUT_MS,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Vercel status check failed (${res.status}): ${errText.slice(0, 400)}`);
  }

  const data = await res.json();
  const aliases = Array.isArray(data.alias)
    ? data.alias.filter((a: unknown): a is string => typeof a === "string" && a.length > 0)
    : [];

  return {
    id: typeof data.id === "string" ? data.id : deploymentId,
    readyState:
      typeof data.readyState === "string"
        ? data.readyState
        : typeof data.status === "string"
          ? data.status
          : "QUEUED",
    url: typeof data.url === "string" ? data.url : null,
    alias: aliases,
    inspectorUrl: typeof data.inspectorUrl === "string" ? data.inspectorUrl : null,
    errorCode: typeof data.errorCode === "string" ? data.errorCode : null,
    errorMessage: typeof data.errorMessage === "string" ? data.errorMessage : null,
    createdAt: typeof data.createdAt === "number" ? data.createdAt : null,
    ready: typeof data.ready === "number" ? data.ready : null,
  };
}

/**
 * Fetch raw Vercel deployment build events (`GET /v3/deployments/{id}/events`) with 15s timeout.
 * Supports both JSON array and NDJSON responses. Returns `[]` on non-fatal empty/404 responses.
 */
export async function getVercelDeploymentBuildLogs(
  deploymentId: string,
): Promise<unknown[]> {
  const { token, teamId } = getVercelCredentials();
  if (!token) {
    throw new Error("VERCEL_TOKEN is not configured in the backend.");
  }

  const params = new URLSearchParams({
    builds: "1",
    direction: "backward",
    limit: "120",
  });
  if (teamId) params.set("teamId", teamId);

  const res = await fetchWithTimeout(
    `https://api.vercel.com/v3/deployments/${encodeURIComponent(deploymentId)}/events?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    },
    VERCEL_STATUS_TIMEOUT_MS,
  );

  if (!res.ok) {
    await res.text().catch(() => {});
    return [];
  }

  const text = (await res.text().catch(() => "")).trim();
  if (!text) return [];

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).events)) {
      return (parsed as { events: unknown[] }).events;
    }
    return [parsed];
  } catch {
    // Fallback: parse NDJSON lines
    const events: unknown[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch {
        events.push({ text: trimmed });
      }
    }
    return events;
  }
}

// ══════════════════════════════════════════════════
//  PROVIDER REGISTRY
// ══════════════════════════════════════════════════

export class DeployProviderRegistry {
  private adapters = new Map<DeployProviderName, IDeployProviderAdapter>();

  register(adapter: IDeployProviderAdapter): void {
    this.adapters.set(adapter.name, adapter);
  }

  get(name: DeployProviderName): IDeployProviderAdapter | undefined {
    return this.adapters.get(name);
  }

  has(name: DeployProviderName): boolean {
    return this.adapters.has(name);
  }

  list(): DeployProviderName[] {
    return Array.from(this.adapters.keys());
  }
}

// ══════════════════════════════════════════════════
//  VERCEL ADAPTER
// ══════════════════════════════════════════════════

export class VercelAdapter implements IDeployProviderAdapter {
  readonly name: DeployProviderName = "vercel";

  generateConfig(initiative: DeployInitiativeContext): DeployProviderConfig {
    return {
      framework: initiative.framework || "vite",
      install_command: "npm install --include=dev --legacy-peer-deps",
      build_command: "npm run build",
      output_directory: "dist",
      rewrites: [{ source: "/(.*)", destination: "/index.html" }],
    };
  }

  validateConfig(config: DeployProviderConfig): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    if (!config.build_command) errors.push("build_command is required");
    if (!config.output_directory) errors.push("output_directory is required");
    const supported = ["vite", "next", "remix", "astro", "nuxt", "gatsby", "create-react-app"];
    if (config.framework && !supported.includes(config.framework)) {
      errors.push(`Framework "${config.framework}" may not be auto-detected by Vercel`);
    }
    return { valid: errors.length === 0, errors };
  }

  async deploy(initiative: DeployInitiativeContext, config: DeployProviderConfig): Promise<DeployProviderResult> {
    const shouldUseDirect =
      initiative.deploy_mode === "direct" ||
      (!initiative.repo_url && Array.isArray(initiative.files) && initiative.files.length > 0);

    if (shouldUseDirect) {
      return this.deployDirect(initiative, config);
    }

    const repoUrl = initiative.repo_url || "";
    const match = repoUrl.match(/github\.com\/([^/]+)\/([^/]+)/);
    if (!match) {
      return {
        deploy_url: null,
        health_status: "unknown",
        error_code: "INVALID_REPO_URL",
        error_message: `Cannot parse GitHub repo from: ${repoUrl}`,
      };
    }

    const [, owner, rawRepo] = match;
    const repo = rawRepo.replace(/\.git$/, "");
    const { token: vercelToken, teamId: vercelTeamId, scopeQuery } = getVercelCredentials();

    if (!vercelToken) {
      return {
        deploy_url: null,
        health_status: "unknown",
        error_code: "VERCEL_TOKEN_MISSING",
        error_message:
          "VERCEL_TOKEN não configurado no backend. Configure o secret VERCEL_TOKEN (e opcionalmente VERCEL_TEAM_ID) para habilitar deploy automático na Vercel.",
        provider_metadata: { mode: "configuration_missing", required_secret: "VERCEL_TOKEN" },
      };
    }

    try {
      const projectName = repo.slice(0, 100);
      const projectConfigPayload = {
        framework: config.framework || "vite",
        installCommand: config.install_command,
        buildCommand: config.build_command,
        outputDirectory: config.output_directory,
      };

      let projectId: string | null = null;
      const getRes = await fetchWithTimeout(
        `https://api.vercel.com/v9/projects/${encodeURIComponent(projectName)}${scopeQuery}`,
        { headers: { Authorization: `Bearer ${vercelToken}` } },
        VERCEL_STATUS_TIMEOUT_MS,
      );

      if (getRes.ok) {
        projectId = (await getRes.json()).id;
      } else if (getRes.status === 404) {
        const createRes = await fetchWithTimeout(
          `https://api.vercel.com/v10/projects${scopeQuery}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${vercelToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              name: projectName,
              gitRepository: { type: "github", repo: `${owner}/${repo}` },
              ...projectConfigPayload,
            }),
          },
          VERCEL_STATUS_TIMEOUT_MS,
        );
        if (!createRes.ok) {
          const errBody = await createRes.text();
          return {
            deploy_url: null,
            health_status: "unknown",
            error_code: "VERCEL_PROJECT_CREATE_FAILED",
            error_message: errBody,
          };
        }
        projectId = (await createRes.json()).id;
      } else {
        return {
          deploy_url: null,
          health_status: "unknown",
          error_code: "VERCEL_API_ERROR",
          error_message: await getRes.text(),
        };
      }

      const updateRes = await fetchWithTimeout(
        `https://api.vercel.com/v9/projects/${encodeURIComponent(projectId || projectName)}${scopeQuery}`,
        {
          method: "PATCH",
          headers: { Authorization: `Bearer ${vercelToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(projectConfigPayload),
        },
        VERCEL_STATUS_TIMEOUT_MS,
      );

      if (!updateRes.ok) {
        return {
          deploy_url: null,
          health_status: "unknown",
          error_code: "VERCEL_PROJECT_UPDATE_FAILED",
          error_message: await updateRes.text(),
        };
      }

      const deployRes = await fetchWithTimeout(
        `https://api.vercel.com/v13/deployments${scopeQuery}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${vercelToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: projectName,
            project: projectId,
            target: "production",
            gitSource: {
              type: "github",
              org: owner,
              repo,
              ref: initiative.commit_hash || initiative.branch || "main",
            },
          }),
        },
        VERCEL_DEPLOY_TIMEOUT_MS,
      );

      if (!deployRes.ok) {
        return {
          deploy_url: null,
          health_status: "unknown",
          error_code: "VERCEL_DEPLOY_FAILED",
          error_message: await deployRes.text(),
        };
      }

      const deployment = await deployRes.json();
      const deploymentId = typeof deployment.id === "string" ? deployment.id : null;
      const readyState =
        typeof deployment.readyState === "string"
          ? deployment.readyState
          : typeof deployment.status === "string"
            ? deployment.status
            : "QUEUED";
      const inspectorUrl = typeof deployment.inspectorUrl === "string" ? deployment.inspectorUrl : null;
      const url = deployment.alias?.[0]
        ? `https://${deployment.alias[0]}`
        : deployment.url
          ? `https://${deployment.url}`
          : null;

      if (!url) {
        return {
          deploy_url: null,
          deployment_id: deploymentId,
          ready_state: readyState,
          inspector_url: inspectorUrl,
          health_status: "unknown",
          error_code: "VERCEL_DEPLOYMENT_URL_MISSING",
          error_message: "Vercel accepted the deployment, but no public deployment URL was returned.",
          provider_metadata: { deployment_id: deploymentId },
        };
      }

      const health = readyState === "READY" ? await this.healthCheck(url) : "unknown";
      return {
        deploy_url: url,
        deployment_id: deploymentId,
        ready_state: readyState,
        inspector_url: inspectorUrl,
        health_status: health,
        error_code: null,
        error_message: null,
        provider_metadata: {
          mode: "github",
          deployment_id: deploymentId,
          ready_state: readyState,
          inspector_url: inspectorUrl,
          team_id: vercelTeamId || null,
        },
      };
    } catch (err: any) {
      return {
        deploy_url: null,
        health_status: "unknown",
        error_code: "VERCEL_EXCEPTION",
        error_message: err?.message || "Unknown Vercel error",
      };
    }
  }

  /**
   * Managed Direct Deploy on Vercel WITHOUT GitHub.
   * Ensures a managed Vercel project exists, optionally attaches a managed custom subdomain,
   * uploads files directly (inline <= 2.5MB or SHA-1 /v2/files > 2.5MB), and creates a
   * production deployment via `POST /v13/deployments`. Returns immediately with `deployment_id`
   * and `ready_state` so `deploy-status` can track real build progress and logs.
   */
  async deployDirect(
    initiative: DeployInitiativeContext,
    config: DeployProviderConfig,
  ): Promise<DeployProviderResult> {
    const { token: vercelToken, teamId: vercelTeamId, scopeQuery, managedDomain } = getVercelCredentials();

    if (!vercelToken) {
      return {
        deploy_url: null,
        deployment_id: null,
        ready_state: null,
        health_status: "unknown",
        error_code: "VERCEL_TOKEN_MISSING",
        error_message:
          "VERCEL_TOKEN não configurado no backend (VERCEL_TOKEN is not configured). Defina o secret VERCEL_TOKEN (e opcionalmente VERCEL_TEAM_ID / MANAGED_DEPLOY_DOMAIN) nas configurações do Supabase para habilitar o deploy gerenciado em 1 clique.",
        provider_metadata: { mode: "direct", required_secret: "VERCEL_TOKEN" },
      };
    }

    const rawFiles = Array.isArray(initiative.files) ? initiative.files : [];
    const dedupMap = new Map<string, string>();
    for (const f of rawFiles) {
      if (!f || typeof f.path !== "string" || typeof f.content !== "string") continue;
      const norm = normalizeDeployFilePath(f.path);
      if (!norm || norm.includes("..")) continue;
      dedupMap.set(norm, f.content);
    }

    const normalizedFiles = Array.from(dedupMap.entries()).map(([path, content]) => ({ path, content }));
    if (normalizedFiles.length === 0) {
      return {
        deploy_url: null,
        deployment_id: null,
        ready_state: null,
        health_status: "unknown",
        error_code: "NO_FILES_TO_DEPLOY",
        error_message: "Nenhum arquivo válido encontrado para envio direto à Vercel.",
      };
    }

    const projectName = buildManagedProjectName(
      initiative.organization_id,
      initiative.project_slug || initiative.initiative_id.slice(0, 8),
      initiative.initiative_id,
    );

    const projectConfigPayload = {
      framework: config.framework || "vite",
      installCommand: config.install_command,
      buildCommand: config.build_command,
      outputDirectory: config.output_directory,
    };

    try {
      // 1. Ensure managed project exists WITHOUT gitRepository
      let projectId: string | null = null;
      const getRes = await fetchWithTimeout(
        `https://api.vercel.com/v9/projects/${encodeURIComponent(projectName)}${scopeQuery}`,
        { headers: { Authorization: `Bearer ${vercelToken}` } },
        VERCEL_STATUS_TIMEOUT_MS,
      );

      if (getRes.ok) {
        const existingProject = await getRes.json();
        projectId = existingProject.id || null;
      } else if (getRes.status === 404) {
        const createRes = await fetchWithTimeout(
          `https://api.vercel.com/v10/projects${scopeQuery}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${vercelToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              name: projectName,
              ...projectConfigPayload,
            }),
          },
          VERCEL_STATUS_TIMEOUT_MS,
        );
        if (!createRes.ok) {
          const errBody = await createRes.text();
          return {
            deploy_url: null,
            deployment_id: null,
            ready_state: null,
            health_status: "unknown",
            error_code: "VERCEL_PROJECT_CREATE_FAILED",
            error_message: errBody,
          };
        }
        const createdProject = await createRes.json();
        projectId = createdProject.id || null;
      } else {
        return {
          deploy_url: null,
          deployment_id: null,
          ready_state: null,
          health_status: "unknown",
          error_code: "VERCEL_API_ERROR",
          error_message: await getRes.text(),
        };
      }

      // 2. Patch project settings + disable ssoProtection so visitors can access without Vercel login
      //    Tolerate non-fatal PATCH errors on ssoProtection (e.g., Hobby tier restrictions).
      const patchTarget = encodeURIComponent(projectId || projectName);
      const patchRes = await fetchWithTimeout(
        `https://api.vercel.com/v9/projects/${patchTarget}${scopeQuery}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${vercelToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...projectConfigPayload,
            ssoProtection: null,
          }),
        },
        VERCEL_STATUS_TIMEOUT_MS,
      );

      if (!patchRes.ok) {
        const patchErr = await patchRes.text().catch(() => "");
        console.warn(
          `[VercelAdapter] PATCH with ssoProtection:null returned ${patchRes.status} (retrying without ssoProtection): ${patchErr.slice(0, 200)}`,
        );
        const fallbackPatchRes = await fetchWithTimeout(
          `https://api.vercel.com/v9/projects/${patchTarget}${scopeQuery}`,
          {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${vercelToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(projectConfigPayload),
          },
          VERCEL_STATUS_TIMEOUT_MS,
        );
        if (!fallbackPatchRes.ok) {
          const fallbackErr = await fallbackPatchRes.text().catch(() => "");
          console.warn(
            `[VercelAdapter] Fallback project PATCH returned ${fallbackPatchRes.status}: ${fallbackErr.slice(0, 200)}`,
          );
        } else {
          await fallbackPatchRes.text().catch(() => {});
        }
      } else {
        await patchRes.text().catch(() => {});
      }

      // 3. Optional managed custom domain attachment (best-effort; ignore 409 already-assigned)
      let customDomain: string | null = null;
      if (managedDomain) {
        const subdomain = projectName.slice(0, 63).replace(/-+$/g, "");
        if (subdomain) {
          const candidateDomain = `${subdomain}.${managedDomain}`;
          try {
            const domainRes = await fetchWithTimeout(
              `https://api.vercel.com/v10/projects/${patchTarget}/domains${scopeQuery}`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${vercelToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({ name: candidateDomain }),
              },
              VERCEL_STATUS_TIMEOUT_MS,
            );
            if (domainRes.ok || domainRes.status === 409) {
              customDomain = candidateDomain;
            } else {
              const domErr = await domainRes.text().catch(() => "");
              console.warn(
                `[VercelAdapter] Custom domain attachment (${candidateDomain}) skipped (${domainRes.status}): ${domErr.slice(0, 200)}`,
              );
            }
          } catch (domExc: any) {
            console.warn(
              `[VercelAdapter] Custom domain attachment exception: ${domExc?.message || String(domExc)}`,
            );
          }
        }
      }

      // 4. Calculate UTF-8 size & choose upload strategy (inline <= 2.5MB vs /v2/files SHA-1 > 2.5MB)
      const encoder = new TextEncoder();
      const encodedFiles = normalizedFiles.map((f) => {
        const bytes = encoder.encode(f.content);
        return { path: f.path, content: f.content, bytes, size: bytes.byteLength };
      });
      const totalBytes = encodedFiles.reduce((sum, f) => sum + f.size, 0);

      let deploymentFiles: Array<Record<string, unknown>>;
      let uploadStrategy: "inline" | "v2_files" = "inline";

      if (totalBytes <= INLINE_UPLOAD_LIMIT_BYTES) {
        deploymentFiles = encodedFiles.map((f) => ({
          file: f.path,
          data: f.content,
          encoding: "utf-8",
        }));
      } else {
        uploadStrategy = "v2_files";
        const uploaded: Array<{ file: string; sha: string; size: number }> = [];

        for (let i = 0; i < encodedFiles.length; i += VERCEL_FILE_UPLOAD_CONCURRENCY) {
          const chunk = encodedFiles.slice(i, i + VERCEL_FILE_UPLOAD_CONCURRENCY);
          const chunkResults = await Promise.all(
            chunk.map(async (f) => {
              const sha = await sha1Hex(f.bytes);
              const uploadRes = await fetchWithTimeout(
                `https://api.vercel.com/v2/files${scopeQuery}`,
                {
                  method: "POST",
                  headers: {
                    Authorization: `Bearer ${vercelToken}`,
                    "Content-Type": "application/octet-stream",
                    "x-vercel-digest": sha,
                    "Content-Length": String(f.size),
                  },
                  body: f.bytes as BodyInit,
                },
                VERCEL_DEPLOY_TIMEOUT_MS,
              );

              if (!uploadRes.ok && uploadRes.status !== 409) {
                const errText = await uploadRes.text().catch(() => "");
                throw new Error(
                  `Failed to upload file "${f.path}" (${uploadRes.status}): ${errText.slice(0, 300)}`,
                );
              }
              await uploadRes.text().catch(() => {});
              return { file: f.path, sha, size: f.size };
            }),
          );
          uploaded.push(...chunkResults);
        }

        deploymentFiles = uploaded;
      }

      // 5. Create production deployment directly via POST /v13/deployments (30s timeout)
      const deployRes = await fetchWithTimeout(
        `https://api.vercel.com/v13/deployments${scopeQuery}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${vercelToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: projectName,
            project: projectId || undefined,
            target: "production",
            files: deploymentFiles,
            projectSettings: projectConfigPayload,
          }),
        },
        VERCEL_DEPLOY_TIMEOUT_MS,
      );

      if (!deployRes.ok) {
        const errBody = await deployRes.text();
        return {
          deploy_url: null,
          deployment_id: null,
          ready_state: null,
          health_status: "unknown",
          error_code: "VERCEL_DEPLOY_FAILED",
          error_message: errBody,
        };
      }

      const deployment = await deployRes.json();
      const deploymentId = typeof deployment.id === "string" ? deployment.id : null;
      const readyState =
        typeof deployment.readyState === "string"
          ? deployment.readyState
          : typeof deployment.status === "string"
            ? deployment.status
            : "QUEUED";
      const inspectorUrl = typeof deployment.inspectorUrl === "string" ? deployment.inspectorUrl : null;
      const productionAlias =
        Array.isArray(deployment.alias) && typeof deployment.alias[0] === "string" && deployment.alias[0]
          ? `https://${deployment.alias[0]}`
          : null;
      const rawDeploymentUrl =
        typeof deployment.url === "string" && deployment.url ? `https://${deployment.url}` : null;

      const deployUrl = customDomain
        ? `https://${customDomain}`
        : productionAlias || (projectName ? `https://${projectName}.vercel.app` : rawDeploymentUrl);

      // Return immediately without falsely marking healthy or blocking for 90s
      return {
        deploy_url: deployUrl,
        deployment_id: deploymentId,
        ready_state: readyState || "QUEUED",
        inspector_url: inspectorUrl,
        custom_domain: customDomain,
        health_status: readyState === "READY" ? "healthy" : "unknown",
        error_code: null,
        error_message: null,
        provider_metadata: {
          mode: "direct",
          project_id: projectId,
          project_name: projectName,
          deployment_id: deploymentId,
          ready_state: readyState || "QUEUED",
          inspector_url: inspectorUrl,
          raw_deployment_url: rawDeploymentUrl,
          custom_domain: customDomain,
          team_id: vercelTeamId || null,
          file_count: normalizedFiles.length,
          total_bytes: totalBytes,
          upload_strategy: uploadStrategy,
        },
      };
    } catch (err: any) {
      return {
        deploy_url: null,
        deployment_id: null,
        ready_state: null,
        health_status: "unknown",
        error_code: "VERCEL_EXCEPTION",
        error_message: err?.message || "Unknown Vercel direct deploy error",
      };
    }
  }

  getDeploymentStatus(deploymentId: string): Promise<VercelDeploymentStatusResult> {
    return getVercelDeploymentStatus(deploymentId);
  }

  getDeploymentBuildLogs(deploymentId: string): Promise<unknown[]> {
    return getVercelDeploymentBuildLogs(deploymentId);
  }

  parseError(errorCode: string, errorMessage: string): DeployErrorSuggestion[] {
    const suggestions: DeployErrorSuggestion[] = [];
    const patterns: Array<{ pattern: RegExp; suggestion: DeployErrorSuggestion }> = [
      {
        pattern: /VERCEL_TOKEN_MISSING/i,
        suggestion: {
          error_pattern: "VERCEL_TOKEN_MISSING",
          title: "Vercel token missing",
          suggestion:
            "Configure o secret VERCEL_TOKEN (e opcionalmente VERCEL_TEAM_ID / MANAGED_DEPLOY_DOMAIN) nas variáveis de ambiente do Supabase para habilitar o deploy gerenciado em 1 clique.",
          doc_url: "https://vercel.com/guides/how-do-i-use-a-vercel-api-access-token",
          severity: "error",
        },
      },
      {
        pattern: /NO_FILES_TO_DEPLOY/i,
        suggestion: {
          error_pattern: "NO_FILES_TO_DEPLOY",
          title: "No generated files available",
          suggestion:
            "Execute o pipeline de geração de código antes de iniciar o deploy direto.",
          doc_url: null,
          severity: "error",
        },
      },
      {
        pattern: /INVALID_REPO_URL/i,
        suggestion: {
          error_pattern: "INVALID_REPO_URL",
          title: "Invalid repository URL",
          suggestion:
            "Ensure the repo URL follows the format github.com/owner/repo or switch to direct managed deploy.",
          doc_url: "https://vercel.com/docs/git",
          severity: "error",
        },
      },
      {
        pattern: /PROJECT_CREATE_FAILED/i,
        suggestion: {
          error_pattern: "PROJECT_CREATE_FAILED",
          title: "Project creation failed",
          suggestion:
            "Check Vercel token permissions and VERCEL_TEAM_ID scope in backend environment settings.",
          doc_url: "https://vercel.com/docs/rest-api#endpoints/projects/create-a-project",
          severity: "error",
        },
      },
      {
        pattern: /VERCEL_BUILD_ERROR|DEPLOY_FAILED/i,
        suggestion: {
          error_pattern: "VERCEL_BUILD_ERROR",
          title: "Build failed on Vercel",
          suggestion:
            "Inspect the sanitized build logs. Common causes: missing npm dependencies, TypeScript errors, or unresolved imports. Auto-repair can fix these automatically.",
          doc_url: "https://vercel.com/docs/deployments/troubleshoot-a-build",
          severity: "error",
        },
      },
      {
        pattern: /DEPLOYMENT_URL_MISSING/i,
        suggestion: {
          error_pattern: "DEPLOYMENT_URL_MISSING",
          title: "Deployment URL missing",
          suggestion:
            "The deploy was accepted but Vercel did not return a public URL. Check the deployment in Vercel and confirm the project finished provisioning.",
          doc_url: "https://vercel.com/docs/rest-api/reference/endpoints/deployments",
          severity: "warning",
        },
      },
      {
        pattern: /MODULE_NOT_FOUND|Cannot find module|Could not resolve/i,
        suggestion: {
          error_pattern: "MODULE_NOT_FOUND",
          title: "Missing module or broken import",
          suggestion:
            "Ensure the package is declared in package.json or fix the relative import path.",
          doc_url: "https://vercel.com/docs/deployments/troubleshoot-a-build#missing-dependencies",
          severity: "error",
        },
      },
      {
        pattern: /ERESOLVE|peer dep/i,
        suggestion: {
          error_pattern: "DEPENDENCY_CONFLICT",
          title: "Dependency resolution conflict",
          suggestion:
            "Verify peer dependency versions in package.json and confirm installCommand uses --legacy-peer-deps.",
          doc_url: "https://vercel.com/docs/deployments/troubleshoot-a-build",
          severity: "error",
        },
      },
      {
        pattern: /error TS\d{4}/i,
        suggestion: {
          error_pattern: "TYPESCRIPT_ERROR",
          title: "TypeScript compilation error",
          suggestion:
            "Review the TypeScript error line in the build logs and run autonomous build repair to patch the affected file.",
          doc_url: "https://www.typescriptlang.org/tsconfig",
          severity: "error",
        },
      },
      {
        pattern: /FUNCTION_INVOCATION_TIMEOUT/i,
        suggestion: {
          error_pattern: "FUNCTION_TIMEOUT",
          title: "Function timeout",
          suggestion: "Reduce function execution time or increase timeout in vercel.json",
          doc_url: "https://vercel.com/docs/functions/serverless-functions/runtimes#maxduration",
          severity: "warning",
        },
      },
    ];

    const combined = `${errorCode} ${errorMessage}`;
    for (const { pattern, suggestion } of patterns) {
      if (pattern.test(combined)) suggestions.push(suggestion);
    }
    return suggestions;
  }

  async healthCheck(url: string): Promise<HealthStatus> {
    try {
      const safeUrl = assertSafeExternalUrl(url).toString();
      const res = await fetchWithTimeout(
        safeUrl,
        {
          method: "GET",
          headers: { "User-Agent": "AxionOS-HealthCheck/1.0" },
        },
        HEALTH_CHECK_TIMEOUT_MS,
      );
      await res.body?.cancel().catch(() => {});
      return res.ok ? "healthy" : "unhealthy";
    } catch {
      return "unhealthy";
    }
  }
}

// ══════════════════════════════════════════════════
//  DEFAULT REGISTRY
// ══════════════════════════════════════════════════

export function createDefaultRegistry(): DeployProviderRegistry {
  const registry = new DeployProviderRegistry();
  registry.register(new VercelAdapter());
  return registry;
}
