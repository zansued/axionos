/**
 * Canonical Pipeline Stage Routing & Server-Side AUTO_CHAIN Map.
 *
 * Pure TypeScript module (zero Deno-specific imports — directly testable via Vitest).
 * Mirrors `src/contexts/PipelineContext.tsx` so server-side workers and stall recovery
 * always route to modular Edge Functions instead of deprecated `run-initiative-pipeline`.
 */

export interface AutoChainTarget {
  nextStage: string;
  label: string;
}

/**
 * Canonical stage name -> modular Supabase Edge Function name.
 */
export const STAGE_FUNCTION_MAP: Record<string, string> = {
  // v3 Venture Intelligence Layer
  opportunity_discovery: "opportunity-discovery-engine",
  market_signal_analysis: "market-signal-analyzer",
  product_validation: "product-validation-engine",
  revenue_strategy: "revenue-strategy-engine",

  // v2 Core Pipeline
  comprehension: "pipeline-comprehension",
  architecture: "pipeline-architecture",
  discovery: "pipeline-discovery",
  squad_formation: "pipeline-squad",
  planning: "pipeline-planning",
  approve: "pipeline-approve",
  reject: "pipeline-reject",
  execution: "pipeline-execution-orchestrator",
  validation: "pipeline-validation",
  deep_validation: "pipeline-deep-validation",
  publish: "pipeline-publish",
  fast_modify: "pipeline-fast-modify",
  full_review: "pipeline-full-review",
  brain_sync: "brain-sync",
  drift_detection: "pipeline-drift-detection",
  runtime_validation: "pipeline-runtime-validation",
  preventive_validation: "pipeline-preventive-validation",
  architecture_simulation: "pipeline-architecture-simulation",
  bootstrap_intelligence: "project-bootstrap-intelligence",
  foundation_scaffold: "pipeline-foundation-scaffold",
  module_graph_simulation: "pipeline-module-graph-simulation",
  dependency_intelligence: "pipeline-dependency-intelligence",
  ecosystem_drift: "ecosystem-drift-intelligence",
  supabase_schema_bootstrap: "supabase-schema-bootstrap",
  supabase_provisioning: "supabase-provisioning-engine",
  domain_model_analysis: "ai-domain-model-analyzer",
  data_model_generation: "supabase-data-model-generator",
  business_logic_synthesis: "ai-business-logic-synthesizer",
  api_generation: "autonomous-api-generator",
  ui_generation: "autonomous-ui-generator",
  adaptive_learning: "adaptive-learning-engine",
  error_intelligence: "error-intelligence",
  build_repair: "autonomous-build-repair",
  deploy_vercel: "initiative-deploy-engine",

  // Background Intelligence (runs autonomously after Runtime / Deploy)
  observability: "observability-engine",
  product_analytics: "product-analytics-engine",
  user_behavior_analysis: "user-behavior-analyzer",
  growth_optimization: "growth-optimization-engine",
  product_evolution: "product-evolution-engine",
  architecture_evolution: "architecture-evolution-engine",
  portfolio_management: "startup-portfolio-manager",
  system_evolution: "system-evolution-engine",
};

/**
 * Complete server-side AUTO_CHAIN progression:
 * - Core build chain: `comprehension` -> ... -> `planning` -> `execution`
 * - Post-deploy intelligence chain: `observability` -> ... -> `system_evolution`
 */
export const AUTO_CHAIN_MAP: Record<string, AutoChainTarget> = {
  // Discovery & Architecture sub-stages
  comprehension: { nextStage: "architecture", label: "🏗️ Arquitetura" },
  architecture: { nextStage: "architecture_simulation", label: "🔬 Simulação de Arquitetura" },
  architecture_simulation: { nextStage: "preventive_validation", label: "🛡️ Validação Preventiva" },
  preventive_validation: { nextStage: "bootstrap_intelligence", label: "🧠 Bootstrap Intelligence" },
  bootstrap_intelligence: { nextStage: "foundation_scaffold", label: "🏗️ Foundation Scaffold" },
  foundation_scaffold: { nextStage: "module_graph_simulation", label: "🔗 Module Graph Simulation" },
  module_graph_simulation: { nextStage: "dependency_intelligence", label: "📦 Dependency Intelligence" },

  // Infrastructure & Synthesis chain
  dependency_intelligence: { nextStage: "supabase_schema_bootstrap", label: "🗄️ Schema Bootstrap" },
  supabase_schema_bootstrap: { nextStage: "supabase_provisioning", label: "🗄️ DB Provisioning" },
  supabase_provisioning: { nextStage: "domain_model_analysis", label: "🧠 Domain Analysis" },
  domain_model_analysis: { nextStage: "data_model_generation", label: "🗄️ Data Model Generation" },
  data_model_generation: { nextStage: "business_logic_synthesis", label: "⚙️ Business Logic Synthesis" },
  business_logic_synthesis: { nextStage: "api_generation", label: "🔌 API Generation" },
  api_generation: { nextStage: "ui_generation", label: "🖥️ UI Generation" },
  ui_generation: { nextStage: "squad_formation", label: "👥 Squad Formation" },

  // Squad & Planning chain
  squad_formation: { nextStage: "planning", label: "📋 Planning" },
  planning: { nextStage: "execution", label: "⚡ Execução" },

  // Post-deploy intelligence chain
  observability: { nextStage: "product_analytics", label: "📊 Product Analytics" },
  product_analytics: { nextStage: "user_behavior_analysis", label: "🧠 User Behavior Analysis" },
  user_behavior_analysis: { nextStage: "growth_optimization", label: "🚀 Growth Optimization" },
  growth_optimization: { nextStage: "product_evolution", label: "🔄 Product Evolution" },
  product_evolution: { nextStage: "architecture_evolution", label: "🏗️ Architecture Evolution" },
  architecture_evolution: { nextStage: "portfolio_management", label: "📂 Portfolio Management" },
  portfolio_management: { nextStage: "system_evolution", label: "🌐 System Evolution" },
};

/**
 * Maps DB `initiatives.stage_status` transitional/ready values to canonical stage keys
 * in `STAGE_FUNCTION_MAP` so stall recovery routes cleanly to modular Edge Functions.
 */
export const TRANSITIONAL_STAGE_MAP: Record<string, string> = {
  // Venture Intelligence
  opportunity_discovering: "opportunity_discovery",
  analyzing_market_signals: "market_signal_analysis",
  market_signals_analyzing: "market_signal_analysis",
  validating_product: "product_validation",
  product_validating: "product_validation",
  strategizing_revenue: "revenue_strategy",
  revenue_strategizing: "revenue_strategy",

  // Discovery & Architecture
  discovery_ready: "comprehension",
  discovering: "comprehension",
  architecture_ready: "architecture",
  architecting: "architecture",
  simulating_architecture: "architecture_simulation",
  architecture_simulating: "architecture_simulation",
  preventive_validating: "preventive_validation",
  bootstrapping: "bootstrap_intelligence",
  bootstrap_planning: "bootstrap_intelligence",
  scaffolding: "foundation_scaffold",
  foundation_scaffolding: "foundation_scaffold",
  simulating_modules: "module_graph_simulation",
  analyzing_dependencies: "dependency_intelligence",

  // Infrastructure & Synthesis
  bootstrapping_schema: "supabase_schema_bootstrap",
  provisioning_db: "supabase_provisioning",
  analyzing_domain: "domain_model_analysis",
  generating_data_model: "data_model_generation",
  synthesizing_logic: "business_logic_synthesis",
  generating_api: "api_generation",
  generating_ui: "ui_generation",

  // Squad, Planning, Execution, Validation, Publish, Deploy
  squad_ready: "squad_formation",
  forming_squad: "squad_formation",
  planning_ready: "planning",
  planning: "planning",
  in_progress: "execution",
  executing: "execution",
  validating: "validation",
  repairing_build: "build_repair",
  publishing: "publish",
  deploying: "deploy_vercel",

  // Post-deploy & Evolution
  observability_ready: "observability",
  observing_product: "observability",
  analytics_ready: "product_analytics",
  analyzing_product_metrics: "product_analytics",
  analyzing_user_behavior: "user_behavior_analysis",
  optimizing_growth: "growth_optimization",
  learning_system: "adaptive_learning",
  evolving_product: "product_evolution",
  evolving_architecture: "architecture_evolution",
  managing_portfolio: "portfolio_management",
  evolving_system: "system_evolution",
};

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Resolve either a canonical stage key (e.g. `"architecture"`) or a transitional DB
 * `initiative_stage_status` value (e.g. `"architecting"`, `"scaffolding"`) to its modular
 * Edge Function name, or `null` if unknown.
 */
export function resolveStageFunction(stage: string): string | null {
  if (!stage || typeof stage !== "string") return null;
  const trimmed = stage.trim();
  if (!trimmed) return null;

  if (hasOwn(STAGE_FUNCTION_MAP, trimmed)) {
    return STAGE_FUNCTION_MAP[trimmed];
  }

  if (hasOwn(TRANSITIONAL_STAGE_MAP, trimmed)) {
    const canonical = TRANSITIONAL_STAGE_MAP[trimmed];
    return hasOwn(STAGE_FUNCTION_MAP, canonical) ? STAGE_FUNCTION_MAP[canonical] : null;
  }

  return null;
}

/**
 * Return the next auto-chained stage target for a completed canonical stage, or `null`.
 */
export function getNextChainedStage(stage: string): AutoChainTarget | null {
  if (!stage || typeof stage !== "string") return null;
  const trimmed = stage.trim();
  if (!trimmed) return null;

  if (hasOwn(AUTO_CHAIN_MAP, trimmed)) {
    return AUTO_CHAIN_MAP[trimmed];
  }

  return null;
}
