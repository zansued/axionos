import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership, requireInitiativeMembership } from "../_shared/auth.ts";
import type { DecisionSource, StrategyRanking } from "../_shared/contracts/repair-routing.schema.ts";
import { normalizeErrorSignature } from "../_shared/repair/error-signature-normalizer.ts";

/**
 * Adaptive Repair Routing Engine — AxionOS Sprint 9
 *
 * Selects the optimal repair strategy based on:
 *   1. Historical strategy effectiveness (strategy_effectiveness table)
 *   2. Error pattern library (error_patterns table)
 *   3. Static repair strategy map (fallback)
 *
 * Scoring formula:
 *   score = (success_rate * 0.5) + (recency_factor * 0.2) + (stage_match * 0.2) + (pattern_similarity * 0.1)
 */

const STATIC_STRATEGY_MAP: Record<string, string[]> = {
  typescript_error: ["type_safe_patching", "import_correction", "ai_contextual_patch"],
  import_error: ["import_correction", "dependency_resolution", "ai_contextual_patch"],
  dependency_error: ["dependency_resolution", "config_repair", "ai_contextual_patch"],
  build_config_error: ["config_repair", "syntax_repair", "ai_contextual_patch"],
  schema_error: ["ai_contextual_patch", "type_safe_patching"],
  runtime_error: ["ai_contextual_patch", "syntax_repair"],
  deploy_error: ["config_repair", "ai_contextual_patch"],
  unknown_error: ["ai_contextual_patch"],
};

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const auth = await authenticateWithRateLimit(req, "repair-routing-engine");
    if (auth instanceof Response) return auth;
    const { user, serviceClient } = auth;

    const { initiative_id, error_category, error_signature, pipeline_stage, organization_id } = await req.json();

    let resolvedOrgId: string;
    if (initiative_id) {
      const membership = await requireInitiativeMembership(serviceClient, user.id, initiative_id, { req });
      if (membership instanceof Response) return membership;
      if (organization_id && organization_id !== membership.organizationId) {
        return notFoundOrForbiddenResponse("Initiative", req);
      }
      resolvedOrgId = membership.organizationId;
    } else {
      const denied = await requireOrgMembership(serviceClient, user.id, organization_id, { req });
      if (denied) return denied;
      resolvedOrgId = organization_id;
    }

    if (!error_category) {
      return errorResponse("error_category required", 400, req);
    }

    const normalized = normalizeErrorSignature(error_signature || error_category);
    const rankings: StrategyRanking[] = [];
    let decisionSource: DecisionSource = "static_map";

    // ── LAYER 1: Strategy Effectiveness (highest priority) ──
    {
      const { data: effectiveness } = await serviceClient
        .from("strategy_effectiveness")
        .select("*")
        .eq("organization_id", resolvedOrgId)
        .eq("error_category", error_category)
        .gt("attempts_total", 0)
        .order("success_rate", { ascending: false });

      if (effectiveness && effectiveness.length > 0) {
        decisionSource = "strategy_effectiveness";
        const now = Date.now();

        for (const eff of effectiveness) {
          const daysSinceLast = eff.last_used_at
            ? (now - new Date(eff.last_used_at).getTime()) / 86400000
            : 30;
          const recencyFactor = Math.max(0, 1 - (daysSinceLast / 30));
          const stageMatch = pipeline_stage ? 0.8 : 0.5; // stage context bonus
          const successRate = Number(eff.success_rate) || 0;

          const score =
            (successRate * 0.5) +
            (recencyFactor * 0.2) +
            (stageMatch * 0.2) +
            (Number(eff.confidence_score || 0) * 0.1);

          rankings.push({
            strategy_id: eff.repair_strategy,
            score: Math.round(score * 1000) / 1000,
            success_rate: successRate,
            recency_factor: Math.round(recencyFactor * 100) / 100,
            stage_match: stageMatch,
            source: "strategy_effectiveness",
          });
        }
      }
    }

    // ── LAYER 2: Error Pattern Library ──
    {
      const { data: patterns } = await serviceClient
        .from("error_patterns")
        .select("successful_strategies, failed_strategies, success_rate, confidence_score")
        .eq("organization_id", resolvedOrgId)
        .eq("error_category", error_category)
        .order("frequency", { ascending: false })
        .limit(5);

      if (patterns && patterns.length > 0) {
        if (rankings.length === 0) decisionSource = "pattern_library";

        for (const pattern of patterns) {
          const successfulStrategies = (pattern.successful_strategies || []) as string[];
          for (const strategy of successfulStrategies) {
            // Only add if not already ranked by effectiveness
            if (!rankings.some(r => r.strategy_id === strategy)) {
              const score = (Number(pattern.success_rate) * 0.5) +
                (Number(pattern.confidence_score) * 0.3) + 0.1;
              rankings.push({
                strategy_id: strategy,
                score: Math.round(score * 1000) / 1000,
                success_rate: Number(pattern.success_rate),
                recency_factor: 0.5,
                stage_match: 0.5,
                source: "pattern_library",
              });
            }
          }
        }
      }
    }

    // ── LAYER 3: Static Map (fallback) ──
    const staticStrategies = STATIC_STRATEGY_MAP[error_category] || STATIC_STRATEGY_MAP["unknown_error"];
    for (let i = 0; i < staticStrategies.length; i++) {
      const strategy = staticStrategies[i];
      if (!rankings.some(r => r.strategy_id === strategy)) {
        rankings.push({
          strategy_id: strategy,
          score: Math.round((0.5 - i * 0.1) * 1000) / 1000,
          success_rate: 0,
          recency_factor: 0,
          stage_match: 0.5,
          source: "static_map",
        });
      }
    }

    // Sort by score descending
    rankings.sort((a, b) => b.score - a.score);

    const selectedStrategy = rankings[0]?.strategy_id || "ai_contextual_patch";
    const confidenceScore = rankings[0]?.score || 0.3;

    // ── Persist routing decision ──
    const routingId = crypto.randomUUID();
    await serviceClient.from("repair_routing_log").insert({
      id: routingId,
      initiative_id: initiative_id || null,
      organization_id: resolvedOrgId,
      error_category,
      error_signature: normalized,
      pipeline_stage: pipeline_stage || "build_repair",
      selected_strategy: selectedStrategy,
      strategy_rankings: rankings,
      confidence_score: confidenceScore,
      decision_source: decisionSource,
    });

    return jsonResponse({
      routing_id: routingId,
      selected_strategy: selectedStrategy,
      strategy_rankings: rankings,
      confidence_score: confidenceScore,
      decision_source: decisionSource,
      normalized_signature: normalized,
    }, 200, req);

  } catch (e: any) {
    console.error("Repair routing engine error:", e);
    return errorResponse(e.message || "Unknown error", 500, req);
  }
});
