/**
 * Pre-execution cost calculation based on token count, provider profiles, and strategy.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { TaskCategory, ProviderName, Strategy } from "../config/taxonomy.js";
import { ProviderNames } from "../config/taxonomy.js";
import { countTokens } from "../utils/token-counter.js";

export interface CostEstimate {
  totalCostUsd: number;
  perProvider: Array<{
    provider: ProviderName;
    inputCostUsd: number;
    outputCostUsd: number;
    totalCostUsd: number;
  }>;
  estimatedLatencyMs: number;
}

/**
 * Estimate the cost of a routing decision before execution.
 *
 * @param config The loaded routing config
 * @param prompt The input prompt text
 * @param strategy The routing strategy (single, consensus, pipeline)
 * @param providers Which providers will be queried
 * @param estimatedOutputTokens Optional estimated output tokens (defaults to input * 1.5)
 */
export function estimateCost(
  config: RoutingConfig,
  prompt: string,
  strategy: Strategy,
  providers: ProviderName[],
  estimatedOutputTokens?: number
): CostEstimate {
  const inputTokens = countTokens(prompt);
  const outputTokens = estimatedOutputTokens ?? Math.ceil(inputTokens * 1.5);

  const perProvider = providers.map((provider) => {
    const profile = config.providers[provider];
    if (!profile) {
      throw new Error(`Unknown provider in cost estimate: ${provider}`);
    }
    const inputCostUsd =
      (inputTokens / 1_000_000) * profile.cost_per_million_input;
    const outputCostUsd =
      (outputTokens / 1_000_000) * profile.cost_per_million_output;

    return {
      provider,
      inputCostUsd,
      outputCostUsd,
      totalCostUsd: inputCostUsd + outputCostUsd,
    };
  });

  const totalCostUsd = perProvider.reduce((sum, p) => sum + p.totalCostUsd, 0);

  // Latency depends on strategy:
  // - single: latency of the one provider
  // - consensus: max latency (parallel fan-out)
  // - pipeline: sum of latencies (sequential)
  let estimatedLatencyMs: number;
  if (strategy === "pipeline") {
    estimatedLatencyMs = providers.reduce(
      (sum, p) => sum + (config.providers[p]?.avg_latency_ms ?? 0),
      0
    );
  } else {
    // single or consensus — parallel, so max
    estimatedLatencyMs = Math.max(
      ...providers.map((p) => config.providers[p]?.avg_latency_ms ?? 0)
    );
  }

  return {
    totalCostUsd,
    perProvider,
    estimatedLatencyMs,
  };
}

/**
 * Get the providers that will be used for a given strategy and category.
 */
export function getProvidersForStrategy(
  config: RoutingConfig,
  strategy: Strategy,
  category: TaskCategory,
  providerOverride?: ProviderName
): ProviderName[] {
  if (providerOverride) {
    return [providerOverride];
  }

  const categoryConfig = config.taxonomy[category];
  if (!categoryConfig) {
    return [...ProviderNames]; // fallback to all
  }

  if (strategy === "consensus") {
    return [...ProviderNames];
  }

  // single strategy
  if (
    categoryConfig.primary_provider !== "all" &&
    ProviderNames.includes(categoryConfig.primary_provider as ProviderName)
  ) {
    return [categoryConfig.primary_provider as ProviderName];
  }

  return [...ProviderNames];
}
