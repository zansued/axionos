/**
 * Pipeline Chain Worker — Server-Side AUTO_CHAIN Queue Processor
 *
 * Replaces fragile browser-only `setTimeout` chaining so multi-stage pipeline
 * execution survives closing the browser tab, network drops, and page reloads.
 *
 * Actions (POST JSON body):
 * - `enqueue`: Validates UUID + canonical stage allowlist (`STAGE_FUNCTION_MAP`),
 *   inserts into `pipeline_chain_queue` (idempotent on active duplicates),
 *   kicks off a background tick via `EdgeRuntime.waitUntil()` when available.
 * - `tick`: Strictly protected by `requireCronOrServiceRole`. Claims up to 5 due
 *   pending rows atomically, invokes the modular stage Edge Function with a 55s
 *   AbortController timeout, chains the next stage on success, or retries with
 *   exponential backoff (30s -> 120s -> 300s) before failing & auditing.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import {
  SYSTEM_USER_ID,
  authenticateWithRateLimit,
  requireCronOrServiceRole,
  requireInitiativeMembership,
} from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import {
  STAGE_FUNCTION_MAP,
  getNextChainedStage,
} from "../_shared/pipeline-chain-map.ts";

const MAX_CLAIMS_PER_TICK = 5;
const STAGE_CALL_TIMEOUT_MS = 55_000;
const RETRY_BACKOFF_SECONDS = [30, 120, 300] as const;

interface ChainQueueRow {
  id: string;
  initiative_id: string;
  organization_id: string;
  next_stage: string;
  status: string;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  triggered_by: string | null;
}

interface StageInvokeResult {
  success?: boolean;
  error?: string;
  message?: string;
  background_pending?: boolean;
  orchestration?: string;
  stories?: unknown[];
  stories_created?: number;
  [key: string]: unknown;
}

interface TickOutcomeItem {
  queue_id: string;
  initiative_id: string;
  stage: string;
  outcome: "completed" | "retried" | "failed";
  chained_stage?: string | null;
  error?: string;
}

interface TickSummary {
  worker_id: string;
  claimed: number;
  completed: number;
  retried: number;
  failed: number;
  chained: number;
  details: TickOutcomeItem[];
}

function isCanonicalStage(stage: unknown): stage is string {
  return (
    typeof stage === "string" &&
    stage.length > 0 &&
    Object.prototype.hasOwnProperty.call(STAGE_FUNCTION_MAP, stage)
  );
}

function isUniqueViolation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "23505" || (error.message ?? "").toLowerCase().includes("duplicate key");
}

function scheduleWaitUntil(promise: Promise<unknown>): void {
  const edgeRuntime = (
    globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }
  ).EdgeRuntime;

  if (typeof edgeRuntime?.waitUntil === "function") {
    edgeRuntime.waitUntil(promise);
  }
}

async function enqueueStageRow(
  serviceClient: SupabaseClient,
  params: {
    initiativeId: string;
    organizationId: string;
    nextStage: string;
    triggeredBy: string;
  }
): Promise<{ ok: boolean; deduplicated: boolean; errorMessage?: string }> {
  const nowIso = new Date().toISOString();
  const { error } = await serviceClient.from("pipeline_chain_queue").insert({
    initiative_id: params.initiativeId,
    organization_id: params.organizationId,
    next_stage: params.nextStage,
    status: "pending",
    run_after: nowIso,
    triggered_by: params.triggeredBy,
    updated_at: nowIso,
  });

  if (error) {
    if (isUniqueViolation(error)) {
      return { ok: true, deduplicated: true };
    }
    return { ok: false, deduplicated: false, errorMessage: error.message };
  }

  return { ok: true, deduplicated: false };
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof DOMException && err.name === "AbortError") {
    return `Stage invocation timed out after ${STAGE_CALL_TIMEOUT_MS / 1000}s`;
  }
  if (err instanceof Error) {
    return err.message.slice(0, 1000);
  }
  return String(err ?? "Unknown worker error").slice(0, 1000);
}

async function invokeModularStage(
  supabaseUrl: string,
  serviceRoleKey: string,
  fnName: string,
  row: ChainQueueRow
): Promise<{ ok: boolean; status: number; payload: StageInvokeResult; errorMessage?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), STAGE_CALL_TIMEOUT_MS);

  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/${fnName}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serviceRoleKey}`,
        "x-system-user-id": SYSTEM_USER_ID,
      },
      body: JSON.stringify({
        initiativeId: row.initiative_id,
        organizationId: row.organization_id,
        userId: SYSTEM_USER_ID,
      }),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsed: StageInvokeResult = {};
    if (rawText) {
      try {
        const json: unknown = JSON.parse(rawText);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsed = json as StageInvokeResult;
        }
      } catch {
        parsed = { message: rawText.slice(0, 500) };
      }
    }

    const succeeded = response.ok && parsed.success !== false;
    if (!succeeded) {
      const detail =
        (typeof parsed.error === "string" && parsed.error) ||
        (typeof parsed.message === "string" && parsed.message) ||
        `Edge Function ${fnName} returned HTTP ${response.status}`;
      return {
        ok: false,
        status: response.status,
        payload: parsed,
        errorMessage: detail.slice(0, 1000),
      };
    }

    return { ok: true, status: response.status, payload: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      payload: {},
      errorMessage: extractErrorMessage(err),
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function handleRowFailure(
  serviceClient: SupabaseClient,
  row: ChainQueueRow,
  errMessage: string
): Promise<"retried" | "failed"> {
  const nextAttempts = (row.attempts ?? 0) + 1;
  const maxAttempts = Math.max(1, row.max_attempts ?? 3);
  const nowIso = new Date().toISOString();

  if (nextAttempts < maxAttempts) {
    const backoffSeconds =
      RETRY_BACKOFF_SECONDS[Math.min(nextAttempts - 1, RETRY_BACKOFF_SECONDS.length - 1)];
    const runAfterIso = new Date(Date.now() + backoffSeconds * 1000).toISOString();

    await serviceClient
      .from("pipeline_chain_queue")
      .update({
        status: "pending",
        attempts: nextAttempts,
        run_after: runAfterIso,
        locked_at: null,
        locked_by: null,
        last_error: errMessage,
        updated_at: nowIso,
      })
      .eq("id", row.id);

    return "retried";
  }

  await serviceClient
    .from("pipeline_chain_queue")
    .update({
      status: "failed",
      attempts: nextAttempts,
      locked_at: null,
      locked_by: null,
      last_error: errMessage,
      updated_at: nowIso,
    })
    .eq("id", row.id);

  await serviceClient.from("audit_logs").insert({
    user_id: row.triggered_by ?? SYSTEM_USER_ID,
    action: "pipeline_chain_failed",
    category: "pipeline",
    entity_type: "initiatives",
    entity_id: row.initiative_id,
    severity: "warning",
    organization_id: row.organization_id,
    message: `Auto-chain falhou após ${nextAttempts}/${maxAttempts} tentativas no estágio "${row.next_stage}": ${errMessage.slice(0, 300)}`,
    metadata: {
      queue_id: row.id,
      next_stage: row.next_stage,
      attempts: nextAttempts,
      max_attempts: maxAttempts,
      last_error: errMessage,
    },
  });

  return "failed";
}

async function processQueueTick(
  serviceClient: SupabaseClient,
  supabaseUrl: string,
  serviceRoleKey: string
): Promise<TickSummary> {
  const workerId = `chain-worker-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();

  const summary: TickSummary = {
    worker_id: workerId,
    claimed: 0,
    completed: 0,
    retried: 0,
    failed: 0,
    chained: 0,
    details: [],
  };

  const { data: candidates, error: queryErr } = await serviceClient
    .from("pipeline_chain_queue")
    .select("*")
    .eq("status", "pending")
    .lte("run_after", nowIso)
    .order("run_after", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(MAX_CLAIMS_PER_TICK);

  if (queryErr || !candidates || candidates.length === 0) {
    if (queryErr) {
      console.error("[pipeline-chain-worker] Queue query error:", queryErr.message);
    }
    return summary;
  }

  // Atomically claim each due pending row with conditional status = 'pending' check
  const claimedRows: ChainQueueRow[] = [];
  for (const candidate of candidates as ChainQueueRow[]) {
    const lockIso = new Date().toISOString();
    const { data: lockedRow, error: lockErr } = await serviceClient
      .from("pipeline_chain_queue")
      .update({
        status: "processing",
        locked_at: lockIso,
        locked_by: workerId,
        updated_at: lockIso,
      })
      .eq("id", candidate.id)
      .eq("status", "pending")
      .select("*")
      .maybeSingle();

    if (!lockErr && lockedRow) {
      claimedRows.push(lockedRow as ChainQueueRow);
    }
  }

  summary.claimed = claimedRows.length;

  for (const row of claimedRows) {
    if (!isCanonicalStage(row.next_stage)) {
      const outcome = await handleRowFailure(
        serviceClient,
        row,
        `Stage "${row.next_stage}" is not mapped in STAGE_FUNCTION_MAP`
      );
      if (outcome === "retried") summary.retried += 1;
      else summary.failed += 1;
      summary.details.push({
        queue_id: row.id,
        initiative_id: row.initiative_id,
        stage: row.next_stage,
        outcome,
        error: `Unknown stage "${row.next_stage}"`,
      });
      continue;
    }

    const fnName = STAGE_FUNCTION_MAP[row.next_stage];
    const invocation = await invokeModularStage(supabaseUrl, serviceRoleKey, fnName, row);

    if (!invocation.ok) {
      const errMessage = invocation.errorMessage ?? `Stage ${row.next_stage} failed`;
      const outcome = await handleRowFailure(serviceClient, row, errMessage);
      if (outcome === "retried") summary.retried += 1;
      else summary.failed += 1;
      summary.details.push({
        queue_id: row.id,
        initiative_id: row.initiative_id,
        stage: row.next_stage,
        outcome,
        error: errMessage,
      });
      continue;
    }

    // Mark current row completed
    await serviceClient
      .from("pipeline_chain_queue")
      .update({
        status: "completed",
        locked_at: null,
        locked_by: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", row.id);

    summary.completed += 1;

    // Check AUTO_CHAIN progression
    let chainedStage: string | null = null;
    const isBackgroundPending =
      invocation.payload.background_pending === true ||
      invocation.payload.orchestration === "subjob_v1_bg";
    const nextChain = isBackgroundPending ? null : getNextChainedStage(row.next_stage);
    if (nextChain && isCanonicalStage(nextChain.nextStage)) {
      let allowChain = true;

      // Guard: planning -> execution requires at least one story created
      if (row.next_stage === "planning" && nextChain.nextStage === "execution") {
        const result = invocation.payload;
        const hasStories =
          (Array.isArray(result.stories) && result.stories.length > 0) ||
          (typeof result.stories_created === "number" && result.stories_created > 0);
        if (!hasStories) {
          allowChain = false;
          console.warn(
            `[pipeline-chain-worker] Guard prevented planning -> execution for ${row.initiative_id}: no stories returned`
          );
        }
      }

      if (allowChain) {
        const enq = await enqueueStageRow(serviceClient, {
          initiativeId: row.initiative_id,
          organizationId: row.organization_id,
          nextStage: nextChain.nextStage,
          triggeredBy: row.triggered_by ?? SYSTEM_USER_ID,
        });
        if (enq.ok) {
          chainedStage = nextChain.nextStage;
          summary.chained += 1;
        } else {
          console.error(
            `[pipeline-chain-worker] Failed to enqueue chained stage "${nextChain.nextStage}":`,
            enq.errorMessage
          );
        }
      }
    }

    summary.details.push({
      queue_id: row.id,
      initiative_id: row.initiative_id,
      stage: row.next_stage,
      outcome: "completed",
      chained_stage: chainedStage,
    });
  }

  // Kick off follow-up tick whenever new stages were chained so progression
  // does not stall waiting for pg_cron.
  if (summary.chained > 0) {
    scheduleWaitUntil(
      fetch(`${supabaseUrl}/functions/v1/pipeline-chain-worker`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({ action: "tick" }),
      })
        .then((resp) => resp.body?.cancel().catch(() => {}))
        .catch((err) => {
          console.warn("[pipeline-chain-worker] Follow-up tick failed:", err);
        })
    );
  }

  return summary;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return errorResponse("Method not allowed", 405, req);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return errorResponse("Server configuration error", 500, req);
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return errorResponse("Invalid JSON body", 400, req);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return errorResponse("Invalid JSON body", 400, req);
  }

  const action = body.action;

  if (action === "tick") {
    const cronAuth = requireCronOrServiceRole(req);
    if (cronAuth instanceof Response) return cronAuth;

    const summary = await processQueueTick(
      cronAuth.serviceClient,
      supabaseUrl,
      serviceRoleKey
    );
    return jsonResponse(summary, 200, req);
  }

  if (action === "enqueue") {
    const rawInitiativeId = body.initiative_id ?? body.initiativeId;
    const rawNextStage = body.next_stage ?? body.nextStage;

    if (!isValidUuid(rawInitiativeId)) {
      return errorResponse("Valid initiative_id (UUID) is required", 400, req);
    }

    if (!isCanonicalStage(rawNextStage)) {
      return errorResponse("Valid next_stage in STAGE_FUNCTION_MAP is required", 400, req);
    }

    let serviceClient: SupabaseClient;
    let organizationId: string;
    let triggeredBy: string;

    // Allow either internal cron/service_role OR authenticated org owner/admin/editor
    const cronAuth = requireCronOrServiceRole(req);
    if (!(cronAuth instanceof Response)) {
      serviceClient = cronAuth.serviceClient;
      triggeredBy = SYSTEM_USER_ID;

      const { data: initiative, error: initErr } = await serviceClient
        .from("initiatives")
        .select("id, organization_id")
        .eq("id", rawInitiativeId)
        .maybeSingle();

      if (initErr || !initiative || typeof initiative.organization_id !== "string") {
        return notFoundOrForbiddenResponse("Initiative", req);
      }
      organizationId = initiative.organization_id;
    } else if (cronAuth.status === 500) {
      return cronAuth;
    } else {
      const userAuth = await authenticateWithRateLimit(req, "pipeline-chain-worker");
      if (userAuth instanceof Response) return userAuth;

      const membership = await requireInitiativeMembership(
        userAuth.serviceClient,
        userAuth.user.id,
        rawInitiativeId,
        { allowedRoles: ["owner", "admin", "editor"], req }
      );
      if (membership instanceof Response) return membership;

      serviceClient = userAuth.serviceClient;
      organizationId = membership.organizationId;
      triggeredBy = userAuth.user.id;
    }

    const enqueueResult = await enqueueStageRow(serviceClient, {
      initiativeId: rawInitiativeId,
      organizationId,
      nextStage: rawNextStage,
      triggeredBy,
    });

    if (!enqueueResult.ok) {
      console.error("[pipeline-chain-worker] Enqueue insert failed:", enqueueResult.errorMessage);
      return errorResponse("Failed to enqueue next pipeline stage", 500, req);
    }

    // Kick off immediate background tick when running on Supabase Edge Runtime
    scheduleWaitUntil(
      processQueueTick(serviceClient, supabaseUrl, serviceRoleKey).catch((err) => {
        console.error("[pipeline-chain-worker] Background tick error:", err);
      })
    );

    return jsonResponse(
      {
        queued: true,
        next_stage: rawNextStage,
        deduplicated: enqueueResult.deduplicated,
      },
      200,
      req
    );
  }

  return errorResponse('Invalid action. Expected "enqueue" or "tick".', 400, req);
});
