import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { requireWebhookOrServiceRole, SYSTEM_USER_ID } from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import { callAI } from "../_shared/ai-client.ts";
import { pipelineLog, createJob, completeJob, failJob } from "../_shared/pipeline-helpers.ts";
import { recordError, getNodeByPath, getNodeDependencies, generateBrainContext } from "../_shared/brain-helpers.ts";
import type { PipelineContext } from "../_shared/pipeline-helpers.ts";

/**
 * CI Webhook — receives GitHub Actions workflow results
 *
 * On CI failure:
 *   1. Records errors in project_errors
 *   2. Triggers Fix Orchestrator to auto-fix and create PR
 *   3. Updates initiative status
 *
 * Auth: AXIONOS_WEBHOOK_SECRET
 */

interface CIError {
  file: string;
  line: number | null;
  column: number | null;
  message: string;
  category: "typescript" | "build" | "dependency" | "runtime";
}

interface CIWebhookPayload {
  initiative_id: string;
  organization_id: string;
  status: "success" | "failure";
  errors: CIError[];
  build_log: string;
  duration_ms: number;
  repo_owner: string;
  repo_name: string;
  run_id: string;
  commit_sha: string;
  base_branch?: string;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const auth = requireWebhookOrServiceRole(req);
    if (auth instanceof Response) return auth;
    const { serviceClient } = auth;

    const payload: CIWebhookPayload = await req.json();

    if (!isValidUuid(payload.initiative_id)) {
      return errorResponse("Valid initiative_id is required", 400, req);
    }

    // Derive and verify organization_id from the initiatives table instead of trusting payload
    const { data: initiativeRecord } = await serviceClient
      .from("initiatives")
      .select("id, organization_id, execution_progress")
      .eq("id", payload.initiative_id)
      .maybeSingle();
    if (!initiativeRecord) {
      return notFoundOrForbiddenResponse("Initiative", req);
    }

    const organizationId = initiativeRecord.organization_id as string;
    if (payload.organization_id && payload.organization_id !== organizationId) {
      return notFoundOrForbiddenResponse("Initiative", req);
    }

    const existingProgress =
      (initiativeRecord.execution_progress as Record<string, unknown>) || {};

    const ctx: PipelineContext = {
      serviceClient,
      userId: SYSTEM_USER_ID,
      initiativeId: payload.initiative_id,
      organizationId,
    };

    const jobId = await createJob(ctx, "ci_validation", {
      repo: `${payload.repo_owner}/${payload.repo_name}`,
      run_id: payload.run_id,
      commit_sha: payload.commit_sha,
    });

    if (payload.status === "success") {
      await pipelineLog(ctx, "ci_validation_passed",
        `CI passed: npm install + tsc + vite build OK (${payload.duration_ms}ms)`,
        { repo: `${payload.repo_owner}/${payload.repo_name}`, run_id: payload.run_id });

      // Mark initiative as fully validated (merge into existing execution_progress)
      await serviceClient.from("initiatives").update({
        execution_progress: {
          ...existingProgress,
          ci_status: "success",
          ci_run_id: payload.run_id,
          ci_passed_at: new Date().toISOString(),
        },
      }).eq("id", payload.initiative_id);

      if (jobId) await completeJob(ctx, jobId, {
        status: "success", duration_ms: payload.duration_ms, errors_count: 0,
      }, { costUsd: 0, durationMs: payload.duration_ms });

      return jsonResponse({ success: true, status: "passed", message: "CI validation passed" }, 200, req);
    }

    const errors = Array.isArray(payload.errors) ? payload.errors : [];

    // ❌ CI failed — record errors
    await pipelineLog(ctx, "ci_validation_failed",
      `CI failed: ${errors.length} erros (${payload.duration_ms}ms). Triggering Fix Swarm...`,
      { errors_count: errors.length, run_id: payload.run_id });

    for (const err of errors.slice(0, 30)) {
      await recordError(ctx, err.message, err.category || "typescript", err.file,
        `CI ${err.category} error at ${err.file}:${err.line || "?"}`, `Fix: ${err.message}`);
    }

    // Store errors in initiative for Fix Orchestrator (merge into existing execution_progress)
    await serviceClient.from("initiatives").update({
      execution_progress: {
        ...existingProgress,
        ci_errors: errors.slice(0, 50),
        ci_build_log: payload.build_log?.slice(0, 5000),
        ci_status: "failed",
        ci_run_id: payload.run_id,
        ci_failed_at: new Date().toISOString(),
      },
      stage_status: "validating",
    }).eq("id", payload.initiative_id);

    if (jobId) await completeJob(ctx, jobId, {
      status: "failure", errors_count: errors.length,
      errors: errors.slice(0, 30), duration_ms: payload.duration_ms,
    }, { costUsd: 0, durationMs: payload.duration_ms });

    // ── Trigger Fix Orchestrator ──
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const internalToken =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
      Deno.env.get("AXIONOS_WEBHOOK_SECRET") ||
      Deno.env.get("SYNKRAIOS_WEBHOOK_SECRET") ||
      "";
    try {
      const orchResp = await fetch(`${supabaseUrl}/functions/v1/pipeline-fix-orchestrator`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          initiative_id: payload.initiative_id,
          organization_id: organizationId,
          ci_run_id: payload.run_id,
          owner: payload.repo_owner,
          repo: payload.repo_name,
          ...(payload.base_branch ? { base_branch: payload.base_branch } : {}),
        }),
      });

      if (!orchResp.ok) {
        const errText = await orchResp.text().catch(() => "");
        throw new Error(`pipeline-fix-orchestrator HTTP ${orchResp.status}: ${errText.slice(0, 300)}`);
      }
      const orchResult = await orchResp.json();
      await pipelineLog(ctx, "fix_swarm_triggered",
        `Fix Orchestrator triggered: ${orchResult.files_fixed || 0} fixes, PR: ${orchResult.pr_url || "pending"}`,
        { orchestrator_result: orchResult });

      return jsonResponse({
        success: true,
        status: "failed",
        errors_count: errors.length,
        fix_swarm_triggered: true,
        fix_result: orchResult,
        message: "CI errors recorded. Fix Swarm triggered.",
      }, 200, req);
    } catch (orchError) {
      console.error("Fix Orchestrator trigger failed:", orchError);
      await pipelineLog(ctx, "fix_swarm_trigger_failed",
        `Fix Orchestrator failed: ${orchError instanceof Error ? orchError.message : "Unknown"}`,
        { error: String(orchError) });

      return jsonResponse({
        success: true,
        status: "failed",
        errors_count: errors.length,
        fix_swarm_triggered: false,
        message: "CI errors recorded. Fix Swarm trigger failed — manual intervention needed.",
      }, 200, req);
    }
  } catch (e) {
    console.error("CI webhook error:", e);
    return errorResponse(e instanceof Error ? e.message : "Unknown error", 500, req);
  }
});
