/**
 * Provider capability matrix — queries provider strengths from loaded config.
 */
import type { RoutingConfig } from "./routing-config.js";
import type { TaskCategory, ProviderName } from "./taxonomy.js";
import { ProviderNames } from "./taxonomy.js";

export interface ProviderCapabilities {
  name: ProviderName;
  strength: number;
  costPerMillionInput: number;
  costPerMillionOutput: number;
  avgLatencyMs: number;
  maxContextTokens: number;
  supportsVision: boolean;
}

/**
 * Get capabilities for a specific provider in the context of a task category.
 */
export function getProviderCapabilities(
  config: RoutingConfig,
  provider: ProviderName,
  category: TaskCategory
): ProviderCapabilities {
  const profile = config.providers[provider];
  if (!profile) {
    throw new Error(`Unknown provider: ${provider}`);
  }
  const categoryConfig = config.taxonomy[category];
  const strength = categoryConfig?.provider_strengths[provider] ?? 0;

  return {
    name: provider,
    strength,
    costPerMillionInput: profile.cost_per_million_input,
    costPerMillionOutput: profile.cost_per_million_output,
    avgLatencyMs: profile.avg_latency_ms,
    maxContextTokens: profile.max_context_tokens,
    supportsVision: profile.supports_vision,
  };
}

/**
 * Get the best provider for a given task category based on strength scores.
 */
export function getBestProvider(
  config: RoutingConfig,
  category: TaskCategory
): ProviderName {
  const categoryConfig = config.taxonomy[category];
  if (!categoryConfig) {
    throw new Error(`Unknown task category: ${category}`);
  }

  let best: ProviderName = ProviderNames[0];
  let bestScore = -1;

  for (const provider of ProviderNames) {
    const score = categoryConfig.provider_strengths[provider] ?? 0;
    if (score > bestScore) {
      bestScore = score;
      best = provider;
    }
  }

  return best;
}

/**
 * Get the primary and fallback providers for a category from config.
 */
export function getCategoryProviders(
  config: RoutingConfig,
  category: TaskCategory
): { primary: ProviderName | "all"; fallback: ProviderName | "all" | null } {
  const categoryConfig = config.taxonomy[category];
  if (!categoryConfig) {
    throw new Error(`Unknown task category: ${category}`);
  }

  return {
    primary: categoryConfig.primary_provider,
    fallback: categoryConfig.fallback_provider,
  };
}

/**
 * Get all providers ranked by strength for a given category.
 */
export function getProvidersRankedByStrength(
  config: RoutingConfig,
  category: TaskCategory
): ProviderName[] {
  const categoryConfig = config.taxonomy[category];
  if (!categoryConfig) {
    throw new Error(`Unknown task category: ${category}`);
  }

  return [...ProviderNames].sort((a, b) => {
    const scoreA = categoryConfig.provider_strengths[a] ?? 0;
    const scoreB = categoryConfig.provider_strengths[b] ?? 0;
    return scoreB - scoreA;
  });
}
