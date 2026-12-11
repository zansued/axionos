/**
 * Canonical AI Router — AxionOS Model Routing Layer
 *
 * Delegates all routing policy to the Canonical Routing Matrix
 * (ai-routing-matrix.ts). This module handles runtime resolution:
 *   - provider availability checks
 *   - environment-based config
 *   - fallback chain assembly
 *   - observability logging
 *
 * Primary providers: OpenAI + DeepSeek.
 * Pollinations: optional experimental fallback (disabled by default).
 * Gemini: explicitly removed. Never defaults to Gemini.
 */

import {
  type TaskClass,
  type RoutingTier,
  type ProviderName,
  type ComplexityLevel,
  type RoutingMatrixEntry,
  CANONICAL_MODELS,
  DEFAULT_ESCALATION_POLICY,
  TIER_COST_MULTIPLIER,
  TIER_CONFIDENCE_MAP,
  resolveRoute,
  taskClassForStage,
  getModelTier as matrixGetModelTier,
} from "./ai-routing-matrix.ts";

// Re-export types for consumers
export type { TaskClass, RoutingTier, ProviderName, ComplexityLevel };

// ─────────────────────────────────────────────
// §1  Routing Metadata
// ─────────────────────────────────────────────

export interface RoutingMetadata {
  provider: ProviderName;
  model: string;
  tier: RoutingTier;
  taskClass: TaskClass;
  complexity: ComplexityLevel;
  reason: string;
  confidenceTarget: string;
  fallbackUsed: boolean;
  fallbackProvider?: ProviderName;
  estimatedCostMultiplier: number;
}

export interface ProviderConfig {
  url: string;
  key: string;
  model: string;
}

export interface RoutingResult {
  primary: ProviderConfig;
  fallback?: ProviderConfig;
  metadata: RoutingMetadata;
}

// ─────────────────────────────────────────────
// §2  Provider Environment
// ─────────────────────────────────────────────

function getProviderEnv() {
  const openaiFastEnv = Deno.env.get("OPENAI_MODEL_FAST")?.trim() || "";
  const openaiStrongEnv = Deno.env.get("OPENAI_MODEL_STRONG")?.trim() || "";
  const deepseekFastEnv = Deno.env.get("DEEPSEEK_MODEL_FAST")?.trim() || "";
  const deepseekStrongEnv = Deno.env.get("DEEPSEEK_MODEL_STRONG")?.trim() || "";

  return {
    openai: {
      key: Deno.env.get("OPENAI_API_KEY")?.trim() || "",
      url: "https://api.openai.com/v1/chat/completions",
      fastOverride: openaiFastEnv,
      strongOverride: openaiStrongEnv,
      modelConfidence: openaiFastEnv || CANONICAL_MODELS.GPT5_MINI,
      modelPremium: openaiStrongEnv || CANONICAL_MODELS.GPT5_4,
    },
    deepseek: {
      key: Deno.env.get("DEEPSEEK_API_KEY")?.trim() || "",
      url: "https://api.deepseek.com/v1/chat/completions",
      fastOverride: deepseekFastEnv,
      strongOverride: deepseekStrongEnv,
      modelEconomy: deepseekFastEnv || CANONICAL_MODELS.DEEPSEEK_CHAT,
      modelReasoner: deepseekStrongEnv || CANONICAL_MODELS.DEEPSEEK_REASONER,
    },
    pollinations: {
      enabled: (Deno.env.get("POLLINATIONS_ENABLED") === "true") && DEFAULT_ESCALATION_POLICY.pollinations.enabled,
      key: Deno.env.get("POLLINATIONS_API_KEY")?.trim() || "",
      url: "https://text.pollinations.ai/openai",
      budgetCap: parseInt(Deno.env.get("POLLINATIONS_BUDGET_CAP") || String(DEFAULT_ESCALATION_POLICY.pollinations.dailyBudgetCap), 10),
    },
    lovable: {
      key: Deno.env.get("LOVABLE_API_KEY")?.trim() || "",
      url: "https://ai.gateway.lovable.dev/v1/chat/completions",
    },
  };
}

function isAvailable(provider: ProviderName): boolean {
  const env = getProviderEnv();
  switch (provider) {
    case "openai": return !!env.openai.key;
    case "deepseek": return !!env.deepseek.key;
    case "pollinations": return env.pollinations.enabled && !!env.pollinations.key;
  }
}

function gatewayModelForTier(tier: RoutingTier, matrixEntry: RoutingMatrixEntry): string {
  switch (tier) {
    case "economy":
      return CANONICAL_MODELS.GATEWAY_GPT5_NANO;
    case "balanced":
      return matrixEntry.gatewayModel;
    case "high_confidence":
      return CANONICAL_MODELS.GATEWAY_GPT5_MINI;
    case "premium":
      return CANONICAL_MODELS.GATEWAY_GPT5_4;
  }
}

/** Map a direct model name to a Lovable Gateway model identifier (never Gemini, never bare deepseek-*). */
function toGatewayModel(model: string, tier: RoutingTier, matrixEntry: RoutingMatrixEntry): string {
  if (model.startsWith("openai/")) return model;
  if (model.startsWith("deepseek")) {
    if (model.includes("reasoner") || tier === "premium") {
      return CANONICAL_MODELS.GATEWAY_GPT5_4;
    }
    return gatewayModelForTier(tier, matrixEntry);
  }
  if (model === CANONICAL_MODELS.GPT5_4) {
    return CANONICAL_MODELS.GATEWAY_GPT5_4;
  }
  if (model.startsWith("gpt-") || /^o[134]($|-)/i.test(model)) {
    return `openai/${model}`;
  }
  return gatewayModelForTier(tier, matrixEntry);
}

function defaultModelForProvider(
  provider: ProviderName,
  tier: RoutingTier,
  tierOverridden: boolean,
): string {
  switch (provider) {
    case "openai":
      if (tier === "economy") return CANONICAL_MODELS.GPT5_NANO;
      if (tier === "premium") return CANONICAL_MODELS.GPT5_4;
      if (tier === "high_confidence") {
        return tierOverridden ? CANONICAL_MODELS.GPT5_4 : CANONICAL_MODELS.GPT5_MINI;
      }
      return CANONICAL_MODELS.GPT5_MINI;
    case "deepseek":
      return tier === "high_confidence" || tier === "premium"
        ? CANONICAL_MODELS.DEEPSEEK_REASONER
        : CANONICAL_MODELS.DEEPSEEK_CHAT;
    case "pollinations":
      return "openai";
  }
}

/** Resolve provider config for a specific model requirement, honoring env model overrides unless preserveExactModel is true. */
function buildConfig(
  provider: ProviderName,
  model: string,
  matrixEntry: RoutingMatrixEntry,
  tier?: RoutingTier,
  preserveExactModel = false,
): ProviderConfig {
  const env = getProviderEnv();
  const effectiveTier = tier ?? matrixEntry.tier;
  const isStrongTier = effectiveTier === "high_confidence" || effectiveTier === "premium";

  switch (provider) {
    case "openai":
      if (env.openai.key) {
        if (preserveExactModel || model === CANONICAL_MODELS.TEXT_EMBEDDING_3_SMALL) {
          return { url: env.openai.url, key: env.openai.key, model };
        }
        const resolvedModel = isStrongTier
          ? (env.openai.strongOverride || model)
          : (env.openai.fastOverride || model);
        return { url: env.openai.url, key: env.openai.key, model: resolvedModel };
      }
      // Fall through to Lovable Gateway with explicit OpenAI model
      return {
        url: env.lovable.url,
        key: env.lovable.key,
        model: preserveExactModel
          ? toGatewayModel(model, effectiveTier, matrixEntry)
          : gatewayModelForTier(effectiveTier, matrixEntry),
      };

    case "deepseek":
      if (env.deepseek.key) {
        if (preserveExactModel) {
          return { url: env.deepseek.url, key: env.deepseek.key, model };
        }
        const resolvedModel = isStrongTier
          ? (env.deepseek.strongOverride || model)
          : (env.deepseek.fastOverride || model);
        return { url: env.deepseek.url, key: env.deepseek.key, model: resolvedModel };
      }
      // No DeepSeek key: use Lovable Gateway with OpenAI model (never Gemini or bare deepseek-*)
      return {
        url: env.lovable.url,
        key: env.lovable.key,
        model: preserveExactModel
          ? toGatewayModel(model, effectiveTier, matrixEntry)
          : gatewayModelForTier(effectiveTier, matrixEntry),
      };

    case "pollinations":
      return { url: env.pollinations.url, key: env.pollinations.key, model: "openai" };
  }
}

/** Pick an alternative available direct provider (deepseek <-> openai) for resilient cross-provider fallback. */
function resolveCrossProviderFallback(
  primaryProvider: ProviderName,
  primary: ProviderConfig,
  matrixEntry: RoutingMatrixEntry,
  tier: RoutingTier,
): { config: ProviderConfig; provider: ProviderName } | null {
  if (
    matrixEntry.taskClass === "embedding_generation" ||
    primary.model === CANONICAL_MODELS.TEXT_EMBEDDING_3_SMALL
  ) {
    return null;
  }

  const altProviders: ProviderName[] =
    primaryProvider === "openai"
      ? ["deepseek"]
      : primaryProvider === "deepseek"
        ? ["openai"]
        : ["openai", "deepseek"];

  for (const altProvider of altProviders) {
    if (!isAvailable(altProvider)) continue;
    const altModel = defaultModelForProvider(altProvider, tier, false);
    const altTier: RoutingTier =
      altModel === CANONICAL_MODELS.GPT5_NANO
        ? "economy"
        : altModel === CANONICAL_MODELS.GPT5_MINI || altModel === CANONICAL_MODELS.DEEPSEEK_CHAT
          ? "balanced"
          : tier;
    const candidate = buildConfig(altProvider, altModel, matrixEntry, altTier);
    if (candidate.key && (candidate.url !== primary.url || candidate.model !== primary.model)) {
      return { config: candidate, provider: altProvider };
    }
  }

  return null;
}

// ─────────────────────────────────────────────
// §3  Heuristic Complexity Analysis
// ─────────────────────────────────────────────

function analyzeComplexity(systemPrompt: string, userPrompt: string): { level: ComplexityLevel; reason: string } {
  const combined = (systemPrompt + " " + userPrompt).toLowerCase();
  const totalTokens = Math.ceil(combined.length / 4);

  const highIndicators = [
    /architect/i, /design pattern/i, /data model/i, /schema/i,
    /api contract/i, /business logic/i, /security/i, /migration/i,
    /generate.*code/i, /implement.*component/i, /create.*service/i,
    /refactor/i, /optimize.*performance/i, /strategic/i, /governance/i,
  ];
  const highScore = highIndicators.filter(r => r.test(combined)).length;

  const lowIndicators = [
    /summarize/i, /classify/i, /extract/i, /list/i,
    /format/i, /validate/i, /check/i, /count/i,
    /simple/i, /basic/i, /brief/i, /tag/i,
  ];
  const lowScore = lowIndicators.filter(r => r.test(combined)).length;

  if (totalTokens > 8000 && highScore >= 2) return { level: "high", reason: `Large context (${totalTokens} tokens) + ${highScore} high indicators` };
  if (highScore >= 3) return { level: "high", reason: `${highScore} high complexity indicators` };
  if (lowScore >= 2 && highScore === 0) return { level: "low", reason: `${lowScore} low complexity indicators, no high indicators` };
  if (totalTokens < 1000 && highScore === 0) return { level: "low", reason: `Short prompt (${totalTokens} tokens), no complex patterns` };
  return { level: "medium", reason: `Balanced (high=${highScore}, low=${lowScore}, tokens=${totalTokens})` };
}

function complexityToTier(level: ComplexityLevel): RoutingTier {
  switch (level) {
    case "low": return "economy";
    case "medium": return "balanced";
    case "high": return "high_confidence";
    case "critical": return "premium";
  }
}

// ─────────────────────────────────────────────
// §4  Core Routing Logic
// ─────────────────────────────────────────────

export interface RouteOptions {
  stage?: string;
  forceTier?: RoutingTier;
  forceProvider?: ProviderName;
  forceModel?: string;
  taskClass?: TaskClass;
  systemPrompt?: string;
  userPrompt?: string;
}

/**
 * Route a request using the Canonical Routing Matrix.
 *
 * Decision order:
 * 1. Force model → bypass everything
 * 2. Task class (explicit or from stage mapping) → matrix lookup
 * 3. Heuristic complexity analysis → tier → provider
 * 4. Provider availability → fallback chain
 */
export function routeRequest(options: RouteOptions = {}): RoutingResult {
  const { stage, forceTier, forceProvider, forceModel, systemPrompt = "", userPrompt = "" } = options;
  const env = getProviderEnv();

  // 1. Forced model bypass (never clobber explicit forceModel with env overrides;
  //    when provider key is missing and routed via Lovable Gateway, map to openai/*)
  if (forceModel) {
    const requestedProvider = detectProviderFromModel(forceModel);
    const matrixEntry = resolveRoute(options.taskClass || "generic");
    const effectiveTier = forceTier || matrixEntry.tier;

    if (isAvailable(requestedProvider)) {
      const config = buildConfig(requestedProvider, forceModel, matrixEntry, effectiveTier, true);
      const autoFallback = resolveCrossProviderFallback(requestedProvider, config, matrixEntry, effectiveTier);
      return {
        primary: config,
        fallback: autoFallback?.config,
        metadata: {
          provider: requestedProvider,
          model: config.model,
          tier: effectiveTier,
          taskClass: options.taskClass || "generic",
          complexity: "medium",
          reason: `Forced model: ${forceModel}`,
          confidenceTarget: TIER_CONFIDENCE_MAP[effectiveTier],
          fallbackUsed: false,
          fallbackProvider: autoFallback?.provider,
          estimatedCostMultiplier: TIER_COST_MULTIPLIER[effectiveTier],
        },
      };
    }

    if (env.lovable.key) {
      const gwModel = toGatewayModel(forceModel, effectiveTier, matrixEntry);
      return {
        primary: { url: env.lovable.url, key: env.lovable.key, model: gwModel },
        metadata: {
          provider: "openai",
          model: gwModel,
          tier: effectiveTier,
          taskClass: options.taskClass || "generic",
          complexity: "medium",
          reason: `Forced model: ${forceModel} (${requestedProvider} key missing, routed via gateway as ${gwModel})`,
          confidenceTarget: TIER_CONFIDENCE_MAP[effectiveTier],
          fallbackUsed: true,
          estimatedCostMultiplier: TIER_COST_MULTIPLIER[effectiveTier],
        },
      };
    }

    // No gateway key either: fall back to any available direct provider if present
    const altDirect: ProviderName[] = (["openai", "deepseek", "pollinations"] as ProviderName[])
      .filter((p) => p !== requestedProvider && isAvailable(p));
    if (altDirect.length > 0) {
      const altProvider = altDirect[0];
      const altModel = defaultModelForProvider(altProvider, effectiveTier, Boolean(forceTier));
      const config = buildConfig(altProvider, altModel, matrixEntry, effectiveTier, false);
      return {
        primary: config,
        metadata: {
          provider: altProvider,
          model: config.model,
          tier: effectiveTier,
          taskClass: options.taskClass || "generic",
          complexity: "medium",
          reason: `Forced model: ${forceModel} (${requestedProvider} unavailable, fallback to ${altProvider})`,
          confidenceTarget: TIER_CONFIDENCE_MAP[effectiveTier],
          fallbackUsed: true,
          estimatedCostMultiplier: TIER_COST_MULTIPLIER[effectiveTier],
        },
      };
    }

    // No keys configured at all — return gateway placeholder with safe openai/* model
    const gwModel = toGatewayModel(forceModel, effectiveTier, matrixEntry);
    return {
      primary: { url: env.lovable.url, key: "", model: gwModel },
      metadata: {
        provider: "openai",
        model: gwModel,
        tier: effectiveTier,
        taskClass: options.taskClass || "generic",
        complexity: "medium",
        reason: `Forced model: ${forceModel} (no API keys configured)`,
        confidenceTarget: TIER_CONFIDENCE_MAP[effectiveTier],
        fallbackUsed: false,
        estimatedCostMultiplier: TIER_COST_MULTIPLIER[effectiveTier],
      },
    };
  }

  // 2. Determine task class from explicit, stage mapping, or generic
  let taskClass: TaskClass = options.taskClass || "generic";
  if (!options.taskClass && stage) {
    taskClass = taskClassForStage(stage);
  }

  // 3. Resolve from canonical matrix
  const matrixEntry = resolveRoute(taskClass);

  // 4. Determine tier (forced, matrix, or heuristic complexity analysis)
  let tier: RoutingTier;
  let complexity: ComplexityLevel;
  let reason: string;
  let tierOverridden = false;

  if (forceTier) {
    tier = forceTier;
    complexity = tier === "economy" ? "low" : tier === "balanced" ? "medium" : tier === "high_confidence" ? "high" : "critical";
    reason = `Forced tier: ${forceTier}`;
    tierOverridden = true;
  } else if (taskClass !== "generic") {
    tier = matrixEntry.tier;
    complexity = matrixEntry.complexity;
    reason = `Matrix: ${taskClass} → ${tier} (${matrixEntry.notes})`;
  } else {
    const analysis = analyzeComplexity(systemPrompt, userPrompt);
    complexity = analysis.level;
    tier = complexityToTier(complexity);
    reason = analysis.reason;
    tierOverridden = tier !== matrixEntry.tier;
  }

  // 5. Provider & model selection honoring forceTier and complexity upgrades
  let selectedProvider: ProviderName = matrixEntry.defaultProvider;
  let selectedModel: string = matrixEntry.defaultModel;
  let fallbackProvider: ProviderName | null = matrixEntry.fallbackProvider;
  let fallbackModel: string | null = matrixEntry.fallbackModel;

  if (tierOverridden) {
    if (tier === "economy") {
      selectedProvider = "deepseek";
      selectedModel = CANONICAL_MODELS.DEEPSEEK_CHAT;
      fallbackProvider = "openai";
      fallbackModel = CANONICAL_MODELS.GPT5_NANO;
    } else if (tier === "high_confidence" || tier === "premium") {
      selectedProvider = "openai";
      selectedModel = CANONICAL_MODELS.GPT5_4;
      fallbackProvider = "deepseek";
      fallbackModel = CANONICAL_MODELS.DEEPSEEK_REASONER;
    }
    // "balanced" keeps matrixEntry defaults (with env overrides applied in buildConfig)
  }

  // Explicit forceProvider override (when available)
  if (forceProvider && isAvailable(forceProvider)) {
    selectedProvider = forceProvider;
    selectedModel = defaultModelForProvider(forceProvider, tier, tierOverridden);
    if (fallbackProvider === forceProvider && fallbackModel === selectedModel) {
      fallbackProvider = null;
      fallbackModel = null;
    }
  }

  // 6. Single-key & unavailable-provider fallback chain:
  //    matrix fallbackProvider → any other available direct provider → Lovable Gateway
  let fallbackUsed = false;
  if (!isAvailable(selectedProvider)) {
    const unavailablePrimary = selectedProvider;
    if (fallbackProvider && isAvailable(fallbackProvider)) {
      selectedProvider = fallbackProvider;
      selectedModel = fallbackModel || defaultModelForProvider(fallbackProvider, tier, tierOverridden);
      fallbackProvider = null;
      fallbackModel = null;
      fallbackUsed = true;
      reason += ` (${unavailablePrimary} unavailable, using fallback ${selectedProvider})`;
    } else {
      const otherDirect = (["openai", "deepseek", "pollinations"] as ProviderName[])
        .find((p) => p !== unavailablePrimary && isAvailable(p));
      if (otherDirect) {
        selectedProvider = otherDirect;
        selectedModel = defaultModelForProvider(otherDirect, tier, tierOverridden);
        fallbackProvider = null;
        fallbackModel = null;
        fallbackUsed = true;
        reason += ` (${unavailablePrimary} unavailable, using available provider ${otherDirect})`;
      } else {
        fallbackProvider = null;
        fallbackModel = null;
        if (env.lovable.key) {
          fallbackUsed = true;
          reason += ` (${unavailablePrimary} unavailable, using lovable gateway)`;
        }
      }
    }
  }

  const primary = buildConfig(selectedProvider, selectedModel, matrixEntry, tier);
  const resolvedProvider: ProviderName = primary.url === env.lovable.url ? "openai" : selectedProvider;

  // Only populate fallback when an alternative provider is genuinely available with a distinct target
  let fallback: ProviderConfig | undefined;
  let resolvedFallbackProvider: ProviderName | undefined;

  if (fallbackProvider && isAvailable(fallbackProvider)) {
    const fbModel = fallbackModel || defaultModelForProvider(fallbackProvider, tier, false);
    const fbTier: RoutingTier =
      fbModel === CANONICAL_MODELS.GPT5_NANO
        ? "economy"
        : fbModel === CANONICAL_MODELS.GPT5_MINI || fbModel === CANONICAL_MODELS.DEEPSEEK_CHAT
          ? "balanced"
          : tier;
    const candidate = buildConfig(fallbackProvider, fbModel, matrixEntry, fbTier);
    if (candidate.key && (candidate.url !== primary.url || candidate.model !== primary.model)) {
      fallback = candidate;
      resolvedFallbackProvider = fallbackProvider;
    }
  }

  // Guarantee a working cross-provider fallback whenever an alternative direct provider key exists
  if (!fallback) {
    const autoFallback = resolveCrossProviderFallback(resolvedProvider, primary, matrixEntry, tier);
    if (autoFallback) {
      fallback = autoFallback.config;
      resolvedFallbackProvider = autoFallback.provider;
    }
  }

  return {
    primary,
    fallback,
    metadata: {
      provider: resolvedProvider,
      model: primary.model,
      tier,
      taskClass,
      complexity,
      reason,
      confidenceTarget: TIER_CONFIDENCE_MAP[tier],
      fallbackUsed,
      fallbackProvider: resolvedFallbackProvider,
      estimatedCostMultiplier: TIER_COST_MULTIPLIER[tier],
    },
  };
}

// ─────────────────────────────────────────────
// §5  Convenience Helpers
// ─────────────────────────────────────────────

export function getFastConfig(): ProviderConfig {
  return routeRequest({ forceTier: "economy" }).primary;
}

export function getBalancedConfig(): ProviderConfig {
  return routeRequest({ forceTier: "balanced" }).primary;
}

export function getStrongConfig(): ProviderConfig {
  return routeRequest({ forceTier: "high_confidence" }).primary;
}

export function getPremiumConfig(): ProviderConfig {
  return routeRequest({ forceTier: "premium" }).primary;
}

function detectProviderFromModel(model: string): ProviderName {
  if (model.startsWith("deepseek")) return "deepseek";
  return "openai";
}

export function getModelTier(model: string): ComplexityLevel {
  return matrixGetModelTier(model);
}

// ─────────────────────────────────────────────
// §6  Observability
// ─────────────────────────────────────────────

export function logRoutingDecision(metadata: RoutingMetadata): void {
  console.log(`[ai-router] provider=${metadata.provider} model=${metadata.model} tier=${metadata.tier} task=${metadata.taskClass} complexity=${metadata.complexity} confidence=${metadata.confidenceTarget} fallback=${metadata.fallbackUsed} reason="${metadata.reason}"`);
}
