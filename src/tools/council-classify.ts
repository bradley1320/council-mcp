/**
 * council_classify — Analytical dry-run classification.
 *
 * Runs the tri-layer classifier and cost estimator without executing.
 * Claude Code uses this to preview routing before committing tokens.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import { classify } from "../router/classifier.js";
import { estimateCost, getProvidersForStrategy } from "../router/cost-estimator.js";
import { checkApproval } from "../router/approval-gate.js";
import type { ProviderName, Strategy } from "../config/taxonomy.js";

export interface ClassifyInput {
  prompt: string;
  context?: string;
}

export interface ClassifyOutput {
  task_type: string;
  confidence: number;
  classifier_method: string;
  recommended_strategy: string;
  recommended_provider: string;
  fallback_provider: string | null;
  estimated_cost_usd: number;
  estimated_latency_ms: number;
  requires_approval: boolean;
  approval_reasons: string[];
  rationale: string;
  classifier_layers_attempted: number;
  classifier_latency_ms: number;
}

/**
 * Classify a prompt and return the routing preview.
 */
export async function councilClassify(
  config: RoutingConfig,
  input: ClassifyInput
): Promise<ClassifyOutput> {
  const { classification, attempts, totalLatencyMs } = await classify(
    config,
    input.prompt,
    input.context
  );

  if (!classification) {
    // All layers failed — recommend consensus fallback
    const fallbackStrategy: Strategy = config.classifier.fallback_strategy;
    const providers = getProvidersForStrategy(config, fallbackStrategy, "audit");
    const cost = estimateCost(config, input.prompt, fallbackStrategy, providers);
    const approval = checkApproval(
      config,
      { taskType: "audit", confidence: 0, classifierMethod: "fallback", rationale: "All classifier layers failed" },
      cost,
      fallbackStrategy
    );

    return {
      task_type: "unknown",
      confidence: 0,
      classifier_method: "fallback",
      recommended_strategy: fallbackStrategy,
      recommended_provider: providers[0] ?? "gemini",
      fallback_provider: providers[1] ?? null,
      estimated_cost_usd: cost.totalCostUsd,
      estimated_latency_ms: cost.estimatedLatencyMs,
      requires_approval: approval.requiresApproval,
      approval_reasons: approval.reasons,
      rationale: "All classifier layers returned low confidence — recommending consensus fallback",
      classifier_layers_attempted: attempts.length,
      classifier_latency_ms: totalLatencyMs,
    };
  }

  const taskType = classification.taskType;
  const categoryConfig = config.taxonomy[taskType];
  const strategy: Strategy = categoryConfig?.strategy ?? "consensus";
  const providers = getProvidersForStrategy(config, strategy, taskType);
  const cost = estimateCost(config, input.prompt, strategy, providers);
  const approval = checkApproval(config, classification, cost, strategy);

  const primaryProvider = categoryConfig?.primary_provider === "all"
    ? providers[0] ?? "gemini"
    : categoryConfig?.primary_provider ?? "gemini";

  const fallbackProvider = categoryConfig?.fallback_provider === "all"
    ? null
    : categoryConfig?.fallback_provider ?? null;

  return {
    task_type: taskType,
    confidence: classification.confidence,
    classifier_method: classification.classifierMethod,
    recommended_strategy: strategy,
    recommended_provider: primaryProvider,
    fallback_provider: fallbackProvider,
    estimated_cost_usd: cost.totalCostUsd,
    estimated_latency_ms: cost.estimatedLatencyMs,
    requires_approval: approval.requiresApproval,
    approval_reasons: approval.reasons,
    rationale: classification.rationale,
    classifier_layers_attempted: attempts.length,
    classifier_latency_ms: totalLatencyMs,
  };
}
