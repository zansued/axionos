import { bootstrapPipeline } from "../_shared/pipeline-bootstrap.ts";
import { jsonResponse, errorResponse } from "../_shared/cors.ts";
import { callAI } from "../_shared/ai-client.ts";
import { safeParseAIJson } from "../_shared/text-encoding.ts";
import { pipelineLog, updateInitiative, createJob, completeJob, failJob } from "../_shared/pipeline-helpers.ts";
import { generateBrainContext, recordError, updateNodeStatus, getNodeByPath, markErrorFixed } from "../_shared/brain-helpers.ts";
import { evaluateSecurityRules, PIPELINE_SECURITY_RULES, buildMatcherLogEntry, type MatchInput } from "../_shared/contracts/security-matcher.schema.ts";

/**
 * Camada 5 — Verificação com Fix Loop Automático (Synchronous, One-at-a-time)
 * 
 * Processes ONE artifact per invocation synchronously.
 * Frontend retries automatically until all artifacts are validated.
 *
 * Optimized: Static + Runtime analysis merged into single AI call to fit edge function timeout.
 * Fix Agent runs separately if needed (max 2 attempts).
 */

const MAX_FIX_ATTEMPTS = 2;
const APPROVAL_THRESHOLD = 70;

Deno.serve(async (req) => {
  const startTime = Date.now();
  const result = await bootstrapPipeline(req, "pipeline-validation");
  if (result instanceof Response) return result;
  const { user, initiative, ctx, serviceClient, apiKey } = result;

  const jobId = await createJob(ctx, "validation", { initiative_id: ctx.initiativeId, mode: "fix_loop_bg", trace_id: crypto.randomUUID() });
  let currentExecutionProgress = initiative.execution_progress && typeof initiative.execution_progress === "object"
    ? initiative.execution_progress as Record<string, unknown>
    : {};
  const persistExecutionProgress = async (patch: Record<string, unknown>) => {
    currentExecutionProgress = await mergeExecutionProgress(serviceClient, ctx.initiativeId, currentExecutionProgress, patch);
  };

  // Mark stale jobs as failed
  if (jobId) {
    await serviceClient.from("initiative_jobs").update({
      status: "failed", error: "Superseded by new validation run.",
      completed_at: new Date().toISOString(),
    }).eq("initiative_id", ctx.initiativeId).eq("stage", "validation").eq("status", "running").neq("id", jobId);
  }

  // ── Collect artifacts to find what needs validation ──
  const { data: stories } = await serviceClient.from("stories").select("id").eq("initiative_id", ctx.initiativeId);
  if (!stories || stories.length === 0) {
    if (jobId) await failJob(ctx, jobId, "Nenhuma story encontrada");
    return errorResponse("Nenhuma story encontrada", 400, req);
  }

  const storyIds = stories.map((s: any) => s.id);
  const { data: phases } = await serviceClient.from("story_phases").select("id").in("story_id", storyIds);
  const phaseIds = (phases || []).map((p: any) => p.id);
  const subtasks = phaseIds.length > 0
    ? (await serviceClient.from("story_subtasks").select("id").in("phase_id", phaseIds)).data || []
    : [];
  const subtaskIds = subtasks.map((st: any) => st.id);

  const { data: initiativeArtifacts } = await serviceClient.from("agent_outputs")
    .select("id, type, summary, raw_output, agent_id, tokens_used, model_used, status, subtask_id, cost_estimate, agents(name, role)")
    .eq("organization_id", ctx.organizationId)
    .eq("initiative_id", ctx.initiativeId);

  const subtaskIdSet = new Set(subtaskIds);
  const artifacts = (initiativeArtifacts || []).filter((artifact: any) => {
    if (subtaskIds.length === 0) return true;
    return !artifact.subtask_id || subtaskIdSet.has(artifact.subtask_id);
  });

  if (!artifacts || artifacts.length === 0) {
    await persistExecutionProgress({
      status: "completed",
      current_stage: "validation",
      current_file: null,
      current_agent: null,
      current_subtask_id: null,
      current_subtask_description: null,
      validation: {
        status: "completed",
        total_artifacts: 0,
        approved: 0,
        escalated: 0,
        remaining: 0,
        current_artifact_id: null,
        current_artifact_summary: null,
        current_subtask_id: null,
        current_phase: "no_artifacts",
        last_error: "Nenhum artefato encontrado — execute o pipeline primeiro",
      },
    });
    if (jobId) {
      await completeJob(
        ctx,
        jobId,
        {
          artifacts_validated: 0,
          passed: 0,
          failed: 0,
          fixed: 0,
          pending_review: 0,
          remaining_to_validate: 0,
          overall_pass: false,
          skipped: "no_artifacts",
        },
        { model: "none", costUsd: 0, durationMs: Date.now() - startTime }
      );
    }
    return jsonResponse({
      success: true,
      artifacts_validated: 0,
      total: 0,
      passed: 0,
      failed: 0,
      fixed: 0,
      pending_review: 0,
      batch_incomplete: false,
      processed_in_batch: 0,
      overall_pass: false,
      remaining_to_validate: 0,
      message: "Nenhum artefato encontrado — execute o pipeline primeiro",
      job_id: jobId,
    }, 200, req);
  }

  const artifactsToValidate = artifacts.filter((a: any) => a.status !== "approved" && a.status !== "pending_review");
  const total = artifacts.length;
  const alreadyApproved = artifacts.filter((a: any) => a.status === "approved").length;
  const alreadyEscalated = artifacts.filter((a: any) => a.status === "pending_review").length;

  // All already processed (approved or escalated) -> done (fail-closed stage transition)
  if (artifactsToValidate.length === 0) {
    const overallPass = total > 0 && alreadyApproved === total;
    await updateInitiative(ctx, {
      stage_status: overallPass && alreadyApproved > 0 ? "ready_to_publish" : "validating",
    });
    await persistExecutionProgress({
      status: "completed",
      current_stage: "validation",
      current_file: null,
      current_agent: null,
      current_subtask_id: null,
      current_subtask_description: null,
      validation: {
        status: "completed",
        total_artifacts: total,
        approved: alreadyApproved,
        escalated: alreadyEscalated,
        remaining: 0,
        current_artifact_id: null,
        current_artifact_summary: null,
        current_subtask_id: null,
        current_phase: "completed",
        last_error: null,
      },
    });
    if (jobId) await completeJob(ctx, jobId, {
      artifacts_validated: total, passed: alreadyApproved, failed: alreadyEscalated, fixed: 0,
      pending_review: alreadyEscalated, escalated: alreadyEscalated,
      remaining_to_validate: 0, batch_incomplete: false, overall_pass: overallPass,
      skipped: "all_already_processed",
    }, { model: "routed", costUsd: 0, durationMs: Date.now() - startTime });
    return jsonResponse({
      success: true,
      artifacts_validated: total,
      total,
      passed: alreadyApproved,
      failed: alreadyEscalated,
      fixed: 0,
      pending_review: alreadyEscalated,
      batch_incomplete: false,
      processed_in_batch: 0,
      overall_pass: overallPass,
      remaining_to_validate: 0,
      job_id: jobId,
    }, 200, req);
  }

  // Pick ONE artifact to process synchronously
  const artifact = artifactsToValidate[0];
  await persistExecutionProgress({
    status: "running",
    current_stage: "validation",
    current_file: null,
    current_agent: "fix_loop",
    current_subtask_id: artifact.subtask_id || null,
    current_subtask_description: artifact.summary || null,
    validation: {
      status: "running",
      total_artifacts: total,
      approved: alreadyApproved,
      escalated: alreadyEscalated,
      remaining: artifactsToValidate.length,
      current_artifact_id: artifact.id,
      current_artifact_summary: artifact.summary || null,
      current_subtask_id: artifact.subtask_id || null,
      current_phase: "queued",
      current_attempt: 0,
      max_attempts: MAX_FIX_ATTEMPTS,
      last_error: null,
      last_issue_summary: null,
    },
  });

  try {
    const procResult = await processOneArtifact(artifact, {
      user, initiative, ctx, serviceClient, apiKey,
      onProgress: async (validationPatch: Record<string, unknown>) => {
        await persistExecutionProgress({
          status: "running",
          current_stage: "validation",
          current_file: null,
          current_agent: "fix_loop",
          current_subtask_id: artifact.subtask_id || null,
          current_subtask_description: artifact.summary || null,
          validation: validationPatch,
        });
      },
    });

    // Re-query by initiative_id & organization_id without dropping artifacts where subtask_id IS NULL
    const { data: artifactsAfterRaw } = await serviceClient.from("agent_outputs")
      .select("id, status, subtask_id")
      .eq("organization_id", ctx.organizationId)
      .eq("initiative_id", ctx.initiativeId);

    const finalArtifacts = artifactsAfterRaw
      ? artifactsAfterRaw.filter((a: any) => {
          if (subtaskIds.length === 0) return true;
          return !a.subtask_id || subtaskIdSet.has(a.subtask_id);
        })
      : artifacts;

    const approvedCount = finalArtifacts.filter((a: any) => a.status === "approved").length;
    const escalatedCount = finalArtifacts.filter((a: any) => a.status === "pending_review").length;
    const remainingCount = finalArtifacts.length - approvedCount - escalatedCount;
    const overallPass = finalArtifacts.length > 0 && approvedCount === finalArtifacts.length;
    const allProcessed = remainingCount === 0;
    const fixedInBatch = procResult.outcome === "approved" && procResult.fixAttempts > 0 ? 1 : 0;

    // Fail-closed: only advance to ready_to_publish when all processed, overallPass, and >= 1 approved
    await updateInitiative(ctx, {
      stage_status: allProcessed && overallPass && approvedCount > 0 ? "ready_to_publish" : "validating",
    });
    await persistExecutionProgress({
      status: allProcessed ? "completed" : "running",
      current_stage: "validation",
      current_file: null,
      current_agent: allProcessed ? null : "fix_loop",
      current_subtask_id: allProcessed ? null : artifact.subtask_id || null,
      current_subtask_description: allProcessed ? null : artifact.summary || null,
      validation: {
        status: allProcessed ? "completed" : "running",
        total_artifacts: finalArtifacts.length,
        approved: approvedCount,
        escalated: escalatedCount,
        remaining: remainingCount,
        current_artifact_id: allProcessed ? null : artifact.id,
        current_artifact_summary: allProcessed ? null : artifact.summary || null,
        current_subtask_id: allProcessed ? null : artifact.subtask_id || null,
        current_phase: allProcessed ? "completed" : "awaiting_next_artifact",
        last_processed_artifact_id: artifact.id,
        last_result: overallPass ? "approved" : escalatedCount > 0 ? "needs_review" : "in_progress",
        last_error: null,
      },
    });

    if (jobId) await completeJob(ctx, jobId, {
      artifacts_validated: finalArtifacts.length,
      processed_artifact: artifact.id,
      processed_in_batch: 1,
      passed: approvedCount,
      failed: escalatedCount,
      fixed: fixedInBatch,
      pending_review: escalatedCount,
      escalated: escalatedCount,
      remaining_to_validate: remainingCount,
      batch_incomplete: !allProcessed,
      overall_pass: overallPass,
    }, { model: "routed", costUsd: procResult.costUsd, durationMs: Date.now() - startTime });

    await pipelineLog(ctx, "pipeline_validation_batch_done",
      `Validated 1 artifact (${artifact.summary?.slice(0, 40)}). ${approvedCount}/${finalArtifacts.length} approved, ${escalatedCount} escalated. ${allProcessed ? "ALL PROCESSED" : "More pending..."}`,
    );

    return jsonResponse({
      success: true,
      artifact_id: artifact.id,
      artifacts_validated: finalArtifacts.length,
      total: finalArtifacts.length,
      passed: approvedCount,
      failed: escalatedCount,
      fixed: fixedInBatch,
      pending_review: escalatedCount,
      already_approved: approvedCount,
      remaining_to_validate: remainingCount,
      batch_incomplete: !allProcessed,
      processed_in_batch: 1,
      overall_pass: overallPass,
      job_id: jobId,
    }, 200, req);
  } catch (e: any) {
    console.error("pipeline-validation error:", e);
    await persistExecutionProgress({
      status: "running",
      current_stage: "validation",
      current_file: null,
      current_agent: "fix_loop",
      current_subtask_id: artifact.subtask_id || null,
      current_subtask_description: artifact.summary || null,
      validation: {
        status: "running",
        current_artifact_id: artifact.id,
        current_artifact_summary: artifact.summary || null,
        current_subtask_id: artifact.subtask_id || null,
        current_phase: "failed",
        last_error: e.message || "Validation processing error",
      },
    });
    if (jobId) await failJob(ctx, jobId, e.message || "Validation processing error");
    return errorResponse(e.message || "Validation processing error", 500, req);
  }
});

// ======================================================
// Process ONE artifact through the fix loop
// Optimized: Static + Runtime merged into single AI call
// ======================================================
const MAX_FIX_AGENT_CHARS = 24_000;

async function processOneArtifact(
  artifact: any,
  deps: any,
): Promise<{ outcome: "approved" | "escalated"; fixAttempts: number; tokens: number; costUsd: number }> {
  const { user, initiative, ctx, serviceClient, apiKey, onProgress } = deps;
  const isCode = artifact.type === "code";
  let currentText = extractText(artifact.raw_output);
  let currentStatus: string = artifact.status || "draft";
  let fixAttempts = 0;
  let accumulatedTokens = Number(artifact.tokens_used || 0);
  let accumulatedCost = Number(artifact.cost_estimate || 0);
  let runTokens = 0;
  let runCostUsd = 0;
  const fixLoopTraceId = crypto.randomUUID();

  // Get architecture context (light)
  let archContext = "";
  if (initiative.architecture_content) {
    archContext = String(initiative.architecture_content).slice(0, 1200);
  }

  // Sprint 207: Enriched project context — gather type info from approved artifacts
  let projectTypeContext = "";
  try {
    const { data: approvedArts } = await serviceClient.from("agent_outputs")
      .select("summary, raw_output, type")
      .eq("initiative_id", ctx.initiativeId)
      .eq("status", "approved")
      .eq("type", "code")
      .limit(8);
    if (approvedArts && approvedArts.length > 0) {
      const typeLines = approvedArts.map((a: any) => {
        const text = extractText(a.raw_output);
        const lines = text.split("\n").filter((l: string) =>
          l.startsWith("import ") || l.startsWith("export interface") ||
          l.startsWith("export type") || l.includes("createClient") ||
          l.includes("supabase") || l.startsWith("export const")
        );
        return lines.length > 0 ? `// ${a.summary}\n${lines.slice(0, 10).join("\n")}` : null;
      }).filter(Boolean).join("\n");
      if (typeLines) projectTypeContext = `\n\nProject imports/types reference:\n${typeLines.slice(0, 2000)}`;
    }
  } catch { /* non-critical */ }

  for (let loop = 0; loop <= MAX_FIX_ATTEMPTS; loop++) {
    const isFirstPass = loop === 0;
    const attemptId = crypto.randomUUID();
    const attemptStartMs = Date.now();

    // Sprint 203: Structured Fix Loop log — entry
    await pipelineLog(ctx, "fix_loop_entry", `Fix Loop entry: artifact=${artifact.id}, loop=${loop}, attempt_id=${attemptId}`, {
      artifact_id: artifact.id, loop, attempt_id: attemptId, fix_loop_trace_id: fixLoopTraceId,
      phase: isFirstPass ? "analysis" : "reanalysis", subtask_id: artifact.subtask_id,
    });

    await onProgress?.({
      current_artifact_id: artifact.id,
      current_artifact_summary: artifact.summary || null,
      current_subtask_id: artifact.subtask_id || null,
      current_phase: isFirstPass ? "analysis" : "reanalysis",
      current_attempt: loop,
      max_attempts: MAX_FIX_ATTEMPTS,
      last_error: null,
      attempt_id: attemptId,
      fix_loop_trace_id: fixLoopTraceId,
    });

    // ═══ MERGED: Static Analysis (Agent 15) + Runtime QA (Agent 16) in ONE call ═══
    const combinedResult = await callAI(apiKey,
      `You are a combined Static Analysis + Runtime QA validator. ${!isFirstPass ? `Re-validation #${loop} after fix.` : ""}

Analyze for: Lint, Types, Imports, Complexity, Patterns, Security, Performance, Resilience.
${archContext ? `\nArchitecture context:\n${archContext.slice(0, 800)}` : ""}
${projectTypeContext ? `\n${projectTypeContext.slice(0, 1500)}` : ""}

IMPORTANT: For Supabase Edge Functions, the correct pattern is:
- import { createClient } from "npm:@supabase/supabase-js@2"
- Do NOT define custom SupabaseClient interfaces — use the SDK's built-in types
- Use Deno.serve() (native, no import needed)
- Use Deno.env.get() for secrets

Return ONLY JSON:
{
  "static_score": 0-100,
  "runtime_score": 0-100,
  "issues": [{"severity": "error|warning|info", "category": "string", "message": "string", "suggestion": "string"}],
  "security_issues": [],
  "performance_issues": [],
  "imports_valid": true,
  "type_safety_score": 0-100,
  "resilience_score": 0-100,
  "summary": "string"
}`,
      `Artifact: ${artifact.summary || "N/A"} (${artifact.type}, Loop ${loop}/${MAX_FIX_ATTEMPTS})\n\n${currentText.slice(0, 5000)}`,
      true
    );
    runTokens += combinedResult.tokens || 0;
    runCostUsd += combinedResult.costUsd || 0;

    const analysisParsed = safeParseAIJson<any>(combinedResult.content);
    let analysis: any;
    if (analysisParsed.ok && analysisParsed.data && typeof analysisParsed.data === "object") {
      analysis = analysisParsed.data;
    } else {
      const parseErr = analysisParsed.ok ? "Non-object validation JSON" : analysisParsed.error;
      analysis = {
        static_score: 60,
        runtime_score: 60,
        issues: [{ severity: "error", category: "validation_parse", message: `Parse failed: ${parseErr}`, suggestion: "Re-run validation" }],
        security_issues: [],
        performance_issues: [],
        summary: `Parse failed: ${parseErr}`,
        imports_valid: false,
        type_safety_score: 60,
        resilience_score: 60,
      };
    }

    await persistValidationRun(serviceClient, artifact.id, isFirstPass ? "combined_analysis" : `combined_revalidation_${loop}`, analysis, combinedResult.durationMs);
    if (isFirstPass) await persistReview(serviceClient, artifact.id, user.id, "combined_analysis", currentStatus, currentStatus, JSON.stringify(analysis));

    // Sprint 203: Structured Fix Loop log — analysis result
    const analysisElapsedMs = Date.now() - attemptStartMs;
    await pipelineLog(ctx, "fix_loop_analysis", `Fix Loop analysis: score=${analysis.static_score}/${analysis.runtime_score}, issues=${(analysis.issues || []).length}`, {
      artifact_id: artifact.id, loop, attempt_id: attemptId, fix_loop_trace_id: fixLoopTraceId,
      static_score: analysis.static_score, runtime_score: analysis.runtime_score,
      issues_count: (analysis.issues || []).length, security_issues: (analysis.security_issues || []).length,
      elapsed_ms: analysisElapsedMs, subtask_id: artifact.subtask_id,
      issue_categories: (analysis.issues || []).map((i: any) => i.category).filter(Boolean),
    });

    // Combined score (use ?? so real score 0 is preserved)
    const staticScore = analysis.static_score ?? 60;
    const runtimeScore = analysis.runtime_score ?? 60;
    const combinedScore = Math.round((staticScore + runtimeScore) / 2);
    const blockingIssues = [
      ...(analysis.issues || []).filter((i: any) => i.severity !== "info").map((i: any) => `[${i.category}] ${i.message}`),
      ...(analysis.security_issues || []).map((s: string) => `[security] ${s}`),
    ];
    const hasErrors = (analysis.issues || []).some((i: any) => i.severity === "error");
    const hasSecurityIssues = (analysis.security_issues || []).length > 0;
    const passes = combinedScore >= APPROVAL_THRESHOLD && !hasErrors && !hasSecurityIssues;
    const issueSummary = blockingIssues[0] || analysis.summary || null;

    await onProgress?.({
      current_artifact_id: artifact.id,
      current_artifact_summary: artifact.summary || null,
      current_subtask_id: artifact.subtask_id || null,
      current_phase: passes ? "approved" : loop === MAX_FIX_ATTEMPTS ? "escalated" : "fixing",
      current_attempt: fixAttempts,
      max_attempts: MAX_FIX_ATTEMPTS,
      combined_score: combinedScore,
      issues_count: blockingIssues.length,
      last_issue_summary: issueSummary,
      last_error: null,
    });

    if (passes) {
      // Run security matcher on artifact content for leak detection
      const matchInput: MatchInput = { status_code: 200, body: currentText.slice(0, 10000) };
      const secReport = evaluateSecurityRules(PIPELINE_SECURITY_RULES, matchInput);
      if (!secReport.passed) {
        const logEntry = buildMatcherLogEntry("pipeline-validation", secReport);
        await pipelineLog(ctx, "security_matcher_alert",
          `Security matcher flagged artifact ${artifact.id}: ${logEntry.matched_rule_ids.join(", ")}`, logEntry as unknown as Record<string, unknown>);
      }

      const prevStatus = currentStatus;
      currentStatus = "approved";
      await serviceClient.from("agent_outputs").update({ status: "approved" }).eq("id", artifact.id);
      await persistReview(serviceClient, artifact.id, user.id, "auto_approved", prevStatus, "approved",
        `${isFirstPass ? "Approved" : `Approved after ${fixAttempts} fix(es)`}. Score: ${combinedScore}/100${!secReport.passed ? ` [security: ${secReport.highest_severity}]` : ""}`);
      await pipelineLog(ctx, "artifact_auto_approved", `${artifact.summary?.slice(0, 40)} approved (${combinedScore}/100, ${fixAttempts} fixes)`);
      return { outcome: "approved", fixAttempts, tokens: runTokens, costUsd: runCostUsd };
    }

    // Last attempt -> escalate
    if (loop === MAX_FIX_ATTEMPTS) {
      const prevStatus = currentStatus;
      currentStatus = "pending_review";
      await serviceClient.from("agent_outputs").update({ status: "pending_review" }).eq("id", artifact.id);
      await persistReview(serviceClient, artifact.id, user.id, "escalated_to_human", prevStatus, "pending_review",
        `Escalated after ${MAX_FIX_ATTEMPTS} attempts. Score: ${combinedScore}/100`);
      await pipelineLog(ctx, "artifact_escalated", `${artifact.summary?.slice(0, 40)} escalated (${combinedScore}/100)`);
      return { outcome: "escalated", fixAttempts, tokens: runTokens, costUsd: runCostUsd };
    }

    // Skip destructive auto-overwrite when artifact exceeds Fix Agent safe window
    if (currentText.length > MAX_FIX_AGENT_CHARS) {
      const prevStatus = currentStatus;
      currentStatus = "pending_review";
      await serviceClient.from("agent_outputs").update({ status: "pending_review" }).eq("id", artifact.id);
      await persistReview(serviceClient, artifact.id, user.id, "escalated_to_human", prevStatus, "pending_review",
        `Skipped auto-fix overwrite: artifact length (${currentText.length}) exceeds ${MAX_FIX_AGENT_CHARS} chars. Score: ${combinedScore}/100`);
      await pipelineLog(ctx, "artifact_escalated_oversize",
        `${artifact.summary?.slice(0, 40)} escalated (${currentText.length} chars > ${MAX_FIX_AGENT_CHARS} limit)`);
      return { outcome: "escalated", fixAttempts, tokens: runTokens, costUsd: runCostUsd };
    }

    // ═══ AGENT 17: Fix Agent ═══
    fixAttempts++;
    const allIssues = blockingIssues.slice(0, 10).join("\n");
    await onProgress?.({
      current_artifact_id: artifact.id,
      current_artifact_summary: artifact.summary || null,
      current_subtask_id: artifact.subtask_id || null,
      current_phase: "fixing",
      current_attempt: fixAttempts,
      max_attempts: MAX_FIX_ATTEMPTS,
      combined_score: combinedScore,
      issues_count: blockingIssues.length,
      last_issue_summary: issueSummary,
      last_error: null,
    });

    const fixResult = await callAI(apiKey,
      `You are the "Fix Agent" (Agent 17). Attempt ${fixAttempts}/${MAX_FIX_ATTEMPTS}.
Fix ALL issues. Return the COMPLETE corrected artifact, no markdown wrapping.

CRITICAL RULES for Supabase Edge Functions:
- Import Supabase: import { createClient } from "npm:@supabase/supabase-js@2"
- Do NOT create custom SupabaseClient interfaces — use the SDK types directly
- Use Deno.serve() (native, no import needed)
- Use Deno.env.get() for environment variables
- CORS headers must include: authorization, x-client-info, apikey, content-type`,
      `## Artifact (score: ${combinedScore}/100)\n${currentText.slice(0, MAX_FIX_AGENT_CHARS)}\n\n## Issues\n${allIssues}${projectTypeContext ? `\n\n## Project Context\n${projectTypeContext.slice(0, 1500)}` : ""}\n\nReturn the COMPLETE corrected output.`
    );
    runTokens += fixResult.tokens || 0;
    runCostUsd += fixResult.costUsd || 0;
    accumulatedTokens += fixResult.tokens || 0;
    accumulatedCost += fixResult.costUsd || 0;

    const fixedOutput = fixResult.content.replace(/^```[\w]*\n?/, "").replace(/\n?```\s*$/, "").trim();
    const isTruncatedFix = !fixedOutput || (currentText.length > 500 && fixedOutput.length < currentText.length * 0.3);
    if (isTruncatedFix) {
      await pipelineLog(ctx, "fix_agent_truncated_rejected",
        `Fix #${fixAttempts} rejected for ${artifact.summary?.slice(0, 40)}: output truncated (${fixedOutput.length}/${currentText.length} chars)`);
      await persistReview(serviceClient, artifact.id, user.id, "fix_agent",
        currentStatus, currentStatus, `Fix attempt ${fixAttempts}/${MAX_FIX_ATTEMPTS} rejected (truncated output: ${fixedOutput.length}/${currentText.length} chars)`);
      continue;
    }

    currentText = fixedOutput;

    const newRawOutput = isCode
      ? { ...(typeof artifact.raw_output === "object" ? artifact.raw_output : {}), content: fixedOutput, text: fixedOutput }
      : { text: fixedOutput };

    await serviceClient.from("agent_outputs").update({
      raw_output: newRawOutput,
      tokens_used: accumulatedTokens,
      cost_estimate: accumulatedCost,
      updated_at: new Date().toISOString(),
    }).eq("id", artifact.id);

    // Sync fix output to story_subtasks.output so deep_validation and resume read the fixed code
    if (artifact.subtask_id) {
      const { error: syncErr } = await serviceClient
        .from("story_subtasks")
        .update({ output: fixedOutput })
        .eq("id", artifact.subtask_id);
      if (syncErr) {
        console.error(`[pipeline-validation] Failed to sync fix output to story_subtasks (${artifact.subtask_id}):`, syncErr.message);
      }
    }

    await persistReview(serviceClient, artifact.id, user.id, "fix_agent",
      currentStatus, currentStatus, `Fix attempt ${fixAttempts}/${MAX_FIX_ATTEMPTS}. Score before: ${combinedScore}/100`);

    // Sprint 203: Structured Fix Loop log — fix result
    await pipelineLog(ctx, "fix_loop_fix_applied", `Fix Loop fix applied: attempt=${fixAttempts}, artifact=${artifact.id}`, {
      artifact_id: artifact.id, loop, attempt_id: attemptId, fix_loop_trace_id: fixLoopTraceId,
      fix_attempt: fixAttempts, score_before: combinedScore,
      issues_fixed: blockingIssues.length, subtask_id: artifact.subtask_id,
      elapsed_ms: Date.now() - attemptStartMs,
    });

    await pipelineLog(ctx, "fix_agent_attempt",
      `Fix #${fixAttempts} for ${artifact.summary?.slice(0, 40)} (score: ${combinedScore})`);
  }

  return { outcome: "escalated", fixAttempts, tokens: runTokens, costUsd: runCostUsd };
}

// ── Helpers ──
async function mergeExecutionProgress(
  client: any,
  initiativeId: string,
  currentProgress: Record<string, unknown>,
  patch: Record<string, unknown>,
) {
  const base = currentProgress && typeof currentProgress === "object" ? currentProgress : {};
  const baseValidation = base.validation && typeof base.validation === "object"
    ? base.validation as Record<string, unknown>
    : {};
  const nextValidation = patch.validation && typeof patch.validation === "object"
    ? { ...baseValidation, ...(patch.validation as Record<string, unknown>) }
    : baseValidation;

  const next = {
    ...base,
    ...patch,
    validation: nextValidation,
  };

  await client.from("initiatives").update({ execution_progress: next }).eq("id", initiativeId);
  return next;
}

function extractText(raw: any): string {
  if (typeof raw === "string") return raw;
  if (typeof raw === "object") return raw?.text || raw?.content || JSON.stringify(raw);
  return String(raw);
}

async function persistValidationRun(client: any, artifactId: string, type: string, data: any, duration: number) {
  const score = data.score ?? data.static_score ?? data.runtime_score ?? 0;
  await client.from("validation_runs").insert({
    artifact_id: artifactId, type,
    result: score >= 70 ? "pass" : "warning",
    logs: JSON.stringify(data), duration: duration || 0,
  });
}

async function persistReview(
  client: any,
  outputId: string,
  userId: string,
  action: string,
  prevStatus: string,
  newStatus: string,
  comment: string,
) {
  await client.from("artifact_reviews").insert({
    output_id: outputId, reviewer_id: userId, action,
    previous_status: prevStatus, new_status: newStatus, comment,
  });
}
