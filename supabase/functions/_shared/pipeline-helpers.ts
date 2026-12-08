// Shared pipeline helper functions (log, job management, initiative updates)

import { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { validateTransition, type TransitionResult } from "./initiative-state-machine.ts";

export interface PipelineContext {
  serviceClient: SupabaseClient;
  userId: string;
  initiativeId: string;
  organizationId: string;
}
/** Log an audit event for a pipeline action */
export async function pipelineLog(
  ctx: PipelineContext,
  action: string,
  message: string,
  meta: Record<string, unknown> = {}
): Promise<void> {
  await ctx.serviceClient.from("audit_logs").insert({
    user_id: ctx.userId,
    action,
    category: "pipeline",
    entity_type: "initiatives",
    entity_id: ctx.initiativeId,
    message,
    severity: "info",
    organization_id: ctx.organizationId,
    metadata: meta,
  });
}

/** Update initiative fields */
export async function updateInitiative(
  ctx: PipelineContext,
  fields: Record<string, unknown>
): Promise<void> {
  const { error } = await ctx.serviceClient
    .from("initiatives")
    .update(fields)
    .eq("id", ctx.initiativeId);
  if (error) {
    console.error(`[pipeline-helpers] updateInitiative failed (${ctx.initiativeId}):`, error.message, { fields: Object.keys(fields) });
  }
}

/**
 * Sprint 204: Validated stage transition.
 * Checks the state machine before updating stage_status with optimistic locking.
 * Returns { success, reason? }.
 */
export async function transitionStage(
  ctx: PipelineContext,
  toStatus: string,
  extraFields: Record<string, unknown> = {}
): Promise<{ success: boolean; reason?: string }> {
  // Fetch current status
  const { data: init, error: fetchError } = await ctx.serviceClient
    .from("initiatives")
    .select("stage_status, repo_url")
    .eq("id", ctx.initiativeId)
    .single();

  if (fetchError || !init) {
    if (fetchError) {
      console.error(`[pipeline-helpers] transitionStage fetch failed (${ctx.initiativeId}):`, fetchError.message);
    }
    return { success: false, reason: "Initiative not found" };
  }

  const result = validateTransition(init.stage_status, toStatus, {
    repoUrl: init.repo_url,
  });

  if (!result.allowed) {
    await pipelineLog(ctx, "invalid_transition_blocked", 
      `Blocked: "${init.stage_status}" → "${toStatus}": ${result.reason}`,
      { from: init.stage_status, to: toStatus }
    );
    return { success: false, reason: result.reason };
  }

  const { data: updated, error: updateError } = await ctx.serviceClient
    .from("initiatives")
    .update({ stage_status: toStatus, ...extraFields })
    .eq("id", ctx.initiativeId)
    .eq("stage_status", init.stage_status)
    .select("id");

  if (updateError) {
    console.error(`[pipeline-helpers] transitionStage update failed (${ctx.initiativeId}):`, updateError.message);
    return { success: false, reason: updateError.message };
  }

  if (!updated || updated.length === 0) {
    const reason = `Concurrent stage transition conflict: expected "${init.stage_status}" while transitioning to "${toStatus}"`;
    console.warn(`[pipeline-helpers] ${reason} (${ctx.initiativeId})`);
    return { success: false, reason };
  }

  return { success: true };
}

/** Create a pipeline job record and return its ID */
export async function createJob(
  ctx: PipelineContext,
  stage: string,
  inputs: Record<string, unknown>
): Promise<string | null> {
  const { data, error } = await ctx.serviceClient
    .from("initiative_jobs")
    .insert({
      initiative_id: ctx.initiativeId,
      stage,
      status: "running",
      inputs,
      user_id: ctx.userId,
    })
    .select("id")
    .single();
  if (error) {
    console.error(`[pipeline-helpers] createJob failed (stage=${stage}, init=${ctx.initiativeId}):`, error.message);
    return null;
  }
  return data?.id || null;
}

/** Mark a job as successfully completed */
export async function completeJob(
  ctx: PipelineContext,
  jobId: string,
  outputs: Record<string, unknown>,
  result: { model?: string; costUsd?: number; durationMs?: number } = {}
): Promise<void> {
  const { error } = await ctx.serviceClient
    .from("initiative_jobs")
    .update({
      status: "success",
      outputs,
      model: result.model,
      cost_usd: result.costUsd,
      duration_ms: result.durationMs,
      completed_at: new Date().toISOString(),
    })
    .eq("id", jobId);
  if (error) {
    console.error(`[pipeline-helpers] completeJob failed (job=${jobId}):`, error.message);
  }
}

/** Mark a job as failed */
export async function failJob(
  ctx: PipelineContext,
  jobId: string,
  errorMessage: string
): Promise<void> {
  const { error } = await ctx.serviceClient
    .from("initiative_jobs")
    .update({
      status: "failed",
      error: errorMessage,
      completed_at: new Date().toISOString(),
    })
    .eq("id", jobId);
  if (error) {
    console.error(`[pipeline-helpers] failJob failed (job=${jobId}):`, error.message);
  }
}

/** Record an agent message for traceability */
export async function recordAgentMessage(
  ctx: PipelineContext,
  params: {
    storyId: string | null;
    subtaskId: string | null;
    fromAgent: { id?: string; role?: string } | null;
    toAgent: { id?: string; role?: string } | null;
    content: string;
    messageType: string;
    iteration: number;
    tokens?: number;
    model?: string;
    stage?: string;
  }
): Promise<void> {
  await ctx.serviceClient.from("agent_messages").insert({
    initiative_id: ctx.initiativeId,
    story_id: params.storyId,
    subtask_id: params.subtaskId,
    from_agent_id: params.fromAgent?.id || null,
    to_agent_id: params.toAgent?.id || null,
    role_from: params.fromAgent?.role || "system",
    role_to: params.toAgent?.role || "system",
    content: params.content,
    message_type: params.messageType,
    iteration: params.iteration,
    tokens_used: params.tokens || 0,
    model_used: params.model || "",
    stage: params.stage || "execution",
  });
}

/** Pick the best agent for a task description based on keyword matching */
export function pickAgentByDescription(
  description: string,
  agentsByRole: Record<string, unknown>,
  fallback: unknown
): unknown {
  const lower = description.toLowerCase();
  const rules: [RegExp, string][] = [
    [/arquitetura|design|padr[ãa]o|diagrama|componente/i, "architect"],
    [/teste|qa|qualidade|validar|cenário/i, "qa"],
    [/deploy|ci\/cd|infra|docker|pipeline/i, "devops"],
    [/ux|interface|usabilidade|layout|wireframe/i, "ux_expert"],
    [/requisito|análise|negócio|stakeholder/i, "analyst"],
    [/história|prioridade|backlog|aceite/i, "po"],
    [/sprint|cerimônia|impedimento|equipe/i, "sm"],
    [/código|implementar|api|endpoint|função|banco/i, "dev"],
  ];

  for (const [pattern, role] of rules) {
    if (pattern.test(lower) && agentsByRole[role]) {
      return agentsByRole[role];
    }
  }
  return fallback;
}
