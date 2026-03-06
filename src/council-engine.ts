import { ProviderRegistry } from "./providers/registry.js";
import { Provider, ProviderResponse } from "./providers/provider.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { CouncilAuditInput } from "./schemas/input.js";
import { CouncilAuditOutput } from "./schemas/output.js";
import type { RoutingConfig } from "./config/routing-config.js";
import type { CircuitBreaker } from "./router/circuit-breaker.js";
import { getTimeoutForProvider } from "./router/strategy-executor.js";
import { filterJunkResponses } from "./utils/response-filter.js";

export class CouncilEngine {
  private registry: ProviderRegistry;
  private analyzer: ConsensusAnalyzer;
  private config?: RoutingConfig;
  private circuitBreaker?: CircuitBreaker;

  constructor(
    registry: ProviderRegistry,
    analyzer: ConsensusAnalyzer,
    config?: RoutingConfig,
    circuitBreaker?: CircuitBreaker
  ) {
    this.registry = registry;
    this.analyzer = analyzer;
    this.config = config;
    this.circuitBreaker = circuitBreaker;
  }

  async audit(input: CouncilAuditInput): Promise<CouncilAuditOutput> {
    const start = Date.now();
    const DEFAULT_TIMEOUT_MS = 120_000;

    // Get available providers, optionally filtered by user request
    let providers = await this.registry.getAvailableProviders();

    if (input.providers && input.providers.length > 0) {
      const requested = new Set(input.providers);
      providers = providers.filter((p) => requested.has(p.name as "gemini" | "grok" | "deepseek"));
    }

    const providersQueried = providers.map((p) => p.name);

    if (providers.length === 0) {
      return {
        providers_queried: [],
        providers_responded: [],
        providers_failed: [{
          provider: "all",
          reason: "All providers failed. Cannot run council audit. Check provider availability.",
        }],
        consensus: [],
        disagreements: [],
        recommendations: [],
        raw_responses: [],
        metadata: {
          total_latency_ms: Date.now() - start,
          timestamp: new Date().toISOString(),
        },
      };
    }

    // Fan out to all providers in parallel with per-provider timeouts and roles
    const basePrompt = this.formatPrompt(input);
    const results = await Promise.allSettled(
      providers.map((provider) => {
        const timeoutMs = this.config
          ? getTimeoutForProvider(this.config, provider.name)
          : (parseInt(process.env["COUNCIL_TIMEOUT_MS"] ?? "", 10) || DEFAULT_TIMEOUT_MS);

        // Apply role if provided
        const role = input.roles?.[provider.name as keyof typeof input.roles];
        const prompt = role ? `${role}\n\n${basePrompt}` : basePrompt;

        // Check circuit breaker
        if (this.circuitBreaker && !this.circuitBreaker.isAvailable(provider.name)) {
          return Promise.resolve({
            provider: provider.name,
            response: "",
            latencyMs: 0,
            status: "error" as const,
            error: `Provider ${provider.name} is unhealthy (circuit breaker open)`,
          });
        }

        return provider.query(prompt, timeoutMs).then((response) => {
          if (this.circuitBreaker) {
            if (response.status === "success") {
              this.circuitBreaker.recordSuccess(provider.name);
            } else {
              this.circuitBreaker.recordFailure(provider.name);
            }
          }
          return response;
        }).catch((err) => {
          if (this.circuitBreaker) {
            this.circuitBreaker.recordFailure(provider.name);
          }
          return {
            provider: provider.name,
            response: "",
            latencyMs: 0,
            status: "error" as const,
            error: err instanceof Error ? err.message : String(err),
          };
        });
      })
    );

    // Collect results
    const responses: ProviderResponse[] = [];
    const failed: Array<{ provider: string; reason: string }> = [];

    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      const providerName = providers[i]!.name;

      if (result.status === "fulfilled") {
        const response = result.value;
        if (response.status === "success") {
          responses.push(response);
        } else {
          failed.push({
            provider: providerName,
            reason: response.error ?? response.status,
          });
        }
      } else {
        failed.push({
          provider: providerName,
          reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }

    // Inject Claude's analysis as a 4th council member (before junk filtering)
    if (input.claude_analysis) {
      responses.push({
        provider: "claude",
        response: input.claude_analysis,
        latencyMs: 0,
        status: "success",
      });
    }

    // Filter junk responses before consensus analysis
    const { valid, filtered } = filterJunkResponses(responses);

    // Add filtered responses to the failed list
    for (const f of filtered) {
      failed.push({
        provider: f.response.provider,
        reason: `Filtered: ${f.reason}`,
      });
    }

    // Analyze consensus from valid responses
    const analysis = this.analyzer.analyze(valid);

    // Check minimum provider threshold
    const minProviders = this.config?.consensus?.min_providers ?? 2;
    const isDegraded = valid.length < minProviders;

    const output: CouncilAuditOutput = {
      providers_queried: providersQueried,
      providers_responded: valid.map((r) => r.provider),
      providers_failed: failed,
      consensus: analysis.consensus,
      disagreements: analysis.disagreements,
      recommendations: analysis.recommendations,
      raw_responses: valid.map((r) => ({
        provider: r.provider,
        response: r.response,
        latencyMs: r.latencyMs,
      })),
      metadata: {
        total_latency_ms: Date.now() - start,
        timestamp: new Date().toISOString(),
      },
    };

    if (input.claude_analysis) {
      output.claude_analysis = input.claude_analysis;
    }

    if (isDegraded) {
      output.degraded = true;
      output.degraded_reason = `Only ${valid.length} of ${minProviders} required providers returned valid responses`;
    }

    if (filtered.length > 0) {
      output.filtered_responses = filtered.map((f) => ({
        provider: f.response.provider,
        reason: f.reason,
      }));
    }

    return output;
  }

  private formatPrompt(input: CouncilAuditInput): string {
    const focusFraming: Record<string, string> = {
      security: "Focus on security vulnerabilities, attack vectors, and defensive recommendations.",
      architecture: "Focus on architectural decisions, structural patterns, and maintainability.",
      "sanity-check": "Is this approach reasonable? Flag anything overcomplicated or misguided.",
      "edge-cases": "Focus on edge cases, failure modes, and scenarios that could break.",
      general: "Provide a thorough review covering any issues you notice.",
    };

    const framing = focusFraming[input.focus] ?? focusFraming["general"];
    return `${framing}\n\n${input.brief}`;
  }
}
