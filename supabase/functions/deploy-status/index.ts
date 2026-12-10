/**
 * Deploy Status & Live Build Logs Poller — Phase 4B & 4C
 *
 * Polls Vercel deployment status + build events in parallel, sanitizes build logs,
 * persists real terminal state (`deployed` / `deploy_failed`), updates `initiative_jobs`,
 * emits deploy feedback, and atomically triggers direct autonomous build repair (max 2 attempts)
 * when a managed direct deploy fails.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import {
  authenticateWithRateLimit,
  requireInitiativeMembership,
  requireCronOrServiceRole,
  SYSTEM_USER_ID,
} from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";
import {
  pipelineLog,
  updateInitiative,
  transitionStage,
  completeJob,
  failJob,
  type PipelineContext,
} from "../_shared/pipeline-helpers.ts";
import {
  VercelAdapter,
  getVercelDeploymentStatus,
  getVercelDeploymentBuildLogs,
  sanitizeBuildLogs,
  type SanitizedBuildLogEntry,
} from "../_shared/contracts/deploy-provider.schema.ts";
import { emitDeployFeedback } from "../_shared/deploy-feedback-loop.ts";

const MAX_AUTO_REPAIR_ATTEMPTS = 2;
const AUTO_REPAIR_FETCH_TIMEOUT_MS = 45_000;

interface InitiativeDeployRow {
  id: string;
  organization_id: string;
  stage_status: string | null;
  deploy_status: string | null;
  deploy_url: string | null;
  deploy_deployment_id: string | null;
  deploy_mode: string | null;
  deploy_auto_repair_count: number | null;
  deploy_error_code: string | null;
  deploy_error_message: string | null;
  deploy_build_logs: unknown;
  health_status: string | null;
  custom_domain: string | null;
  deploy_target: string | null;
  title: string | null;
}

async function finalizeLatestRunningDeployJob(
  serviceClient: SupabaseClient,
  ctx: PipelineContext,
  outcome: "success" | "failed",
  payload: Record<string, unknown>,
  errorMessage?: string,
): Promise<void> {
  const { data: jobs } = await serviceClient
    .from("initiative_jobs")
    .select("id")
    .eq("initiative_id", ctx.initiativeId)
    .eq("stage", "deploy")
    .eq("status", "running")
    .order("created_at", { ascending: false })
    .limit(1);

  const runningJobId = jobs?.[0]?.id as string | undefined;
  if (!runningJobId) return;

  if (outcome === "success") {
    await completeJob(ctx, runningJobId, payload);
  } else {
    await failJob(ctx, runningJobId, (errorMessage || "Vercel build failed").slice(0, 1000));
  }
}

function triggerDirectAutoRepair(params: {
  initiativeId: string;
  organizationId: string;
  attempt: number;
  buildLog: string;
}): boolean {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim() || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() || "";
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("[deploy-status] Cannot trigger auto-repair: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing");
    return false;
  }

  const runRepair = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new DOMException("Auto-repair dispatch timed out", "TimeoutError"));
    }, AUTO_REPAIR_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/autonomous-build-repair`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          "Content-Type": "application/json",
          "x-system-user-id": SYSTEM_USER_ID,
        },
        body: JSON.stringify({
          initiativeId: params.initiativeId,
          organizationId: params.organizationId,
          userId: SYSTEM_USER_ID,
          mode: "direct",
          attempt: params.attempt,
          build_log: params.buildLog.slice(-15_000),
          redeploy_after_repair: true,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        console.warn(`[deploy-status] Auto-repair returned ${res.status}: ${txt.slice(0, 300)}`);
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } catch (err: any) {
      console.warn("[deploy-status] Auto-repair dispatch error:", err?.message || String(err));
    } finally {
      clearTimeout(timer);
    }
  };

  const repairPromise = runRepair();
  const edgeRuntime = (
    globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }
  ).EdgeRuntime;

  if (typeof edgeRuntime?.waitUntil === "function") {
    edgeRuntime.waitUntil(repairPromise);
  } else {
    repairPromise.catch((err) => {
      console.warn("[deploy-status] Unhandled auto-repair error:", err);
    });
  }

  return true;
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    // ── 1. Auth (user JWT / service_role via authenticateWithRateLimit, or x-cron-secret fallback) ──
    let serviceClient: SupabaseClient;
    let userId: string;
    let isCronOrService = false;

    if (req.headers.get("x-cron-secret")) {
      const cronAuth = requireCronOrServiceRole(req);
      if (cronAuth instanceof Response) return cronAuth;
      serviceClient = cronAuth.serviceClient;
      userId = SYSTEM_USER_ID;
      isCronOrService = true;
    } else {
      const auth = await authenticateWithRateLimit(req, "deploy-status");
      if (auth instanceof Response) return auth;
      serviceClient = auth.serviceClient;
      userId = auth.user.id;
      isCronOrService = Boolean(auth.isServiceRole);
    }

    // ── 2. Parse request body or query params ──
    let body: Record<string, unknown> = {};
    if (req.method === "GET") {
      const url = new URL(req.url);
      body = {
        initiativeId: url.searchParams.get("initiativeId") || url.searchParams.get("initiative_id"),
        auto_repair: url.searchParams.get("auto_repair") !== "false",
      };
    } else {
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return errorResponse("Invalid JSON body", 400, req);
      }
    }

    const initiativeId =
      typeof body.initiativeId === "string"
        ? body.initiativeId
        : typeof body.initiative_id === "string"
          ? body.initiative_id
          : "";

    if (!isValidUuid(initiativeId)) {
      return errorResponse("Valid initiativeId is required", 400, req);
    }

    // ── 3. Verify initiative membership (exempts SYSTEM_USER_ID / service_role automatically) ──
    if (!isCronOrService) {
      const memberCheck = await requireInitiativeMembership(serviceClient, userId, initiativeId, {
        req,
      });
      if (memberCheck instanceof Response) return memberCheck;
    }

    // ── 4. Load explicit deploy fields from initiatives ──
    const { data: initiativeData, error: initErr } = await serviceClient
      .from("initiatives")
      .select(
        "id, organization_id, stage_status, deploy_status, deploy_url, deploy_deployment_id, deploy_mode, deploy_auto_repair_count, deploy_error_code, deploy_error_message, deploy_build_logs, health_status, custom_domain, deploy_target, title",
      )
      .eq("id", initiativeId)
      .maybeSingle();

    if (initErr || !initiativeData) {
      return notFoundOrForbiddenResponse("Initiative", req);
    }

    const initiative = initiativeData as InitiativeDeployRow;
    const persistedLogs: SanitizedBuildLogEntry[] = Array.isArray(initiative.deploy_build_logs)
      ? (initiative.deploy_build_logs as SanitizedBuildLogEntry[])
      : [];
    const currentRepairCount = Number(initiative.deploy_auto_repair_count ?? 0);
    const deployMode = initiative.deploy_mode || "direct";

    // ── 5. No deployment_id yet → return current DB status cleanly without calling Vercel ──
    if (!initiative.deploy_deployment_id) {
      return jsonResponse(
        {
          initiative_id: initiative.id,
          stage_status: initiative.stage_status,
          deploy_status: initiative.deploy_status || initiative.stage_status || "unknown",
          ready_state: null,
          deployment_id: null,
          deploy_url: initiative.deploy_url || null,
          custom_domain: initiative.custom_domain || null,
          deploy_mode: deployMode,
          health_status: initiative.health_status || "unknown",
          error_code: initiative.deploy_error_code || null,
          error_message: initiative.deploy_error_message || null,
          logs: persistedLogs,
          auto_repair_triggered: false,
          auto_repair_count: currentRepairCount,
        },
        200,
        req,
      );
    }

    const deploymentId = initiative.deploy_deployment_id;
    const ctx: PipelineContext = {
      serviceClient,
      userId,
      initiativeId: initiative.id,
      organizationId: initiative.organization_id,
    };

    // ── 6. Poll Vercel deployment status + build logs in parallel ──
    const [vercelStatus, rawEvents] = await Promise.all([
      getVercelDeploymentStatus(deploymentId),
      getVercelDeploymentBuildLogs(deploymentId),
    ]);

    const freshLogs = sanitizeBuildLogs(rawEvents, 80);
    const effectiveLogs = freshLogs.length > 0 ? freshLogs : persistedLogs;
    const readyState = (vercelStatus.readyState || "QUEUED").toUpperCase();
    const now = new Date().toISOString();
    const adapter = new VercelAdapter();

    // ── 7A. Still building / queued / transitional ──
    if (readyState !== "READY" && readyState !== "ERROR" && readyState !== "CANCELED") {
      await updateInitiative(ctx, {
        deploy_build_logs: effectiveLogs,
        last_deploy_check_at: now,
      });

      const resolvedUrl =
        (initiative.custom_domain ? `https://${initiative.custom_domain}` : null) ||
        initiative.deploy_url ||
        (vercelStatus.url ? `https://${vercelStatus.url}` : null);

      return jsonResponse(
        {
          initiative_id: initiative.id,
          stage_status: initiative.stage_status,
          deploy_status: "deploying",
          ready_state: readyState,
          deployment_id: deploymentId,
          deploy_url: resolvedUrl,
          inspector_url: vercelStatus.inspectorUrl || null,
          custom_domain: initiative.custom_domain || null,
          deploy_mode: deployMode,
          health_status: "unknown",
          error_code: null,
          error_message: null,
          logs: effectiveLogs,
          auto_repair_triggered: false,
          auto_repair_count: currentRepairCount,
        },
        200,
        req,
      );
    }

    // ── 7B. Build READY ──
    if (readyState === "READY") {
      const vercelProductionAlias =
        vercelStatus.alias.length > 0 ? `https://${vercelStatus.alias[0]}` : null;
      const vercelRawUrl = vercelStatus.url ? `https://${vercelStatus.url}` : null;
      const finalUrl = initiative.custom_domain
        ? `https://${initiative.custom_domain}`
        : vercelProductionAlias || initiative.deploy_url || vercelRawUrl;

      const healthStatus = finalUrl ? await adapter.healthCheck(finalUrl) : "unknown";
      const alreadyDeployed =
        initiative.deploy_status === "deployed" &&
        initiative.stage_status === "deployed" &&
        initiative.deploy_url === finalUrl;

      if (alreadyDeployed) {
        await updateInitiative(ctx, {
          health_status: healthStatus,
          deploy_build_logs: effectiveLogs,
          last_deploy_check_at: now,
        });
      } else {
        const deployedFields: Record<string, unknown> = {
          deploy_status: "deployed",
          deploy_url: finalUrl,
          health_status: healthStatus,
          deployed_at: now,
          last_deploy_check_at: now,
          deploy_build_logs: effectiveLogs,
          deploy_error_code: null,
          deploy_error_message: null,
          deploy_auto_repair_count: 0,
        };

        const transResult = await transitionStage(ctx, "deployed", deployedFields);
        if (!transResult.success) {
          await updateInitiative(ctx, {
            stage_status: "deployed",
            ...deployedFields,
          });
        }

        await finalizeLatestRunningDeployJob(serviceClient, ctx, "success", {
          deploy_target: initiative.deploy_target || "vercel",
          deploy_mode: deployMode,
          deployment_id: deploymentId,
          deploy_url: finalUrl,
          health_status: healthStatus,
          ready_state: "READY",
        });

        await emitDeployFeedback(serviceClient, {
          organization_id: initiative.organization_id,
          initiative_id: initiative.id,
          deploy_target: initiative.deploy_target || "vercel",
          deploy_status: "deployed",
          deploy_url: finalUrl,
          health_status: healthStatus,
          provider_metadata: {
            deployment_id: deploymentId,
            ready_state: "READY",
            deploy_mode: deployMode,
            inspector_url: vercelStatus.inspectorUrl,
          },
        });

        await pipelineLog(
          ctx,
          "deploy_ready",
          `Vercel deployment READY (${healthStatus}): ${finalUrl || deploymentId}`,
          {
            deployment_id: deploymentId,
            deploy_url: finalUrl,
            health_status: healthStatus,
            deploy_mode: deployMode,
          },
        );
      }

      return jsonResponse(
        {
          initiative_id: initiative.id,
          stage_status: "deployed",
          deploy_status: "deployed",
          ready_state: "READY",
          deployment_id: deploymentId,
          deploy_url: finalUrl,
          inspector_url: vercelStatus.inspectorUrl || null,
          custom_domain: initiative.custom_domain || null,
          deploy_mode: deployMode,
          health_status: healthStatus,
          error_code: null,
          error_message: null,
          logs: effectiveLogs,
          auto_repair_triggered: false,
          auto_repair_count: 0,
        },
        200,
        req,
      );
    }

    // ── 7C. Build ERROR or CANCELED ──
    const errorLines = effectiveLogs
      .filter((entry) => entry.level === "error")
      .map((entry) => entry.text);
    const tailLines = effectiveLogs.slice(-20).map((entry) => entry.text);

    const rawErrorSummary =
      errorLines.length > 0
        ? errorLines.slice(-15).join("\n")
        : vercelStatus.errorMessage ||
          (tailLines.length > 0 ? tailLines.join("\n") : `Vercel deployment failed (${readyState})`);

    const errorMessage = rawErrorSummary.slice(0, 2000);
    const fullErrorLog =
      effectiveLogs.map((l) => l.text).join("\n") ||
      vercelStatus.errorMessage ||
      `Vercel deployment ${readyState}`;

    const errorSuggestions = adapter.parseError("VERCEL_BUILD_ERROR", errorMessage);
    const isAlreadyRepairing = initiative.stage_status === "repairing_build";
    const alreadyFailed =
      initiative.deploy_status === "deploy_failed" && initiative.stage_status === "deploy_failed";

    if (isAlreadyRepairing) {
      // Do not clobber active repairing_build stage while auto-repair is running
      await updateInitiative(ctx, {
        deploy_build_logs: effectiveLogs,
        deploy_error_code: "VERCEL_BUILD_ERROR",
        deploy_error_message: errorMessage,
        last_deploy_check_at: now,
      });
    } else {
      const failedFields: Record<string, unknown> = {
        deploy_status: "deploy_failed",
        deploy_error_code: "VERCEL_BUILD_ERROR",
        deploy_error_message: errorMessage,
        deploy_build_logs: effectiveLogs,
        health_status: "unhealthy",
        last_deploy_check_at: now,
      };

      const failTransition = await transitionStage(ctx, "deploy_failed", failedFields);
      if (!failTransition.success) {
        await updateInitiative(ctx, {
          stage_status: "deploy_failed",
          ...failedFields,
        });
      }

      await finalizeLatestRunningDeployJob(
        serviceClient,
        ctx,
        "failed",
        {
          deploy_target: initiative.deploy_target || "vercel",
          deploy_mode: deployMode,
          deployment_id: deploymentId,
          ready_state: readyState,
        },
        errorMessage,
      );

      if (!alreadyFailed) {
        await emitDeployFeedback(serviceClient, {
          organization_id: initiative.organization_id,
          initiative_id: initiative.id,
          deploy_target: initiative.deploy_target || "vercel",
          deploy_status: "deploy_failed",
          deploy_url: initiative.deploy_url,
          error_code: "VERCEL_BUILD_ERROR",
          error_message: errorMessage.slice(0, 500),
          health_status: "unhealthy",
          provider_metadata: {
            deployment_id: deploymentId,
            ready_state: readyState,
            deploy_mode: deployMode,
          },
        });

        await pipelineLog(
          ctx,
          "deploy_failed",
          `Vercel deployment ${readyState}: ${errorMessage.slice(0, 300)}`,
          {
            deployment_id: deploymentId,
            ready_state: readyState,
            deploy_mode: deployMode,
          },
        );
      }
    }

    // ── 8. Atomic Auto-Repair Trigger (direct mode only, max 2 attempts, optimistic lock) ──
    let autoRepairTriggered = false;
    let effectiveRepairCount = currentRepairCount;
    const autoRepairAllowed = body.auto_repair !== false;

    if (
      autoRepairAllowed &&
      deployMode === "direct" &&
      readyState === "ERROR" &&
      !isAlreadyRepairing &&
      currentRepairCount < MAX_AUTO_REPAIR_ATTEMPTS
    ) {
      // Optimistic guard prevents parallel UI polls from launching duplicate repairs
      const { data: claimed, error: claimErr } = await serviceClient
        .from("initiatives")
        .update({ deploy_auto_repair_count: currentRepairCount + 1 })
        .eq("id", initiative.id)
        .eq("deploy_deployment_id", deploymentId)
        .eq("deploy_auto_repair_count", currentRepairCount)
        .select("id, deploy_auto_repair_count");

      if (!claimErr && claimed && claimed.length > 0) {
        effectiveRepairCount = currentRepairCount + 1;
        autoRepairTriggered = triggerDirectAutoRepair({
          initiativeId: initiative.id,
          organizationId: initiative.organization_id,
          attempt: effectiveRepairCount,
          buildLog: fullErrorLog,
        });

        if (autoRepairTriggered) {
          await pipelineLog(
            ctx,
            "deploy_auto_repair_triggered",
            `Auto-repair direto disparado (${effectiveRepairCount}/${MAX_AUTO_REPAIR_ATTEMPTS}) para deployment ${deploymentId}`,
            {
              deployment_id: deploymentId,
              auto_repair_count: effectiveRepairCount,
              max_attempts: MAX_AUTO_REPAIR_ATTEMPTS,
            },
          );
        }
      }
    }

    return jsonResponse(
      {
        initiative_id: initiative.id,
        stage_status: isAlreadyRepairing ? "repairing_build" : "deploy_failed",
        deploy_status: "deploy_failed",
        ready_state: readyState,
        deployment_id: deploymentId,
        deploy_url: initiative.deploy_url || null,
        inspector_url: vercelStatus.inspectorUrl || null,
        custom_domain: initiative.custom_domain || null,
        deploy_mode: deployMode,
        health_status: "unhealthy",
        error_code: "VERCEL_BUILD_ERROR",
        error_message: errorMessage,
        error_suggestions: errorSuggestions,
        logs: effectiveLogs,
        auto_repair_triggered: autoRepairTriggered,
        auto_repair_in_progress: isAlreadyRepairing || autoRepairTriggered,
        auto_repair_count: effectiveRepairCount,
      },
      200,
      req,
    );
  } catch (err: any) {
    console.error("[deploy-status] error:", err);
    return errorResponse(err?.message || "Failed to poll deployment status", 500, req);
  }
});
