/**
 * Strategy Executor
 *
 * Dispatches classified prompts to providers using the appropriate strategy:
 * - single: Route to primary provider with fallback on failure
 * - consensus: Parallel fan-out to all providers + consensus analysis
 * - pipeline: Sequential chain where each provider's output feeds the next
 */
import type { ProviderResponse, Provider } from "../providers/provider.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { RoutingConfig } from "../config/routing-config.js";
import type { TaskCategory, ProviderName, Strategy } from "../config/taxonomy.js";
import { ProviderNames } from "../config/taxonomy.js";
import { ConsensusAnalyzer } from "../consensus-analyzer.js";

export interface ExecutionResult {
  strategy: Strategy;
  responses: ProviderResponse[];
  consensus?: {
    consensus: string[];
    disagreements: Array<{ topic: string; positions: Record<string, string> }>;
    recommendations: Array<{ provider: string; recommendation: string }>;
  };
  fallbackTriggered: boolean;
  explorationRoute: boolean;
  totalLatencyMs: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;

function getTimeoutMs(): number {
  const raw = parseInt(process.env["COUNCIL_TIMEOUT_MS"] ?? "", 10) || DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(raw, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

/**
 * Execute a strategy for the classified prompt.
 *
 * @param providerOverride If set, forces single strategy to use this provider instead of config's primary.
 */
export async function executeStrategy(
  config: RoutingConfig,
  registry: ProviderRegistry,
  strategy: Strategy,
  category: TaskCategory,
  prompt: string,
  context?: string,
  providerOverride?: ProviderName
): Promise<ExecutionResult> {
  const fullPrompt = context ? `${prompt}\n\nContext:\n${context}` : prompt;

  switch (strategy) {
    case "single":
      return executeSingle(config, registry, category, fullPrompt, providerOverride);
    case "consensus":
      return executeConsensus(registry, fullPrompt);
    case "pipeline":
      return executePipeline(config, registry, category, fullPrompt);
  }
}

/**
 * Determine if this route should be an exploration route (epsilon-greedy).
 * Returns the alternate provider name if exploring, or null for exploitation.
 *
 * Exploration is skipped if:
 * - There's a provider override (explicit user choice)
 * - Only one provider is available
 * - The random roll exceeds exploration_rate
 */
export function shouldExplore(
  config: RoutingConfig,
  category: TaskCategory,
  available: Provider[],
  providerOverride?: ProviderName,
  randomValue?: number
): ProviderName | null {
  if (providerOverride) return null;
  if (available.length < 2) return null;

  const explorationRate = config.classifier.exploration_rate;
  if (explorationRate <= 0) return null;

  const roll = randomValue ?? Math.random();
  if (roll >= explorationRate) return null;

  // Pick a random alternative provider (not the primary for this category)
  const categoryConfig = config.taxonomy[category];
  const primaryName = categoryConfig?.primary_provider;

  const alternatives = available.filter((p) => p.name !== primaryName);
  if (alternatives.length === 0) return null;

  const picked = alternatives[Math.floor((randomValue ?? Math.random()) * alternatives.length)];
  return picked.name as ProviderName;
}

/**
 * Single strategy: route to the best provider for this category.
 * Falls back to fallback_provider if primary fails.
 * Supports epsilon-greedy exploration when no provider override is set.
 */
async function executeSingle(
  config: RoutingConfig,
  registry: ProviderRegistry,
  category: TaskCategory,
  prompt: string,
  providerOverride?: ProviderName
): Promise<ExecutionResult> {
  const start = Date.now();
  const timeoutMs = getTimeoutMs();
  const categoryConfig = config.taxonomy[category];

  if (!categoryConfig) {
    return {
      strategy: "single",
      responses: [],
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
    };
  }

  const available = await registry.getAvailableProviders();
  const availableMap = new Map(available.map((p) => [p.name, p]));

  // Check for exploration route (epsilon-greedy)
  const explorationProvider = shouldExplore(config, category, available, providerOverride);
  const isExploration = explorationProvider !== null;

  // Try primary provider (exploration override > explicit override > config primary)
  const primaryName = explorationProvider ?? providerOverride ?? categoryConfig.primary_provider;
  if (primaryName !== "all") {
    const primary = availableMap.get(primaryName);
    if (primary) {
      const response = await safeQuery(primary, prompt, timeoutMs);
      if (response.status === "success") {
        return {
          strategy: "single",
          responses: [response],
          fallbackTriggered: false,
          explorationRoute: isExploration,
          totalLatencyMs: Date.now() - start,
        };
      }
    }
  }

  // Primary failed or unavailable — try fallback
  const fallbackName = categoryConfig.fallback_provider;
  if (fallbackName && fallbackName !== "all" && fallbackName !== primaryName) {
    const fallback = availableMap.get(fallbackName);
    if (fallback) {
      const response = await safeQuery(fallback, prompt, timeoutMs);
      if (response.status === "success") {
        return {
          strategy: "single",
          responses: [response],
          fallbackTriggered: true,
          explorationRoute: isExploration,
          totalLatencyMs: Date.now() - start,
        };
      }
    }
  }

  // Both failed — try any remaining available provider
  for (const provider of available) {
    if (provider.name === primaryName || provider.name === fallbackName) continue;
    const response = await safeQuery(provider, prompt, timeoutMs);
    if (response.status === "success") {
      return {
        strategy: "single",
        responses: [response],
        fallbackTriggered: true,
        explorationRoute: isExploration,
        totalLatencyMs: Date.now() - start,
      };
    }
  }

  // All providers failed
  return {
    strategy: "single",
    responses: [],
    fallbackTriggered: true,
    explorationRoute: isExploration,
    totalLatencyMs: Date.now() - start,
  };
}

/**
 * Consensus strategy: fan out to all available providers in parallel.
 * Runs consensus analysis on the results.
 */
async function executeConsensus(
  registry: ProviderRegistry,
  prompt: string
): Promise<ExecutionResult> {
  const start = Date.now();
  const timeoutMs = getTimeoutMs();
  const available = await registry.getAvailableProviders();

  if (available.length === 0) {
    return {
      strategy: "consensus",
      responses: [],
      consensus: { consensus: [], disagreements: [], recommendations: [] },
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
    };
  }

  const results = await Promise.allSettled(
    available.map((p) => safeQuery(p, prompt, timeoutMs))
  );

  const responses: ProviderResponse[] = [];
  for (const result of results) {
    if (result.status === "fulfilled" && result.value.status === "success") {
      responses.push(result.value);
    }
  }

  const analyzer = new ConsensusAnalyzer();
  const analysis = analyzer.analyze(responses);

  return {
    strategy: "consensus",
    responses,
    consensus: analysis,
    fallbackTriggered: false,
    explorationRoute: false,
    totalLatencyMs: Date.now() - start,
  };
}

/**
 * Pipeline strategy: chain providers sequentially.
 * Each provider's output is appended to the prompt for the next.
 */
async function executePipeline(
  config: RoutingConfig,
  registry: ProviderRegistry,
  category: TaskCategory,
  prompt: string
): Promise<ExecutionResult> {
  const start = Date.now();
  const timeoutMs = getTimeoutMs();
  const available = await registry.getAvailableProviders();

  if (available.length === 0) {
    return {
      strategy: "pipeline",
      responses: [],
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
    };
  }

  // Order providers by strength for this category (strongest first)
  const categoryConfig = config.taxonomy[category];
  const ranked = rankProviders(available, categoryConfig);

  const responses: ProviderResponse[] = [];
  let currentPrompt = prompt;

  for (const provider of ranked) {
    const response = await safeQuery(provider, currentPrompt, timeoutMs);
    responses.push(response);

    if (response.status === "success") {
      // Feed this response into the next provider's prompt
      currentPrompt = `${prompt}\n\n--- Previous analysis by ${response.provider} ---\n${response.response}`;
    }
    // If a provider fails, continue with the same prompt (skip its output)
  }

  return {
    strategy: "pipeline",
    responses,
    fallbackTriggered: false,
    explorationRoute: false,
    totalLatencyMs: Date.now() - start,
  };
}

/**
 * Safely query a provider, catching all errors.
 */
async function safeQuery(
  provider: Provider,
  prompt: string,
  timeoutMs: number
): Promise<ProviderResponse> {
  try {
    return await provider.query(prompt, timeoutMs);
  } catch (err) {
    return {
      provider: provider.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Rank available providers by their strength for a category.
 * Falls back to original order if no strength data is available.
 */
function rankProviders(
  available: Provider[],
  categoryConfig?: { provider_strengths: Partial<Record<string, number>> }
): Provider[] {
  if (!categoryConfig) return available;

  return [...available].sort((a, b) => {
    const strengthA = categoryConfig.provider_strengths[a.name as ProviderName] ?? 0;
    const strengthB = categoryConfig.provider_strengths[b.name as ProviderName] ?? 0;
    return strengthB - strengthA; // Descending
  });
}
