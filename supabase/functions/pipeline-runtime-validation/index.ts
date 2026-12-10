import { bootstrapPipeline } from "../_shared/pipeline-bootstrap.ts";
import { jsonResponse, errorResponse } from "../_shared/cors.ts";
import { pipelineLog, updateInitiative, createJob, completeJob, failJob } from "../_shared/pipeline-helpers.ts";
import { sanitizePackageJson, DETERMINISTIC_FILES } from "../_shared/code-sanitizers.ts";
import { decryptSecret } from "../_shared/token-crypto.ts";

/**
 * Runtime Validation — Real tsc + vite build via GitHub Actions
 *
 * Flow:
 *   1. Collect all approved code artifacts
 *   2. Push to a temporary branch `validate/{initiative-id-short}`
 *   3. GitHub Actions runs: npm install → tsc --noEmit → vite build
 *   4. Results come back via `pipeline-ci-webhook`
 *
 * This replaces AI-simulated validation with real compiler checks.
 */

Deno.serve(async (req) => {
  const result = await bootstrapPipeline(req, "pipeline-runtime-validation", {
    allowedRoles: ["owner", "admin", "editor"],
  });
  if (result instanceof Response) return result;
  const { initiative, ctx, serviceClient, body, apiKey, user } = result;

  const startTime = Date.now();
  const jobId = await createJob(ctx, "runtime_validation", {
    initiative_id: ctx.initiativeId,
    mode: "real_tsc_vite_build",
  });

  await pipelineLog(ctx, "runtime_validation_start",
    "Runtime Validation: Pushing to validate branch → tsc --noEmit → vite build...");

  const GITHUB_API = "https://api.github.com";

  try {
    // ── Resolve Git connection ──
    const { data: gitConns } = await serviceClient.from("git_connections")
      .select("github_token, repo_owner, repo_name, default_branch")
      .eq("organization_id", ctx.organizationId)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
      .limit(1);

    const conn = gitConns?.[0];
    const githubToken = await decryptSecret(conn?.github_token);
    if (!githubToken || !conn?.repo_owner) {
      throw new Error("Conexão Git ativa necessária para Runtime Validation. Configure em Connections.");
    }

    const ghHeaders = {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    };

    const owner = conn.repo_owner;
    const repo = conn.repo_name;
    let baseBranch = conn.default_branch || "main";
    const validateBranch = `validate/${ctx.initiativeId.slice(0, 8)}`;

    // ── Collect artifacts ──
    const { data: stories } = await serviceClient.from("stories")
      .select("id").eq("initiative_id", ctx.initiativeId);
    if (!stories?.length) throw new Error("Nenhuma story encontrada");

    const storyIds = stories.map((s: any) => s.id);
    const { data: phases } = await serviceClient.from("story_phases")
      .select("id").in("story_id", storyIds);
    const phaseIds = (phases || []).map((p: any) => p.id);
    const { data: subtasks } = await serviceClient.from("story_subtasks")
      .select("id, file_path, file_type, output").in("phase_id", phaseIds);

    // Build file entries from subtask outputs
    const fileEntries: { path: string; content: string }[] = [];
    const seen = new Set<string>();

    for (const st of (subtasks || [])) {
      if (st.file_path && st.output && !seen.has(st.file_path)) {
        seen.add(st.file_path);
        let content = st.output;

        // Apply deterministic overrides
        if (DETERMINISTIC_FILES[st.file_path]) content = DETERMINISTIC_FILES[st.file_path];
        if (st.file_path === "package.json") content = sanitizePackageJson(content);

        fileEntries.push({ path: st.file_path, content });
      }
    }

    if (fileEntries.length === 0) throw new Error("Nenhum arquivo gerado encontrado");

    // Add CI workflow that triggers on validate/* branches
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    fileEntries.push({
      path: ".github/workflows/validate.yml",
      content: generateValidateWorkflow(supabaseUrl, ctx.initiativeId, ctx.organizationId),
    });

    // Add required config files if missing
    const requiredFiles: Record<string, string> = {
      "vercel.json": DETERMINISTIC_FILES["vercel.json"],
      "public/_redirects": DETERMINISTIC_FILES["public/_redirects"],
    };
    for (const [reqPath, reqContent] of Object.entries(requiredFiles)) {
      if (!seen.has(reqPath) && reqContent) {
        fileEntries.push({ path: reqPath, content: reqContent });
        seen.add(reqPath);
      }
    }

    await pipelineLog(ctx, "runtime_validation_collecting",
      `Coletados ${fileEntries.length} arquivos para validação runtime`);

    // ── Check if repo exists, create if not ──
    let repoCheck = await fetch(`${GITHUB_API}/repos/${owner}/${repo}`, { headers: ghHeaders });
    if (!repoCheck.ok) {
      await repoCheck.text();
      await pipelineLog(ctx, "runtime_validation_creating_repo",
        `Repositório ${owner}/${repo} não encontrado — criando automaticamente...`);

      // Try creating the repo
      const createRepoResp = await fetch(`${GITHUB_API}/user/repos`, {
        method: "POST",
        headers: ghHeaders,
        body: JSON.stringify({
          name: repo,
          private: true,
          auto_init: false,
          description: `Runtime validation for ${initiative.title}`,
        }),
      });

      if (!createRepoResp.ok) {
        await createRepoResp.text();
        // Maybe it's an org repo, try org endpoint
        const orgCreateResp = await fetch(`${GITHUB_API}/orgs/${owner}/repos`, {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify({
            name: repo,
            private: true,
            auto_init: false,
            description: `Runtime validation for ${initiative.title}`,
          }),
        });

        if (!orgCreateResp.ok) {
          const errText = await orgCreateResp.text();
          throw new Error(`Falha ao criar repositório ${owner}/${repo}: ${errText}`);
        }
        await orgCreateResp.json();
      } else {
        await createRepoResp.json();
      }

      // Re-check after creation
      repoCheck = await fetch(`${GITHUB_API}/repos/${owner}/${repo}`, { headers: ghHeaders });
      if (!repoCheck.ok) {
        await repoCheck.text();
        throw new Error(`Repositório ${owner}/${repo} não encontrado mesmo após tentativa de criação.`);
      }
    }
    const repoData = await repoCheck.json();
    const isRepoEmpty = Number(repoData?.size ?? 0) === 0;

    // ── Get base branch SHA (handle empty repos + stale default branch) ──
    let baseSha: string | null = null;
    let baseTreeSha: string | null = null;

    const loadBaseCommit = async (branch: string) => {
      const refResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/git/ref/heads/${branch}`,
        { headers: ghHeaders }
      );

      if (!refResp.ok) {
        const errText = await refResp.text();
        return { ok: false as const, status: refResp.status, errText };
      }

      const refData = await refResp.json();
      const sha = refData.object.sha as string;
      const baseCommitResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/git/commits/${sha}`,
        { headers: ghHeaders }
      );
      if (!baseCommitResp.ok) {
        await baseCommitResp.text();
        throw new Error(`Falha ao obter commit base da branch '${branch}'`);
      }
      const baseCommit = await baseCommitResp.json();
      return { ok: true as const, sha, treeSha: baseCommit.tree.sha as string };
    };

    const baseResult = await loadBaseCommit(baseBranch);
    if (baseResult.ok) {
      baseSha = baseResult.sha;
      baseTreeSha = baseResult.treeSha;
    } else if (!isRepoEmpty && repoData?.default_branch && repoData.default_branch !== baseBranch) {
      // stale branch in connection config, fallback to repo default branch
      baseBranch = repoData.default_branch;
      const fallbackResult = await loadBaseCommit(baseBranch);
      if (!fallbackResult.ok) {
        throw new Error(`Branch '${baseBranch}' não encontrada: ${fallbackResult.errText}`);
      }
      baseSha = fallbackResult.sha;
      baseTreeSha = fallbackResult.treeSha;
    } else if (isRepoEmpty) {
      await pipelineLog(ctx, "runtime_validation_empty_repo",
        `Repo vazio detectado — inicializando branch '${baseBranch}' com commit seed`);

      const seedResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/contents/README.md`,
        {
          method: "PUT",
          headers: ghHeaders,
          body: JSON.stringify({
            message: "chore: initialize repository for runtime validation",
            content: btoa("# Runtime Validation\n\nRepository initialized automatically by AxionOS pipeline.\n"),
            branch: baseBranch,
          }),
        }
      );
      if (!seedResp.ok) {
        throw new Error(`Falha ao inicializar repositório vazio: ${await seedResp.text()}`);
      }
      await seedResp.text();

      const seededResult = await loadBaseCommit(baseBranch);
      if (!seededResult.ok) {
        throw new Error(`Branch '${baseBranch}' não encontrada após inicialização: ${seededResult.errText}`);
      }
      baseSha = seededResult.sha;
      baseTreeSha = seededResult.treeSha;
    } else {
      throw new Error(`Branch '${baseBranch}' não encontrada: ${baseResult.errText}`);
    }

    // ── Create blobs (parallel batches of 5) ──
    const BLOB_BATCH = 5;
    const treeItems: Array<{ path: string; mode: string; type: string; sha: string }> = [];
    const failedBlobs: Array<{ path: string; reason: string }> = [];

    for (let i = 0; i < fileEntries.length; i += BLOB_BATCH) {
      const batch = fileEntries.slice(i, i + BLOB_BATCH);
      const results = await Promise.allSettled(
        batch.map(async (file) => {
          const resp = await fetch(
            `${GITHUB_API}/repos/${owner}/${repo}/git/blobs`,
            {
              method: "POST",
              headers: ghHeaders,
              body: JSON.stringify({ content: file.content, encoding: "utf-8" }),
            }
          );
          if (!resp.ok) {
            const errText = await resp.text();
            throw new Error(`Blob failed for ${file.path}: ${errText}`);
          }
          const data = await resp.json();
          return { path: file.path, sha: data.sha };
        })
      );

      for (let j = 0; j < results.length; j++) {
        const r = results[j];
        if (r.status === "fulfilled") {
          treeItems.push({ path: r.value.path, mode: "100644", type: "blob", sha: r.value.sha });
        } else {
          const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
          console.error("Blob rejected:", reason);
          failedBlobs.push({ path: batch[j].path, reason });
        }
      }
    }

    if (failedBlobs.length > 0) {
      console.error("Aborting push due to failed blobs:", failedBlobs.map((b) => b.path));
      throw new Error(
        `Falha ao criar ${failedBlobs.length}/${fileEntries.length} blobs (push abortado para evitar branch parcial): ${failedBlobs.slice(0, 5).map((b) => b.path).join(", ")}`
      );
    }

    if (treeItems.length === 0) {
      // Log what we tried to push for debugging
      console.error("All blobs failed. Files attempted:", fileEntries.map(f => f.path));
      console.error("Repo:", `${owner}/${repo}`, "Has token:", Boolean(githubToken));
      throw new Error(`Nenhum blob criado — ${fileEntries.length} arquivos falharam. Verifique permissões do token GitHub.`);
    }

    // ── Create tree ──
    const treeBody: any = { tree: treeItems };
    if (baseTreeSha) treeBody.base_tree = baseTreeSha;

    const treeResp = await fetch(
      `${GITHUB_API}/repos/${owner}/${repo}/git/trees`,
      {
        method: "POST",
        headers: ghHeaders,
        body: JSON.stringify(treeBody),
      }
    );
    if (!treeResp.ok) throw new Error(`Tree creation failed: ${await treeResp.text()}`);
    const newTree = await treeResp.json();

    // ── Create commit ──
    const commitBody: any = {
      message: `chore: runtime validation for ${initiative.title}\n\nTriggered by AxionOS pipeline`,
      tree: newTree.sha,
    };
    if (baseSha) commitBody.parents = [baseSha];

    const commitResp = await fetch(
      `${GITHUB_API}/repos/${owner}/${repo}/git/commits`,
      {
        method: "POST",
        headers: ghHeaders,
        body: JSON.stringify(commitBody),
      }
    );
    if (!commitResp.ok) throw new Error(`Commit failed: ${await commitResp.text()}`);
    const newCommit = await commitResp.json();

    // ── Create or update validate branch ──
    const branchRefResp = await fetch(
      `${GITHUB_API}/repos/${owner}/${repo}/git/ref/heads/${validateBranch}`,
      { headers: ghHeaders }
    );

    if (branchRefResp.ok) {
      // Branch exists, update it
      await branchRefResp.text();
      const updateResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/git/refs/heads/${validateBranch}`,
        {
          method: "PATCH",
          headers: ghHeaders,
          body: JSON.stringify({ sha: newCommit.sha, force: true }),
        }
      );
      if (!updateResp.ok) throw new Error(`Branch update failed: ${await updateResp.text()}`);
      await updateResp.text();
    } else {
      await branchRefResp.text();
      // Create new branch
      const createRefResp = await fetch(
        `${GITHUB_API}/repos/${owner}/${repo}/git/refs`,
        {
          method: "POST",
          headers: ghHeaders,
          body: JSON.stringify({ ref: `refs/heads/${validateBranch}`, sha: newCommit.sha }),
        }
      );
      if (!createRefResp.ok) throw new Error(`Branch creation failed: ${await createRefResp.text()}`);
      await createRefResp.text();
    }

    // Store validation state (merge into existing execution_progress)
    const existingProgress = (initiative.execution_progress as Record<string, unknown>) || {};
    await updateInitiative(ctx, {
      execution_progress: {
        ...existingProgress,
        runtime_validation_status: "running",
        runtime_validation_branch: validateBranch,
        runtime_validation_commit: newCommit.sha,
        runtime_validation_started_at: new Date().toISOString(),
        runtime_validation_files: fileEntries.length,
        runtime_validation_repo_owner: owner,
        runtime_validation_repo_name: repo,
      },
    });

    await pipelineLog(ctx, "runtime_validation_pushed",
      `Código pushed para ${owner}/${repo}@${validateBranch} (${newCommit.sha.slice(0, 7)}). CI rodando tsc + vite build...`,
      { branch: validateBranch, commit: newCommit.sha, files: fileEntries.length });

    const durationMs = Date.now() - startTime;
    if (jobId) await completeJob(ctx, jobId, {
      branch: validateBranch,
      commit_sha: newCommit.sha,
      files_pushed: fileEntries.length,
      status: "ci_running",
      repo: `${owner}/${repo}`,
    }, { costUsd: 0, durationMs });

    return jsonResponse({
      success: true,
      status: "ci_running",
      branch: validateBranch,
      commit_sha: newCommit.sha,
      files_pushed: fileEntries.length,
      repo: `${owner}/${repo}`,
      message: `${fileEntries.length} arquivos pushed para branch '${validateBranch}'. GitHub Actions rodará tsc --noEmit + vite build. Resultados serão enviados via webhook.`,
      job_id: jobId,
    }, 200, req);
  } catch (e) {
    if (jobId) await failJob(ctx, jobId, e instanceof Error ? e.message : "Unknown error");
    return errorResponse(e instanceof Error ? e.message : "Unknown error", 500, req);
  }
});

function yamlSingleQuote(value: string): string {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

// ── CI Workflow for validate/* branches ──
function generateValidateWorkflow(supabaseUrl: string, initiativeId: string, organizationId: string): string {
  const webhookUrl = `${supabaseUrl}/functions/v1/pipeline-ci-webhook`;
  return `name: AxionOS Validate

on:
  push:
    branches: [main, master, 'validate/**']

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
