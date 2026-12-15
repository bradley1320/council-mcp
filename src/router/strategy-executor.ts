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
import type { CircuitBreaker } from "./circuit-breaker.js";
import { filterJunkResponses } from "../utils/response-filter.js";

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
  /**
   * Providers that were asked and gave no usable answer, in the order asked.
   * Telemetry needs this to charge a failure to anyone: `responses` only
   * ever holds what came back, so a failed primary used to vanish.
   */
  failedProviders: string[];
  filteredResponses?: Array<{ provider: string; reason: string }>;
  degraded?: boolean;
  degradedReason?: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;

/**
 * Get the timeout for a specific provider.
 * Resolution: env COUNCIL_TIMEOUT_MS override > per-provider config > 120s default.
 */
export function getTimeoutForProvider(config: RoutingConfig, providerName: string): number {
  const envTimeout = parseInt(process.env["COUNCIL_TIMEOUT_MS"] ?? "", 10);
  if (!isNaN(envTimeout) && envTimeout > 0) {
    return Math.min(Math.max(envTimeout, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
  }
  const profile = config.providers[providerName as ProviderName];
  if (profile?.default_timeout_ms) {
    return Math.min(Math.max(profile.default_timeout_ms, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
  }
  return DEFAULT_TIMEOUT_MS;
}

/**
 * Apply a role prompt to a provider's prompt if one is defined.
 */
function applyRole(prompt: string, providerName: string, roles?: Record<string, string>): string {
  const role = roles?.[providerName];
  return role ? `${role}\n\n${prompt}` : prompt;
}

/**
 * Execute a strategy for the classified prompt.
 *
 * @param providerOverride If set, forces single strategy to use this provider instead of config's primary.
 * @param circuitBreaker Optional circuit breaker for provider health tracking.
 * @param roles Optional per-provider system prompts.
 */
export async function executeStrategy(
  config: RoutingConfig,
  registry: ProviderRegistry,
  strategy: Strategy,
  category: TaskCategory,
  prompt: string,
  context?: string,
  providerOverride?: ProviderName,
  circuitBreaker?: CircuitBreaker,
  roles?: Record<string, string>,
  claudeAnalysis?: string
): Promise<ExecutionResult> {
  const fullPrompt = context ? `${prompt}\n\nContext:\n${context}` : prompt;

  switch (strategy) {
    case "single":
      return executeSingle(config, registry, category, fullPrompt, providerOverride, circuitBreaker, roles);
    case "consensus":
      return executeConsensus(config, registry, fullPrompt, circuitBreaker, roles, claudeAnalysis);
    case "pipeline":
      return executePipeline(config, registry, category, fullPrompt, circuitBreaker, roles);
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
  providerOverride?: ProviderName,
  circuitBreaker?: CircuitBreaker,
  roles?: Record<string, string>
): Promise<ExecutionResult> {
  const start = Date.now();
  const categoryConfig = config.taxonomy[category];

  if (!categoryConfig) {
    return {
      strategy: "single",
      responses: [],
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
      failedProviders: [],
    };
  }

  const available = await registry.getAvailableProviders();
  const failed: string[] = [];
  const availableMap = new Map(available.map((p) => [p.name, p]));

  // Check for exploration route (epsilon-greedy)
  const explorationProvider = shouldExplore(config, category, available, providerOverride);
  const isExploration = explorationProvider !== null;

  // Try primary provider (exploration override > explicit override > config primary)
  const primaryName = explorationProvider ?? providerOverride ?? categoryConfig.primary_provider;
  if (primaryName !== "all") {
    const primary = availableMap.get(primaryName);
    if (primary) {
      const timeoutMs = getTimeoutForProvider(config, primary.name);
      const rolePrompt = applyRole(prompt, primary.name, roles);
      const response = await safeQuery(primary, rolePrompt, timeoutMs, circuitBreaker, registry);
      if (response.status === "success") {
        return {
          strategy: "single",
          responses: [response],
          fallbackTriggered: false,
          explorationRoute: isExploration,
          totalLatencyMs: Date.now() - start,
          failedProviders: failed,
        };
      }
      failed.push(primary.name);
    }
  }

  // Primary failed or unavailable — try fallback
  const fallbackName = categoryConfig.fallback_provider;
  if (fallbackName && fallbackName !== "all" && fallbackName !== primaryName) {
    const fallback = availableMap.get(fallbackName);
    if (fallback) {
      const timeoutMs = getTimeoutForProvider(config, fallback.name);
      const rolePrompt = applyRole(prompt, fallback.name, roles);
      const response = await safeQuery(fallback, rolePrompt, timeoutMs, circuitBreaker, registry);
      if (response.status === "success") {
        return {
          strategy: "single",
          responses: [response],
          fallbackTriggered: true,
          explorationRoute: isExploration,
          totalLatencyMs: Date.now() - start,
          failedProviders: failed,
        };
      }
      failed.push(fallback.name);
    }
  }

  // Both failed — try any remaining available provider
  for (const provider of available) {
    if (provider.name === primaryName || provider.name === fallbackName) continue;
    const timeoutMs = getTimeoutForProvider(config, provider.name);
    const rolePrompt = applyRole(prompt, provider.name, roles);
    const response = await safeQuery(provider, rolePrompt, timeoutMs, circuitBreaker, registry);
    if (response.status === "success") {
      return {
        strategy: "single",
        responses: [response],
        fallbackTriggered: true,
        explorationRoute: isExploration,
        totalLatencyMs: Date.now() - start,
        failedProviders: failed,
      };
    }
    failed.push(provider.name);
  }

  // All providers failed
  return {
    strategy: "single",
    responses: [],
    fallbackTriggered: true,
    explorationRoute: isExploration,
    totalLatencyMs: Date.now() - start,
    failedProviders: failed,
  };
}

/**
 * Consensus strategy: fan out to all available providers in parallel.
 * Runs consensus analysis on the results after junk filtering.
 */
async function executeConsensus(
  config: RoutingConfig,
  registry: ProviderRegistry,
  prompt: string,
  circuitBreaker?: CircuitBreaker,
  roles?: Record<string, string>,
  claudeAnalysis?: string
): Promise<ExecutionResult> {
  const start = Date.now();
  const available = await registry.getAvailableProviders();

  if (available.length === 0) {
    return {
      strategy: "consensus",
      responses: [],
      consensus: { consensus: [], disagreements: [], recommendations: [] },
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
      failedProviders: [],
      degraded: true,
      degradedReason: "No providers available",
    };
  }

  const results = await Promise.allSettled(
    available.map((p) => {
      const timeoutMs = getTimeoutForProvider(config, p.name);
      const rolePrompt = applyRole(prompt, p.name, roles);
      return safeQuery(p, rolePrompt, timeoutMs, circuitBreaker, registry);
    })
  );

  const successResponses: ProviderResponse[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled" && result.value.status === "success") {
      successResponses.push(result.value);
    } else {
      failed.push(available[i]!.name);
    }
  });

  // Inject Claude's analysis as a 4th council member (before junk filtering)
  if (claudeAnalysis) {
    successResponses.push({
      provider: "claude",
      response: claudeAnalysis,
      latencyMs: 0,
      status: "success",
    });
  }

  // Filter junk responses before consensus analysis
  const { valid, filtered } = filterJunkResponses(successResponses);
  // A reply the junk filter dropped was not a usable answer. Claude is not
  // asked by this server -- its text is passed in -- so it is never charged.
  for (const f of filtered) {
    if (f.response.provider !== "claude") failed.push(f.response.provider);
  }

  const analyzer = new ConsensusAnalyzer();
  const analysis = analyzer.analyze(valid);

  // Check minimum provider threshold
  const minProviders = config.consensus?.min_providers ?? 2;
  const isDegraded = valid.length < minProviders;
  const degradedReason = isDegraded
    ? `Only ${valid.length} of ${minProviders} required providers returned valid responses`
    : undefined;

  return {
    strategy: "consensus",
    responses: valid,
    consensus: analysis,
    fallbackTriggered: false,
    explorationRoute: false,
    totalLatencyMs: Date.now() - start,
    failedProviders: failed,
    filteredResponses: filtered.length > 0
      ? filtered.map((f) => ({ provider: f.response.provider, reason: f.reason }))
      : undefined,
    degraded: isDegraded || undefined,
    degradedReason,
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
  prompt: string,
  circuitBreaker?: CircuitBreaker,
  roles?: Record<string, string>
): Promise<ExecutionResult> {
  const start = Date.now();
  const available = await registry.getAvailableProviders();

  if (available.length === 0) {
    return {
      strategy: "pipeline",
      responses: [],
      fallbackTriggered: false,
      explorationRoute: false,
      totalLatencyMs: Date.now() - start,
      failedProviders: [],
    };
  }

  // Order providers by strength for this category (strongest first)
  const categoryConfig = config.taxonomy[category];
  const ranked = rankProviders(available, categoryConfig);

  const responses: ProviderResponse[] = [];
  let currentPrompt = prompt;

  for (const provider of ranked) {
    const timeoutMs = getTimeoutForProvider(config, provider.name);
    const rolePrompt = applyRole(currentPrompt, provider.name, roles);
    const response = await safeQuery(provider, rolePrompt, timeoutMs, circuitBreaker, registry);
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
    failedProviders: responses.filter((r) => r.status !== "success").map((r) => r.provider),
  };
}

/**
 * Safely query a provider, catching all errors.
 * Integrates with circuit breaker for health tracking.
 */
async function safeQuery(
  provider: Provider,
  prompt: string,
  timeoutMs: number,
  circuitBreaker?: CircuitBreaker,
  registry?: ProviderRegistry
): Promise<ProviderResponse> {
  // Check circuit breaker before querying
  if (circuitBreaker && !circuitBreaker.isAvailable(provider.name)) {
    return {
      provider: provider.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: `Provider ${provider.name} is unhealthy (circuit breaker open)`,
    };
  }

  try {
    const response = await provider.query(prompt, timeoutMs);
    // The query is a better probe than anything synthetic — record its verdict.
    registry?.noteQueryOutcome(response);
    if (circuitBreaker) {
      if (response.status === "success") {
        circuitBreaker.recordSuccess(provider.name);
      } else {
        circuitBreaker.recordFailure(provider.name);
      }
    }
    return response;
  } catch (err) {
    if (circuitBreaker) {
      circuitBreaker.recordFailure(provider.name);
    }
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
