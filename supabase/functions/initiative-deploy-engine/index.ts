import { bootstrapPipeline } from "../_shared/pipeline-bootstrap.ts";
import { jsonResponse, errorResponse } from "../_shared/cors.ts";
import {
  pipelineLog,
  updateInitiative,
  createJob,
  completeJob,
  failJob,
  transitionStage,
} from "../_shared/pipeline-helpers.ts";
import {
  type DeployStatus,
  type DeployResponse,
  type HealthStatus,
} from "../_shared/contracts/deploy-contract.schema.ts";
import {
  createDefaultRegistry,
  type DeployInitiativeContext,
  type DeployProviderName,
} from "../_shared/contracts/deploy-provider.schema.ts";
import {
  evaluateSecurityRules,
  PIPELINE_SECURITY_RULES,
  buildMatcherLogEntry,
} from "../_shared/contracts/security-matcher.schema.ts";
import {
  validatePublishConfirmation,
  type PublishConfirmation,
} from "../_shared/contracts/publish-confirmation.schema.ts";
import { emitDeployFeedback } from "../_shared/deploy-feedback-loop.ts";
import {
  collectInitiativeBundle,
  slugifyProjectName,
} from "../_shared/artifact-bundle-collector.ts";

/**
 * Initiative Deploy Engine — Phase 4B: Managed Direct Deploy + GitHub Deploy
 *
 * - Default mode (`direct`): collects & sanitizes artifacts directly from Supabase,
 *   uploads directly to Vercel without GitHub, persists `deploy_deployment_id`, and
 *   returns immediately with `deploy_status: "deploying"` while Vercel builds.
 * - Optional mode (`github`): validates PublishConfirmation + `repo_url` and triggers
 *   GitHub-linked Vercel deployment.
 */

const providerRegistry = createDefaultRegistry();
const HEALTH_CHECK_RETRIES = 3;
const HEALTH_CHECK_DELAY_MS = 8000;

const DEPLOYABLE_STATES = [
  "ready_to_publish",
  "build_repaired",
  "validating",
  "in_progress",
  "published",
  "deployed",
  "deploy_failed",
  "deploying",
];

Deno.serve(async (req) => {
  const result = await bootstrapPipeline(req, "initiative-deploy-engine", {
    allowedRoles: ["owner", "admin", "editor"],
  });
  if (result instanceof Response) return result;
  const { initiative, ctx, serviceClient, body, isServiceRole } = result;

  const deployTarget = (body.deploy_target || initiative.deploy_target || "vercel") as DeployProviderName;
  const deployMode = (body.deploy_mode === "github" ? "github" : "direct") as "direct" | "github";
  const initiativeId = ctx.initiativeId;

  const jobId = await createJob(ctx, "deploy", {
    deploy_target: deployTarget,
    deploy_mode: deployMode,
  });
  let jobFinalized = false;

  try {
    const currentStage = String(initiative.stage_status || "");
    if (!DEPLOYABLE_STATES.includes(currentStage)) {
      throw new Error(
        `Initiative must be in [${DEPLOYABLE_STATES.join(", ")}] to deploy. Current: ${currentStage}`,
      );
    }

    const adapter = providerRegistry.get(deployTarget);
    if (!adapter) {
      const available = providerRegistry.list().join(", ");
      throw new Error(`Deploy provider "${deployTarget}" not registered. Available: ${available}`);
    }

    // ══════════════════════════════════════════════════
    //  MODE A: MANAGED DIRECT DEPLOY (DEFAULT — NO GITHUB REQUIRED)
    // ══════════════════════════════════════════════════
    if (deployMode === "direct") {
      await pipelineLog(ctx, "deploy", `Starting direct managed deploy to ${deployTarget}`);

      const bundle = await collectInitiativeBundle(serviceClient, ctx, initiative, {
        allowUnapprovedFallback: true,
        includeDependencyGovernance: true,
        includeSecurityScan: true,
      });

      if (bundle.userFileCount === 0) {
        throw new Error(
          "Nenhum arquivo gerado encontrado — execute o pipeline de geração primeiro.",
        );
      }

      if (bundle.securityBlocked) {
        throw new Error(
          `Deploy bloqueado pelo Security Scan (regras críticas detectadas: ${bundle.securityMatchedRules.join(", ")}).`,
        );
      }

      const deployingFields: Record<string, unknown> = {
        deploy_status: "deploying",
        deploy_target: deployTarget,
        deploy_mode: "direct",
        deploy_error_code: null,
        deploy_error_message: null,
        deploy_build_logs: [],
        ...(!isServiceRole ? { deploy_auto_repair_count: 0 } : {}),
      };

      const transResult = await transitionStage(ctx, "deploying", deployingFields);
      if (!transResult.success) {
        await pipelineLog(
          ctx,
          "deploy_transition_fallback",
          `Transition to deploying fallback (${transResult.reason}) — updating initiative directly`,
        );
        await updateInitiative(ctx, {
          stage_status: "deploying",
          ...deployingFields,
        });
      }

      const projectSlug = slugifyProjectName(String(initiative.title || ""), initiativeId);
      const initiativeContext: DeployInitiativeContext = {
        initiative_id: initiativeId,
        repo_url: initiative.repo_url || null,
        commit_hash: initiative.commit_hash || null,
        framework: initiative.framework || "vite",
        branch: initiative.branch || "main",
        deploy_mode: "direct",
        organization_id: ctx.organizationId,
        project_slug: projectSlug,
        files: bundle.files.map((f) => ({ path: f.path, content: f.content })),
      };

      const config = adapter.generateConfig(initiativeContext);
      const validation = adapter.validateConfig(config);
      if (!validation.valid) {
        throw new Error(`Deploy config validation failed: ${validation.errors.join("; ")}`);
      }

      const deployResult = await adapter.deploy(initiativeContext, config);

      // Security matcher validation on provider response
      const matcherInput = {
        status_code: deployResult.error_code ? 500 : 200,
        body: JSON.stringify(deployResult),
      };
      const matchReport = evaluateSecurityRules(PIPELINE_SECURITY_RULES, matcherInput);
      if (!matchReport.passed) {
        const logEntry = buildMatcherLogEntry("initiative-deploy-engine", matchReport);
        await pipelineLog(
          ctx,
          "security_matcher_flagged",
          `Security matcher flagged: ${logEntry.matched_rule_ids.join(", ")}`,
          logEntry as unknown as Record<string, unknown>,
        );
      }

      const now = new Date().toISOString();

      // Case 1: Provider rejected deployment immediately
      if (deployResult.error_code) {
        const errorSuggestions = adapter.parseError(
          deployResult.error_code,
          deployResult.error_message || "",
        );

        const failFields: Record<string, unknown> = {
          deploy_status: "deploy_failed",
          deploy_mode: "direct",
          deploy_url: deployResult.deploy_url,
          deploy_deployment_id: deployResult.deployment_id || null,
          health_status: "unknown",
          deploy_error_code: deployResult.error_code,
          deploy_error_message: deployResult.error_message,
          last_deploy_check_at: now,
        };

        const failTransition = await transitionStage(ctx, "deploy_failed", failFields);
        if (!failTransition.success) {
          await updateInitiative(ctx, {
            stage_status: "deploy_failed",
            ...failFields,
          });
        }

        if (jobId) {
          await failJob(ctx, jobId, deployResult.error_message || deployResult.error_code);
          jobFinalized = true;
        }

        await emitDeployFeedback(serviceClient, {
          organization_id: ctx.organizationId,
          initiative_id: initiativeId,
          deploy_target: deployTarget,
          deploy_status: "deploy_failed",
          deploy_url: deployResult.deploy_url,
          error_code: deployResult.error_code,
          error_message: deployResult.error_message,
          health_status: "unknown",
          security_matcher_passed: matchReport.passed,
          provider_metadata: deployResult.provider_metadata || null,
        });

        await pipelineLog(
          ctx,
          "deploy",
          `Direct deploy failed (${deployResult.error_code}): ${deployResult.error_message}`,
        );

        return jsonResponse(
          {
            initiative_id: initiativeId,
            deploy_status: "deploy_failed",
            deployment_id: deployResult.deployment_id || null,
            deploy_url: deployResult.deploy_url,
            ready_state: deployResult.ready_state || "ERROR",
            health_status: "unknown",
            error_code: deployResult.error_code,
            error_message: deployResult.error_message,
            deploy_mode: "direct",
            ...(errorSuggestions.length > 0 ? { error_suggestions: errorSuggestions } : {}),
            ...(!matchReport.passed
              ? {
                  security_report: {
                    highest_severity: matchReport.highest_severity,
                    matched_rules: matchReport.rules_matched,
                  },
                }
              : {}),
          },
          200,
          req,
        );
      }

      const readyState = deployResult.ready_state || "QUEUED";

      // Case 2: Vercel accepted deployment and is building (QUEUED / INITIALIZING / BUILDING)
      // NEVER falsely mark `deployed` before Vercel finishes building!
      if (readyState !== "READY") {
        await updateInitiative(ctx, {
          stage_status: "deploying",
          deploy_status: "deploying",
          deploy_mode: "direct",
          deploy_deployment_id: deployResult.deployment_id || null,
          deploy_url: deployResult.deploy_url,
          custom_domain: deployResult.custom_domain || null,
          health_status: "unknown",
          deploy_error_code: null,
          deploy_error_message: null,
          last_deploy_check_at: now,
        });

        await pipelineLog(
          ctx,
          "deploy_accepted",
          `Direct deploy accepted (${readyState}): deployment=${deployResult.deployment_id || "n/a"}, url=${deployResult.deploy_url || "n/a"}`,
          {
            deployment_id: deployResult.deployment_id || null,
            ready_state: readyState,
            file_count: bundle.files.length,
          },
        );

        return jsonResponse(
          {
            initiative_id: initiativeId,
            deploy_status: "deploying",
            deployment_id: deployResult.deployment_id || null,
            deploy_url: deployResult.deploy_url,
            ready_state: readyState,
            inspector_url: deployResult.inspector_url || null,
            custom_domain: deployResult.custom_domain || null,
            health_status: "unknown",
            error_code: null,
            error_message: null,
            deploy_mode: "direct",
            file_count: bundle.files.length,
          },
          200,
          req,
        );
      }

      // Case 3: Immediate READY (e.g. cached build)
      const finalHealth: HealthStatus = deployResult.deploy_url
        ? await adapter.healthCheck(deployResult.deploy_url)
        : "unknown";

      const deployedFields: Record<string, unknown> = {
        deploy_status: "deployed",
        deploy_mode: "direct",
        deploy_deployment_id: deployResult.deployment_id || null,
        deploy_url: deployResult.deploy_url,
        custom_domain: deployResult.custom_domain || null,
        health_status: finalHealth,
        deploy_error_code: null,
        deploy_error_message: null,
        deploy_auto_repair_count: 0,
        deployed_at: now,
        last_deploy_check_at: now,
      };

      const deployedTransition = await transitionStage(ctx, "deployed", deployedFields);
      if (!deployedTransition.success) {
        await updateInitiative(ctx, {
          stage_status: "deployed",
          ...deployedFields,
        });
      }

      if (jobId) {
        await completeJob(ctx, jobId, {
          deploy_target: deployTarget,
          deploy_mode: "direct",
          deploy_status: "deployed",
          deployment_id: deployResult.deployment_id || null,
          deploy_url: deployResult.deploy_url,
          health_status: finalHealth,
          provider_metadata: deployResult.provider_metadata || null,
          security_matcher_passed: matchReport.passed,
        });
        jobFinalized = true;
      }

      await emitDeployFeedback(serviceClient, {
        organization_id: ctx.organizationId,
        initiative_id: initiativeId,
        deploy_target: deployTarget,
        deploy_status: "deployed",
        deploy_url: deployResult.deploy_url,
        health_status: finalHealth,
        security_matcher_passed: matchReport.passed,
        provider_metadata: deployResult.provider_metadata || null,
      });

      await pipelineLog(ctx, "deploy", `Direct deploy READY: ${deployResult.deploy_url}`);

      return jsonResponse(
        {
          initiative_id: initiativeId,
          deploy_status: "deployed",
          deployment_id: deployResult.deployment_id || null,
          deploy_url: deployResult.deploy_url,
          ready_state: "READY",
          inspector_url: deployResult.inspector_url || null,
          custom_domain: deployResult.custom_domain || null,
          health_status: finalHealth,
          error_code: null,
          error_message: null,
          deploy_mode: "direct",
          file_count: bundle.files.length,
        },
        200,
        req,
      );
    }

    // ══════════════════════════════════════════════════
    //  MODE B: GITHUB-LINKED DEPLOY (EXPLICITLY REQUESTED)
    // ══════════════════════════════════════════════════
    const publishConfirmation = initiative.publish_confirmation as unknown;
    const hasConfirmation =
      publishConfirmation != null &&
      typeof publishConfirmation === "object" &&
      Object.keys(publishConfirmation as Record<string, unknown>).length > 0;
    const pcValidation = hasConfirmation
      ? validatePublishConfirmation(publishConfirmation)
      : {
          valid: true,
          errors: [],
          warnings: ["No publish confirmation present — skipping contract validation"],
          deploy_ready: true,
        };

    if (!pcValidation.valid) {
      await pipelineLog(
        ctx,
        "deploy_preflight_failed",
        `Publish confirmation validation failed: ${pcValidation.errors.join("; ")}`,
        { errors: pcValidation.errors, warnings: pcValidation.warnings },
      );
    }

    if (hasConfirmation && !pcValidation.deploy_ready) {
      throw new Error(
        `Deploy blocked by publish confirmation contract: ${pcValidation.errors.join("; ")}`,
      );
    }

    if (pcValidation.warnings.length > 0) {
      await pipelineLog(
        ctx,
        "deploy_preflight_warnings",
        `Publish confirmation warnings: ${pcValidation.warnings.join("; ")}`,
        { warnings: pcValidation.warnings },
      );
    }

    const repoUrl = initiative.repo_url;
    if (!repoUrl) {
      throw new Error("Repository URL not found. Initiative must be published to GitHub first.");
    }

    await pipelineLog(ctx, "deploy", `Starting GitHub deploy to ${deployTarget} via provider adapter`);

    const ghDeployingFields = {
      deploy_status: "deploying",
      deploy_target: deployTarget,
      deploy_mode: "github",
      deploy_error_code: null,
      deploy_error_message: null,
      deploy_build_logs: [],
    };

    const transResult = await transitionStage(ctx, "deploying", ghDeployingFields);
    if (!transResult.success) {
      await pipelineLog(
        ctx,
        "deploy_transition_fallback",
        `Transition to deploying fallback (${transResult.reason}) — updating initiative directly`,
      );
      await updateInitiative(ctx, {
        stage_status: "deploying",
        ...ghDeployingFields,
      });
    }

    const pc = publishConfirmation as PublishConfirmation | null;
    const initiativeContext: DeployInitiativeContext = {
      initiative_id: initiativeId,
      repo_url: repoUrl,
      commit_hash: pc?.commit_sha || initiative.commit_hash || null,
      framework: initiative.framework || "vite",
      branch: pc?.branch || initiative.branch || "main",
      deploy_mode: "github",
      organization_id: ctx.organizationId,
    };

    const config = adapter.generateConfig(initiativeContext);
    const validation = adapter.validateConfig(config);
    if (!validation.valid) {
      throw new Error(`Deploy config validation failed: ${validation.errors.join("; ")}`);
    }

    const deployResult = await adapter.deploy(initiativeContext, config);

    const matcherInput = {
      status_code: deployResult.error_code ? 500 : 200,
      body: JSON.stringify(deployResult),
    };
    const matchReport = evaluateSecurityRules(PIPELINE_SECURITY_RULES, matcherInput);
    if (!matchReport.passed) {
      const logEntry = buildMatcherLogEntry("initiative-deploy-engine", matchReport);
      await pipelineLog(
        ctx,
        "security_matcher_flagged",
        `Security matcher flagged: ${logEntry.matched_rule_ids.join(", ")}`,
        logEntry as unknown as Record<string, unknown>,
      );
    }

    let errorSuggestions: unknown[] = [];
    if (deployResult.error_code && deployResult.error_message) {
      errorSuggestions = adapter.parseError(deployResult.error_code, deployResult.error_message);
    }

    let finalHealth: HealthStatus = deployResult.health_status;
    if (deployResult.deploy_url && !deployResult.error_code && finalHealth !== "healthy") {
      for (let attempt = 1; attempt <= HEALTH_CHECK_RETRIES; attempt++) {
        await pipelineLog(
          ctx,
          "health_check_retry",
          `Health check attempt ${attempt}/${HEALTH_CHECK_RETRIES}...`,
        );
        await new Promise((r) => setTimeout(r, HEALTH_CHECK_DELAY_MS));
        try {
          finalHealth = await adapter.healthCheck(deployResult.deploy_url);
          if (finalHealth === "healthy") {
            await pipelineLog(ctx, "health_check_passed", `Health check passed on attempt ${attempt}`);
            break;
          }
        } catch (hcErr) {
          await pipelineLog(
            ctx,
            "health_check_error",
            `Health check attempt ${attempt} error: ${hcErr}`,
          );
        }
      }
    }

    const finalStatus: DeployStatus = deployResult.error_code ? "deploy_failed" : "deployed";
    const now = new Date().toISOString();

    const finalFields: Record<string, unknown> = {
      deploy_status: finalStatus,
      deploy_mode: "github",
      deploy_deployment_id: deployResult.deployment_id || null,
      deploy_url: deployResult.deploy_url,
      health_status: finalHealth,
      deploy_error_code: deployResult.error_code,
      deploy_error_message: deployResult.error_message,
      deployed_at: finalStatus === "deployed" ? now : null,
      last_deploy_check_at: now,
    };

    const finalTransition = await transitionStage(ctx, finalStatus, finalFields);
    if (!finalTransition.success) {
      await pipelineLog(
        ctx,
        "deploy_transition_fallback",
        `Final transition to ${finalStatus} blocked (${finalTransition.reason}), force-updating fields`,
      );
      await updateInitiative(ctx, {
        stage_status: finalStatus,
        ...finalFields,
      });
    }

    await pipelineLog(
      ctx,
      "deploy",
      `Deploy ${finalStatus}: ${deployResult.deploy_url || deployResult.error_message}`,
    );

    const response: DeployResponse & {
      deployment_id?: string | null;
      ready_state?: string | null;
      deploy_mode?: "direct" | "github";
      error_suggestions?: unknown[];
      security_report?: unknown;
      publish_contract_valid?: boolean;
    } = {
      initiative_id: initiativeId,
      deploy_status: finalStatus,
      deployment_id: deployResult.deployment_id || null,
      ready_state: deployResult.ready_state || null,
      deploy_url: deployResult.deploy_url,
      health_status: finalHealth,
      error_code: deployResult.error_code,
      error_message: deployResult.error_message,
      deploy_mode: "github",
      ...(errorSuggestions.length > 0 ? { error_suggestions: errorSuggestions } : {}),
      ...(!matchReport.passed
        ? {
            security_report: {
              highest_severity: matchReport.highest_severity,
              matched_rules: matchReport.rules_matched,
            },
          }
        : {}),
      publish_contract_valid: pcValidation.valid,
    };

    if (jobId) {
      if (finalStatus === "deploy_failed") {
        await failJob(ctx, jobId, deployResult.error_message || deployResult.error_code || "Deploy failed");
      } else {
        await completeJob(ctx, jobId, {
          deploy_target: deployTarget,
          deploy_mode: "github",
          deploy_status: finalStatus,
          deployment_id: deployResult.deployment_id || null,
          deploy_url: deployResult.deploy_url,
          health_status: finalHealth,
          error_code: deployResult.error_code,
          error_message: deployResult.error_message,
          provider_metadata: deployResult.provider_metadata || null,
          security_matcher_passed: matchReport.passed,
          publish_contract_valid: pcValidation.valid,
          health_check_retries: HEALTH_CHECK_RETRIES,
        });
      }
      jobFinalized = true;
    }

    await emitDeployFeedback(serviceClient, {
      organization_id: ctx.organizationId,
      initiative_id: initiativeId,
      deploy_target: deployTarget,
      deploy_status: finalStatus,
      deploy_url: deployResult.deploy_url,
      error_code: deployResult.error_code,
      error_message: deployResult.error_message,
      health_status: finalHealth,
      publish_contract_valid: pcValidation.valid,
      security_matcher_passed: matchReport.passed,
      provider_metadata: deployResult.provider_metadata || null,
    });

    return jsonResponse(response, 200, req);
  } catch (err: any) {
    const errorMsg = err?.message || "Unknown deploy error";
    await pipelineLog(ctx, "deploy", `Deploy failed: ${errorMsg}`);

    const failFields = {
      deploy_status: "deploy_failed",
      deploy_mode: deployMode,
      deploy_error_code: "DEPLOY_ENGINE_ERROR",
      deploy_error_message: errorMsg,
      last_deploy_check_at: new Date().toISOString(),
    };

    const failTransition = await transitionStage(ctx, "deploy_failed", failFields);
    if (!failTransition.success) {
      await updateInitiative(ctx, {
        stage_status: "deploy_failed",
        ...failFields,
      });
    }

    await emitDeployFeedback(serviceClient, {
      organization_id: ctx.organizationId,
      initiative_id: ctx.initiativeId,
      deploy_target: deployTarget,
      deploy_status: "deploy_failed",
      error_code: "DEPLOY_ENGINE_ERROR",
      error_message: errorMsg,
    });

    if (jobId && !jobFinalized) {
      await failJob(ctx, jobId, errorMsg);
    }
    return errorResponse(errorMsg, 500, req);
  }
});
