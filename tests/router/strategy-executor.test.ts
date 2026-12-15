import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { executeStrategy, shouldExplore } from "../../src/router/strategy-executor.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);
// Deterministic config with no exploration for primary routing tests
const deterministicConfig = {
  ...config,
  classifier: { ...config.classifier, exploration_rate: 0 },
};

function mockProvider(
  name: string,
  available: boolean,
  response?: Partial<ProviderResponse>
): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(available),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: response?.response ?? `Response from ${name}`,
      latencyMs: response?.latencyMs ?? 100,
      status: response?.status ?? "success",
      error: response?.error,
    }),
  };
}

function mockFailingProvider(name: string, error?: string): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: "",
      latencyMs: 0,
      status: "error" as const,
      error: error ?? "Provider failed",
    }),
  };
}

describe("StrategyExecutor", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    registry = new ProviderRegistry();
  });

  describe("single strategy", () => {
    it("should route to primary provider for category", async () => {
      // quick-check primary is deepseek (use deterministic config to avoid exploration)
      const deepseek = mockProvider("deepseek", true, { response: "quick answer" });
      const grok = mockProvider("grok", true);
      const gemini = mockProvider("gemini", true);
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "quick-check", "test");

      expect(result.strategy).toBe("single");
      expect(result.responses).toHaveLength(1);
      expect(result.responses[0].provider).toBe("deepseek");
      expect(result.responses[0].response).toBe("quick answer");
      expect(result.fallbackTriggered).toBe(false);
    });

    it("should fallback to fallback_provider when primary fails", async () => {
      // quick-check: primary=deepseek, fallback=grok
      const deepseek = mockFailingProvider("deepseek");
      const grok = mockProvider("grok", true, { response: "grok fallback" });
      const gemini = mockProvider("gemini", true);
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "quick-check", "test");

      expect(result.responses).toHaveLength(1);
      expect(result.responses[0].provider).toBe("grok");
      expect(result.fallbackTriggered).toBe(true);
      // The failed primary must be reported, or telemetry never charges it.
      expect(result.failedProviders).toEqual(["deepseek"]);
    });

    it("should try any remaining provider if primary and fallback both fail", async () => {
      const deepseek = mockFailingProvider("deepseek");
      const grok = mockFailingProvider("grok");
      const gemini = mockProvider("gemini", true, { response: "gemini last resort" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "quick-check", "test");

      expect(result.responses).toHaveLength(1);
      expect(result.responses[0].provider).toBe("gemini");
      expect(result.fallbackTriggered).toBe(true);
      expect(result.failedProviders).toEqual(["deepseek", "grok"]);
    });

    it("should return empty responses when all providers fail", async () => {
      const deepseek = mockFailingProvider("deepseek");
      const grok = mockFailingProvider("grok");
      const gemini = mockFailingProvider("gemini");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "quick-check", "test");

      expect(result.responses).toHaveLength(0);
      expect(result.fallbackTriggered).toBe(true);
      expect(result.failedProviders).toEqual(["deepseek", "grok", "gemini"]);
    });

    it("should route to correct primary for code-reasoning (grok)", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true, { response: "code analysis" });
      const gemini = mockProvider("gemini", true);
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "code-reasoning", "test");

      expect(result.responses[0].provider).toBe("grok");
    });

    it("should route to correct primary for deep-research (gemini)", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true);
      const gemini = mockProvider("gemini", true, { response: "research results" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(deterministicConfig, registry, "single", "deep-research", "test");

      expect(result.responses[0].provider).toBe("gemini");
    });

    it("should skip unavailable primary and use fallback directly", async () => {
      const deepseek = mockProvider("deepseek", false); // unavailable
      const grok = mockProvider("grok", true, { response: "fallback response" });
      registry.register(deepseek);
      registry.register(grok);

      const result = await executeStrategy(deterministicConfig, registry, "single", "quick-check", "test");

      expect(result.responses[0].provider).toBe("grok");
      expect(result.fallbackTriggered).toBe(true);
    });
  });

  describe("consensus strategy", () => {
    it("should fan out to all available providers in parallel", async () => {
      const deepseek = mockProvider("deepseek", true, { response: "deepseek says X — this is a detailed analysis of the topic at hand" });
      const grok = mockProvider("grok", true, { response: "grok says X — providing a thorough analysis of the topic at hand" });
      const gemini = mockProvider("gemini", true, { response: "gemini says X — offering a comprehensive review of the topic" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.strategy).toBe("consensus");
      expect(result.responses).toHaveLength(3);
      expect(result.consensus).toBeDefined();
    });

    it("should include consensus analysis", async () => {
      const deepseek = mockProvider("deepseek", true, { response: "Use input validation for security. This is critical for all web applications." });
      const grok = mockProvider("grok", true, { response: "Input validation is critical for security. Always validate user inputs thoroughly." });
      const gemini = mockProvider("gemini", true, { response: "Something completely different from the other providers here in the analysis." });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.consensus).toBeDefined();
      expect(result.consensus!.consensus).toBeInstanceOf(Array);
      expect(result.consensus!.disagreements).toBeInstanceOf(Array);
      expect(result.consensus!.recommendations).toBeInstanceOf(Array);
    });

    it("should handle partial provider failures gracefully", async () => {
      const deepseek = mockProvider("deepseek", true, { response: "deepseek OK — this is a thorough analysis of the given prompt" });
      const grok = mockFailingProvider("grok");
      const gemini = mockProvider("gemini", true, { response: "gemini OK — comprehensive analysis of the given prompt as requested" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      // Only successful responses included
      expect(result.responses).toHaveLength(2);
      const providers = result.responses.map((r) => r.provider);
      expect(providers).toContain("deepseek");
      expect(providers).toContain("gemini");
      expect(result.failedProviders).toEqual(["grok"]);
    });

    it("counts a reply the junk filter dropped as a failure, and never charges claude", async () => {
      const deepseek = mockProvider("deepseek", true, { response: "deepseek OK — this is a thorough analysis of the given prompt" });
      const grok = mockProvider("grok", true, { response: "ok" }); // too short: filtered as junk
      const gemini = mockProvider("gemini", true, { response: "gemini OK — comprehensive analysis of the given prompt as requested" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(
        config, registry, "consensus", "audit", "test",
        undefined, undefined, undefined, undefined, "x" // claude_analysis: junk too
      );

      expect(result.failedProviders).toEqual(["grok"]);
    });

    it("should return empty consensus when no providers are available", async () => {
      // No providers registered
      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.responses).toHaveLength(0);
      expect(result.consensus).toBeDefined();
      expect(result.consensus!.consensus).toEqual([]);
    });
  });

  describe("pipeline strategy", () => {
    it("should chain providers sequentially", async () => {
      const deepseek = mockProvider("deepseek", true, { response: "Step 1 analysis" });
      const grok = mockProvider("grok", true, { response: "Step 2 refined" });
      const gemini = mockProvider("gemini", true, { response: "Step 3 final" });
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const result = await executeStrategy(config, registry, "pipeline", "audit", "review this code");

      expect(result.strategy).toBe("pipeline");
      expect(result.responses).toHaveLength(3);
    });

    it("should pass previous output to the next provider", async () => {
      // For audit: grok=9.0, deepseek=8.5. So grok runs first, deepseek second.
      const grok = mockProvider("grok", true, { response: "Step 1 from grok" });
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => ({
          provider: "deepseek",
          response: `Received grok output: ${prompt.includes("Step 1 from grok") ? "yes" : "no"}`,
          latencyMs: 100,
          status: "success" as const,
        })),
      };
      registry.register(grok);
      registry.register(deepseek);

      const result = await executeStrategy(config, registry, "pipeline", "audit", "test");

      // grok runs first (higher strength), deepseek second
      // deepseek should have received grok's output in its prompt
      const deepseekResponse = result.responses.find((r) => r.provider === "deepseek");
      expect(deepseekResponse).toBeDefined();
      expect(deepseekResponse!.response).toContain("yes");
    });

    it("should continue pipeline even if a middle provider fails", async () => {
      const gemini = mockProvider("gemini", true, { response: "Step 1" });
      const grok = mockFailingProvider("grok");
      const deepseek = mockProvider("deepseek", true, { response: "Step 3" });
      registry.register(gemini);
      registry.register(grok);
      registry.register(deepseek);

      const result = await executeStrategy(config, registry, "pipeline", "audit", "test");

      // All 3 responses present (including the failed one)
      expect(result.responses).toHaveLength(3);
      // First and third should be successful
      expect(result.responses[0].status).toBe("success");
      expect(result.responses[1].status).toBe("error");
      expect(result.responses[2].status).toBe("success");
      expect(result.failedProviders).toEqual(["grok"]);
    });
  });

  describe("context handling", () => {
    it("should include context in prompt when provided", async () => {
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => ({
          provider: "deepseek",
          response: prompt.includes("function login()") ? "has-context" : "no-context",
          latencyMs: 100,
          status: "success" as const,
        })),
      };
      registry.register(deepseek);

      const result = await executeStrategy(
        config,
        registry,
        "single",
        "quick-check",
        "Review this",
        "function login() {}"
      );

      expect(result.responses[0].response).toBe("has-context");
    });
  });

  describe("timeout bounds (security)", () => {
    const originalTimeout = process.env["COUNCIL_TIMEOUT_MS"];

    afterEach(() => {
      if (originalTimeout !== undefined) {
        process.env["COUNCIL_TIMEOUT_MS"] = originalTimeout;
      } else {
        delete process.env["COUNCIL_TIMEOUT_MS"];
      }
    });

    it("should clamp excessively high timeout to 300 seconds", async () => {
      process.env["COUNCIL_TIMEOUT_MS"] = "999999999";
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (_prompt: string, timeoutMs: number) => ({
          provider: "deepseek",
          response: `timeout=${timeoutMs}`,
          latencyMs: 100,
          status: "success" as const,
        })),
      };
      registry.register(deepseek);

      const result = await executeStrategy(config, registry, "single", "quick-check", "test");
      expect(result.responses[0].response).toBe("timeout=300000");
    });

    it("should clamp excessively low timeout to 1 second", async () => {
      process.env["COUNCIL_TIMEOUT_MS"] = "1";
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (_prompt: string, timeoutMs: number) => ({
          provider: "deepseek",
          response: `timeout=${timeoutMs}`,
          latencyMs: 100,
          status: "success" as const,
        })),
      };
      registry.register(deepseek);

      const result = await executeStrategy(config, registry, "single", "quick-check", "test");
      expect(result.responses[0].response).toBe("timeout=1000");
    });
  });

  describe("latency tracking", () => {
    it("should track total latency", async () => {
      const deepseek = mockProvider("deepseek", true);
      registry.register(deepseek);

      const result = await executeStrategy(config, registry, "single", "quick-check", "test");

      expect(result.totalLatencyMs).toBeGreaterThanOrEqual(0);
      expect(typeof result.totalLatencyMs).toBe("number");
    });
  });

  describe("exploration routing", () => {
    describe("shouldExplore", () => {
      const providers: Provider[] = [
        mockProvider("deepseek", true),
        mockProvider("grok", true),
        mockProvider("gemini", true),
      ];

      it("should return null when provider override is set", () => {
        // Provider override = explicit user choice, skip exploration
        const result = shouldExplore(config, "quick-check", providers, "grok", 0.01);
        expect(result).toBeNull();
      });

      it("should return null when only one provider is available", () => {
        const single = [mockProvider("deepseek", true)];
        const result = shouldExplore(config, "quick-check", single, undefined, 0.01);
        expect(result).toBeNull();
      });

      it("should return null when exploration_rate is 0", () => {
        const noExploreConfig = {
          ...config,
          classifier: { ...config.classifier, exploration_rate: 0 },
        };
        const result = shouldExplore(noExploreConfig, "quick-check", providers, undefined, 0.01);
        expect(result).toBeNull();
      });

      it("should return null when random roll exceeds exploration_rate", () => {
        // exploration_rate = 0.05, roll = 0.5 → no exploration
        const result = shouldExplore(config, "quick-check", providers, undefined, 0.5);
        expect(result).toBeNull();
      });

      it("should return an alternate provider when exploring", () => {
        // exploration_rate = 0.05, roll = 0.01 → exploration triggered
        const result = shouldExplore(config, "quick-check", providers, undefined, 0.01);
        expect(result).not.toBeNull();
        // quick-check primary is deepseek, so exploration should pick a non-deepseek provider
        expect(result).not.toBe("deepseek");
      });
    });

    it("should mark explorationRoute=true when exploring", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true);
      registry.register(deepseek);
      registry.register(grok);

      // Force exploration with a config that has 100% exploration rate
      const exploreConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 1.0 },
      };

      const result = await executeStrategy(
        exploreConfig, registry, "single", "quick-check", "test"
      );

      expect(result.explorationRoute).toBe(true);
      expect(result.strategy).toBe("single");
    });

    it("should mark explorationRoute=false for normal routes", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true);
      registry.register(deepseek);
      registry.register(grok);

      // Force no exploration with rate=0
      const noExploreConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const result = await executeStrategy(
        noExploreConfig, registry, "single", "quick-check", "test"
      );

      expect(result.explorationRoute).toBe(false);
    });

    it("should always be false for consensus strategy", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true);
      registry.register(deepseek);
      registry.register(grok);

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");
      expect(result.explorationRoute).toBe(false);
    });

    it("should always be false for pipeline strategy", async () => {
      const deepseek = mockProvider("deepseek", true);
      const grok = mockProvider("grok", true);
      registry.register(deepseek);
      registry.register(grok);

      const result = await executeStrategy(config, registry, "pipeline", "audit", "test");
      expect(result.explorationRoute).toBe(false);
    });
  });
});
