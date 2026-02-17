import { ProviderRegistry } from "./providers/registry.js";
import { Provider, ProviderResponse } from "./providers/provider.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { CouncilAuditInput } from "./schemas/input.js";
import { CouncilAuditOutput } from "./schemas/output.js";

const DEFAULT_TIMEOUT_MS = 120_000;

export class CouncilEngine {
  private registry: ProviderRegistry;
  private analyzer: ConsensusAnalyzer;

  constructor(registry: ProviderRegistry, analyzer: ConsensusAnalyzer) {
    this.registry = registry;
    this.analyzer = analyzer;
  }

  async audit(input: CouncilAuditInput): Promise<CouncilAuditOutput> {
    const start = Date.now();
    const timeoutMs = parseInt(process.env["COUNCIL_TIMEOUT_MS"] ?? "", 10) || DEFAULT_TIMEOUT_MS;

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

    // Fan out to all providers in parallel
    const prompt = this.formatPrompt(input);
    const results = await Promise.allSettled(
      providers.map((provider) => provider.query(prompt, timeoutMs))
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

    // Analyze consensus from successful responses
    const analysis = this.analyzer.analyze(responses);

    return {
      providers_queried: providersQueried,
      providers_responded: responses.map((r) => r.provider),
      providers_failed: failed,
      consensus: analysis.consensus,
      disagreements: analysis.disagreements,
      recommendations: analysis.recommendations,
      raw_responses: responses.map((r) => ({
        provider: r.provider,
        response: r.response,
        latencyMs: r.latencyMs,
      })),
      metadata: {
        total_latency_ms: Date.now() - start,
        timestamp: new Date().toISOString(),
      },
    };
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
