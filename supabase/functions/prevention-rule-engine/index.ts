import { handleCors, jsonResponse, errorResponse, notFoundOrForbiddenResponse } from "../_shared/cors.ts";
import { authenticateWithRateLimit, requireOrgMembership } from "../_shared/auth.ts";
import { isValidUuid } from "../_shared/url-safety.ts";

/**
 * Prevention Rule Engine — AxionOS Sprint 8
 *
 * Promotes high-confidence prevention_rule_candidates into active prevention rules.
 * Also supports listing and toggling active rules.
 */

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const auth = await authenticateWithRateLimit(req, "prevention-rule-engine");
    if (auth instanceof Response) return auth;
    const { user, serviceClient } = auth;

    const body = await req.json();
    const { action = "promote", candidate_id, rule_id, organization_id } = body;

    if (action === "promote") {
      // Promote a candidate into an active rule
      if (!isValidUuid(candidate_id)) {
        return errorResponse("Valid candidate_id required", 400, req);
      }

      const { data: candidate, error: candErr } = await serviceClient
        .from("prevention_rule_candidates")
        .select("*")
        .eq("id", candidate_id)
        .maybeSingle();

      if (candErr || !candidate) {
        return notFoundOrForbiddenResponse("Candidate", req);
      }

      if (organization_id && organization_id !== candidate.organization_id) {
        return notFoundOrForbiddenResponse("Candidate", req);
      }

      const orgId = candidate.organization_id as string;
      const denied = await requireOrgMembership(serviceClient, user.id, orgId, { req });
      if (denied) return denied;

      // Build trigger conditions from the candidate context
      const triggerConditions = [
        { field: "error_category", operator: "contains", value: candidate.description },
      ];

      const { data: rule, error: ruleErr } = await serviceClient
        .from("active_prevention_rules")
        .insert({
          pattern_id: candidate.pattern_id,
          organization_id: orgId,
          rule_type: candidate.rule_type || "validation_rule",
          description: candidate.description,
          trigger_conditions: triggerConditions,
          pipeline_stage: "*",
          action_type: candidate.rule_type === "stage_warning" ? "warn" : "add_validation",
          action_config: { proposed_action: candidate.proposed_action, expected_impact: candidate.expected_impact },
          confidence_score: candidate.confidence_score,
          enabled: true,
          source_candidate_id: candidate_id,
        })
        .select()
        .single();

      if (ruleErr) {
        return errorResponse(ruleErr.message, 500, req);
      }

      return jsonResponse({ rule_created: true, rule_id: rule.id, rule }, 200, req);

    } else if (action === "toggle") {
      // Enable/disable a rule
      if (!isValidUuid(rule_id)) {
        return errorResponse("Valid rule_id required", 400, req);
      }

      const { data: existing } = await serviceClient
        .from("active_prevention_rules")
        .select("enabled, organization_id")
        .eq("id", rule_id)
        .maybeSingle();

      if (!existing) {
        return notFoundOrForbiddenResponse("Rule", req);
      }

      if (organization_id && organization_id !== existing.organization_id) {
        return notFoundOrForbiddenResponse("Rule", req);
      }

      const orgId = existing.organization_id as string;
      const denied = await requireOrgMembership(serviceClient, user.id, orgId, { req });
      if (denied) return denied;

      const { error: togErr } = await serviceClient
        .from("active_prevention_rules")
        .update({ enabled: !existing.enabled, updated_at: new Date().toISOString() })
        .eq("id", rule_id)
        .eq("organization_id", orgId);

      if (togErr) {
        return errorResponse(togErr.message, 500, req);
      }

      return jsonResponse({ toggled: true, enabled: !existing.enabled }, 200, req);

    } else if (action === "list") {
      // List active rules
      const denied = await requireOrgMembership(serviceClient, user.id, organization_id, { req });
      if (denied) return denied;

      const { data: rules } = await serviceClient
        .from("active_prevention_rules")
        .select("*")
        .eq("organization_id", organization_id)
        .order("confidence_score", { ascending: false });

      return jsonResponse({ rules: rules || [] }, 200, req);

    } else if (action === "auto_promote") {
      // Auto-promote high-confidence candidates
      const denied = await requireOrgMembership(serviceClient, user.id, organization_id, { req });
      if (denied) return denied;

      const { data: candidates } = await serviceClient
        .from("prevention_rule_candidates")
        .select("*")
        .eq("organization_id", organization_id)
        .gte("confidence_score", 0.75)
        .order("confidence_score", { ascending: false })
        .limit(20);

      // Check which already have rules
      const { data: existingRules } = await serviceClient
        .from("active_prevention_rules")
        .select("source_candidate_id")
        .eq("organization_id", organization_id);

      const existingCandidateIds = new Set((existingRules || []).map((r: any) => r.source_candidate_id));
      const newCandidates = (candidates || []).filter((c: any) => !existingCandidateIds.has(c.id));

      let promoted = 0;
      for (const candidate of newCandidates.slice(0, 10)) {
        const { error } = await serviceClient
          .from("active_prevention_rules")
          .insert({
            pattern_id: candidate.pattern_id,
            organization_id,
            rule_type: candidate.rule_type || "validation_rule",
            description: candidate.description,
            trigger_conditions: [
              { field: "error_category", operator: "contains", value: candidate.description },
            ],
            pipeline_stage: "*",
            action_type: candidate.rule_type === "stage_warning" ? "warn" : "add_validation",
            action_config: { proposed_action: candidate.proposed_action, expected_impact: candidate.expected_impact },
            confidence_score: candidate.confidence_score,
            enabled: true,
            source_candidate_id: candidate.id,
          });

        if (!error) promoted++;
      }

      return jsonResponse({
        auto_promoted: promoted,
        candidates_evaluated: newCandidates.length,
      }, 200, req);
    }

    return errorResponse("Unknown action", 400, req);

  } catch (e: any) {
    console.error("Prevention rule engine error:", e);
    return errorResponse(e.message || "Unknown error", 500, req);
  }
});
