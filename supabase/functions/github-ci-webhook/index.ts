import { createClient } from "npm:@supabase/supabase-js@2";
import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { SYSTEM_USER_ID } from "../_shared/auth.ts";
import { assertGitHubApiUrl, extractBearerToken, isValidSecret, isValidUuid } from "../_shared/url-safety.ts";
import { pipelineLog, createJob, completeJob, failJob } from "../_shared/pipeline-helpers.ts";
import { recordError, generateBrainContext } from "../_shared/brain-helpers.ts";
import type { PipelineContext } from "../_shared/pipeline-helpers.ts";
import { decryptSecret } from "../_shared/token-crypto.ts";

/**
 * GitHub CI Webhook — receives native GitHub Actions webhook events
 *
 * Processes workflow_run and check_run events from GitHub.
 * On CI failure: records errors, triggers Fix Swarm.
 * On CI success: marks initiative as validated.
 *
 * Security: validates x-hub-signature-256 using AXIONOS_WEBHOOK_SECRET
 */

async function verifyGitHubSignature(
  secret: string,
  body: string,
  signature: string
): Promise<boolean> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  const digest = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const expected = `sha256=${digest}`;

  // Constant-time comparison
  if (expected.length !== signature.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return mismatch === 0;
}

interface CIError {
  file: string;
  line: number | null;
  column: number | null;
  message: string;
  category: "typescript" | "build" | "dependency" | "runtime";
}

function extractErrorsFromLogs(logs: string): CIError[] {
  const errors: CIError[] = [];
  const tsPattern = /^(.+?)\((\d+),(\d+)\):\s*error\s+TS\d+:\s*(.+)$/gm;
  const vitePattern = /^(?:error|ERROR).*?(?:in\s+)?([^\s:]+):(\d+)?(?::(\d+))?\s*[:\-]\s*(.+)$/gm;

  let match: RegExpExecArray | null;

  while ((match = tsPattern.exec(logs)) !== null) {
    errors.push({
      file: match[1].trim(),
      line: parseInt(match[2]),
      column: parseInt(match[3]),
      message: match[4].trim(),
      category: "typescript",
    });
  }

  while ((match = vitePattern.exec(logs)) !== null) {
    errors.push({
      file: match[1].trim(),
      line: match[2] ? parseInt(match[2]) : null,
      column: match[3] ? parseInt(match[3]) : null,
      message: match[4].trim(),
      category: "build",
    });
  }

  return errors;
}

const MAX_FAILED_JOBS = 3;
const MAX_CI_LOG_BYTES = 100 * 1024; // ~100 KB total UTF-8 text

function isZipHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

async function readCappedPlainText(
  resp: Response,
  maxBytes: number
): Promise<{ text: string; bytesRead: number; isZip: boolean }> {
  if (maxBytes <= 0) {
    await resp.body?.cancel().catch(() => {});
    return { text: "", bytesRead: 0, isZip: false };
  }

  if (!resp.body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (isZipHeader(buf)) {
      return { text: "", bytesRead: 0, isZip: true };
    }
    const slice = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
    return {
      text: new TextDecoder("utf-8", { fatal: false }).decode(slice),
      bytesRead: slice.length,
      isZip: false,
    };
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const header = new Uint8Array(4);
  let headerLen = 0;

  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      if (headerLen < 4) {
        const take = Math.min(4 - headerLen, value.length);
        header.set(value.subarray(0, take), headerLen);
        headerLen += take;
        if (headerLen === 4 && isZipHeader(header)) {
          await reader.cancel().catch(() => {});
          return { text: "", bytesRead: 0, isZip: true };
        }
      }

      const remaining = maxBytes - total;
      const chunk = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(chunk);
      total += chunk.length;

      if (value.length >= remaining) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    return { text: "", bytesRead: 0, isZip: false };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.length;
  }

  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(combined),
    bytesRead: total,
    isZip: false,
  };
}

function normalizeRepoSlug(raw: string): string {
  return raw.trim().replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase();
}

function initiativeMatchesRepo(
  repoUrl: string | null | undefined,
  repoOwner: string,
  repoName: string
): boolean {
  if (!repoUrl || !repoOwner || !repoName) return false;
  const normalized = normalizeRepoSlug(repoUrl);
  const target = `${repoOwner}/${repoName}`.toLowerCase();
  return normalized === target || normalized.endsWith(`/${target}`);
}

interface CandidateInitiative {
  id: string;
  repo_url?: string | null;
  execution_progress?: Record<string, unknown> | null;
}

function pickInitiativeForRepo(
  candidates: CandidateInitiative[] | null | undefined,
  repoOwner: string,
  repoName: string
): CandidateInitiative | null {
  if (!candidates?.length) return null;

  const ownerLower = repoOwner.toLowerCase();
  const repoLower = repoName.toLowerCase();

  // 1. Exact repo_url match
  const byRepoUrl = candidates.find((c) =>
    initiativeMatchesRepo(c.repo_url, repoOwner, repoName)
  );
  if (byRepoUrl) return byRepoUrl;

  // 2. Match via runtime validation repo recorded in execution_progress
  const byProgress = candidates.find((c) => {
    const ep = c.execution_progress as Record<string, unknown> | null | undefined;
    if (!ep) return false;
    const epOwner = typeof ep.runtime_validation_repo_owner === "string"
      ? ep.runtime_validation_repo_owner.toLowerCase()
      : "";
    const epRepo = typeof ep.runtime_validation_repo_name === "string"
      ? ep.runtime_validation_repo_name.toLowerCase()
      : "";
    return epOwner === ownerLower && epRepo === repoLower;
  });
  if (byProgress) return byProgress;

  // 3. Fallback only to an initiative not explicitly linked to another repo
  const unlinked = candidates.find((c) => !c.repo_url || !c.repo_url.trim());
  return unlinked || null;
}

async function fetchPlainTextCILogs(
  githubToken: string,
  repoOwner: string,
  repoName: string,
  event: string,
  runId: string,
  logsUrl: string
): Promise<string> {
  const ghHeaders = {
    Authorization: `Bearer ${githubToken}`,
    Accept: "application/vnd.github.v3+json",
  };
  const encodedOwner = encodeURIComponent(repoOwner);
  const encodedRepo = encodeURIComponent(repoName);

  // Preferred path for workflow_run: fetch failed jobs and download plain-text job logs (NOT the run's binary ZIP)
  if (event === "workflow_run" && runId && repoOwner && repoName) {
    const rawJobsUrl = `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/actions/runs/${encodeURIComponent(String(runId))}/jobs?per_page=30`;
    let safeJobsUrl: string | null = null;
    try {
      safeJobsUrl = assertGitHubApiUrl(rawJobsUrl).toString();
    } catch (urlErr) {
      console.warn(
        "Skipping workflow jobs fetch — URL blocked:",
        urlErr instanceof Error ? urlErr.message : String(urlErr)
      );
    }

    if (safeJobsUrl) {
      const jobsResp = await fetch(safeJobsUrl, { headers: ghHeaders });
      if (jobsResp.ok) {
        const jobsPayload = await jobsResp.json();
        const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : [];
        const failedJobs = jobs
          .filter((j: any) => j && j.conclusion === "failure" && j.id != null)
          .slice(0, MAX_FAILED_JOBS);

        const parts: string[] = [];
        let totalBytes = 0;

        for (const job of failedJobs) {
          if (totalBytes >= MAX_CI_LOG_BYTES) break;
          const jobIdStr = String(job.id);
          if (!/^\d+$/.test(jobIdStr)) continue;

          const rawJobLogUrl = `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/actions/jobs/${jobIdStr}/logs`;
          let safeJobLogUrl: string | null = null;
          try {
            safeJobLogUrl = assertGitHubApiUrl(rawJobLogUrl).toString();
          } catch (urlErr) {
            console.warn(
              `Skipping job log fetch for job ${jobIdStr} — URL blocked:`,
              urlErr instanceof Error ? urlErr.message : String(urlErr)
            );
            continue;
          }

          const jobLogResp = await fetch(safeJobLogUrl, { headers: ghHeaders });
          if (!jobLogResp.ok) {
            const errText = await jobLogResp.text().catch(() => "");
            console.warn(`Failed to fetch job ${jobIdStr} logs (HTTP ${jobLogResp.status}): ${errText.slice(0, 200)}`);
            continue;
          }

          const budget = MAX_CI_LOG_BYTES - totalBytes;
          const { text, bytesRead, isZip } = await readCappedPlainText(jobLogResp, budget);
          if (isZip) {
            console.warn(`Skipping job ${jobIdStr} logs — binary ZIP payload detected`);
            continue;
          }
          if (text) {
            parts.push(`=== Job: ${job.name || jobIdStr} ===\n${text}`);
            totalBytes += bytesRead;
          }
        }

        if (parts.length > 0) {
          return parts.join("\n\n");
        }
      } else {
        const errText = await jobsResp.text().catch(() => "");
        console.warn(`Failed to list jobs for run ${runId} (HTTP ${jobsResp.status}): ${errText.slice(0, 200)}`);
      }
    }
  }

  // Fallback to logsUrl ONLY if it is an allowed api.github.com URL and NOT a binary `/logs` zip endpoint
  if (logsUrl) {
    let parsedLogsUrl: URL | null = null;
    try {
      parsedLogsUrl = assertGitHubApiUrl(logsUrl);
    } catch (urlErr) {
      console.warn(
        "Skipping CI logs fetch — URL is not an allowed api.github.com endpoint:",
        logsUrl,
        urlErr instanceof Error ? urlErr.message : String(urlErr)
      );
      return "";
    }

    if (/\/logs\/?$/i.test(parsedLogsUrl.pathname) || /\.zip$/i.test(parsedLogsUrl.pathname)) {
      console.warn("Skipping binary ZIP logs endpoint fallback:", parsedLogsUrl.pathname);
      return "";
    }

    const logResp = await fetch(parsedLogsUrl.toString(), { headers: ghHeaders });
    if (!logResp.ok) {
      await logResp.text().catch(() => {});
      return "";
    }

    const { text, isZip } = await readCappedPlainText(logResp, MAX_CI_LOG_BYTES);
    if (isZip) {
      console.warn("Skipping CI logs fallback — response starts with ZIP magic bytes (PK\\x03\\x04)");
      return "";
    }
    return text;
  }

  return "";
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const primaryWebhookSecret = Deno.env.get("AXIONOS_WEBHOOK_SECRET");
    const legacyWebhookSecret = Deno.env.get("SYNKRAIOS_WEBHOOK_SECRET");
    const configuredSecrets = [primaryWebhookSecret, legacyWebhookSecret].filter((s): s is string => !!s);
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (configuredSecrets.length === 0 || !serviceRoleKey) {
      console.error("Missing AXIONOS_WEBHOOK_SECRET / SYNKRAIOS_WEBHOOK_SECRET or SUPABASE_SERVICE_ROLE_KEY");
      return errorResponse("Server configuration error", 500, req);
    }
    const webhookSecret = configuredSecrets[0];

    // ── Auth: GitHub signature OR Bearer token (timing-safe) ──
    const rawBody = await req.text();
    const githubSignature = req.headers.get("x-hub-signature-256");
    const authHeader = req.headers.get("Authorization");
    const bearerToken = extractBearerToken(authHeader);
    const githubEvent = req.headers.get("x-github-event");

    let isGitHubNative = false;

    if (githubSignature) {
      // Native GitHub webhook with HMAC signature (check primary then legacy secret)
      let valid = false;
      for (const secret of configuredSecrets) {
        if (await verifyGitHubSignature(secret, rawBody, githubSignature)) {
          valid = true;
          break;
        }
      }
      if (!valid) {
        console.error("GitHub webhook signature verification failed");
        return errorResponse("Invalid webhook signature", 401, req);
      }
      isGitHubNative = true;
    } else if (configuredSecrets.some((secret) => isValidSecret(bearerToken, secret))) {
      // Internal call with Bearer token (from CI workflow curl)
      isGitHubNative = false;
    } else {
      return errorResponse("Unauthorized — invalid signature or token", 401, req);
    }

    const serviceClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      serviceRoleKey
    );

    // GitHub may send as application/x-www-form-urlencoded with payload=...
    let payload: any;
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(rawBody);
      const payloadStr = params.get("payload");
      if (!payloadStr) {
        return errorResponse("Missing 'payload' in form-encoded body", 400, req);
      }
      payload = JSON.parse(payloadStr);
    } else {
      payload = JSON.parse(rawBody);
    }

    // ── Handle GitHub native events ──
    if (isGitHubNative && githubEvent) {
      return await handleGitHubEvent(serviceClient, githubEvent, payload, webhookSecret, req);
    }

    // ── Handle internal CI webhook (existing format from pipeline-ci-webhook) ──
    return await handleInternalCIWebhook(serviceClient, payload, webhookSecret, req);
  } catch (e) {
    console.error("GitHub CI webhook error:", e);
    return errorResponse(e instanceof Error ? e.message : "Unknown error", 500, req);
  }
});

/**
 * Handle native GitHub webhook events (workflow_run, check_run)
 */
async function handleGitHubEvent(
  serviceClient: ReturnType<typeof createClient>,
  event: string,
  payload: any,
  webhookSecret: string,
  req: Request
): Promise<Response> {
  console.log(`GitHub event received: ${event}`);

  if (event === "ping") {
    return jsonResponse({ success: true, message: "pong", hook_id: payload.hook_id }, 200, req);
  }

  // ── Repo lifecycle events ──
  if (event === "repository") {
    return await handleRepoLifecycleEvent(serviceClient, payload, req);
  }
  if (event === "delete") {
    return await handleBranchDeleteEvent(serviceClient, payload, req);
  }
  if (event === "deployment_status") {
    return await handleDeploymentStatusEvent(serviceClient, payload, req);
  }

  if (!["workflow_run", "check_run", "status"].includes(event)) {
    return jsonResponse({ success: true, message: `Event '${event}' ignored` }, 200, req);
  }

  // For workflow/check events, only process completed actions
  if (event === "workflow_run" || event === "check_run") {
    const action = payload.action;
    if (action !== "completed") {
      return jsonResponse({ success: true, message: `Action '${action}' ignored, waiting for 'completed'` }, 200, req);
    }
  }

  const repo = payload.repository;
  const repoOwner = repo?.owner?.login || "";
  const repoName = repo?.name || "";
  const repoFullName = `${repoOwner}/${repoName}`;

  let conclusion: string;
  let commitSha: string;
  let runId: string;
  let logsUrl: string;
  let workflowName: string;
  let headBranch = "";

  if (event === "workflow_run") {
    const wr = payload.workflow_run;
    conclusion = wr.conclusion; // success, failure, cancelled
    commitSha = wr.head_sha;
    runId = String(wr.id);
    logsUrl = wr.logs_url || wr.html_url || "";
    workflowName = wr.name || payload.workflow?.name || "unknown";
    headBranch = wr.head_branch || "";
  } else if (event === "check_run") {
    const cr = payload.check_run;
    conclusion = cr.conclusion; // success, failure, etc.
    commitSha = cr.head_sha;
    runId = String(cr.id);
    logsUrl = cr.html_url || "";
    workflowName = cr.name || "check_run";
    headBranch = cr.check_suite?.head_branch || "";
  } else {
    // status (commit status fallback when workflow_run/check_run isn't delivered)
    const state = payload.state as string | undefined;
    if (!state || state === "pending") {
      return jsonResponse({ success: true, message: `Status state '${state || "unknown"}' ignored` }, 200, req);
    }

    conclusion = state === "success" ? "success" : (state === "failure" || state === "error") ? "failure" : state;
    commitSha = payload.sha || "";
    runId = String(payload.id || payload.context || Date.now());
    logsUrl = payload.target_url || "";
    workflowName = payload.context || "commit_status";
    headBranch = payload.branches?.[0]?.name || "";

    console.log(`Status event fallback: ${workflowName} → ${state}`);
  }

  console.log(`CI result: ${workflowName} → ${conclusion} (${repoFullName}@${commitSha.slice(0, 7)})`);

  // ── Find initiative linked to this repo ──
  const { data: gitConns } = await serviceClient
    .from("git_connections")
    .select("organization_id, workspace_id")
    .eq("repo_owner", repoOwner)
    .eq("repo_name", repoName)
    .eq("status", "active")
    .limit(1);

  if (!gitConns?.length) {
    console.log(`No git connection found for ${repoFullName}`);
    return jsonResponse({
      success: true,
      message: `No linked initiative for ${repoFullName}`,
      conclusion,
    }, 200, req);
  }

  const orgId = gitConns[0].organization_id;

  // Find active initiative for this org, matching repo_url to avoid cross-repo collisions
  const { data: initiatives } = await serviceClient
    .from("initiatives")
    .select("id, repo_url, execution_progress")
    .eq("organization_id", orgId)
    .in("stage_status", ["in_progress", "validating", "published", "build_repaired", "repairing_build"])
    .order("updated_at", { ascending: false })
    .limit(25);

  const matchedInitiative = pickInitiativeForRepo(
    initiatives as CandidateInitiative[] | null,
    repoOwner,
    repoName
  );

  if (!matchedInitiative) {
    console.log(`No active initiative matching ${repoFullName} for org ${orgId}`);
    return jsonResponse({
      success: true,
      message: "No active initiative found",
      conclusion,
    }, 200, req);
  }

  const initiativeId = matchedInitiative.id;
  const ctx: PipelineContext = {
    serviceClient,
    userId: SYSTEM_USER_ID,
    initiativeId,
    organizationId: orgId,
  };

  const jobId = await createJob(ctx, "ci_webhook", {
    event,
    repo: repoFullName,
    run_id: runId,
    commit_sha: commitSha,
    workflow: workflowName,
  });

  // ── CI SUCCESS ──
  if (conclusion === "success") {
    await pipelineLog(ctx, "ci_build_success",
      `CI passed: ${workflowName} (${repoFullName}@${commitSha.slice(0, 7)})`,
      { run_id: runId, workflow: workflowName });

    // Preserve existing execution_progress fields and merge CI success data
    const { data: currentInit } = await serviceClient
      .from("initiatives")
      .select("execution_progress")
      .eq("id", initiativeId)
      .single();

    const existingProgress = (currentInit?.execution_progress as Record<string, unknown>) || {};

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existingProgress,
        ci_status: "success",
        ci_run_id: runId,
        ci_passed_at: new Date().toISOString(),
        ci_workflow: workflowName,
        ci_commit_sha: commitSha,
        runtime_validation_status: "passed",
      },
      stage_status: "ready_to_publish",
    }).eq("id", initiativeId);

    if (jobId) await completeJob(ctx, jobId, {
      status: "success",
      conclusion,
      workflow: workflowName,
    }, { costUsd: 0, durationMs: 0 });

    return jsonResponse({
      success: true,
      status: "passed",
      conclusion,
      initiative_id: initiativeId,
      message: "CI build success recorded",
    }, 200, req);
  }

  // ── CI FAILURE ──
  if (conclusion === "failure") {
    await pipelineLog(ctx, "ci_build_failure",
      `CI failed: ${workflowName} (${repoFullName}@${commitSha.slice(0, 7)}). Triggering Fix Swarm...`,
      { run_id: runId, workflow: workflowName, logs_url: logsUrl });

    // Try to fetch plain-text job logs for error extraction (avoids binary ZIP from workflow_run.logs_url)
    let extractedErrors: CIError[] = [];
    let buildLog = "";

    try {
      const { data: gitConn } = await serviceClient
        .from("git_connections")
        .select("github_token")
        .eq("organization_id", orgId)
        .eq("repo_owner", repoOwner)
        .eq("repo_name", repoName)
        .eq("status", "active")
        .limit(1)
        .maybeSingle();

      const decryptedGitHubToken = await decryptSecret(gitConn?.github_token);
      if (decryptedGitHubToken) {
        buildLog = await fetchPlainTextCILogs(
          decryptedGitHubToken,
          repoOwner,
          repoName,
          event,
          runId,
          logsUrl
        );
        if (buildLog) {
          extractedErrors = extractErrorsFromLogs(buildLog);
        }
      }
    } catch (e) {
      console.error("Failed to fetch CI logs:", e);
    }

    // Record errors in project_errors
    for (const err of extractedErrors.slice(0, 30)) {
      await recordError(ctx, err.message, err.category, err.file,
        `CI ${err.category} error at ${err.file}:${err.line || "?"}`,
        `Fix: ${err.message}`);
    }

    // Update initiative with CI failure data (preserve existing progress)
    const { data: currentInitFail } = await serviceClient
      .from("initiatives")
      .select("execution_progress")
      .eq("id", initiativeId)
      .single();

    const existingProgressFail = (currentInitFail?.execution_progress as Record<string, unknown>) || {};

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existingProgressFail,
        ci_status: "failed",
        ci_run_id: runId,
        ci_failed_at: new Date().toISOString(),
        ci_workflow: workflowName,
        ci_commit_sha: commitSha,
        ci_logs_url: logsUrl,
        ci_errors: extractedErrors.slice(0, 50),
        ci_build_log: buildLog.slice(0, 5000),
        runtime_validation_status: "failed",
      },
      stage_status: "validating",
    }).eq("id", initiativeId);

    if (jobId) await completeJob(ctx, jobId, {
      status: "failure",
      conclusion,
      errors_count: extractedErrors.length,
      workflow: workflowName,
    }, { costUsd: 0, durationMs: 0 });

    // ── Trigger Build Self-Healing Pipeline ──
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const currentAttempt = (existingProgressFail?.self_healing_attempt as number) || 0;
    try {
      const healResp = await fetch(`${supabaseUrl}/functions/v1/build-self-healing`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${webhookSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          initiative_id: initiativeId,
          organization_id: orgId,
          build_log: buildLog.slice(0, 10000),
          attempt: currentAttempt + 1,
          owner: repoOwner,
          repo: repoName,
        }),
      });

      if (!healResp.ok) {
        const errText = await healResp.text().catch(() => "");
        throw new Error(`build-self-healing HTTP ${healResp.status}: ${errText.slice(0, 300)}`);
      }
      const healResult = await healResp.json();
      await pipelineLog(ctx, "self_healing_triggered",
        `Build Self-Healing triggered (attempt ${currentAttempt + 1}): ${healResult.patches_applied || 0} patches applied`,
        { self_healing_result: healResult });

      return jsonResponse({
        success: true,
        status: "failed",
        conclusion,
        initiative_id: initiativeId,
        errors_count: extractedErrors.length,
        self_healing_triggered: true,
        self_healing_result: healResult,
        message: "CI failure recorded. Build Self-Healing triggered.",
      }, 200, req);
    } catch (healError) {
      console.error("Build Self-Healing trigger failed:", healError);
      await pipelineLog(ctx, "self_healing_trigger_failed",
        `Build Self-Healing failed: ${healError instanceof Error ? healError.message : "Unknown"}`,
        { error: String(healError) });

      // Fallback to Fix Orchestrator (PR-based)
      try {
        const orchResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-fix-orchestrator`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${webhookSecret}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            initiative_id: initiativeId,
            organization_id: orgId,
            ci_run_id: runId,
            owner: repoOwner,
            repo: repoName,
            base_branch: headBranch || "main",
          }),
        });
        if (!orchResp.ok) {
          const errText = await orchResp.text().catch(() => "");
          console.warn(`Fallback pipeline-fix-orchestrator HTTP ${orchResp.status}: ${errText.slice(0, 300)}`);
        } else {
          const orchResult = await orchResp.json();
          await pipelineLog(ctx, "fix_swarm_fallback",
            `Fallback Fix Swarm triggered: ${orchResult.files_fixed || 0} fixes`,
            { orchestrator_result: orchResult });
        }
      } catch (fallbackErr) {
        console.warn("Fallback Fix Orchestrator trigger failed:", fallbackErr);
      }

      return jsonResponse({
        success: true,
        status: "failed",
        conclusion,
        initiative_id: initiativeId,
        errors_count: extractedErrors.length,
        self_healing_triggered: false,
        message: "CI failure recorded. Self-Healing trigger failed.",
      }, 200, req);
    }
  }

  // ── Other conclusions (cancelled, timed_out, etc.) ──
  await pipelineLog(ctx, "ci_webhook_received",
    `CI event: ${workflowName} → ${conclusion} (${repoFullName})`,
    { run_id: runId, conclusion });

  if (jobId) await completeJob(ctx, jobId, { conclusion }, { costUsd: 0, durationMs: 0 });

  return jsonResponse({
    success: true,
    status: conclusion,
    initiative_id: initiativeId,
    message: `CI conclusion '${conclusion}' recorded`,
  }, 200, req);
}

/**
 * Handle internal CI webhook format (backward compatible with pipeline-ci-webhook)
 */
async function handleInternalCIWebhook(
  serviceClient: ReturnType<typeof createClient>,
  payload: any,
  webhookSecret: string,
  req: Request
): Promise<Response> {
  const {
    initiative_id,
    organization_id: payloadOrgId,
    status,
    build_log = "",
    duration_ms = 0,
    repo_owner,
    repo_name,
    run_id,
    commit_sha,
    base_branch,
  } = payload;
  const errors = Array.isArray(payload.errors) ? payload.errors : [];

  if (!isValidUuid(initiative_id)) {
    return errorResponse("Valid initiative_id is required", 400, req);
  }

  // Derive and verify organization_id from initiatives table instead of trusting payload
  const { data: initiativeRecord } = await serviceClient
    .from("initiatives")
    .select("id, organization_id, execution_progress")
    .eq("id", initiative_id)
    .maybeSingle();

  if (!initiativeRecord) {
    return notFoundOrForbiddenResponse("Initiative", req);
  }

  const organizationId = initiativeRecord.organization_id as string;
  if (payloadOrgId && payloadOrgId !== organizationId) {
    return notFoundOrForbiddenResponse("Initiative", req);
  }

  const existingProgress =
    (initiativeRecord.execution_progress as Record<string, unknown>) || {};

  const ctx: PipelineContext = {
    serviceClient,
    userId: SYSTEM_USER_ID,
    initiativeId: initiative_id,
    organizationId,
  };

  const jobId = await createJob(ctx, "ci_validation", {
    repo: `${repo_owner}/${repo_name}`,
    run_id,
    commit_sha,
  });

  if (status === "success") {
    await pipelineLog(ctx, "ci_build_success",
      `CI passed (${duration_ms}ms)`,
      { repo: `${repo_owner}/${repo_name}`, run_id });

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existingProgress,
        ci_status: "success",
        ci_run_id: run_id,
        ci_passed_at: new Date().toISOString(),
      },
    }).eq("id", initiative_id);

    if (jobId) await completeJob(ctx, jobId, {
      status: "success", duration_ms, errors_count: 0,
    }, { costUsd: 0, durationMs: duration_ms });

    return jsonResponse({ success: true, status: "passed", message: "CI validation passed" }, 200, req);
  }

  // Failure
  await pipelineLog(ctx, "ci_build_failure",
    `CI failed: ${errors.length} errors (${duration_ms}ms). Triggering Fix Swarm...`,
    { errors_count: errors.length, run_id });

  for (const err of errors.slice(0, 30)) {
    await recordError(ctx, err.message, err.category || "typescript", err.file,
      `CI ${err.category} error at ${err.file}:${err.line || "?"}`, `Fix: ${err.message}`);
  }

  await serviceClient.from("initiatives").update({
    execution_progress: {
      ...existingProgress,
      ci_errors: errors.slice(0, 50),
      ci_build_log: build_log?.slice(0, 5000),
      ci_status: "failed",
      ci_run_id: run_id,
      ci_failed_at: new Date().toISOString(),
    },
    stage_status: "validating",
  }).eq("id", initiative_id);

  if (jobId) await completeJob(ctx, jobId, {
    status: "failure", errors_count: errors.length,
    errors: errors.slice(0, 30), duration_ms,
  }, { costUsd: 0, durationMs: duration_ms });

  // Trigger Fix Orchestrator
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  try {
    const orchResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-fix-orchestrator`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${webhookSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        initiative_id,
        organization_id: organizationId,
        ci_run_id: run_id,
        owner: repo_owner,
        repo: repo_name,
        base_branch: base_branch || "main",
      }),
    });

    if (!orchResp.ok) {
      const errText = await orchResp.text().catch(() => "");
      throw new Error(`pipeline-fix-orchestrator HTTP ${orchResp.status}: ${errText.slice(0, 300)}`);
    }
    const orchResult = await orchResp.json();
    await pipelineLog(ctx, "fix_swarm_triggered",
      `Fix Swarm triggered: ${orchResult.files_fixed || 0} fixes`,
      { orchestrator_result: orchResult });

    return jsonResponse({
      success: true, status: "failed",
      errors_count: errors.length,
      fix_swarm_triggered: true,
      fix_result: orchResult,
    }, 200, req);
  } catch (orchError) {
    console.error("Fix Orchestrator trigger failed:", orchError);
    return jsonResponse({
      success: true, status: "failed",
      errors_count: errors.length,
      fix_swarm_triggered: false,
      message: "CI errors recorded. Fix Swarm trigger failed.",
    }, 200, req);
  }
}

// ═══════════════════════════════════════════════
// REPO LIFECYCLE HANDLERS
// ═══════════════════════════════════════════════

/** Find initiative + context for a repo */
async function findInitiativeForRepo(
  serviceClient: ReturnType<typeof createClient>,
  repoOwner: string,
  repoName: string
): Promise<{ ctx: PipelineContext; initiativeId: string; orgId: string } | null> {
  const { data: gitConns } = await serviceClient
    .from("git_connections")
    .select("organization_id")
    .eq("repo_owner", repoOwner)
    .eq("repo_name", repoName)
    .eq("status", "active")
    .limit(1);

  if (!gitConns?.length) return null;
  const orgId = gitConns[0].organization_id;

  const { data: initiatives } = await serviceClient
    .from("initiatives")
    .select("id, repo_url, execution_progress")
    .eq("organization_id", orgId)
    .in("stage_status", ["published", "ready_to_publish", "validating", "in_progress", "completed", "build_repaired", "repairing_build"])
    .order("updated_at", { ascending: false })
    .limit(25);

  const matched = pickInitiativeForRepo(
    initiatives as CandidateInitiative[] | null,
    repoOwner,
    repoName
  );
  if (!matched) return null;

  const initiativeId = matched.id;
  return {
    ctx: { serviceClient, userId: SYSTEM_USER_ID, initiativeId, organizationId: orgId },
    initiativeId,
    orgId,
  };
}

/** Handle repository deleted, archived, privatized */
async function handleRepoLifecycleEvent(
  serviceClient: ReturnType<typeof createClient>,
  payload: any,
  req: Request
): Promise<Response> {
  const action = payload.action; // deleted, archived, privatized, publicized, unarchived
  const repo = payload.repository;
  const repoOwner = repo?.owner?.login || "";
  const repoName = repo?.name || "";
  const fullName = `${repoOwner}/${repoName}`;

  console.log(`Repository event: ${action} on ${fullName}`);

  const found = await findInitiativeForRepo(serviceClient, repoOwner, repoName);
  if (!found) {
    return jsonResponse({ success: true, message: `No linked initiative for ${fullName}` }, 200, req);
  }
  const { ctx, initiativeId } = found;

  if (action === "deleted") {
    await pipelineLog(ctx, "repo_deleted",
      `⚠️ Repositório ${fullName} foi DELETADO! Pipeline bloqueado.`,
      { repo: fullName });

    const { data: currentInit } = await serviceClient
      .from("initiatives").select("execution_progress").eq("id", initiativeId).single();
    const existing = (currentInit?.execution_progress as Record<string, unknown>) || {};

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existing,
        repo_status: "deleted",
        repo_deleted_at: new Date().toISOString(),
        repo_alert: `Repositório ${fullName} foi deletado. Re-publicação necessária.`,
      },
    }).eq("id", initiativeId);

    // Auto-republish: trigger pipeline-publish
    let autoRepublished = false;
    try {
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const repubResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-publish`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ initiativeId, stage: "publish" }),
      });
      if (!repubResp.ok) {
        const errText = await repubResp.text().catch(() => "");
        console.warn(`Auto-republish after repo delete failed (HTTP ${repubResp.status}): ${errText.slice(0, 300)}`);
        await pipelineLog(ctx, "auto_republish_failed",
          `Falha ao tentar re-publicar automaticamente após deleção de ${fullName} (HTTP ${repubResp.status})`);
      } else {
        await repubResp.text().catch(() => {});
        autoRepublished = true;
        await pipelineLog(ctx, "auto_republish_triggered",
          `Auto re-publicação acionada após deleção do repositório ${fullName}`);
      }
    } catch (e) {
      console.error("Auto-republish failed:", e);
      await pipelineLog(ctx, "auto_republish_failed",
        `Falha ao tentar re-publicar automaticamente: ${e instanceof Error ? e.message : "Unknown"}`);
    }

    return jsonResponse({ success: true, action: "repo_deleted", initiative_id: initiativeId, auto_republish: autoRepublished }, 200, req);
  }

  if (action === "archived" || action === "privatized") {
    const label = action === "archived" ? "ARQUIVADO" : "tornado PRIVADO";
    await pipelineLog(ctx, `repo_${action}`,
      `⚠️ Repositório ${fullName} foi ${label}.`,
      { repo: fullName, action });

    const { data: currentInit } = await serviceClient
      .from("initiatives").select("execution_progress").eq("id", initiativeId).single();
    const existing = (currentInit?.execution_progress as Record<string, unknown>) || {};

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existing,
        repo_status: action,
        [`repo_${action}_at`]: new Date().toISOString(),
        repo_alert: `Repositório ${fullName} foi ${label}.`,
      },
    }).eq("id", initiativeId);

    return jsonResponse({ success: true, action: `repo_${action}`, initiative_id: initiativeId }, 200, req);
  }

  return jsonResponse({ success: true, message: `Repository action '${action}' noted` }, 200, req);
}

/** Handle branch deletion */
async function handleBranchDeleteEvent(
  serviceClient: ReturnType<typeof createClient>,
  payload: any,
  req: Request
): Promise<Response> {
  const refType = payload.ref_type; // "branch" or "tag"
  const ref = payload.ref; // branch name
  const repo = payload.repository;
  const repoOwner = repo?.owner?.login || "";
  const repoName = repo?.name || "";
  const fullName = `${repoOwner}/${repoName}`;

  if (refType !== "branch") {
    return jsonResponse({ success: true, message: `Delete of ${refType} '${ref}' ignored` }, 200, req);
  }

  console.log(`Branch deleted: ${ref} on ${fullName}`);

  const found = await findInitiativeForRepo(serviceClient, repoOwner, repoName);
  if (!found) {
    return jsonResponse({ success: true, message: `No linked initiative for ${fullName}` }, 200, req);
  }
  const { ctx, initiativeId } = found;

  // Check if it's the default branch
  const { data: gitConn } = await serviceClient.from("git_connections")
    .select("default_branch")
    .eq("organization_id", found.orgId)
    .eq("repo_owner", repoOwner)
    .eq("repo_name", repoName)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();

  const isDefault = gitConn?.default_branch === ref || ref === "main";

  await pipelineLog(ctx, "branch_deleted",
    `⚠️ Branch '${ref}' deletada em ${fullName}${isDefault ? " (BRANCH PRINCIPAL!)" : ""}`,
    { repo: fullName, branch: ref, is_default: isDefault });

  if (isDefault) {
    const { data: currentInit } = await serviceClient
      .from("initiatives").select("execution_progress").eq("id", initiativeId).single();
    const existing = (currentInit?.execution_progress as Record<string, unknown>) || {};

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existing,
        repo_status: "branch_deleted",
        deleted_branch: ref,
        branch_deleted_at: new Date().toISOString(),
        repo_alert: `Branch principal '${ref}' deletada em ${fullName}. Re-publicação necessária.`,
      },
    }).eq("id", initiativeId);

    // Auto-republish
    try {
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const repubResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-publish`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ initiativeId, stage: "publish" }),
      });
      if (!repubResp.ok) {
        const errText = await repubResp.text().catch(() => "");
        console.warn(`Auto-republish after branch delete failed (HTTP ${repubResp.status}): ${errText.slice(0, 300)}`);
        await pipelineLog(ctx, "auto_republish_failed",
          `Falha ao re-publicar após deleção da branch '${ref}' (HTTP ${repubResp.status})`);
      } else {
        await repubResp.text().catch(() => {});
        await pipelineLog(ctx, "auto_republish_triggered",
          `Auto re-publicação acionada após deleção da branch '${ref}'`);
      }
    } catch (e) {
      console.error("Auto-republish after branch delete failed:", e);
    }
  }

  return jsonResponse({ success: true, action: "branch_deleted", branch: ref, is_default: isDefault, initiative_id: initiativeId }, 200, req);
}

/** Handle Vercel/deployment status events */
async function handleDeploymentStatusEvent(
  serviceClient: ReturnType<typeof createClient>,
  payload: any,
  req: Request
): Promise<Response> {
  const state = payload.deployment_status?.state; // success, failure, error, pending
  const envUrl = payload.deployment_status?.environment_url || payload.deployment?.payload?.web_url || "";
  const repo = payload.repository;
  const repoOwner = repo?.owner?.login || "";
  const repoName = repo?.name || "";
  const fullName = `${repoOwner}/${repoName}`;

  console.log(`Deployment status: ${state} on ${fullName}`);

  if (!state || state === "pending" || state === "inactive") {
    return jsonResponse({ success: true, message: `Deployment state '${state}' ignored` }, 200, req);
  }

  const found = await findInitiativeForRepo(serviceClient, repoOwner, repoName);
  if (!found) {
    return jsonResponse({ success: true, message: `No linked initiative for ${fullName}` }, 200, req);
  }
  const { ctx, initiativeId } = found;

  const { data: currentInit } = await serviceClient
    .from("initiatives").select("execution_progress").eq("id", initiativeId).single();
  const existing = (currentInit?.execution_progress as Record<string, unknown>) || {};

  if (state === "success") {
    await pipelineLog(ctx, "deploy_success",
      `✅ Deploy bem-sucedido em ${fullName}${envUrl ? ` → ${envUrl}` : ""}`,
      { repo: fullName, environment_url: envUrl });

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existing,
        deploy_status: "success",
        deploy_url: envUrl,
        deployed_at: new Date().toISOString(),
      },
    }).eq("id", initiativeId);
  } else if (state === "failure" || state === "error") {
    const desc = payload.deployment_status?.description || "Deploy failed";
    await pipelineLog(ctx, "deploy_failed",
      `❌ Deploy falhou em ${fullName}: ${desc}`,
      { repo: fullName, error: desc });

    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existing,
        deploy_status: "failed",
        deploy_error: desc,
        deploy_failed_at: new Date().toISOString(),
        repo_alert: `Deploy falhou em ${fullName}: ${desc}`,
      },
    }).eq("id", initiativeId);

    // Trigger Build Self-Healing on deploy failure
    try {
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const currentAttempt = (existing?.self_healing_attempt as number) || 0;
      const healResp = await fetch(`${supabaseUrl}/functions/v1/build-self-healing`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          initiative_id: initiativeId,
          organization_id: found.orgId,
          build_log: desc,
          attempt: currentAttempt + 1,
          owner: repoOwner,
          repo: repoName,
        }),
      });
      if (!healResp.ok) {
        const errText = await healResp.text().catch(() => "");
        throw new Error(`build-self-healing HTTP ${healResp.status}: ${errText.slice(0, 300)}`);
      }
      await healResp.text().catch(() => {});
      await pipelineLog(ctx, "self_healing_deploy_triggered",
        `Build Self-Healing triggered after deploy failure on ${fullName}`);
    } catch (e) {
      console.error("Self-Healing after deploy failure failed:", e);
      // Fallback to republish
      try {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const repubResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-publish`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${serviceRoleKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ initiativeId, stage: "publish" }),
        });
        if (!repubResp.ok) {
          const errText = await repubResp.text().catch(() => "");
          console.warn(`Fallback auto-republish after deploy failure failed (HTTP ${repubResp.status}): ${errText.slice(0, 300)}`);
        } else {
          await repubResp.text().catch(() => {});
        }
      } catch (repubErr) {
        console.warn("Fallback auto-republish after deploy failure threw:", repubErr);
      }
    }
  }

  return jsonResponse({ success: true, action: `deploy_${state}`, initiative_id: initiativeId }, 200, req);
}
