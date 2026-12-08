/**
 * Sprint 75 — Publish Helpers
 * Extracted from pipeline-publish/index.ts for maintainability.
 * Contains: error builders, review persistence, CI workflow generation, path sanitization.
 */

// ── Sprint 205: Structured Publish Error ──

export interface PublishError {
  error: string;
  category: "auth" | "artifact" | "dependency" | "config" | "github" | "unknown";
  missing_artifact?: string;
  suggested_action: string;
}

export function buildPublishError(
  category: PublishError["category"],
  missingArtifact: string | null,
  suggestedAction: string,
): string {
  const err: PublishError = {
    error: `Publish bloqueado: [${category}] ${missingArtifact || "erro desconhecido"}`,
    category,
    ...(missingArtifact ? { missing_artifact: missingArtifact } : {}),
    suggested_action: suggestedAction,
  };
  return JSON.stringify(err);
}

// ── File entry type used across publish pipeline ──

export interface FileEntry {
  path: string;
  content: string;
  type: string;
  summary: string;
}

/**
 * Sanitize a file path for the GitHub Tree API.
 * - Removes trailing slashes (GitHub rejects them with 422)
 * - Removes leading slashes
 * - Collapses double slashes
 * - Normalizes backslashes
 * - Rejects empty / dot-segment-only paths
 */
export function sanitizeTreePath(filePath: string): string {
  const cleaned = filePath
    .trim()
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");

  if (!cleaned || cleaned === "." || cleaned === "..") return "";

  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    return "";
  }

  return segments.join("/");
}

export interface GitTreeItem {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

function findConflictingParentPaths(paths: Iterable<string>): Set<string> {
  const pathSet = new Set(paths);
  const conflicts = new Set<string>();

  for (const path of pathSet) {
    const segments = path.split("/");
    if (segments.length < 2) continue;

    let prefix = "";
    for (let i = 0; i < segments.length - 1; i++) {
      prefix = prefix ? `${prefix}/${segments[i]}` : segments[i];
      if (pathSet.has(prefix)) conflicts.add(prefix);
    }
  }

  return conflicts;
}

/**
 * Final guard before calling the GitHub Tree API.
 * Sanitizes and deduplicates tree items so no invalid `tree.path` reaches GitHub.
 */
export function sanitizeGitTreeItems(items: GitTreeItem[]): { valid: GitTreeItem[]; removed: string[] } {
  const removed: string[] = [];
  const pathMap = new Map<string, GitTreeItem>();

  for (const item of items) {
    const cleanedPath = sanitizeTreePath(item.path);
    if (!cleanedPath) {
      removed.push(item.path);
      continue;
    }
    pathMap.set(cleanedPath, { ...item, path: cleanedPath });
  }

  const conflictingParents = findConflictingParentPaths(pathMap.keys());
  for (const conflict of conflictingParents) {
    pathMap.delete(conflict);
    removed.push(conflict);
  }

  return { valid: [...pathMap.values()], removed };
}

/**
 * Filter and sanitize file entries, removing invalid ones.
 */
export function sanitizeFileEntries(entries: FileEntry[]): { valid: FileEntry[]; removed: string[] } {
  const removed: string[] = [];
  const pathMap = new Map<string, FileEntry>();

  for (const entry of entries) {
    const cleaned = sanitizeTreePath(entry.path);
    if (!cleaned) {
      removed.push(entry.path);
      continue;
    }
    pathMap.set(cleaned, { ...entry, path: cleaned });
  }

  const conflictingParents = findConflictingParentPaths(pathMap.keys());
  for (const conflict of conflictingParents) {
    pathMap.delete(conflict);
    removed.push(conflict);
  }

  return { valid: [...pathMap.values()], removed };
}

// ── Review persistence ──

export async function persistReview(
  client: any,
  outputId: string,
  userId: string,
  action: string,
  prevStatus: string,
  comment: string,
): Promise<void> {
  await client.from("artifact_reviews").insert({
    output_id: outputId,
    reviewer_id: userId,
    action,
    previous_status: prevStatus,
    new_status: prevStatus,
    comment,
  });
}

// ── CI Workflow generation ──

function yamlSingleQuote(value: string): string {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

export function generateCIWorkflow(
  supabaseUrl: string,
  initiativeId: string,
  organizationId: string,
): string {
  const webhookUrl = `${supabaseUrl}/functions/v1/pipeline-ci-webhook`;
  return `name: AxionOS Validate

on:
  push:
    branches: [main, master]

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install dependencies
        id: install
        shell: bash
        run: |
          set -o pipefail
          npm install --legacy-peer-deps 2>&1 | tee /tmp/install.log
        continue-on-error: true

      - name: TypeScript check
        id: typecheck
        if: steps.install.outcome == 'success'
        shell: bash
        run: |
          set -o pipefail
          npx tsc --noEmit 2>&1 | tee /tmp/tsc.log
        continue-on-error: true

      - name: Build
        id: build
        if: steps.typecheck.outcome == 'success'
        shell: bash
        run: |
          set -o pipefail
          npx vite build 2>&1 | tee /tmp/build.log
        continue-on-error: true

      - name: Parse errors and notify
        if: always()
        shell: bash
        env:
          WEBHOOK_SECRET: \${{ secrets.AXIONOS_WEBHOOK_SECRET || secrets.SYNKRAIOS_WEBHOOK_SECRET }}
          WEBHOOK_URL: ${yamlSingleQuote(webhookUrl)}
          INITIATIVE_ID: ${yamlSingleQuote(initiativeId)}
          ORGANIZATION_ID: ${yamlSingleQuote(organizationId)}
          REPO_OWNER: \${{ github.repository_owner }}
          REPO_NAME: \${{ github.event.repository.name }}
          BASE_BRANCH: \${{ github.ref_name }}
          RUN_ID: \${{ github.run_id }}
          COMMIT_SHA: \${{ github.sha }}
        run: |
          STATUS="success"
          ERRORS="[]"
          BUILD_LOG=""

          if [ "\${{ steps.install.outcome }}" != "success" ]; then
            STATUS="failure"
            BUILD_LOG=$(tail -n 100 /tmp/install.log 2>/dev/null || true)
            ERRORS=$({ printf '%s\\n' "$BUILD_LOG" | grep -i 'ERR!' || true; } | jq -R -s 'split("\\n") | map(gsub("\\r$"; "")) | map(select(length > 0)) | .[:20] | map({file: "package.json", line: null, column: null, message: ., category: "dependency"})' 2>/dev/null || echo '[]')
          elif [ "\${{ steps.typecheck.outcome }}" != "success" ]; then
            STATUS="failure"
            BUILD_LOG=$(tail -n 150 /tmp/tsc.log 2>/dev/null || true)
            ERRORS=$({ grep -E '^.+\\([0-9]+,[0-9]+\\): error TS[0-9]+: .+$' /tmp/tsc.log 2>/dev/null || true; } | jq -R -s 'split("\\n") | map(gsub("\\r$"; "")) | map(select(length > 0)) | .[:30] | map(try (capture("^(?<file>.+)\\\\((?<line>[0-9]+),(?<column>[0-9]+)\\\\): error (?<code>TS[0-9]+): (?<msg>.+)$") | {file: .file, line: (.line | tonumber), column: (.column | tonumber), message: (.code + ": " + .msg), category: "typescript"}) catch {file: "tsconfig.json", line: null, column: null, message: ., category: "typescript"})' 2>/dev/null || echo '[]')
            if [ "$ERRORS" = "[]" ] || [ -z "$ERRORS" ]; then
              ERRORS=$({ printf '%s\\n' "$BUILD_LOG" | grep -i 'error TS' || true; } | jq -R -s 'split("\\n") | map(gsub("\\r$"; "")) | map(select(length > 0)) | .[:20] | map({file: "tsconfig.json", line: null, column: null, message: ., category: "typescript"})' 2>/dev/null || echo '[]')
            fi
          elif [ "\${{ steps.build.outcome }}" != "success" ]; then
            STATUS="failure"
            BUILD_LOG=$(tail -n 100 /tmp/build.log 2>/dev/null || true)
            ERRORS=$({ printf '%s\\n' "$BUILD_LOG" | grep -i 'error' || true; } | jq -R -s 'split("\\n") | map(gsub("\\r$"; "")) | map(select(length > 0)) | .[:20] | map({file: "vite.config.ts", line: null, column: null, message: ., category: "build"})' 2>/dev/null || echo '[]')
          fi

          if [ -z "$ERRORS" ] || ! printf '%s' "$ERRORS" | jq -e 'type == "array"' >/dev/null 2>&1; then
            ERRORS="[]"
          fi

          if [ -z "$WEBHOOK_SECRET" ]; then
            echo "::warning::AXIONOS_WEBHOOK_SECRET is not configured; skipping webhook notification."
            exit 0
          fi

          PAYLOAD=$(jq -n \\
            --arg initiative_id "$INITIATIVE_ID" \\
            --arg organization_id "$ORGANIZATION_ID" \\
            --arg status "$STATUS" \\
            --argjson errors "$ERRORS" \\
            --arg build_log "$BUILD_LOG" \\
            --argjson duration_ms 0 \\
            --arg repo_owner "$REPO_OWNER" \\
            --arg repo_name "$REPO_NAME" \\
            --arg base_branch "$BASE_BRANCH" \\
            --arg run_id "$RUN_ID" \\
            --arg commit_sha "$COMMIT_SHA" \\
            '{
              initiative_id: $initiative_id,
              organization_id: $organization_id,
              status: $status,
              errors: $errors,
              build_log: $build_log,
              duration_ms: $duration_ms,
              repo_owner: $repo_owner,
              repo_name: $repo_name,
              base_branch: $base_branch,
              run_id: $run_id,
              commit_sha: $commit_sha
            }')

          CURL_EXIT=0
          HTTP_CODE=$(printf '%s' "$PAYLOAD" | curl -sS -o /tmp/webhook_resp.txt -w '%{http_code}' -X POST "$WEBHOOK_URL" \\
            -H "Authorization: Bearer $WEBHOOK_SECRET" \\
            -H "Content-Type: application/json" \\
            --data-binary @-) || CURL_EXIT=$?
          if [ "$CURL_EXIT" -ne 0 ] || [ "$HTTP_CODE" -lt 200 ] || [ "$HTTP_CODE" -ge 300 ]; then
            echo "::error::Webhook notification failed (curl_exit=$CURL_EXIT, http_status=$HTTP_CODE)"
            exit 1
          fi
`;
}
