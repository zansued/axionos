import { bootstrapPipeline } from "../_shared/pipeline-bootstrap.ts";
import { jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import { safeParseAIJson } from "../_shared/text-encoding.ts";
import { callAI } from "../_shared/ai-client.ts";
import { pipelineLog, updateInitiative, createJob, completeJob, failJob } from "../_shared/pipeline-helpers.ts";
import { sanitizePackageJson, DETERMINISTIC_FILES, detectMissingDependencies, autoFixMissingDependencies, FORBIDDEN_RUNTIME_PACKAGES, findBrokenRelativeImports } from "../_shared/code-sanitizers.ts";
import { updateNodeStatus, getNodeByPath } from "../_shared/brain-helpers.ts";
import { runDependencyGovernance } from "../_shared/dependency-governance.ts";
import { evaluateSecurityRules, PIPELINE_SECURITY_RULES, buildMatcherLogEntry, type MatchInput } from "../_shared/contracts/security-matcher.schema.ts";
import type { PublishConfirmation } from "../_shared/contracts/publish-confirmation.schema.ts";
import { buildPublishError, sanitizeFileEntries, persistReview, generateCIWorkflow, type FileEntry } from "../_shared/publish-helpers.ts";
import { atomicGitHubPush } from "../_shared/publish-github.ts";
import { collectInitiativeBundle, ESSENTIAL_CRITICAL_FILES } from "../_shared/artifact-bundle-collector.ts";
import { decryptSecret } from "../_shared/token-crypto.ts";

/**
 * Camada 6 — Release
 * Release Agent (Agente 18) orquestra:
 *   1. Pre-flight Checks — valida integridade dos artefatos antes do push
 *   2. Changelog & Commit Generation — gera CHANGELOG.md e commit messages semânticas
 *   3. GitHub Push — cria/atualiza repositório e commita arquivos
 *   4. Post-deploy Verification — verifica integridade do repositório após push
 */

Deno.serve(async (req) => {
  const startTime = Date.now();
  const result = await bootstrapPipeline(req, "pipeline-publish", {
    allowedRoles: ["owner", "admin", "editor"],
  });
  if (result instanceof Response) return result;
  const { initiative, ctx, serviceClient, body, apiKey, user } = result;

  const { connection_id, github_token, owner, repo, base_branch } = body;
  let resolvedGithubToken = github_token;
  let resolvedOwner = owner;
  let resolvedRepo = repo;
  let resolvedBaseBranch = base_branch || "main";

  // Prefer explicit connection_id scoped strictly to the initiative's organization
  if (connection_id && !resolvedGithubToken) {
    if (!isValidUuid(connection_id)) {
      return errorResponse("Invalid connection_id", 400, req);
    }
    const { data: selectedConn } = await serviceClient
      .from("git_connections")
      .select("github_token, repo_owner, repo_name, default_branch")
      .eq("organization_id", ctx.organizationId)
      .eq("id", connection_id)
      .maybeSingle();
    if (!selectedConn) {
      return notFoundOrForbiddenResponse("Git connection", req);
    }
    try {
      resolvedGithubToken = await decryptSecret(selectedConn.github_token);
    } catch (decErr) {
      console.error("Failed to decrypt selected git_connection token:", decErr);
      return errorResponse(buildPublishError(
        "auth", "github_token",
        "Não foi possível descriptografar o token GitHub no servidor."
      ), 500, req);
    }
    resolvedOwner = resolvedOwner || selectedConn.repo_owner;
    resolvedRepo = resolvedRepo || selectedConn.repo_name;
    resolvedBaseBranch = base_branch || selectedConn.default_branch || "main";
  } else if (!resolvedGithubToken || !resolvedOwner) {
    // Fallback to latest active Git connection when no connection_id is specified
    const { data: gitConns } = await serviceClient.from("git_connections")
      .select("github_token, repo_owner, repo_name, default_branch")
      .eq("organization_id", ctx.organizationId).eq("status", "active")
      .order("updated_at", { ascending: false }).limit(1);
    const fallbackConn = gitConns?.[0];
    if (fallbackConn) {
      if (!resolvedGithubToken) {
        try {
          resolvedGithubToken = await decryptSecret(fallbackConn.github_token);
        } catch (decErr) {
          console.error("Failed to decrypt fallback git_connection token:", decErr);
          return errorResponse(buildPublishError(
            "auth", "github_token",
            "Não foi possível descriptografar o token GitHub no servidor."
          ), 500, req);
        }
      }
      resolvedOwner = resolvedOwner || fallbackConn.repo_owner;
      resolvedRepo = resolvedRepo || fallbackConn.repo_name;
      resolvedBaseBranch = base_branch || fallbackConn.default_branch || "main";
    }
  }

  if (!resolvedGithubToken || !resolvedOwner) {
    return errorResponse(buildPublishError(
      "auth", "github_token / owner",
      "Configure uma conexão Git ativa em Configurações → Integrações → GitHub."
    ), 400, req);
  }

  // ── Sprint 205: Pre-flight — Validate GitHub token ──
  const GITHUB_API = "https://api.github.com";
  const ghHeaders = {
    Authorization: `Bearer ${resolvedGithubToken}`,
    Accept: "application/vnd.github.v3+json",
    "Content-Type": "application/json",
  };

  try {
    const tokenCheckResp = await fetch(`${GITHUB_API}/user`, { headers: ghHeaders });
    if (!tokenCheckResp.ok) {
      const statusCode = tokenCheckResp.status;
      const hint = statusCode === 401
        ? "Token expirado ou inválido. Gere um novo Personal Access Token com permissão 'repo'."
        : `GitHub retornou status ${statusCode}. Verifique permissões do token.`;
      return errorResponse(buildPublishError("auth", "github_token", hint), 401, req);
    }
    const ghUser = await tokenCheckResp.json();
    await pipelineLog(ctx, "github_token_validated", `Token GitHub válido — autenticado como ${ghUser.login}`);
  } catch (tokenErr) {
    return errorResponse(buildPublishError(
      "auth", "github_token",
      `Falha ao validar token GitHub: ${tokenErr instanceof Error ? tokenErr.message : String(tokenErr)}`
    ), 500, req);
  }

  const repoSlug = (resolvedRepo || initiative.title)
    .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || `axion-${ctx.initiativeId.slice(0, 8)}`;

  // ── Idempotency guard ──
  const STALE_THRESHOLD_MS = 10 * 60 * 1000;
  const { data: activePublishJobs } = await serviceClient
    .from("initiative_jobs")
    .select("id, created_at")
    .eq("initiative_id", ctx.initiativeId)
    .eq("stage", "publish")
    .eq("status", "running")
    .gt("created_at", new Date(Date.now() - 30 * 60 * 1000).toISOString());

  if (activePublishJobs && activePublishJobs.length > 0) {
    const now = Date.now();
    const staleJobs = activePublishJobs.filter((j: any) => now - new Date(j.created_at).getTime() > STALE_THRESHOLD_MS);
    const freshJobs = activePublishJobs.filter((j: any) => now - new Date(j.created_at).getTime() <= STALE_THRESHOLD_MS);

    if (staleJobs.length > 0) {
      const staleIds = staleJobs.map((j: any) => j.id);
      await serviceClient.from("initiative_jobs").update({
        status: "failed",
        error: `Auto-expirado após ${STALE_THRESHOLD_MS / 60000}min sem conclusão`,
        completed_at: new Date().toISOString(),
      }).in("id", staleIds);
      await pipelineLog(ctx, "publish_stale_jobs_expired",
        `${staleJobs.length} job(s) de publicação expirado(s) automaticamente`, { expired_ids: staleIds });
    }

    if (freshJobs.length > 0) {
      return errorResponse("Uma publicação já está em andamento para esta iniciativa. Aguarde a conclusão.", 409, req);
    }
  }

  const jobId = await createJob(ctx, "publish", { owner: resolvedOwner, repo: repoSlug, base_branch: resolvedBaseBranch, mode: "release_agent" });
  await pipelineLog(ctx, "pipeline_publish_start", "Release Agent iniciando: Pre-flight → Changelog → Push → Verificação...");

  let totalTokens = 0, totalCost = 0;

  try {
    // ── Phase 1: Shared artifact bundle collection, sanitization & pre-flight ──
    await pipelineLog(ctx, "release_preflight_start", "Release Agent: Executando pre-flight checks...");
    const bundle = await collectInitiativeBundle(serviceClient, ctx, initiative, {
      allowUnapprovedFallback: false,
      slugHint: repoSlug,
      includeDependencyGovernance: false, // pipeline-publish runs detailed governance logging below
      includeSecurityScan: false, // pipeline-publish runs detailed security matcher below
    });

    const { artifacts, nonApproved, missingCritical, existingPaths } = bundle;
    const fileEntries: FileEntry[] = bundle.files;

    if (!artifacts || artifacts.length === 0) {
      const noArtifactsMsg = "Nenhum artefato encontrado para publicar — execute o pipeline de execução primeiro.";
      await pipelineLog(ctx, "publish_no_artifacts", noArtifactsMsg);
      if (jobId) await failJob(ctx, jobId, noArtifactsMsg);
      return jsonResponse({ success: false, error: noArtifactsMsg, message: noArtifactsMsg, artifacts_found: 0 }, 400, req);
    }

    if (missingCritical.length > 0) {
      await pipelineLog(ctx, "publish_critical_files_missing",
        `Arquivos críticos ausentes nos artefatos gerados: ${missingCritical.join(", ")}. Tentando resolver via scaffold.`,
        { missing: missingCritical });
    }

    if (bundle.approvedCount === 0 || fileEntries.length === 0) {
      throw new Error("Nenhum arquivo aprovado pronto para publicação");
    }

    // Verify essential entrypoints after scaffold resolution (abort if critical files remain missing)
    const missingAfterScaffold = ESSENTIAL_CRITICAL_FILES.filter(f => !existingPaths.has(f));
    if (missingAfterScaffold.length > 0) {
      const msg = `Publicação abortada: arquivos críticos ausentes após resolução de scaffold — ${missingAfterScaffold.join(", ")}`;
      await pipelineLog(ctx, "publish_missing_critical_abort", msg, { missing: missingAfterScaffold });
      throw new Error(msg);
    }

    // AI Pre-flight
    const fileManifest = fileEntries.map(f => `${f.path} (${f.type})`).join("\n");
    const preflightResult = await callAI(apiKey,
      `Você é o "Release Agent" (Agente 18). Execute pre-flight checks no projeto antes da publicação.
Verifique:
1. Arquivos críticos presentes (package.json, index.html, vite.config.ts, tsconfig.json, src/main.tsx, src/App.tsx)
2. Consistência de imports entre arquivos
3. Potenciais conflitos de nomes ou paths duplicados
4. Presença de TODO/FIXME/HACK não resolvidos nos conteúdos

Retorne APENAS JSON:
{"preflight_pass": true/false, "critical_missing": [], "warnings": [], "ready_files_count": 0, "summary": "...", "risk_level": "low|medium|high"}`,
      `## Projeto: ${initiative.title}\n## Arquivos para publicação (${fileEntries.length}):\n${fileManifest}\n\n## Artefatos não aprovados (${nonApproved.length}):\n${nonApproved.map((a: any) => `- ${a.summary} (status: ${a.status})`).join("\n") || "Nenhum"}`,
      true
    );
    totalTokens += preflightResult.tokens; totalCost += preflightResult.costUsd;

    const preflightParsed = safeParseAIJson<any>(preflightResult.content);
    let preflightParseFailed = false;
    let preflight: any;
    if (preflightParsed.ok && preflightParsed.data && typeof preflightParsed.data === "object") {
      preflight = preflightParsed.data;
    } else {
      preflightParseFailed = true;
      const parseErr = preflightParsed.ok ? "Non-object preflight JSON" : preflightParsed.error;
      preflight = {
        preflight_pass: false,
        critical_missing: [],
        warnings: [`Falha ao interpretar JSON do pre-flight (fail-closed): ${parseErr}`],
        ready_files_count: fileEntries.length,
        summary: `Pre-flight parse failure (fail-closed): ${parseErr}`,
        risk_level: "high",
      };
    }

    // Remove false positives only when JSON parsed cleanly and missing files were the reason
    if (!preflightParseFailed && Array.isArray(preflight.critical_missing)) {
      const originalMissingCount = preflight.critical_missing.length;
      preflight.critical_missing = preflight.critical_missing.filter((f: string) => !existingPaths.has(f));
      if (originalMissingCount > 0 && preflight.critical_missing.length === 0 && !preflight.preflight_pass) {
        preflight.preflight_pass = true;
        preflight.risk_level = preflight.warnings?.length > 0 ? "medium" : "low";
        preflight.summary = (preflight.summary || "") + " [auto-resolved: scaffold files present]";
      }
    }

    await persistReview(serviceClient, artifacts[0].id, user.id, "release_preflight", "approved", JSON.stringify(preflight));

    if (!preflight.preflight_pass && (preflight.critical_missing?.length ?? 0) > 0) {
      // ═══ PATCH REPAIR AGENT ═══
      await pipelineLog(ctx, "patch_repair_start",
        `Patch Repair Agent: gerando ${preflight.critical_missing.length} arquivo(s) ausente(s): ${preflight.critical_missing.join(", ")}`);

      const existingFilesList = fileEntries.map(f => f.path).join(", ");
      const pkgContent = fileEntries.find(f => f.path === "package.json")?.content || "{}";

      for (const missingFile of preflight.critical_missing) {
        try {
          if (DETERMINISTIC_FILES[missingFile]) {
            fileEntries.push({ path: missingFile, content: DETERMINISTIC_FILES[missingFile], type: "patch_repair", summary: `Patch Repair: ${missingFile} (deterministic)` });
            existingPaths.add(missingFile);
            await pipelineLog(ctx, "patch_repair_deterministic", `Patch Repair: ${missingFile} via template determinístico`);
            continue;
          }

          const patchResult = await callAI(apiKey,
            `Você é o "Patch Repair Agent". Gere o conteúdo COMPLETO para: ${missingFile}
Stack: React 18 + Vite + TypeScript + Tailwind CSS + shadcn/ui
Arquivos existentes: ${existingFilesList}
package.json: ${pkgContent.slice(0, 2000)}
Retorne APENAS JSON: {"file_path": "${missingFile}", "content": "...", "description": "..."}`,
            `Projeto: ${initiative.title}`, true
          );
          totalTokens += patchResult.tokens; totalCost += patchResult.costUsd;

          const patchParsed = safeParseAIJson<any>(patchResult.content);
          const patchData = patchParsed.ok && patchParsed.data && typeof patchParsed.data === "object"
            ? patchParsed.data
            : null;
          if (!patchData) {
            await pipelineLog(ctx, "patch_repair_parse_failed",
              `Patch Repair: falha ao parsear JSON para ${missingFile}: ${patchParsed.ok ? "non-object" : patchParsed.error}`);
          }

          if (patchData?.content && typeof patchData.content === "string" && patchData.content.length > 10) {
            fileEntries.push({ path: missingFile, content: patchData.content, type: "patch_repair", summary: `Patch Repair: ${patchData.description || missingFile}` });
            existingPaths.add(missingFile);
          }
        } catch (patchErr) {
          console.error(`[PATCH-REPAIR] Failed for ${missingFile}:`, patchErr);
        }
      }

      const stillMissing = preflight.critical_missing.filter((f: string) => !existingPaths.has(f));
      if (stillMissing.length > 0 && preflight.risk_level === "high") {
        throw new Error(`Publicação bloqueada: arquivos ausentes — ${stillMissing.join(", ")}`);
      }
    } else if (!preflight.preflight_pass) {
      await pipelineLog(ctx, "release_preflight_warning",
        `Pre-flight warnings: ${preflight.warnings?.join(", ") || preflight.summary}`);
    }

    // ═══ PHASE 1.5: Dependency Governance ═══
    let depGovernanceRisk: string | null = null;
    try {
      const pkgEntry = fileEntries.find(f => f.path === "package.json");
      if (pkgEntry) {
        const { updatedContent, report } = await runDependencyGovernance(pkgEntry.content);
        pkgEntry.content = updatedContent;
        depGovernanceRisk = report.risk ?? null;
        await pipelineLog(ctx, "dep_governance_result",
          `${report.summary} | upgrades=${report.upgrades.length} deprecated=${report.deprecated.length} blocked=${report.blocked.length} risk=${report.risk}`);
        if (report.risk === "critical") {
          throw new Error(`Publicação bloqueada pelo Dependency Governance Agent: ${report.blocked.join(", ")}`);
        }
      }
    } catch (govErr) {
      if (govErr instanceof Error && govErr.message.includes("Dependency Governance Agent")) throw govErr;
      console.error("[DEP-GOV] Non-fatal:", govErr);
    }

    // ═══ PHASE 2: Changelog ═══
    await pipelineLog(ctx, "release_changelog_start", "Release Agent: Gerando changelog...");

    const changelogResult = await callAI(apiKey,
      `Você é o "Release Agent". Gere:
1. CHANGELOG.md (Keep a Changelog format)
2. Commit messages (Conventional Commits, max 72 chars, inglês)
Retorne APENAS JSON:
{"changelog_md": "...", "commit_messages": [...], "version": "1.0.0", "release_title": "...", "release_notes": "..."}`,
      `## Projeto: ${initiative.title}\n## Arquivos (${fileEntries.length}):\n${fileEntries.map((f, i) => `${i}. ${f.path} — ${f.summary}`).join("\n")}`,
      true
    );
    totalTokens += changelogResult.tokens; totalCost += changelogResult.costUsd;

    const changelogParsed = safeParseAIJson<any>(changelogResult.content);
    const changelog = changelogParsed.ok && changelogParsed.data && typeof changelogParsed.data === "object"
      ? changelogParsed.data
      : {
          changelog_md: `# Changelog\n\n## [1.0.0] - ${new Date().toISOString().split("T")[0]}\n\n### Added\n${fileEntries.map(f => `- ${f.summary}`).join("\n")}`,
          commit_messages: fileEntries.map(f => `feat: add ${f.path}`),
          version: "1.0.0",
          release_title: initiative.title,
        };

    fileEntries.push({ path: "CHANGELOG.md", content: changelog.changelog_md || "", type: "content", summary: "Changelog" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const ciWorkflow = generateCIWorkflow(supabaseUrl, ctx.initiativeId, ctx.organizationId);
    fileEntries.push({ path: ".github/workflows/validate.yml", content: ciWorkflow, type: "config", summary: "CI workflow" });

    // ── Ensure critical deploy files (package.json already injected before dependency checks) ──
    const criticalFiles = ["vercel.json", "public/_redirects", "index.html", "vite.config.ts", "tsconfig.json", "tsconfig.node.json", "tsconfig.app.json", "postcss.config.js", "tailwind.config.js"];
    for (const f of criticalFiles) {
      if (DETERMINISTIC_FILES[f] && !fileEntries.some(e => e.path === f)) {
        fileEntries.push({ path: f, content: DETERMINISTIC_FILES[f], type: "config", summary: `Ensure ${f}` });
      }
    }

    // ★ CRITICAL: Sanitize all file paths before GitHub push
    const { valid: sanitizedEntries, removed } = sanitizeFileEntries(fileEntries);
    if (removed.length > 0) {
      await pipelineLog(ctx, "path_sanitization", `Removidos ${removed.length} paths inválidos ou conflitantes: ${removed.join(", ")}`);
    }

    // ═══ PHASE 2.5: Pre-push Security scan ═══
    const allContent = sanitizedEntries.map(f => f.content).join("\n").slice(0, 20000);
    const publishMatchInput: MatchInput = { status_code: 200, body: allContent };
    const publishSecReport = evaluateSecurityRules(PIPELINE_SECURITY_RULES, publishMatchInput);
    if (!publishSecReport.passed) {
      const logEntry = buildMatcherLogEntry("pipeline-publish", publishSecReport);
      await pipelineLog(ctx, "security_matcher_flagged",
        `⚠️ Pre-push security matcher flagged: ${logEntry.matched_rule_ids.join(", ")}`,
        logEntry as unknown as Record<string, unknown>);
    }

    // ═══ PHASE 3: GitHub Push (Atomic) ═══
    await pipelineLog(ctx, "release_push_start", `Release Agent: Publicando ${sanitizedEntries.length} arquivos...`);

    const pushResult = await atomicGitHubPush({
      ghHeaders,
      owner: resolvedOwner,
      repo: resolvedRepo || repoSlug,
      baseBranch: resolvedBaseBranch,
      initiativeTitle: initiative.title,
      fileEntries: sanitizedEntries,
      commitMessages: changelog.commit_messages || [],
      version: changelog.version || "1.0.0",
    });

    await pipelineLog(ctx, "release_atomic_commit",
      `Atomic commit: ${pushResult.committedFiles.length} arquivos em 1 commit (${pushResult.commitSha.slice(0, 7)})`);

    if (pushResult.committedFiles.length === 0) throw new Error("Nenhum arquivo foi commitado com sucesso");

    // ═══ PHASE 4: Post-deploy Verification ═══
    await pipelineLog(ctx, "release_verify_start", "Release Agent: Verificando integridade pós-deploy...");

    const verifyResult = await callAI(apiKey,
      `Você é o "Release Agent" fazendo verificação pós-deploy. Analise o resultado da publicação.
Retorne APENAS JSON:
{"deploy_healthy": true/false, "files_verified": 0, "missing_critical": [], "recommendations": [], "summary": "...", "confidence": 0-100}`,
      `## Repositório: ${pushResult.actualOwner}/${pushResult.actualRepo}\n## Branch: ${resolvedBaseBranch}\n## Commitados (${pushResult.committedFiles.length}):\n${pushResult.committedFiles.join("\n")}\n## Pulados (${pushResult.skippedFiles.length}):\n${pushResult.skippedFiles.join("\n") || "Nenhum"}`,
      true
    );
    totalTokens += verifyResult.tokens; totalCost += verifyResult.costUsd;

    const verifyParsed = safeParseAIJson<any>(verifyResult.content);
    const verification = verifyParsed.ok && verifyParsed.data && typeof verifyParsed.data === "object"
      ? verifyParsed.data
      : {
          deploy_healthy: false,
          files_verified: pushResult.committedFiles.length,
          missing_critical: [],
          recommendations: ["Verificar manualmente o repositório publicado — falha ao parsear JSON da verificação pós-deploy."],
          summary: `Verification parse failure (fail-closed): ${verifyParsed.ok ? "non-object" : verifyParsed.error}`,
          confidence: 0,
        };

    await persistReview(serviceClient, artifacts[0].id, user.id, "release_verification", "approved", JSON.stringify(verification));

    // Save to knowledge base
    await serviceClient.from("org_knowledge_base").insert({
      organization_id: ctx.organizationId,
      title: `Release: ${initiative.title} v${changelog.version || "1.0.0"}`,
      content: changelog.changelog_md || "",
      category: "release_notes",
      source_initiative_id: ctx.initiativeId,
      tags: ["release", "changelog", pushResult.actualRepo],
    });

    // Update brain nodes
    try {
      for (const filePath of pushResult.committedFiles.slice(0, 50)) {
        const node = await getNodeByPath(ctx, filePath);
        if (node) await updateNodeStatus(ctx, node.id, "published");
      }
    } catch (e) { console.error("Brain publish update error:", e); }

    // ═══ Sprint 206: PublishConfirmation contract ═══
    const publishConfirmation: PublishConfirmation = {
      schema_version: "1.0",
      initiative_id: ctx.initiativeId,
      repo_owner: pushResult.actualOwner,
      repo_name: pushResult.actualRepo,
      repo_url: `https://github.com/${pushResult.actualOwner}/${pushResult.actualRepo}`,
      branch: resolvedBaseBranch,
      commit_sha: pushResult.commitSha,
      files_committed: pushResult.committedFiles.length,
      skipped_files: pushResult.skippedFiles,
      preflight_pass: !!preflight.preflight_pass,
      preflight_risk: preflight.risk_level || "low",
      verification_healthy: !!verification.deploy_healthy,
      verification_confidence: verification.confidence || 0,
      security_passed: publishSecReport.passed,
      security_highest_severity: publishSecReport.highest_severity,
      dep_governance_risk: depGovernanceRisk,
      version: changelog.version || "1.0.0",
      published_at: new Date().toISOString(),
    };

    // Single atomic update for stage_status + release metadata (raw object for jsonb)
    await updateInitiative(ctx, {
      stage_status: "published",
      repo_url: `https://github.com/${pushResult.actualOwner}/${pushResult.actualRepo}`,
      commit_hash: pushResult.commitSha,
      build_status: preflight.preflight_pass ? "pass" : "failed",
      deploy_status: "published",
      publish_confirmation: publishConfirmation,
    });

    if (jobId) await completeJob(ctx, jobId, {
      branch: resolvedBaseBranch, files_committed: pushResult.committedFiles.length,
      owner: pushResult.actualOwner, repo: pushResult.actualRepo,
      version: changelog.version || "1.0.0",
      repo_url: pushResult.repoHtmlUrl,
      preflight: { pass: preflight.preflight_pass, risk: preflight.risk_level },
      verification: { healthy: verification.deploy_healthy, confidence: verification.confidence },
      skipped_files: pushResult.skippedFiles,
      publish_confirmation: publishConfirmation,
    }, { model: "routed", costUsd: totalCost, durationMs: Date.now() - startTime });

    await pipelineLog(ctx, "pipeline_publish_complete",
      `Release Agent: ${pushResult.committedFiles.length} arquivos publicados em ${pushResult.actualOwner}/${pushResult.actualRepo} v${changelog.version || "1.0.0"} ✅`);

    return jsonResponse({
      success: true, branch: resolvedBaseBranch,
      files_committed: pushResult.committedFiles.length,
      skipped_files: pushResult.skippedFiles,
      owner: pushResult.actualOwner, repo: pushResult.actualRepo,
      version: changelog.version || "1.0.0",
      repo_url: pushResult.repoHtmlUrl,
      preflight_pass: preflight.preflight_pass,
      deploy_healthy: verification.deploy_healthy,
      job_id: jobId,
      publish_confirmation: publishConfirmation,
    }, 200, req);
  } catch (e) {
    if (jobId) await failJob(ctx, jobId, e instanceof Error ? e.message : "Unknown error");
    return errorResponse(e instanceof Error ? e.message : "Unknown error", 500, req);
  }
});
