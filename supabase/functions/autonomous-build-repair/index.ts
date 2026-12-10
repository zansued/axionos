// Autonomous Build Repair Engine — AxionOS Pipeline Stage
// Detects build failures, classifies errors, generates fixes, and retries
// until the project compiles successfully.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { bootstrapPipeline } from "../_shared/pipeline-bootstrap.ts";
import { jsonResponse, errorResponse } from "../_shared/cors.ts";
import { SYSTEM_USER_ID } from "../_shared/auth.ts";
import {
  pipelineLog,
  updateInitiative,
  transitionStage,
  createJob,
  completeJob,
  failJob,
  type PipelineContext,
} from "../_shared/pipeline-helpers.ts";
import { upsertNode, recordError, generateBrainContext, upsertPreventionRule } from "../_shared/brain-helpers.ts";
import { callAI } from "../_shared/ai-client.ts";
import { base64ToUtf8, safeParseAIJson } from "../_shared/text-encoding.ts";
import {
  autoFixMissingDependencies,
  detectMissingDependencies,
  sanitizePackageJson,
} from "../_shared/code-sanitizers.ts";
import { recordRepairEvidence } from "../_shared/repair/repair-evidence-recorder.ts";
import { normalizeErrorSignature } from "../_shared/repair/error-signature-normalizer.ts";
import { evaluateSecurityRules, PIPELINE_SECURITY_RULES, buildMatcherLogEntry, type MatchInput } from "../_shared/contracts/security-matcher.schema.ts";
import { decryptSecret } from "../_shared/token-crypto.ts";

// ═══════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════

const MAX_ATTEMPTS = 5;
const MAX_AI_REPAIR_FILE_CHARS = 20_000;
const GITHUB_API = "https://api.github.com";

interface BuildError {
  errorType: string;
  file: string;
  line: number | null;
  message: string;
  missingImport?: string;
  missingModule?: string;
  category: "entrypoint" | "import" | "typescript" | "dependency" | "build_script" | "build" | "config_missing" | "syntax_error" | "unknown";
}

interface FilePatch {
  path: string;
  content: string;
  reason: string;
}

interface RepairAttempt {
  attempt: number;
  error_type: string;
  file: string;
  fix_applied: string;
  build_status: "success" | "failed" | "pending";
}

// ═══════════════════════════════════════════════
// ERROR CLASSIFICATION
// ═══════════════════════════════════════════════

function normalizeRepairFilePath(rawPath: string | null | undefined): string {
  if (!rawPath || typeof rawPath !== "string") return "";
  const cleaned = rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/?vercel\/path\d+\//i, "")
    .replace(/^\/?tmp\/[^/]+\//i, "")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .trim();
  if (!cleaned || cleaned.includes("..")) return "";
  return cleaned;
}

function classifyBuildErrors(log: string): BuildError[] {
  const errors: BuildError[] = [];
  const seen = new Set<string>();

  const patterns: Array<{
    regex: RegExp;
    extract: (m: RegExpExecArray) => BuildError | null;
  }> = [
    // Could not resolve module
    {
      regex: /Could not resolve\s+['"]([^'"]+)['"](?:\s+from\s+['"]([^'"]+)['"])?/gi,
      extract: (m) => ({
        errorType: m[1].includes("main.tsx") ? "vite_missing_entrypoint" : "missing_module",
        file: normalizeRepairFilePath(m[2]) || "unknown",
        line: null,
        message: `Could not resolve "${m[1]}"`,
        missingImport: m[1],
        category: m[1].includes("main") ? "entrypoint" : "import",
      }),
    },
    // Cannot find module
    {
      regex: /Cannot find module\s+['"]([^'"]+)['"]/gi,
      extract: (m) => ({
        errorType: "missing_module",
        file: "package.json",
        line: null,
        message: `Cannot find module '${m[1]}'`,
        missingModule: m[1],
        category: m[1].startsWith(".") || m[1].startsWith("@/") ? "import" : "dependency",
      }),
    },
    // TS2307 — Cannot find module (TypeScript paren format)
    {
      regex: /(.+?)\((\d+),\d+\):\s*error\s+TS2307:\s*Cannot find module\s+'([^']+)'/gm,
      extract: (m) => ({
        errorType: "typescript_module_error",
        file: normalizeRepairFilePath(m[1]) || m[1].trim(),
        line: parseInt(m[2]),
        message: `TS2307: Cannot find module '${m[3]}'`,
        missingModule: m[3],
        category: m[3].startsWith(".") || m[3].startsWith("@/") ? "typescript" : "dependency",
      }),
    },
    // TypeScript colon format (e.g. Vercel tsc output: src/App.tsx:12:5 - error TS2307: ...)
    {
      regex: /^([^\s:]+\.(?:tsx?|jsx?|mts|cts)):(\d+):(\d+)\s*-\s*error\s+TS(\d+):\s*(.+)$/gm,
      extract: (m) => {
        const missingMatch = m[5].match(/Cannot find module\s+['"]([^'"]+)['"]/);
        return {
          errorType: `typescript_error_TS${m[4]}`,
          file: normalizeRepairFilePath(m[1]) || m[1].trim(),
          line: parseInt(m[2]),
          message: `TS${m[4]}: ${m[5].trim()}`,
          ...(missingMatch ? { missingModule: missingMatch[1] } : {}),
          category:
            missingMatch && !missingMatch[1].startsWith(".") && !missingMatch[1].startsWith("@/")
              ? "dependency"
              : "typescript",
        };
      },
    },
    // Generic TypeScript errors
    {
      regex: /(.+?)\((\d+),(\d+)\):\s*error\s+TS(\d+):\s*(.+)$/gm,
      extract: (m) => ({
        errorType: `typescript_error_TS${m[4]}`,
        file: normalizeRepairFilePath(m[1]) || m[1].trim(),
        line: parseInt(m[2]),
        message: `TS${m[4]}: ${m[5].trim()}`,
        category: "typescript",
      }),
    },
    // Missing dependency (npm ERR!)
    {
      regex: /npm ERR!.*(?:Could not resolve dependency|ERESOLVE|peer dep|missing:\s*(\S+))/gi,
      extract: (m) => ({
        errorType: "missing_dependency",
        file: "package.json",
        line: null,
        message: m[0].replace("npm ERR! ", "").trim(),
        missingModule: m[1] || undefined,
        category: "dependency",
      }),
    },
    // Missing npm script
    {
      regex: /npm ERR!\s*missing script:\s*(\w+)/gi,
      extract: (m) => ({
        errorType: "config_missing",
        file: "package.json",
        line: null,
        message: `Missing npm script: ${m[1]}`,
        category: "config_missing",
      }),
    },
    // Syntax errors (SyntaxError / Unexpected token)
    {
      regex: /SyntaxError:\s*(.+?)(?:\s+\(([^)]+):(\d+))?/gi,
      extract: (m) => ({
        errorType: "syntax_error",
        file: normalizeRepairFilePath(m[2]) || "unknown",
        line: m[3] ? parseInt(m[3]) : null,
        message: `SyntaxError: ${m[1]}`,
        category: "syntax_error",
      }),
    },
    // Rollup failed to resolve (with or without [rollup] prefix, common on Vercel Vite builds)
    {
      regex: /(?:\[rollup\]\s*)?(?:Rollup failed to resolve import|Could not resolve)\s+["']([^"']+)["'](?:\s+from\s+["']([^"']+)["'])?/gi,
      extract: (m) => {
        const spec = m[1];
        const isPackage = !spec.startsWith(".") && !spec.startsWith("@/") && !spec.startsWith("/");
        return {
          errorType: "missing_module",
          file: normalizeRepairFilePath(m[2]) || (isPackage ? "package.json" : "unknown"),
          line: null,
          message: `Rollup failed to resolve: "${spec}"`,
          missingImport: spec,
          ...(isPackage ? { missingModule: spec } : {}),
          category: isPackage ? "dependency" : "import",
        };
      },
    },
    // Vite/esbuild transform error with file path
    {
      regex: /file:\s*([^\s:]+?\.(?:tsx?|jsx?|css|json)):(\d+):(\d+)/gi,
      extract: (m) => ({
        errorType: "vite_build_error",
        file: normalizeRepairFilePath(m[1]) || "unknown",
        line: parseInt(m[2]),
        message: `Build error in ${normalizeRepairFilePath(m[1]) || m[1]}:${m[2]}:${m[3]}`,
        category: "build",
      }),
    },
    // Config file missing (vite.config, tsconfig, etc.)
    {
      regex: /(?:failed to load config|ENOENT|no such file)\s*.*?([\w./]+\.(?:ts|json|js|mjs))/gi,
      extract: (m) => ({
        errorType: "config_missing",
        file: normalizeRepairFilePath(m[1]) || m[1],
        line: null,
        message: `Config file missing: ${m[1]}`,
        category: "config_missing",
      }),
    },
  ];

  for (const { regex, extract } of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(log)) !== null) {
      const err = extract(match);
      if (err) {
        const key = `${err.category}:${err.file}:${err.message.slice(0, 80)}`;
        if (!seen.has(key)) {
          seen.add(key);
          errors.push(err);
        }
      }
    }
  }

  if (errors.length === 0 && /(?:FAIL|ERROR|exit code [1-9]|Build failed)/i.test(log)) {
    errors.push({
      errorType: "unknown_build_failure",
      file: "unknown",
      line: null,
      message: "Build failed with unrecognized error pattern",
      category: "unknown",
    });
  }

  return errors;
}

// ═══════════════════════════════════════════════
// STRUCTURAL PATCH GENERATOR
// ═══════════════════════════════════════════════

function generateStructuralPatches(errors: BuildError[]): FilePatch[] {
  const patches: FilePatch[] = [];
  const patchedPaths = new Set<string>();

  for (const err of errors) {
    if (patchedPaths.has(err.file)) continue;

    switch (err.category) {
      case "entrypoint":
        if (!patchedPaths.has("src/main.tsx")) {
          patches.push({
            path: "src/main.tsx",
            content: `import React from "react"\nimport ReactDOM from "react-dom/client"\nimport App from "./App"\nimport "./index.css"\n\nReactDOM.createRoot(document.getElementById("root")!).render(\n  <React.StrictMode>\n    <App />\n  </React.StrictMode>\n)\n`,
            reason: "fix: create missing entrypoint src/main.tsx",
          });
          patchedPaths.add("src/main.tsx");
        }
        if (!patchedPaths.has("src/App.tsx")) {
          patches.push({
            path: "src/App.tsx",
            content: `function App() {\n  return (\n    <div style={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: "100vh" }}>\n      <h1>App</h1>\n    </div>\n  )\n}\n\nexport default App\n`,
            reason: "fix: create missing App.tsx",
          });
          patchedPaths.add("src/App.tsx");
        }
        break;

      case "config_missing":
        if (err.file.includes("vite.config") && !patchedPaths.has("vite.config.ts")) {
          patches.push({
            path: "vite.config.ts",
            content: `import { defineConfig } from "vite"\nimport react from "@vitejs/plugin-react-swc"\nimport path from "path"\n\nexport default defineConfig({\n  plugins: [react()],\n  resolve: {\n    alias: { "@": path.resolve(__dirname, "./src") },\n    extensions: [".mjs", ".js", ".ts", ".jsx", ".tsx", ".json"],\n  },\n})\n`,
            reason: "fix: create missing vite.config.ts",
          });
          patchedPaths.add("vite.config.ts");
        }
        if (err.file.includes("tsconfig") && !patchedPaths.has("tsconfig.json")) {
          patches.push({
            path: "tsconfig.json",
            content: JSON.stringify({
              compilerOptions: {
                target: "ES2020", useDefineForClassFields: true,
                lib: ["ES2020", "DOM", "DOM.Iterable"],
                module: "ESNext", skipLibCheck: true, moduleResolution: "bundler",
                allowImportingTsExtensions: true, isolatedModules: true,
                moduleDetection: "force", noEmit: true, jsx: "react-jsx",
                strict: true, baseUrl: ".", paths: { "@/*": ["./src/*"] },
              },
              include: ["src"],
            }, null, 2) + "\n",
            reason: "fix: create missing tsconfig.json",
          });
          patchedPaths.add("tsconfig.json");
        }
        break;

      case "dependency":
        // Dependencies will be handled by AI patches or package.json repair
        break;

      case "syntax_error":
        // Handled by AI contextual repair with full file context (never overwrite with a JSX stub)
        break;
    }
  }

  return patches;
}

// ═══════════════════════════════════════════════
// GITHUB HELPERS
// ═══════════════════════════════════════════════

async function getGitHubFileContent(
  ghHeaders: Record<string, string>,
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
): Promise<string | null> {
  try {
    const resp = await fetch(
      `${GITHUB_API}/repos/${owner}/${repo}/contents/${filePath}?ref=${branch}`,
      { headers: ghHeaders },
    );
    if (!resp.ok) { await resp.text(); return null; }
    const data = await resp.json();
    return data.content ? base64ToUtf8(data.content) : null;
  } catch { return null; }
}

async function atomicCommit(
  ghHeaders: Record<string, string>,
  owner: string,
  repo: string,
  branch: string,
  patches: FilePatch[],
  attempt: number,
): Promise<{ sha: string; files: string[] }> {
  // Get base SHA
  const refResp = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/ref/heads/${branch}`,
    { headers: ghHeaders },
  );
  if (!refResp.ok) {
    await refResp.text().catch(() => {});
    throw new Error(`Branch '${branch}' not found`);
  }
  const refData = await refResp.json();
  const baseSha = refData.object.sha;

  // Get base tree
  const baseCommitResp = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/commits/${baseSha}`,
    { headers: ghHeaders },
  );
  if (!baseCommitResp.ok) {
    await baseCommitResp.text().catch(() => {});
    throw new Error("Failed to get base commit");
  }
  const baseCommit = await baseCommitResp.json();

  // Create blobs
  const blobResults = await Promise.allSettled(
    patches.map(async (patch) => {
      const blobResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/git/blobs`,
        {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify({ content: patch.content, encoding: "utf-8" }),
        },
      );
      if (!blobResp.ok) throw new Error(`Blob failed: ${await blobResp.text()}`);
      return { path: patch.path, sha: (await blobResp.json()).sha };
    }),
  );

  const treeItems: Array<{ path: string; mode: string; type: string; sha: string }> = [];
  const committedFiles: string[] = [];
  for (let i = 0; i < blobResults.length; i++) {
    const r = blobResults[i];
    if (r.status === "fulfilled") {
      treeItems.push({ path: r.value.path, mode: "100644", type: "blob", sha: r.value.sha });
      committedFiles.push(patches[i].path);
    }
  }

  if (treeItems.length === 0) throw new Error("All blob creations failed");

  // Create tree
  const treeResp = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/trees`,
    { method: "POST", headers: ghHeaders, body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: treeItems }) },
  );
  if (!treeResp.ok) throw new Error(`Tree failed: ${await treeResp.text()}`);
  const newTree = await treeResp.json();

  // Commit
  const commitMsg = `fix(build-repair): autonomous repair [attempt ${attempt}/${MAX_ATTEMPTS}]\n\n${patches.map(p => `- ${p.reason}`).join("\n")}\n\nAxionOS Autonomous Build Repair Engine`;
  const commitResp = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/commits`,
    { method: "POST", headers: ghHeaders, body: JSON.stringify({ message: commitMsg, tree: newTree.sha, parents: [baseSha] }) },
  );
  if (!commitResp.ok) throw new Error(`Commit failed: ${await commitResp.text()}`);
  const newCommit = await commitResp.json();

  // Update ref (fast-forward only; never force-push over concurrent commits)
  const updateResp = await fetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/refs/heads/${branch}`,
    { method: "PATCH", headers: ghHeaders, body: JSON.stringify({ sha: newCommit.sha, force: false }) },
  );
  if (!updateResp.ok) throw new Error(`Ref update failed: ${await updateResp.text()}`);
  await updateResp.text().catch(() => {});

  return { sha: newCommit.sha, files: committedFiles };
}

// ═══════════════════════════════════════════════
// DIRECT MODE HELPERS (NO GITHUB REQUIRED — PHASE 4C)
// ═══════════════════════════════════════════════

interface DirectFileRecord {
  artifactId?: string;
  artifactStatus?: string;
  rawOutput?: Record<string, unknown> | null;
  subtaskId?: string;
  content: string;
}

const NODE_BUILTINS = new Set([
  "react", "react-dom", "path", "fs", "os", "crypto", "url",
  "stream", "buffer", "events", "util", "http", "https",
  "node:path", "node:fs", "node:os", "node:crypto", "vite/client",
]);

function extractNpmPackageName(specifier: string | undefined): string | null {
  if (!specifier) return null;
  const trimmed = specifier.trim();
  if (
    !trimmed ||
    trimmed.startsWith(".") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("@/") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("virtual:") ||
    trimmed.startsWith("node:")
  ) {
    return null;
  }
  const pkgName = trimmed.startsWith("@")
    ? trimmed.split("/").slice(0, 2).join("/")
    : trimmed.split("/")[0];
  if (!pkgName || NODE_BUILTINS.has(pkgName)) return null;
  if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(pkgName)) return null;
  return pkgName;
}

function resolveDirectFilePath(
  rawPath: string,
  fileMap: Map<string, DirectFileRecord>,
): string | null {
  const norm = normalizeRepairFilePath(rawPath);
  if (!norm) return null;
  if (fileMap.has(norm)) return norm;

  // Match suffix if compiler printed a prefixed directory path
  for (const key of fileMap.keys()) {
    if (norm.endsWith(`/${key}`) || key.endsWith(`/${norm}`)) {
      return key;
    }
  }
  return null;
}

async function loadDirectInitiativeFiles(
  serviceClient: SupabaseClient,
  ctx: PipelineContext,
): Promise<{ fileMap: Map<string, DirectFileRecord>; hasApprovedArtifacts: boolean }> {
  // 1. Load stories → phases → subtasks (guard empty arrays before .in())
  const { data: stories } = await serviceClient
    .from("stories")
    .select("id")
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
            .select("id, file_path, output")
            .in("phase_id", phaseIds)
        ).data || []
      : [];

  const subtaskById = new Map<string, { file_path: string | null; output: string | null }>();
  const subtaskIdByPath = new Map<string, string>();
  for (const st of subtasks) {
    const normPath = normalizeRepairFilePath(st.file_path);
    subtaskById.set(st.id, {
      file_path: normPath || null,
      output: typeof st.output === "string" ? st.output : null,
    });
    if (normPath && !subtaskIdByPath.has(normPath)) {
      subtaskIdByPath.set(normPath, st.id);
    }
  }

  // 2. Load org + initiative scoped agent_outputs
  const { data: outputs } = await serviceClient
    .from("agent_outputs")
    .select("id, raw_output, status, subtask_id")
    .eq("organization_id", ctx.organizationId)
    .eq("initiative_id", ctx.initiativeId);

  const artifactRows = (outputs || []) as Array<{
    id: string;
    raw_output: unknown;
    status: string;
    subtask_id: string | null;
  }>;

  const hasApprovedArtifacts = artifactRows.some((a) => a.status === "approved");
  const fileMap = new Map<string, DirectFileRecord>();

  // Priority: approved artifacts first, then other non-rejected, then rejected only as last resort
  const sortedArtifacts = [...artifactRows].sort((a, b) => {
    const rank = (s: string) => (s === "approved" ? 0 : s !== "rejected" ? 1 : 2);
    return rank(a.status) - rank(b.status);
  });

  for (const art of sortedArtifacts) {
    if (art.status === "rejected") continue;
    const raw = art.raw_output as Record<string, unknown> | string | null;
    const si = art.subtask_id ? subtaskById.get(art.subtask_id) : undefined;
    const rawPath =
      (typeof raw === "object" && raw !== null
        ? (typeof raw.file_path === "string"
            ? raw.file_path
            : typeof raw.path === "string"
              ? raw.path
              : typeof raw.filePath === "string"
                ? raw.filePath
                : null)
        : null) || si?.file_path;

    const normPath = normalizeRepairFilePath(rawPath);
    if (!normPath || fileMap.has(normPath)) continue;

    const content =
      (typeof raw === "object" && raw !== null && typeof raw.content === "string"
        ? raw.content
        : null) ||
      (typeof raw === "object" && raw !== null && typeof raw.text === "string" ? raw.text : null) ||
      (typeof raw === "string" ? raw : null) ||
      si?.output ||
      "";

    if (!content || content === "{}") continue;

    fileMap.set(normPath, {
      artifactId: art.id,
      artifactStatus: art.status,
      rawOutput: typeof raw === "object" && raw !== null ? raw : null,
      subtaskId: art.subtask_id || subtaskIdByPath.get(normPath),
      content,
    });
  }

  // 3. Fallback: include story_subtasks that have direct code output without an agent_outputs row
  for (const st of subtasks) {
    const normPath = normalizeRepairFilePath(st.file_path);
    if (!normPath || fileMap.has(normPath)) continue;
    if (typeof st.output === "string" && st.output.trim().length > 0) {
      fileMap.set(normPath, {
        subtaskId: st.id,
        content: st.output,
      });
    }
  }

  return { fileMap, hasApprovedArtifacts };
}

function buildDirectPackageJsonPatch(
  errors: BuildError[],
  fileMap: Map<string, DirectFileRecord>,
): { patch: FilePatch | null; resolvedPackages: Set<string> } {
  const resolvedPackages = new Set<string>();
  const pkgRecord = fileMap.get("package.json");
  if (!pkgRecord) return { patch: null, resolvedPackages };

  const missingFromErrors = new Set<string>();
  for (const err of errors) {
    const fromModule = extractNpmPackageName(err.missingModule);
    if (fromModule) missingFromErrors.add(fromModule);
    const fromImport = extractNpmPackageName(err.missingImport);
    if (fromImport) missingFromErrors.add(fromImport);
  }

  const allSourceFiles = Array.from(fileMap.entries()).map(([path, rec]) => ({
    path,
    content: rec.content,
  }));
  const { missing: missingFromImports } = detectMissingDependencies(allSourceFiles, pkgRecord.content);
  for (const dep of missingFromImports) {
    const pkg = extractNpmPackageName(dep);
    if (pkg) missingFromErrors.add(pkg);
  }

  const missingList = Array.from(missingFromErrors);
  if (missingList.length === 0) {
    const sanitized = sanitizePackageJson(pkgRecord.content);
    if (sanitized !== pkgRecord.content) {
      return {
        patch: {
          path: "package.json",
          content: sanitized,
          reason: "fix: sanitize package.json dependencies and scripts",
        },
        resolvedPackages,
      };
    }
    return { patch: null, resolvedPackages };
  }

  const fixed = sanitizePackageJson(autoFixMissingDependencies(pkgRecord.content, missingList));
  if (fixed === pkgRecord.content) {
    return { patch: null, resolvedPackages };
  }

  try {
    const parsed = JSON.parse(fixed);
    const allDeps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
    for (const dep of missingList) {
      if (allDeps[dep]) resolvedPackages.add(dep);
    }
  } catch {
    return { patch: null, resolvedPackages };
  }

  return {
    patch: {
      path: "package.json",
      content: fixed,
      reason: `fix: add missing dependencies to package.json (${Array.from(resolvedPackages).join(", ") || missingList.join(", ")})`,
    },
    resolvedPackages,
  };
}

async function persistDirectPatches(
  serviceClient: SupabaseClient,
  ctx: PipelineContext,
  initiative: Record<string, any>,
  patches: FilePatch[],
  fileMap: Map<string, DirectFileRecord>,
  hasApprovedArtifacts: boolean,
): Promise<{ persistedFiles: string[]; persistedOutputIds: string[] }> {
  const persistedFiles: string[] = [];
  const persistedOutputIds: string[] = [];
  const now = new Date().toISOString();

  for (const patch of patches) {
    const normPath = normalizeRepairFilePath(patch.path);
    if (!normPath || !patch.content.trim()) continue;

    let finalContent = patch.content;
    if (normPath === "package.json") {
      try {
        JSON.parse(finalContent);
      } catch {
        console.warn("[autonomous-build-repair] Skipping invalid JSON patch for package.json");
        continue;
      }
      finalContent = sanitizePackageJson(finalContent);
    }

    const existing = fileMap.get(normPath);
    if (existing?.artifactId) {
      const mergedRawOutput: Record<string, unknown> = {
        ...(existing.rawOutput && typeof existing.rawOutput === "object" ? existing.rawOutput : {}),
        file_path: normPath,
        content: finalContent,
        ...(existing.rawOutput && typeof existing.rawOutput.text === "string"
          ? { text: finalContent }
          : {}),
        last_repaired_at: now,
        last_repair_reason: patch.reason,
      };
      const nextStatus = existing.artifactStatus === "approved" ? "approved" : "pending_review";

      const { error: updErr } = await serviceClient
        .from("agent_outputs")
        .update({
          raw_output: mergedRawOutput,
          status: nextStatus,
          updated_at: now,
        })
        .eq("id", existing.artifactId)
        .eq("organization_id", ctx.organizationId);

      if (updErr) {
        console.error(`[autonomous-build-repair] Failed updating agent_outputs (${normPath}):`, updErr.message);
        continue;
      }

      persistedOutputIds.push(existing.artifactId);
      persistedFiles.push(normPath);

      if (existing.subtaskId) {
        await serviceClient
          .from("story_subtasks")
          .update({ output: finalContent })
          .eq("id", existing.subtaskId);
      }

      await pipelineLog(
        ctx,
        "build_repair_artifact_updated",
        `✅ Direct repair persisted ${normPath} (status: ${nextStatus})`,
      );
    } else {
      const insertStatus = hasApprovedArtifacts ? "approved" : "pending_review";
      const { data: inserted, error: insErr } = await serviceClient
        .from("agent_outputs")
        .insert({
          organization_id: ctx.organizationId,
          initiative_id: ctx.initiativeId,
          workspace_id: initiative.workspace_id || null,
          subtask_id: existing?.subtaskId || null,
          type: "code",
          status: insertStatus,
          summary: `Auto-repaired: ${normPath} (${patch.reason})`.slice(0, 500),
          raw_output: {
            file_path: normPath,
            content: finalContent,
            last_repaired_at: now,
            last_repair_reason: patch.reason,
          },
        })
        .select("id")
        .single();

      if (insErr) {
        console.error(`[autonomous-build-repair] Failed inserting agent_outputs (${normPath}):`, insErr.message);
        continue;
      }

      if (inserted?.id) persistedOutputIds.push(inserted.id);
      persistedFiles.push(normPath);

      if (existing?.subtaskId) {
        await serviceClient
          .from("story_subtasks")
          .update({ output: finalContent })
          .eq("id", existing.subtaskId);
      }

      await pipelineLog(
        ctx,
        "build_repair_artifact_created",
        `✅ Direct repair created artifact for ${normPath} (status: ${insertStatus})`,
      );
    }
  }

  if (persistedOutputIds.length > 0) {
    const { data: codeArts } = await serviceClient
      .from("code_artifacts")
      .select("id, output_id")
      .in("output_id", persistedOutputIds);

    if (codeArts && codeArts.length > 0) {
      for (const ca of codeArts) {
        await serviceClient
          .from("code_artifacts")
          .update({ build_status: "repaired", test_status: "pending" })
          .eq("id", ca.id);
      }
    }
  }

  return { persistedFiles, persistedOutputIds };
}

async function triggerDirectRedeploy(
  ctx: PipelineContext,
  deployTarget = "vercel",
): Promise<{ triggered: boolean; deploymentId: string | null; deployUrl: string | null; error?: string }> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim() || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return {
      triggered: false,
      deploymentId: null,
      deployUrl: null,
      error: "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Redeploy request timed out after 30s", "TimeoutError"));
  }, 30_000);

  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/initiative-deploy-engine`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "x-system-user-id": SYSTEM_USER_ID,
      },
      body: JSON.stringify({
        initiativeId: ctx.initiativeId,
        organizationId: ctx.organizationId,
        userId: SYSTEM_USER_ID,
        deploy_mode: "direct",
        deploy_target: deployTarget,
      }),
      signal: controller.signal,
    });

    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return {
        triggered: false,
        deploymentId: null,
        deployUrl: null,
        error: `initiative-deploy-engine returned ${res.status}: ${text.slice(0, 300)}`,
      };
    }

    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text);
    } catch {
      // ignore non-json response
    }

    return {
      triggered: true,
      deploymentId: typeof data.deployment_id === "string" ? data.deployment_id : null,
      deployUrl: typeof data.deploy_url === "string" ? data.deploy_url : null,
    };
  } catch (err: any) {
    return {
      triggered: false,
      deploymentId: null,
      deployUrl: null,
      error: err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

// ═══════════════════════════════════════════════
// MAIN HANDLER
// ═══════════════════════════════════════════════

Deno.serve(async (req) => {
  const result = await bootstrapPipeline(req, "autonomous-build-repair");
  if (result instanceof Response) return result;
  const { initiative, ctx, serviceClient, body, apiKey: bootstrapApiKey } = result;

  const repairMode: "direct" | "github" =
    body.mode === "direct" || (!body.mode && initiative.deploy_mode === "direct" && !initiative.repo_url)
      ? "direct"
      : "github";
  const attempt = Math.max(1, Number(body.attempt) || 1);
  const buildLog = typeof body.build_log === "string" ? body.build_log : "";

  const jobId = await createJob(ctx, "autonomous_build_repair", { attempt, mode: repairMode });
  let jobFinalized = false;
  const startTime = Date.now();
  let errors: BuildError[] = [];

  try {
    // Stop condition (checked BEFORE any clamping so attempt > MAX_ATTEMPTS terminates)
    if (attempt > MAX_ATTEMPTS) {
      await pipelineLog(ctx, "build_repair_max_attempts",
        `⛔ Build Repair atingiu ${MAX_ATTEMPTS} tentativas. Intervenção manual necessária.`);
      if (jobId) {
        await failJob(ctx, jobId, `Max attempts (${MAX_ATTEMPTS}) reached`);
        jobFinalized = true;
      }
      await updateInitiative(ctx, { stage_status: "repair_failed" });
      return jsonResponse({ success: false, mode: repairMode, message: "Max repair attempts reached", attempt }, 200, req);
    }

    // ── 1. Load build log from request body or initiative ──
    let effectiveLog = buildLog;
    if (!effectiveLog) {
      const progress = (initiative.execution_progress || {}) as any;
      effectiveLog = progress.ci_build_log || progress.deploy_error || progress.build_log || "";
    }
    if (!effectiveLog && Array.isArray(initiative.deploy_build_logs) && initiative.deploy_build_logs.length > 0) {
      effectiveLog = (initiative.deploy_build_logs as Array<unknown>)
        .map((entry) => {
          if (typeof entry === "string") return entry;
          if (entry && typeof entry === "object" && typeof (entry as { text?: unknown }).text === "string") {
            return (entry as { text: string }).text;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
    }
    if (!effectiveLog && typeof initiative.deploy_error_message === "string") {
      effectiveLog = initiative.deploy_error_message;
    }

    if (!effectiveLog || !effectiveLog.trim()) {
      await pipelineLog(ctx, "build_repair_no_log", "⚠️ No build log available — skipping repair");
      if (jobId) {
        await failJob(ctx, jobId, "no_build_log");
        jobFinalized = true;
      }
      return jsonResponse({
        success: false,
        skipped: true,
        mode: repairMode,
        reason: "no_build_log",
        message: "No build log to analyze",
      }, 400, req);
    }

    await updateInitiative(ctx, { stage_status: "repairing_build" });
    await pipelineLog(
      ctx,
      "build_repair_start",
      `🔧 Autonomous Build Repair (${repairMode}) — Tentativa ${attempt}/${MAX_ATTEMPTS}`,
    );

    // ── 2. Classify errors + security matcher scan ──
    await pipelineLog(ctx, "build_repair_classify", "📋 Classifying build errors...");
    errors = classifyBuildErrors(effectiveLog);

    // Security matcher: scan build log for secrets, auth failures, cross-tenant leaks
    const repairMatchInput: MatchInput = { status_code: 200, body: effectiveLog.slice(0, 15000) };
    const repairSecReport = evaluateSecurityRules(PIPELINE_SECURITY_RULES, repairMatchInput);
    if (!repairSecReport.passed) {
      const logEntry = buildMatcherLogEntry("autonomous-build-repair", repairSecReport);
      await pipelineLog(ctx, "security_matcher_flagged",
        `⚠️ Security matcher flagged build log: ${logEntry.matched_rule_ids.join(", ")}`,
        logEntry as unknown as Record<string, unknown>);
    }

    await pipelineLog(ctx, "build_repair_errors",
      `Found ${errors.length} errors: ${[...new Set(errors.map(e => e.category))].join(", ")}`,
      { errors: errors.slice(0, 20), mode: repairMode });

    // Record errors in project_errors
    for (const err of errors.slice(0, 30)) {
      await recordError(ctx, err.message, err.category, err.file,
        `Build repair: ${err.errorType}`, `Attempt ${attempt}`);
    }

    // ── 3. Adaptive Repair Routing (Sprint 9) ──
    await pipelineLog(ctx, "build_repair_routing", "🧭 Adaptive routing: selecting best repair strategy...");

    const primaryCategory = errors[0]?.category || "unknown";
    const primarySignature = normalizeErrorSignature(errors[0]?.message || "unknown");
    let routingDecision: { selected_strategy: string; confidence_score: number; decision_source: string; strategy_rankings: any[] } | null = null;

    try {
      // Query strategy effectiveness
      const { data: effectiveness } = await serviceClient
        .from("strategy_effectiveness")
        .select("*")
        .eq("organization_id", ctx.organizationId)
        .eq("error_category", primaryCategory)
        .gt("attempts_total", 0)
        .order("success_rate", { ascending: false })
        .limit(10);

      // Query error patterns
      const { data: patterns } = await serviceClient
        .from("error_patterns")
        .select("successful_strategies, failed_strategies, success_rate, confidence_score")
        .eq("organization_id", ctx.organizationId)
        .eq("error_category", primaryCategory)
        .order("frequency", { ascending: false })
        .limit(5);

      type RoutingRanking = { strategy_id: string; score: number; success_rate: number; source: string };
      const rankings: RoutingRanking[] = [];
      let decisionSource = "static_map";

      // Layer 1: Strategy effectiveness
      if (effectiveness && effectiveness.length > 0) {
        decisionSource = "strategy_effectiveness";
        for (const eff of effectiveness) {
          const daysSinceLast = eff.last_used_at
            ? (Date.now() - new Date(eff.last_used_at).getTime()) / 86400000 : 30;
          const recency = Math.max(0, 1 - daysSinceLast / 30);
          const score = (Number(eff.success_rate) * 0.5) + (recency * 0.2) + 0.2 + (Number(eff.confidence_score || 0) * 0.1);
          rankings.push({ strategy_id: eff.repair_strategy, score, success_rate: Number(eff.success_rate), source: "strategy_effectiveness" });
        }
      }

      // Layer 2: Pattern library
      if (patterns && patterns.length > 0) {
        if (rankings.length === 0) decisionSource = "pattern_library";
        for (const p of patterns) {
          for (const s of ((p.successful_strategies || []) as string[])) {
            if (!rankings.some(r => r.strategy_id === s)) {
              rankings.push({ strategy_id: s, score: Number(p.success_rate) * 0.5 + 0.2, success_rate: Number(p.success_rate), source: "pattern_library" });
            }
          }
        }
      }

      rankings.sort((a, b) => b.score - a.score);
      const selected = rankings[0]?.strategy_id || "ai_contextual_patch";
      const confidence = rankings[0]?.score || 0.3;

      routingDecision = { selected_strategy: selected, confidence_score: confidence, decision_source: decisionSource, strategy_rankings: rankings.slice(0, 5) };

      // Persist routing log
      await serviceClient.from("repair_routing_log").insert({
        initiative_id: ctx.initiativeId,
        organization_id: ctx.organizationId,
        error_category: primaryCategory,
        error_signature: primarySignature,
        pipeline_stage: "autonomous_build_repair",
        selected_strategy: selected,
        strategy_rankings: rankings.slice(0, 10),
        confidence_score: confidence,
        decision_source: decisionSource,
      });

      await pipelineLog(ctx, "build_repair_routed",
        `🧭 Strategy: ${selected} (${(confidence * 100).toFixed(0)}% confidence, source: ${decisionSource})`,
        { routing: routingDecision });

    } catch (routingErr) {
      console.error("Routing error (using fallback):", routingErr);
      routingDecision = { selected_strategy: "ai_contextual_patch", confidence_score: 0.3, decision_source: "fallback", strategy_rankings: [] };
    }

    // ══════════════════════════════════════════════════
    //  MODE A: DIRECT ARTIFACT REPAIR (NO GITHUB REQUIRED — PHASE 4C)
    // ══════════════════════════════════════════════════
    if (repairMode === "direct") {
      const { fileMap, hasApprovedArtifacts } = await loadDirectInitiativeFiles(serviceClient, ctx);

      if (fileMap.size === 0) {
        await pipelineLog(ctx, "build_repair_no_files", "⚠️ No source artifacts found in Supabase for direct repair");
        if (jobId) {
          await failJob(ctx, jobId, "No source artifacts found for direct repair");
          jobFinalized = true;
        }
        await updateInitiative(ctx, { stage_status: "repair_failed" });
        return jsonResponse(
          { success: false, mode: "direct", message: "No source files found to repair", attempt },
          200,
          req,
        );
      }

      // 1. Deterministic package.json dependency fix
      const { patch: depPatch, resolvedPackages } = buildDirectPackageJsonPatch(errors, fileMap);

      // 2. Structural patches ONLY for genuinely missing files (never overwrite existing user code with a stub)
      const structuralPatches = generateStructuralPatches(errors).filter(
        (p) => !fileMap.has(normalizeRepairFilePath(p.path)),
      );

      // 3. AI contextual patches for remaining build/code/TS/import/syntax/dependency errors
      const aiCandidateErrors = errors.filter((e) => {
        if (e.category === "dependency") {
          const pkg = extractNpmPackageName(e.missingModule || e.missingImport);
          return !pkg || !resolvedPackages.has(pkg);
        }
        return ["typescript", "build", "import", "syntax_error", "unknown", "config_missing"].includes(e.category);
      });

      let aiPatches: FilePatch[] = [];
      let totalTokens = 0;
      let totalCost = 0;

      if (aiCandidateErrors.length > 0) {
        const affectedPaths = new Set<string>();
        for (const err of aiCandidateErrors) {
          if (err.file && err.file !== "unknown") {
            const resolved = resolveDirectFilePath(err.file, fileMap);
            if (resolved) affectedPaths.add(resolved);
          }
        }

        // If error did not pinpoint files cleanly, include core project files for context
        if (affectedPaths.size === 0) {
          for (const coreFile of [
            "package.json",
            "vite.config.ts",
            "tsconfig.json",
            "src/main.tsx",
            "src/App.tsx",
            "index.html",
          ]) {
            if (fileMap.has(coreFile)) affectedPaths.add(coreFile);
          }
        }

        const fileContents: Record<string, string> = {};
        const skippedLargeFiles = new Set<string>();

        for (const filePath of Array.from(affectedPaths).slice(0, 10)) {
          const rec = fileMap.get(filePath);
          if (!rec) continue;
          if (rec.content.length > MAX_AI_REPAIR_FILE_CHARS) {
            skippedLargeFiles.add(filePath);
            console.warn(
              `Skipping direct AI repair for ${filePath}: ${rec.content.length} chars exceeds ${MAX_AI_REPAIR_FILE_CHARS} limit`,
            );
          } else {
            fileContents[filePath] = rec.content;
          }
        }

        if (skippedLargeFiles.size > 0) {
          await pipelineLog(
            ctx,
            "build_repair_skipped_large_files",
            `⚠️ Skipped ${skippedLargeFiles.size} file(s) exceeding ${MAX_AI_REPAIR_FILE_CHARS} chars to avoid truncation`,
            { files: [...skippedLargeFiles], mode: "direct" },
          );
        }

        const repairableErrors = aiCandidateErrors.filter((e) => {
          const resolved = resolveDirectFilePath(e.file, fileMap) || e.file;
          return !skippedLargeFiles.has(resolved);
        });

        if (repairableErrors.length > 0 && Object.keys(fileContents).length > 0) {
          const brainContext = await generateBrainContext(ctx);
          const apiKey = bootstrapApiKey || Deno.env.get("LOVABLE_API_KEY") || "";
          const availablePathsList = Array.from(fileMap.keys()).slice(0, 80).join(", ");

          const fixResult = await callAI(
            apiKey,
            `You are the AxionOS Autonomous Build Repair Agent. Fix build errors so the Vite + React + TypeScript project compiles cleanly on Vercel.

RULES:
- Return ONLY valid JSON
- Fix ONLY the build errors listed — do NOT refactor unrelated logic or replace files with stub/placeholder components
- Each patch MUST contain the complete fixed file content (never truncate or use "// ...rest")
- Ensure all relative and package imports resolve against the available project files or package.json

Return format:
{
  "patches": [
    { "path": "src/file.tsx", "content": "...complete fixed file...", "reason": "fix: description" }
  ]
}`,
            `## Build Errors (${repairableErrors.length}):
${repairableErrors.map((e) => `- [${e.category}] ${e.file}:${e.line || "?"} — ${e.message}`).join("\n")}

## Raw Build Log Excerpt:
\`\`\`
${effectiveLog.slice(-4000)}
\`\`\`

## Available Project Files (${fileMap.size}):
${availablePathsList}

## File Contents:
${Object.entries(fileContents)
  .map(([path, code]) => `### ${path}\n\`\`\`\n${code}\n\`\`\``)
  .join("\n\n")}

## Project Context:
${brainContext.slice(0, 2000)}`,
            true,
            3,
            false,
            "autonomous_build_repair",
            ctx.organizationId,
            ctx.initiativeId,
            true,
          );
          totalTokens += fixResult.tokens;
          totalCost += fixResult.costUsd;

          const parsedFix = safeParseAIJson<{
            patches?: Array<{ path?: string; content?: string; reason?: string }>;
          }>(fixResult.content);

          if (parsedFix.ok) {
            aiPatches = (parsedFix.data?.patches || [])
              .filter((p): p is { path: string; content: string; reason?: string } => {
                if (typeof p?.path !== "string" || typeof p?.content !== "string") return false;
                const norm = normalizeRepairFilePath(p.path);
                if (!norm || p.content.trim().length === 0) return false;
                if (skippedLargeFiles.has(norm)) return false;
                return true;
              })
              .map((p) => {
                const norm = normalizeRepairFilePath(p.path);
                return {
                  path: norm,
                  content: p.content,
                  reason: p.reason || `fix: resolve build error in ${norm}`,
                };
              });
          } else {
            console.error("Failed to parse direct AI fix response:", parsedFix.error);
          }
        }
      }

      // Merge patches: deterministic package.json + structural (missing only) + AI patches
      const allPatches: FilePatch[] = [];
      const patchedPaths = new Set<string>();

      if (depPatch) {
        allPatches.push(depPatch);
        patchedPaths.add(depPatch.path);
      }
      for (const sp of structuralPatches) {
        const norm = normalizeRepairFilePath(sp.path);
        if (norm && !patchedPaths.has(norm)) {
          allPatches.push({ ...sp, path: norm });
          patchedPaths.add(norm);
        }
      }
      for (const ap of aiPatches) {
        if (!patchedPaths.has(ap.path)) {
          allPatches.push(ap);
          patchedPaths.add(ap.path);
        }
      }

      if (allPatches.length === 0) {
        await pipelineLog(ctx, "build_repair_no_patches", "⚠️ No direct patches generated — manual intervention needed");
        if (jobId) {
          await failJob(ctx, jobId, "No direct patches generated");
          jobFinalized = true;
        }
        await updateInitiative(ctx, { stage_status: "repair_failed" });
        return jsonResponse(
          { success: false, mode: "direct", message: "No patches generated", errors: errors.length, attempt },
          200,
          req,
        );
      }

      // 4. Persist patches directly to agent_outputs + story_subtasks
      await pipelineLog(ctx, "build_repair_apply", `📦 Persisting ${allPatches.length} direct patches to Supabase...`);
      const { persistedFiles } = await persistDirectPatches(
        serviceClient,
        ctx,
        initiative,
        allPatches,
        fileMap,
        hasApprovedArtifacts,
      );

      if (persistedFiles.length === 0) {
        await pipelineLog(ctx, "build_repair_persist_failed", "⚠️ No patches could be persisted to Supabase");
        if (jobId) {
          await failJob(ctx, jobId, "Failed to persist repair patches");
          jobFinalized = true;
        }
        await updateInitiative(ctx, { stage_status: "repair_failed" });
        return jsonResponse(
          { success: false, mode: "direct", message: "Failed to persist repair patches", attempt },
          200,
          req,
        );
      }

      // 5. Record repair attempts + evidence
      const repairAttempts: RepairAttempt[] = allPatches
        .filter((p) => persistedFiles.includes(p.path))
        .map((p) => ({
          attempt,
          error_type: errors.find((e) => e.file === p.path)?.errorType || "direct_repair",
          file: p.path,
          fix_applied: p.reason,
          build_status: "pending" as const,
        }));

      const errorCategories = [...new Set(errors.map((e) => e.category))];
      for (const cat of errorCategories) {
        const catErrors = errors.filter((e) => e.category === cat);
        const catPatches = allPatches.filter(
          (p) => persistedFiles.includes(p.path) && (catErrors.some((e) => e.file === p.path) || cat === "dependency" || cat === "entrypoint"),
        );
        await recordRepairEvidence({
          serviceClient,
          initiativeId: ctx.initiativeId,
          organizationId: ctx.organizationId,
          stageName: "autonomous_build_repair",
          jobId: jobId || null,
          rawCategory: cat,
          errorMessage: catErrors.map((e) => e.message).join("; ").slice(0, 500),
          attemptNumber: attempt,
          patchSummary: `[direct:${routingDecision?.decision_source || "static"}] ${catPatches.map((p) => p.reason).join("; ")}`.slice(0, 1000),
          filesTouched: catPatches.map((p) => p.path),
          repairResult: "attempted",
          revalidationStatus: "not_run",
          durationMs: Date.now() - startTime,
        });
      }

      // 6. Store repair report & fix nodes in Project Brain + prevention rules
      await upsertNode(ctx, {
        name: "build_repair_report",
        file_path: "build_repair_report.json",
        node_type: "build_repair_report",
        status: "generated",
        metadata: {
          mode: "direct",
          attempt,
          total_errors: errors.length,
          patches_applied: persistedFiles.length,
          structural_patches: structuralPatches.length,
          dependency_patch: Boolean(depPatch),
          ai_patches: aiPatches.length,
          files_fixed: persistedFiles,
          repair_attempts: repairAttempts,
          error_categories: errorCategories,
          generated_at: new Date().toISOString(),
        },
      });

      for (const patch of allPatches.filter((p) => persistedFiles.includes(p.path))) {
        await upsertNode(ctx, {
          name: `build_fix:${patch.path}`,
          file_path: `build_fixes/${patch.path}`,
          node_type: "build_fix",
          status: "generated",
          metadata: {
            mode: "direct",
            original_error: errors.find((e) => e.file === patch.path)?.message || "direct_repair",
            fix_reason: patch.reason,
            attempt,
          },
        });
      }

      for (const err of errors.slice(0, 10)) {
        await upsertPreventionRule(
          ctx,
          `${err.category}: ${err.errorType}`,
          `Ensure ${err.file} exists and is correct. Error: ${err.message.slice(0, 100)}`,
          "initiative",
        );
      }

      // 7. Transition stage cleanly to build_repaired
      const repairedProgress = {
        ...(initiative.execution_progress || {}),
        build_repair: {
          mode: "direct",
          attempt,
          errors_found: errors.length,
          patches_applied: persistedFiles.length,
          files_fixed: persistedFiles,
          artifacts_updated: persistedFiles.length,
          status: "patch_applied",
          repaired_at: new Date().toISOString(),
        },
      };

      const repairedTransition = await transitionStage(ctx, "build_repaired", {
        execution_progress: repairedProgress,
      });
      if (!repairedTransition.success) {
        await updateInitiative(ctx, {
          stage_status: "build_repaired",
          execution_progress: repairedProgress,
        });
      }

      const durationMs = Date.now() - startTime;
      if (jobId) {
        await completeJob(
          ctx,
          jobId,
          {
            mode: "direct",
            attempt,
            errors_found: errors.length,
            patches_applied: persistedFiles.length,
            files: persistedFiles,
          },
          { model: "routed", costUsd: totalCost, durationMs },
        );
        jobFinalized = true;
      }

      // 8. Optionally trigger managed direct redeploy
      let redeployTriggered = false;
      let redeployDeploymentId: string | null = null;
      let redeployUrl: string | null = null;

      if (body.redeploy_after_repair === true && persistedFiles.length > 0) {
        const redeployResult = await triggerDirectRedeploy(
          ctx,
          typeof initiative.deploy_target === "string" && initiative.deploy_target
            ? initiative.deploy_target
            : "vercel",
        );
        redeployTriggered = redeployResult.triggered;
        redeployDeploymentId = redeployResult.deploymentId;
        redeployUrl = redeployResult.deployUrl;

        await pipelineLog(
          ctx,
          redeployTriggered ? "build_repair_redeploy_triggered" : "build_repair_redeploy_failed",
          redeployTriggered
            ? `🚀 Direct redeploy disparado após auto-repair (${redeployDeploymentId || "pending"})`
            : `⚠️ Redeploy após auto-repair falhou: ${redeployResult.error || "unknown"}`,
          {
            redeploy_triggered: redeployTriggered,
            deployment_id: redeployDeploymentId,
            deploy_url: redeployUrl,
          },
        );
      }

      await pipelineLog(
        ctx,
        "build_repair_complete",
        `🔧 Direct Build Repair attempt ${attempt}: ${persistedFiles.length} file(s) patched.${redeployTriggered ? " Redeploy triggered." : ""}`,
      );

      return jsonResponse(
        {
          success: true,
          mode: "direct",
          attempt,
          max_attempts: MAX_ATTEMPTS,
          errors_found: errors.length,
          patches_applied: persistedFiles.length,
          structural_patches: structuralPatches.length,
          dependency_patch: Boolean(depPatch),
          ai_patches: aiPatches.length,
          files: persistedFiles,
          repair_attempts: repairAttempts,
          redeploy_triggered: redeployTriggered,
          redeploy_deployment_id: redeployDeploymentId,
          redeploy_url: redeployUrl,
          tokens: totalTokens,
        },
        200,
        req,
      );
    }

    // ══════════════════════════════════════════════════
    //  MODE B: GITHUB CI REPAIR PATH (EXISTING FLOW)
    // ══════════════════════════════════════════════════
    const { data: gitConns } = await serviceClient.from("git_connections")
      .select("github_token, repo_owner, repo_name, default_branch")
      .eq("organization_id", ctx.organizationId).eq("status", "active")
      .order("updated_at", { ascending: false }).limit(1);
    const conn = gitConns?.[0];
    const githubToken = await decryptSecret(conn?.github_token);

    if (!githubToken || !conn?.repo_owner || !conn.repo_name) {
      throw new Error("GitHub connection required for Build Repair");
    }

    const ghHeaders = {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    };
    const owner = conn.repo_owner;
    const repo = conn.repo_name;
    const branch = conn.default_branch || "main";

    // ── 5. Generate structural patches ──
    await pipelineLog(ctx, "build_repair_patches", "🩹 Generating structural patches...");
    const structuralPatches = generateStructuralPatches(errors);

    // ── 6. AI patches for code errors ──
    const codeErrors = errors.filter(e =>
      ["typescript", "build", "import", "syntax_error"].includes(e.category)
    );

    let aiPatches: FilePatch[] = [];
    let totalTokens = 0;
    let totalCost = 0;

    if (codeErrors.length > 0) {
      const affectedFiles = [...new Set(codeErrors.map(e => e.file).filter(f => f !== "unknown"))];
      const fileContents: Record<string, string> = {};
      const skippedLargeFiles = new Set<string>();

      await Promise.allSettled(
        affectedFiles.slice(0, 10).map(async (filePath) => {
          const content = await getGitHubFileContent(ghHeaders, owner, repo, branch, filePath);
          if (content !== null) {
            if (content.length > MAX_AI_REPAIR_FILE_CHARS) {
              skippedLargeFiles.add(filePath);
              console.warn(
                `Skipping AI repair for ${filePath}: ${content.length} chars exceeds ${MAX_AI_REPAIR_FILE_CHARS} limit`
              );
            } else {
              fileContents[filePath] = content;
            }
          }
        }),
      );

      if (skippedLargeFiles.size > 0) {
        await pipelineLog(ctx, "build_repair_skipped_large_files",
          `⚠️ Skipped ${skippedLargeFiles.size} file(s) exceeding ${MAX_AI_REPAIR_FILE_CHARS} chars to avoid truncation`,
          { files: [...skippedLargeFiles] });
      }

      const repairableErrors = codeErrors.filter((e) => !skippedLargeFiles.has(e.file));
      if (repairableErrors.length > 0) {
        const brainContext = await generateBrainContext(ctx);
        const apiKey = Deno.env.get("LOVABLE_API_KEY") || "";

        const fixResult = await callAI(apiKey,
          `You are the AxionOS Autonomous Build Repair Agent. Fix code errors to make the project compile.

RULES:
- Return ONLY valid JSON
- Fix ONLY the errors listed — do NOT refactor or add features  
- Each fix must be the complete file content
- Ensure all imports resolve correctly

Return format:
{
  "patches": [
    { "path": "src/file.tsx", "content": "...complete fixed file...", "reason": "fix: description" }
  ]
}`,
          `## Build Errors (${repairableErrors.length}):
${repairableErrors.map(e => `- [${e.category}] ${e.file}:${e.line || "?"} — ${e.message}`).join("\n")}

## File Contents:
${Object.entries(fileContents).map(([path, code]) =>
  `### ${path}\n\`\`\`\n${code}\n\`\`\``
).join("\n\n")}

## Project Context:
${brainContext.slice(0, 2000)}`,
          true,
        );
        totalTokens += fixResult.tokens;
        totalCost += fixResult.costUsd;

        const parsedFix = safeParseAIJson<{ patches?: Array<{ path?: string; content?: string; reason?: string }> }>(
          fixResult.content,
        );
        if (parsedFix.ok) {
          aiPatches = (parsedFix.data?.patches || [])
            .filter((p): p is { path: string; content: string; reason?: string } =>
              typeof p?.path === "string" &&
              p.path.trim().length > 0 &&
              typeof p?.content === "string" &&
              p.content.length > 0 &&
              !skippedLargeFiles.has(p.path.trim())
            )
            .map((p) => ({
              path: p.path.trim(),
              content: p.content,
              reason: p.reason || `fix: resolve build error in ${p.path.trim()}`,
            }));
        } else {
          console.error("Failed to parse AI fix response:", parsedFix.error);
        }
      }
    }

    // Merge patches (structural take priority)
    const allPatches = [...structuralPatches];
    const patchedPaths = new Set(allPatches.map(p => p.path));
    for (const ap of aiPatches) {
      if (!patchedPaths.has(ap.path)) {
        allPatches.push(ap);
        patchedPaths.add(ap.path);
      }
    }

    if (allPatches.length === 0) {
      await pipelineLog(ctx, "build_repair_no_patches", "⚠️ No patches generated — manual intervention needed");
      if (jobId) {
        await failJob(ctx, jobId, "No patches generated");
        jobFinalized = true;
      }
      await updateInitiative(ctx, { stage_status: "repair_failed" });
      return jsonResponse({ success: false, message: "No patches generated", errors: errors.length, attempt }, 200, req);
    }

    // ── 6. Apply patches via atomic commit ──
    await pipelineLog(ctx, "build_repair_apply", `📦 Applying ${allPatches.length} patches...`);
    const commit = await atomicCommit(ghHeaders, owner, repo, branch, allPatches, attempt);

    await pipelineLog(ctx, "build_repair_committed",
      `✅ ${commit.files.length} files committed (${commit.sha.slice(0, 7)})`,
      { commit_sha: commit.sha, files: commit.files });

    // ── 7. Record repair attempts + evidence ──
    const repairAttempts: RepairAttempt[] = allPatches.map(p => ({
      attempt,
      error_type: errors.find(e => e.file === p.path)?.errorType || "structural",
      file: p.path,
      fix_applied: p.reason,
      build_status: "pending" as const,
    }));

    // Persist structured repair evidence for each error class
    const errorCategories = [...new Set(errors.map(e => e.category))];
    for (const cat of errorCategories) {
      const catErrors = errors.filter(e => e.category === cat);
      const catPatches = allPatches.filter(p =>
        catErrors.some(e => e.file === p.path) || cat === "entrypoint"
      );
      await recordRepairEvidence({
        serviceClient,
        initiativeId: ctx.initiativeId,
        organizationId: ctx.organizationId,
        stageName: "autonomous_build_repair",
        jobId: jobId || null,
        rawCategory: cat,
        errorMessage: catErrors.map(e => e.message).join("; ").slice(0, 500),
        attemptNumber: attempt,
        patchSummary: `[${routingDecision?.decision_source || "static"}] ${catPatches.map(p => p.reason).join("; ")}`.slice(0, 1000),
        filesTouched: catPatches.map(p => p.path),
        repairResult: "attempted",
        revalidationStatus: "not_run",
        durationMs: Date.now() - startTime,
      });
    }

    // ── 8. Store repair report in Project Brain ──
    await upsertNode(ctx, {
      name: "build_repair_report",
      file_path: "build_repair_report.json",
      node_type: "build_repair_report",
      status: "generated",
      metadata: {
        attempt,
        total_errors: errors.length,
        patches_applied: allPatches.length,
        structural_patches: structuralPatches.length,
        ai_patches: aiPatches.length,
        commit_sha: commit.sha,
        files_fixed: commit.files,
        repair_attempts: repairAttempts,
        error_categories: [...new Set(errors.map(e => e.category))],
        generated_at: new Date().toISOString(),
      },
    });

    // Store individual fix nodes
    for (const patch of allPatches) {
      await upsertNode(ctx, {
        name: `build_fix:${patch.path}`,
        file_path: `build_fixes/${patch.path}`,
        node_type: "build_fix",
        status: "generated",
        metadata: {
          original_error: errors.find(e => e.file === patch.path)?.message || "structural",
          fix_reason: patch.reason,
          attempt,
          commit_sha: commit.sha,
        },
      });
    }

    // ── 9. Learn prevention rules ──
    for (const err of errors.slice(0, 10)) {
      await upsertPreventionRule(
        ctx,
        `${err.category}: ${err.errorType}`,
        `Ensure ${err.file} exists and is correct. Error: ${err.message.slice(0, 100)}`,
        "initiative",
      );
    }

    // ── 10. Update artifact statuses & sync subtask outputs for fixed files ──
    const fixedPaths = commit.files;
    const fixedOutputIds: string[] = [];
    if (fixedPaths.length > 0) {
      const committedPathSet = new Set(fixedPaths);
      const committedPatches = allPatches.filter((p) => committedPathSet.has(p.path));

      // Find agent_outputs (code artifacts) linked to this initiative whose files were fixed
      // Valid public.output_status enum values: 'draft' | 'pending_review' | 'approved' | 'rejected' | 'deployed'
      const { data: outputs } = await serviceClient
        .from("agent_outputs")
        .select("id, raw_output, status, subtask_id")
        .eq("initiative_id", ctx.initiativeId)
        .in("status", ["draft", "pending_review", "rejected"]);

      if (outputs && outputs.length > 0) {
        for (const output of outputs) {
          const raw = output.raw_output as any;
          const rawPath = raw?.file_path || raw?.path || raw?.filePath || "";
          const filePath = typeof rawPath === "string" ? rawPath.trim().replace(/^\/+/, "") : "";
          if (!filePath) continue;

          const matchedPatch = committedPatches.find((patch) => {
            const fp = patch.path.trim().replace(/^\/+/, "");
            return (
              Boolean(fp) &&
              (fp === filePath || filePath.endsWith(`/${fp}`) || fp.endsWith(`/${filePath}`))
            );
          });

          if (matchedPatch) {
            fixedOutputIds.push(output.id);
            await serviceClient
              .from("agent_outputs")
              .update({ status: "pending_review", updated_at: new Date().toISOString() })
              .eq("id", output.id);

            // Sync fixed file content back to story_subtasks.output when subtask_id matches
            if (output.subtask_id) {
              await serviceClient
                .from("story_subtasks")
                .update({ output: matchedPatch.content })
                .eq("id", output.subtask_id);
            }

            await pipelineLog(ctx, "build_repair_artifact_updated",
              `✅ Artifact ${output.id} status → pending_review (file: ${filePath})`);
          }
        }
      }

      // Also update code_artifacts build_status ONLY for fixedOutputIds
      if (fixedOutputIds.length > 0) {
        const { data: codeArts } = await serviceClient
          .from("code_artifacts")
          .select("id, output_id")
          .in("output_id", fixedOutputIds);

        if (codeArts && codeArts.length > 0) {
          for (const ca of codeArts) {
            await serviceClient
              .from("code_artifacts")
              .update({ build_status: "repaired", test_status: "pending" })
              .eq("id", ca.id);
          }
        }
      }
    }

    // ── 11. Update initiative ──
    await updateInitiative(ctx, {
      stage_status: "build_repaired",
      execution_progress: {
        ...(initiative.execution_progress || {}),
        build_repair: {
          attempt,
          errors_found: errors.length,
          patches_applied: commit.files.length,
          commit_sha: commit.sha,
          files_fixed: commit.files,
          artifacts_updated: fixedPaths.length,
          status: "patch_applied",
          repaired_at: new Date().toISOString(),
        },
      },
    });

    const durationMs = Date.now() - startTime;
    if (jobId) {
      await completeJob(ctx, jobId, {
        attempt,
        errors_found: errors.length,
        patches_applied: commit.files.length,
        commit_sha: commit.sha,
      }, { model: "routed", costUsd: totalCost, durationMs });
      jobFinalized = true;
    }

    await pipelineLog(ctx, "build_repair_complete",
      `🔧 Build Repair attempt ${attempt}: ${commit.files.length} files patched. CI will re-trigger.`);

    return jsonResponse({
      success: true,
      attempt,
      max_attempts: MAX_ATTEMPTS,
      errors_found: errors.length,
      patches_applied: commit.files.length,
      structural_patches: structuralPatches.length,
      ai_patches: aiPatches.length,
      commit_sha: commit.sha,
      files: commit.files,
      repair_attempts: repairAttempts,
    }, 200, req);

  } catch (e) {
    console.error("autonomous-build-repair error:", e);
    if (jobId && !jobFinalized) {
      await failJob(ctx, jobId, e instanceof Error ? e.message : "Unknown error");
    }

    // ── Self-Healing: Canon Retrieval + Architecture Promotion (Phase 8) ──
    try {
      const errorMsg = e instanceof Error ? e.message : "Unknown error";
      const errorCategory = errors?.[0]?.category || "unknown";

      // 1. Extract error pattern
      const errorPattern = {
        error_type: errorCategory,
        message: errorMsg,
        stage: "build_repair",
        attempt,
        errors_found: errors?.length || 0,
      };

      // 2. Query Canon for analogous solutions
      const { data: canonEntries } = await serviceClient
        .from("canon_entries")
        .select("id, title, entry_type, content, domains, confidence_score")
        .eq("organization_id", ctx.organizationId)
        .eq("lifecycle_status", "approved")
        .or(`entry_type.eq.pattern,entry_type.eq.anti_pattern,entry_type.eq.guide`)
        .order("confidence_score", { ascending: false })
        .limit(5);

      const canonContext = (canonEntries || []).map((ce: any) => ({
        canon_id: ce.id,
        title: ce.title,
        type: ce.entry_type,
        confidence: ce.confidence_score,
      }));

      // 3. Propose architecture promotion if repair failed with high-severity errors
      if (attempt >= MAX_ATTEMPTS - 1 && canonEntries && canonEntries.length > 0) {
        try {
          const { error: promErr } = await serviceClient.from("architecture_simulation_proposals").insert({
            organization_id: ctx.organizationId,
            initiative_id: ctx.initiativeId,
            proposal_type: "self_healing_promotion",
            title: `Architecture repair proposal from failed build repair (attempt ${attempt})`,
            description: `Build repair exhausted ${attempt} attempts. Error: ${errorMsg}. Canon entries consulted: ${canonContext.map((c: any) => c.title).join(", ")}`,
            impact_assessment: {
              error_pattern: errorPattern,
              canon_entries_consulted: canonContext,
              repair_attempts_exhausted: attempt,
              requires_structural_change: true,
            },
            status: "proposed",
            risk_posture: "medium",
          });
          if (promErr) {
            console.warn("[Self-Healing] Failed to create promotion proposal:", promErr.message);
          } else {
            console.log("[Self-Healing] Architecture promotion proposal created");
          }
        } catch (promErr: any) {
          console.warn("[Self-Healing] Failed to create promotion proposal:", promErr?.message || String(promErr));
        }
      }

      // 4. Record self-healing evidence
      try {
        await serviceClient.from("action_audit_events").insert({
          organization_id: ctx.organizationId,
          action_id: `repair-${ctx.initiativeId}-${attempt}`,
          event_type: "self_healing.canon_consulted",
          reason: `Repair failed. Canon entries consulted: ${canonContext.length}. Promotion proposed: ${attempt >= MAX_ATTEMPTS - 1}`,
          actor_type: "system",
        });
      } catch {
        // Best-effort audit insert
      }

    } catch (selfHealErr) {
      console.warn("[Self-Healing] Canon retrieval fallback failed:", selfHealErr);
    }

    await updateInitiative(ctx, {
      stage_status: repairMode === "direct" ? "deploy_failed" : "validating",
    }); // rollback
    return errorResponse(e instanceof Error ? e.message : "Unknown error", 500, req);
  }
});
