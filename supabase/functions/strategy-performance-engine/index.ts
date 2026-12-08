import { handleCors, jsonResponse, errorResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership } from "../_shared/auth.ts";

/**
 * Strategy Performance Engine — Sprint 12 Learning Agents v1
 *
 * Evaluates repair strategy effectiveness from repair_evidence,
 * repair_routing_log, error_patterns, and prevention_events.
 */
Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const auth = await authenticateWithRateLimit(req, "strategy-performance-engine");
    if (auth instanceof Response) return auth;
    const { user, serviceClient: sc } = auth;

    const { organization_id, time_window_days = 30 } = await req.json();
    const denied = await requireOrgMembership(sc, user.id, organization_id, { req });
    if (denied) return denied;

    const since = new Date(Date.now() - time_window_days * 86400000).toISOString();

    // Fetch repair evidence
    const { data: repairs } = await sc
      .from("repair_evidence")
      .select("repair_strategy, error_category, repair_result, duration_ms")
      .eq("organization_id", organization_id)
      .gte("created_at", since)
      .limit(1000);

    // Aggregate by strategy + error_type
    const agg = new Map<string, { runs: number; successes: number; totalMs: number; totalCost: number }>();

    for (const r of repairs || []) {
      const key = `${r.repair_strategy}::${r.error_category}`;
      const entry = agg.get(key) || { runs: 0, successes: 0, totalMs: 0, totalCost: 0 };
      entry.runs++;
      if (r.repair_result === "fixed") entry.successes++;
      entry.totalMs += r.duration_ms || 0;
      agg.set(key, entry);
    }

    // Check error recurrence from error_patterns
    const { data: patterns } = await sc
      .from("error_patterns")
      .select("error_category, frequency, success_rate")
      .eq("organization_id", organization_id)
      .limit(200);

    const recurrenceMap = new Map<string, number>();
    for (const p of patterns || []) {
      recurrenceMap.set(p.error_category, (recurrenceMap.get(p.error_category) || 0) + p.frequency);
    }

    // Upsert strategy effectiveness metrics
    let created = 0;
    for (const [key, stats] of agg) {
      const [strategyName, errorType] = key.split("::");
      const successRate = stats.runs > 0 ? Math.round((stats.successes / stats.runs) * 10000) / 100 : 0;
      const avgTime = stats.runs > 0 ? Math.round(stats.totalMs / stats.runs) : 0;
      const recurrence = recurrenceMap.get(errorType) || 0;
      const recurrenceRate = recurrence > 0 ? Math.round((recurrence / (recurrence + stats.successes)) * 10000) / 100 : 0;

      await sc.from("strategy_effectiveness_metrics")
        .delete()
        .eq("organization_id", organization_id)
        .eq("strategy_name", strategyName)
        .eq("error_type", errorType);

      const { error } = await sc.from("strategy_effectiveness_metrics").insert({
        organization_id,
        strategy_name: strategyName,
        error_type: errorType,
        runs_count: stats.runs,
        success_rate: successRate,
        avg_resolution_time: avgTime,
        avg_cost: stats.runs > 0 ? Math.round((stats.totalCost / stats.runs) * 10000) / 10000 : 0,
        error_recurrence_rate: recurrenceRate,
        last_updated: new Date().toISOString(),
      });
      if (!error) created++;
    }

    // Audit
    await sc.from("audit_logs").insert({
      user_id: "00000000-0000-0000-0000-000000000000",
      action: "LEARNING_UPDATE",
      category: "learning",
      entity_type: "strategy_effectiveness_metrics",
      message: `Strategy performance analysis: ${created} metrics updated`,
      severity: "info",
      organization_id,
      metadata: { component: "repair", metrics_count: created },
    });

    return jsonResponse({ metrics_created: created, strategies_analyzed: agg.size }, 200, req);
  } catch (e: any) {
    console.error("Strategy performance engine error:", e);
    return errorResponse(e.message || "Unknown error", 500, req);
  }
});
