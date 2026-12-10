/**
 * Shared Artifact Bundle Collector & Sanitizer — Phase 4A
 *
 * Single source of truth for assembling, validating, sanitizing, and security-scanning
 * an initiative's runnable file bundle. Reused by both:
 *  - `initiative-deploy-engine` (1-click managed direct deploy without GitHub)
 *  - `pipeline-publish` (optional GitHub repository push)
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { pipelineLog, type PipelineContext } from "./pipeline-helpers.ts";
import {
  sanitizePackageJson,
  DETERMINISTIC_FILES,
  detectMissingDependencies,
  autoFixMissingDependencies,
  findBrokenRelativeImports,
} from "./code-sanitizers.ts";
import { runDependencyGovernance } from "./dependency-governance.ts";
import {
  evaluateSecurityRules,
  PIPELINE_SECURITY_RULES,
  buildMatcherLogEntry,
  type MatchInput,
} from "./contracts/security-matcher.schema.ts";
import type { FileEntry } from "./publish-helpers.ts";

export interface CollectedBundleOptions {
  /** Fallback to non-rejected pending_review/draft code files if no artifact is marked approved yet */
  allowUnapprovedFallback?: boolean;
  /** Package/project slug fallback for generated package.json */
  slugHint?: string;
  /** Run dependency governance sanitizer (default: true) */
  includeDependencyGovernance?: boolean;
  /** Run security rule matcher across all collected files (default: true) */
  includeSecurityScan?: boolean;
}

export interface CollectedBundleResult {
  files: FileEntry[];
  artifacts: Array<Record<string, unknown>>;
  userFileCount: number;
  approvedCount: number;
  nonApproved: Array<Record<string, unknown>>;
  missingCritical: string[];
  existingPaths: Set<string>;
  securityBlocked: boolean;
  securityMatchedRules: string[];
  depGovModified: boolean;
  warnings: string[];
}

export const ESSENTIAL_CRITICAL_FILES = ["index.html", "package.json", "vite.config.ts"];
export const CRITICAL_PUBLISH_FILES = [...ESSENTIAL_CRITICAL_FILES, "tsconfig.json"];

const SOURCE_FILES = new Set(["src/main.tsx", "src/App.tsx", "src/index.css", "index.html"]);

const SCAFFOLD_FILES = [
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
  "tsconfig.node.json",
  "tsconfig.app.json",
  "postcss.config.js",
  "tailwind.config.js",
  "vercel.json",
  ".nvmrc",
  ".node-version",
  "eslint.config.js",
  "public/_redirects",
  "netlify.toml",
  "src/main.tsx",
  "src/App.tsx",
  "src/index.css",
];

const MANAGED_VERCEL_JSON = JSON.stringify(
  {
    framework: "vite",
    installCommand: "npm install --include=dev --legacy-peer-deps",
    buildCommand: "npm run build",
    outputDirectory: "dist",
    rewrites: [{ source: "/(.*)", destination: "/index.html" }],
  },
  null,
  2
);

function normalizeFilePath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "").trim();
}

export function slugifyProjectName(raw: string, fallbackId: string): string {
  const cleaned = (raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || `axion-${fallbackId.slice(0, 8)}`;
}

/**
 * Collects, sanitizes, auto-fixes dependencies/imports, and security-scans all
 * source files for an initiative directly from Supabase.
 */
export async function collectInitiativeBundle(
  serviceClient: SupabaseClient,
  ctx: PipelineContext,
  initiative: Record<string, unknown>,
  options: CollectedBundleOptions = {}
): Promise<CollectedBundleResult> {
  const {
    allowUnapprovedFallback = true,
    slugHint,
    includeDependencyGovernance = true,
    includeSecurityScan = true,
  } = options;

  const warnings: string[] = [];
  const projectSlug = slugifyProjectName(
    slugHint || String(initiative.title || ""),
    ctx.initiativeId
  );

  // ── 1. Collect stories → phases → subtasks (guard empty arrays before .in()) ──
  const { data: stories } = await serviceClient
    .from("stories")
    .select("id, title")
    .eq("initiative_id", ctx.initiativeId);
  const storyIds = (stories || []).map((s: { id: string }) => s.id);

  const phases =
    storyIds.length > 0
      ? (await serviceClient.from("story_phases").select("id").in("story_id", storyIds)).data || []
      : [];
  const phaseIds = phases.map((p: { id: string }) => p.id);

  const subtasks =
    phaseIds.length > 0
      ? (
          await serviceClient
            .from("story_subtasks")
            .select("id, description, file_path, file_type, output")
            .in("phase_id", phaseIds)
        ).data || []
      : [];

  const subtaskFileMap = new Map<
    string,
    { file_path: string | null; file_type: string | null; description: string; output: string | null }
  >();
  for (const st of subtasks) {
    subtaskFileMap.set(st.id, {
      file_path: st.file_path ?? null,
      file_type: st.file_type ?? null,
      description: st.description ?? "",
      output: typeof st.output === "string" ? st.output : null,
    });
  }
  const subtaskIds = subtasks.map((st: { id: string }) => st.id);

  // ── 2. Load org + initiative scoped artifacts ──
  const { data: initiativeArtifacts } = await serviceClient
    .from("agent_outputs")
    .select("id, type, summary, raw_output, subtask_id, status, agents(name, role)")
    .eq("organization_id", ctx.organizationId)
    .eq("initiative_id", ctx.initiativeId);

  const subtaskIdSet = new Set(subtaskIds);
  const artifacts = ((initiativeArtifacts || []) as Array<Record<string, unknown>>).filter(
    (artifact) => {
      if (subtaskIds.length === 0) return true;
      const stId = artifact.subtask_id as string | null | undefined;
      return !stId || subtaskIdSet.has(stId);
    }
  );

  const artifactPaths = new Set<string>();
  for (const art of artifacts) {
    const raw = art.raw_output as Record<string, unknown> | string | null;
    const si = typeof art.subtask_id === "string" ? subtaskFileMap.get(art.subtask_id) : null;
    const rawPath =
      (typeof raw === "object" && raw !== null && typeof raw.file_path === "string"
        ? raw.file_path
        : null) || si?.file_path;
    if (rawPath) artifactPaths.add(normalizeFilePath(rawPath));
  }

  const missingCritical = CRITICAL_PUBLISH_FILES.filter((f) => !artifactPaths.has(f));
  if (missingCritical.length > 0) {
    warnings.push(`Arquivos críticos ausentes nos artefatos: ${missingCritical.join(", ")}`);
  }

  // ── 3. Select approved artifacts (or safe fallback to non-rejected when allowed) ──
  const approvedArtifacts = artifacts.filter((a) => a.status === "approved");
  const nonApproved = artifacts.filter((a) => a.status !== "approved");
  const sourceArtifacts =
    approvedArtifacts.length > 0
      ? approvedArtifacts
      : allowUnapprovedFallback
        ? artifacts.filter((a) => a.status !== "rejected")
        : [];

  const fileEntries: FileEntry[] = [];
  const existingPaths = new Set<string>();

  const pushUniqueFile = (entry: FileEntry) => {
    const norm = normalizeFilePath(entry.path);
    if (!norm || norm.includes("..")) return;
    if (existingPaths.has(norm)) return;
    fileEntries.push({ ...entry, path: norm });
    existingPaths.add(norm);
  };

  for (const art of sourceArtifacts) {
    const raw = art.raw_output as Record<string, unknown> | string | null;
    const si = typeof art.subtask_id === "string" ? subtaskFileMap.get(art.subtask_id) : null;
    const rawPath =
      (typeof raw === "object" && raw !== null && typeof raw.file_path === "string"
        ? raw.file_path
        : null) || si?.file_path;
    if (!rawPath) continue;

    const filePath = normalizeFilePath(rawPath);
    let content =
      (typeof raw === "object" && raw !== null && typeof raw.content === "string"
        ? raw.content
        : null) ||
      (typeof raw === "object" && raw !== null && typeof raw.text === "string" ? raw.text : null) ||
      (typeof raw === "string" ? raw : null) ||
      si?.output ||
      "";
    if (!content || content === "{}") continue;

    if (DETERMINISTIC_FILES[filePath] && !SOURCE_FILES.has(filePath)) {
      content = DETERMINISTIC_FILES[filePath];
    }
    if (filePath === "package.json") content = sanitizePackageJson(content);

    pushUniqueFile({
      path: filePath,
      content,
      type: si?.file_type || String(art.type || "code"),
      summary: si?.description || String(art.summary || filePath),
    });
  }

  // Fallback: include story_subtasks that have direct code output even without an agent_outputs row
  if (allowUnapprovedFallback) {
    for (const st of subtasks) {
      if (st.file_path && typeof st.output === "string" && st.output.trim().length > 0) {
        const norm = normalizeFilePath(st.file_path);
        if (!existingPaths.has(norm)) {
          const content = norm === "package.json" ? sanitizePackageJson(st.output) : st.output;
          pushUniqueFile({
            path: norm,
            content,
            type: st.file_type || "code",
            summary: st.description || norm,
          });
        }
      }
    }
  }

  const userFileCount = fileEntries.length;

  // ── 4. Inject foundation_scaffold + deterministic scaffold files ──
  const discoveryPayload = initiative.discovery_payload as
    | { foundation_scaffold?: { files?: Array<{ path?: string; content?: string }> } }
    | null
    | undefined;
  const foundationFiles = Array.isArray(discoveryPayload?.foundation_scaffold?.files)
    ? discoveryPayload.foundation_scaffold.files
    : [];

  for (const ff of foundationFiles) {
    if (ff?.path && typeof ff.content === "string" && ff.content.trim().length > 0) {
      const norm = normalizeFilePath(ff.path);
      if (!existingPaths.has(norm)) {
        const content = norm === "package.json" ? sanitizePackageJson(ff.content) : ff.content;
        pushUniqueFile({
          path: norm,
          content,
          type: "scaffold",
          summary: `Foundation scaffold: ${norm}`,
        });
      }
    }
  }

  for (const sp of SCAFFOLD_FILES) {
    if (!existingPaths.has(sp)) {
      if (sp === "vercel.json") {
        pushUniqueFile({
          path: "vercel.json",
          content: MANAGED_VERCEL_JSON,
          type: "scaffold",
          summary: "Auto-injected: vercel.json (SPA rewrites)",
        });
      } else if (DETERMINISTIC_FILES[sp]) {
        pushUniqueFile({
          path: sp,
          content: DETERMINISTIC_FILES[sp],
          type: "scaffold",
          summary: `Auto-injected: ${sp}`,
        });
      }
    }
  }

  // ── 5. Ensure package.json exists BEFORE dependency detection & governance ──
  if (!existingPaths.has("package.json")) {
    const defaultPkg = {
      name: projectSlug,
      version: "1.0.0",
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      dependencies: {
        react: "^18.3.1",
        "react-dom": "^18.3.1",
        "react-router-dom": "^6.30.0",
        "lucide-react": "^0.462.0",
        "tailwind-merge": "^2.6.0",
        clsx: "^2.1.1",
        "class-variance-authority": "^0.7.1",
      },
      devDependencies: {
        vite: "^5.4.19",
        "@vitejs/plugin-react-swc": "^3.11.0",
        typescript: "^5.8.3",
        tailwindcss: "^3.4.17",
        autoprefixer: "^10.4.21",
        postcss: "^8.5.6",
        "@types/react": "^18.3.23",
        "@types/react-dom": "^18.3.7",
      },
    };
    pushUniqueFile({
      path: "package.json",
      content: sanitizePackageJson(JSON.stringify(defaultPkg, null, 2)),
      type: "scaffold",
      summary: "Auto-injected: package.json",
    });
  }

  // ── 6. Import integrity check on root entrypoints ──
  for (const srcFile of ["src/main.tsx", "src/App.tsx"]) {
    const entry = fileEntries.find((f) => f.path === srcFile);
    if (entry && DETERMINISTIC_FILES[srcFile]) {
      const broken = findBrokenRelativeImports(srcFile, entry.content, existingPaths);
      if (broken.length > 0) {
        await pipelineLog(
          ctx,
          "import_integrity_fix",
          `${srcFile} tem imports quebrados (${broken.join(", ")}). Substituindo por scaffold seguro.`
        );
        entry.content = DETERMINISTIC_FILES[srcFile];
        entry.type = "scaffold_fallback";
      }
    }
  }

  // ── 7. Missing dependency auto-fix & dependency governance ──
  let depGovModified = false;
  const packageJsonEntry = fileEntries.find((f) => f.path === "package.json");
  if (packageJsonEntry) {
    const { missing } = detectMissingDependencies(fileEntries, packageJsonEntry.content);
    if (missing.length > 0) {
      await pipelineLog(
        ctx,
        "dependency_integrity_warning",
        `Dependências ausentes: ${missing.join(", ")} — aplicando correção automática...`
      );
      packageJsonEntry.content = sanitizePackageJson(
        autoFixMissingDependencies(packageJsonEntry.content, missing)
      );
    }

    if (includeDependencyGovernance) {
      const gov = runDependencyGovernance(packageJsonEntry.content);
      if (gov.sanitized && gov.sanitized !== packageJsonEntry.content) {
        packageJsonEntry.content = gov.sanitized;
        depGovModified = true;
      }
    }
  }

  // ── 8. Pre-deploy Security Matcher Scan ──
  let securityBlocked = false;
  const securityMatchedRules: string[] = [];
  if (includeSecurityScan) {
    const combinedBody = fileEntries
      .filter((f) => !f.path.endsWith(".lock"))
      .map((f) => `// FILE: ${f.path}\n${f.content}`)
      .join("\n")
      .slice(0, 200_000);
    const matchInput: MatchInput = { status_code: 200, body: combinedBody };
    const report = evaluateSecurityRules(PIPELINE_SECURITY_RULES, matchInput);
    if (!report.passed) {
      const logEntry = buildMatcherLogEntry("artifact-bundle-collector", report);
      securityMatchedRules.push(...logEntry.matched_rule_ids);
      await pipelineLog(
        ctx,
        "bundle_security_scan_flagged",
        `Security scan detectou regras: ${logEntry.matched_rule_ids.join(", ")}`,
        logEntry as unknown as Record<string, unknown>
      );
      if (report.highest_severity === "critical") {
        securityBlocked = true;
      }
    }
  }

  return {
    files: fileEntries,
    artifacts,
    userFileCount,
    approvedCount: approvedArtifacts.length,
    nonApproved,
    missingCritical,
    existingPaths,
    securityBlocked,
    securityMatchedRules,
    depGovModified,
    warnings,
  };
}
