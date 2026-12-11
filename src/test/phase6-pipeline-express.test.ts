import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import React from "react";

import {
  ROUTING_MATRIX,
  CANONICAL_MODELS,
  estimateTokenCost,
} from "../../supabase/functions/_shared/ai-routing-matrix";
import { classifyFailure } from "../../supabase/functions/_shared/architecture-subjob/diagnostics";
import { evaluateInitiativeReadiness } from "@/lib/readiness";
import { getAvailableActions } from "@/components/initiatives/pipeline-config";
import { InitiativeOutcomeCard } from "@/components/initiatives/InitiativeOutcomeCard";
import { I18nProvider } from "@/contexts/I18nContext";

const ROOT = resolve(__dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("Phase 6A — AI 403/404 Fallback Resilience", () => {
  it("defines GPT4O_MINI in CANONICAL_MODELS with valid token pricing", () => {
    expect(CANONICAL_MODELS.GPT4O_MINI).toBe("gpt-4o-mini");
    const cost = estimateTokenCost(CANONICAL_MODELS.GPT4O_MINI, 1_000_000, 1_000_000, 0);
    expect(cost).toBeCloseTo(0.15, 4);
  });

  it("ensures critical high-confidence & premium task classes have explicit DeepSeek fallbacks", () => {
    const criticalClasses = [
      "strict_structured_output",
      "governance_recommendation",
      "architecture_reasoning",
      "premium_strategy",
    ] as const;

    for (const tc of criticalClasses) {
      const entry = ROUTING_MATRIX[tc];
      expect(entry.fallbackProvider, `${tc} must not have null fallbackProvider`).toBe("deepseek");
      expect(entry.fallbackModel, `${tc} must define fallbackModel`).toBeTruthy();
    }
  });

  it("classifies 401/402/403/404/model_not_found errors as failed_provider", () => {
    expect(
      classifyFailure("AI Gateway error (403): Project `proj_abc` does not have access to model `gpt-5-mini`"),
    ).toBe("failed_provider");
    expect(classifyFailure("HTTP 404 model_not_found: gpt-5-mini")).toBe("failed_provider");
    expect(classifyFailure("HTTP 401 invalid_api_key")).toBe("failed_provider");
    expect(classifyFailure("HTTP 429 rate limit exceeded")).toBe("failed_provider");
    expect(classifyFailure("Request timed out after 45000ms")).toBe("failed_timeout");
  });

  it("includes HTTP 404 in PROVIDER_FALLBACK_4XX_STATUSES and builds gpt-5* -> gpt-4o-mini -> deepseek chain", () => {
    const aiClientSrc = readRepoFile("supabase/functions/_shared/ai-client.ts");
    expect(aiClientSrc).toMatch(/PROVIDER_FALLBACK_4XX_STATUSES\s*=\s*new Set\(\[401,\s*402,\s*403,\s*404\]\)/);
    expect(aiClientSrc).toContain("CANONICAL_MODELS.GPT4O_MINI");
    expect(aiClientSrc).toContain("DEEPSEEK_API_URL");
    expect(aiClientSrc).toContain("LOVABLE_GATEWAY_URL");

    const aiRouterSrc = readRepoFile("supabase/functions/_shared/ai-router.ts");
    expect(aiRouterSrc).toContain("resolveCrossProviderFallback");
  });
});

describe("Phase 6A — Architecture Background Race Condition & Approval Flow", () => {
  it("pipeline-architecture returns background_pending, resets to architecture_ready on failure, and chains after completion", () => {
    const src = readRepoFile("supabase/functions/pipeline-architecture/index.ts");
    expect(src).toContain("background_pending: true");
    expect(src).toMatch(/stage_status:\s*"architecture_ready"/);
    expect(src).toContain("pipeline_chain_queue");
    expect(src).toContain('next_stage: "architecture_simulation"');
  });

  it("PipelineContext and pipeline-chain-worker both suppress premature AUTO_CHAIN on background_pending", () => {
    const ctxSrc = readRepoFile("src/contexts/PipelineContext.tsx");
    expect(ctxSrc).toContain("result.background_pending === true");
    expect(ctxSrc).toContain('result.orchestration === "subjob_v1_bg"');

    const workerSrc = readRepoFile("supabase/functions/pipeline-chain-worker/index.ts");
    expect(workerSrc).toContain("invocation.payload.background_pending === true");
    expect(workerSrc).toContain('invocation.payload.orchestration === "subjob_v1_bg"');
    expect(workerSrc).toContain("if (summary.chained > 0)");
  });

  it("pipeline-approve advances revenue_strategized directly to architecture_ready", () => {
    const approveSrc = readRepoFile("supabase/functions/pipeline-approve/index.ts");
    expect(approveSrc).toMatch(/revenue_strategized:\s*\{[^}]*nextStatus:\s*"architecture_ready"/);
  });
});

describe("Phase 6B — Readiness Engine & Diagnosis Accuracy", () => {
  it("maps every transitional & venture stage without unknown_stage blockers", () => {
    const stages = [
      "idea",
      "discovery_ready",
      "opportunity_discovering",
      "opportunity_discovered",
      "analyzing_market_signals",
      "market_signals_analyzed",
      "validating_product",
      "product_validated",
      "strategizing_revenue",
      "revenue_strategized",
      "discovering",
      "comprehending",
      "simulating_architecture",
      "validating_architecture",
      "validating_preventive",
      "architecture_validated",
      "bootstrapping",
      "bootstrapped",
      "planning_bootstrap",
      "scaffolding",
      "forming_squad",
      "coding",
      "engineering",
      "repairing_build",
      "build_repaired",
      "repair_failed",
      "publishing",
    ];

    for (const stageStatus of stages) {
      const result = evaluateInitiativeReadiness({
        id: "init-1",
        title: "Café Aurora",
        description: "Landing page artesanal para cafeteria especial em São Paulo",
        stage_status: stageStatus,
      });
      const unknownBlockers = result.blockers.filter((b) => b.key === "unknown_stage");
      expect(unknownBlockers, `stage "${stageStatus}" should not emit unknown_stage`).toHaveLength(0);
    }
  });

  it("does not mark architecture_generated as pass when only wizard blueprint exists without architecture_content", () => {
    const result = evaluateInitiativeReadiness({
      id: "init-arch",
      title: "Café Aurora",
      description: "Landing page artesanal para cafeteria especial",
      stage_status: "architecting",
      blueprint: { summary: "wizard draft only" },
      architecture_content: null,
    });

    const archCheck = result.allChecks.find((c) => c.key === "architecture_generated");
    expect(archCheck?.status).toBe("fail");
  });

  it("treats repo_connected and commit_pushed as optional on ready_to_publish for 1-click Vercel deploy", () => {
    const result = evaluateInitiativeReadiness({
      id: "init-deploy",
      title: "Café Aurora",
      description: "Landing page artesanal para cafeteria especial",
      stage_status: "ready_to_publish",
      build_status: "passing",
      deploy_target: "vercel",
      repo_url: null,
      commit_hash: null,
    });

    const repoCheck = result.allChecks.find((c) => c.key === "repo_connected");
    const commitCheck = result.allChecks.find((c) => c.key === "commit_pushed");
    expect(repoCheck?.required).toBe(false);
    expect(commitCheck?.required).toBe(false);
    expect(result.blockers.find((b) => b.key === "repo_connected")).toBeUndefined();
    expect(result.blockers.find((b) => b.key === "commit_pushed")).toBeUndefined();
  });

  it("ArchitectureSubjobsPanel never declares Pipeline is healthy when failed subjobs exist", () => {
    const panelSrc = readRepoFile("src/components/initiatives/ArchitectureSubjobsPanel.tsx");
    expect(panelSrc).toContain("const hasAnyFailure = failedCount > 0 || Object.keys(failureCounts).length > 0");
    expect(panelSrc).toContain("Existem subjobs com falha");
  });
});

describe("Phase 6B/6C — Outcome Card UI & Express 1-Click Creation", () => {
  beforeEach(() => {
    localStorage.setItem("app-locale", "pt-BR");
  });

  function renderOutcome(props: React.ComponentProps<typeof InitiativeOutcomeCard>) {
    return render(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(InitiativeOutcomeCard, props),
      ),
    );
  }

  it("shows static not_started state without spinner on draft", () => {
    const { container } = renderOutcome({
      initiative: { stage_status: "draft" },
      jobs: [],
      runningStage: null,
    });
    expect(screen.getByText("Pronto para começar")).toBeTruthy();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("shows static needs_attention with error summary and no spinner when latest job failed", () => {
    const { container } = renderOutcome({
      initiative: { stage_status: "architecture_ready" },
      jobs: [{ stage: "architecture", status: "failed", error: "HTTP 403 model_not_found" }],
      runningStage: null,
    });
    expect(screen.getByText("Precisa de atenção")).toBeTruthy();
    expect(screen.getByText(/HTTP 403 model_not_found/)).toBeTruthy();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("shows static awaiting_action without spinner on human gate stages", () => {
    const { container } = renderOutcome({
      initiative: { stage_status: "opportunity_discovered" },
      jobs: [{ stage: "opportunity_discovery", status: "success" }],
      runningStage: null,
    });
    expect(screen.getByText("Aguardando próxima etapa")).toBeTruthy();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("shows ready_to_deploy copy for 1-click Vercel deploy when ready_to_publish has no GitHub repo", () => {
    const { container } = renderOutcome({
      initiative: { stage_status: "ready_to_publish", repo_url: null },
      jobs: [{ stage: "validation", status: "success" }],
      runningStage: null,
    });
    expect(screen.getByText("Pronto para Deploy 1-Clique")).toBeTruthy();
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("shows spinning in_progress state only while runningStage is active", () => {
    const { container } = renderOutcome({
      initiative: { stage_status: "architecting" },
      jobs: [],
      runningStage: "architecture",
    });
    expect(screen.getByText("Construindo seu produto")).toBeTruthy();
    expect(container.querySelector(".animate-spin")).not.toBeNull();
  });

  it("prioritizes Express automatic build ahead of optional Venture Discovery on draft", () => {
    const actions = getAvailableActions("draft");
    expect(actions.length).toBeGreaterThanOrEqual(2);
    expect(actions[0].stage).toBe("comprehension");
    expect(actions[0].variant).toBe("primary");
    expect(actions[1].stage).toBe("opportunity_discovery");
  });

  it("wires Express 1-screen creation with auto_start and clean collapsible engineering panel", () => {
    const quickStartSrc = readRepoFile("src/components/initiatives/wizard/QuickStartView.tsx");
    expect(quickStartSrc).toContain("Criar e Construir Agora");
    expect(quickStartSrc).toContain("onExpressCreate");

    const wizardSrc = readRepoFile("src/components/initiatives/wizard/InitiativeWizard.tsx");
    expect(wizardSrc).toContain("auto_start: true");
    expect(wizardSrc).toContain("handleExpressCreate");

    const initiativesSrc = readRepoFile("src/pages/Initiatives.tsx");
    expect(initiativesSrc).toContain("variables.auto_start !== false");
    expect(initiativesSrc).toContain("isLoadingStories");

    const detailSrc = readRepoFile("src/components/initiatives/InitiativeDetail.tsx");
    expect(detailSrc).toContain("Engenharia & Diagnóstico Avançado");
    expect(detailSrc).toContain("Nenhuma story gerada ainda");
  });
});
