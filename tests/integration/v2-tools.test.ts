/**
 * Integration tests for all v2 tools.
 *
 * Tests end-to-end flows: classify → route → pipeline, with mock providers.
 * Also verifies council_status extended output and backward compatibility.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { councilClassify } from "../../src/tools/council-classify.js";
import { councilRoute } from "../../src/tools/council-route.js";
import { councilPipeline } from "../../src/tools/council-pipeline.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

function mockProvider(name: string, response: string = `Response from ${name}`): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response,
      latencyMs: 50,
      status: "success" as const,
    } satisfies ProviderResponse),
  };
}

describe("v2 tools integration", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    registry = new ProviderRegistry();
    registry.register(mockProvider("deepseek", "DeepSeek analysis: the code looks correct."));
    registry.register(mockProvider("grok", "Grok analysis: I agree the code is correct."));
    registry.register(mockProvider("gemini", "Gemini analysis: code structure is solid."));
  });

  describe("council_classify", () => {
    it("should classify a code-related prompt", async () => {
      const result = await councilClassify(config, {
        prompt: "Debug this TypeScript function that returns undefined",
      });

      expect(result.task_type).toBeDefined();
      expect(result.confidence).toBeGreaterThan(0);
      expect(result.recommended_strategy).toBeDefined();
      expect(result.recommended_provider).toBeDefined();
    });

    it("should classify a quick-check prompt", async () => {
      const result = await councilClassify(config, { prompt: "What is TypeScript?" });
      expect(result.task_type).toBeDefined();
      expect(result.confidence).toBeGreaterThanOrEqual(0);
    });

    it("should handle context in classification", async () => {
      const result = await councilClassify(config, {
        prompt: "Review this",
        context: "function login(user: string, pass: string) { /* ... */ }",
      });
      expect(result.task_type).toBeDefined();
    });
  });

  describe("council_route end-to-end", () => {
    it("should classify, auto-approve, and execute in one call", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "Debug this function that crashes",
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.task_type).toBeDefined();
        expect(result.strategy_used).toBeDefined();
        expect(result.providers_used.length).toBeGreaterThan(0);
        expect(result.response).toBeTruthy();
        expect(result.routing_metadata.classifier_method).toBeDefined();
        expect(result.routing_metadata.confidence).toBeGreaterThanOrEqual(0);
      }
    });

    it("should respect strategy_override", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "Quick question: what is TypeScript?",
        strategy_override: "consensus",
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.strategy_used).toBe("consensus");
        expect(result.providers_used.length).toBeGreaterThanOrEqual(2);
        expect(result.consensus).toBeDefined();
        expect(result.raw_responses).toBeDefined();
      }
    });

    it("should respect provider_override", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "Quick question about TypeScript",
        provider_override: "gemini",
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.providers_used).toContain("gemini");
      }
    });

    it("should include routing_metadata in response", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "Explain async/await in TypeScript",
        auto_approve: true,
      });

      if (result.status === "completed") {
        expect(result.routing_metadata).toBeDefined();
        expect(typeof result.routing_metadata.latency_ms).toBe("number");
        expect(typeof result.routing_metadata.fallback_triggered).toBe("boolean");
      }
    });
  });

  describe("council_pipeline end-to-end", () => {
    it("should execute a 2-step pipeline", async () => {
      const result = await councilPipeline(config, registry, {
        initial_prompt: "Review this authentication code",
        steps: [
          { provider: "grok", instruction: "Initial security review" },
          { provider: "deepseek", instruction: "Follow-up analysis" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.pipeline_trace).toHaveLength(2);
        expect(result.pipeline_trace[0].provider).toBe("grok");
        expect(result.pipeline_trace[1].provider).toBe("deepseek");
        expect(result.final_output).toBeTruthy();
      }
    });

    it("should inject previous step output by default", async () => {
      const grok: Provider = {
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockResolvedValue({
          provider: "grok",
          response: "STEP1_OUTPUT_MARKER",
          latencyMs: 50,
          status: "success" as const,
        }),
      };
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => ({
          provider: "deepseek",
          response: prompt.includes("STEP1_OUTPUT_MARKER") ? "received_previous" : "no_previous",
          latencyMs: 50,
          status: "success" as const,
        })),
      };

      const pipelineRegistry = new ProviderRegistry();
      pipelineRegistry.register(grok);
      pipelineRegistry.register(deepseek);

      const result = await councilPipeline(config, pipelineRegistry, {
        initial_prompt: "test",
        steps: [
          { provider: "grok", instruction: "Step 1" },
          { provider: "deepseek", instruction: "Step 2" },
        ],
      });

      if (result.status === "completed") {
        expect(result.pipeline_trace[1].output_preview).toContain("received_previous");
      }
    });
  });

  describe("cross-tool flow", () => {
    it("classify then route should produce consistent results", async () => {
      const prompt = "Debug this TypeScript function that throws an error";

      // First classify
      const classification = await councilClassify(config, { prompt });

      // Then route with the same prompt (auto-approve)
      const routeResult = await councilRoute(config, registry, {
        prompt,
        auto_approve: true,
      });

      // Both should classify the same prompt identically
      if (routeResult.status === "completed") {
        expect(routeResult.task_type).toBe(classification.task_type);
      }
    });
  });

  describe("backward compatibility", () => {
    it("council_audit v1 test suite should remain valid (no regressions)", async () => {
      // Verify the v1 CouncilEngine still works with the same API
      const { CouncilEngine } = await import("../../src/council-engine.js");
      const { ConsensusAnalyzer } = await import("../../src/consensus-analyzer.js");

      const reg = new ProviderRegistry();
      reg.register(mockProvider("gemini", "Use bcrypt for password hashing."));
      reg.register(mockProvider("grok", "Implement bcrypt hashing for passwords."));

      const engine = new CouncilEngine(reg, new ConsensusAnalyzer());
      const result = await engine.audit({
        brief: "Review auth module",
        focus: "security",
      });

      // Same structure as v1
      expect(result.providers_queried).toBeDefined();
      expect(result.providers_responded).toBeDefined();
      expect(result.consensus).toBeDefined();
      expect(result.disagreements).toBeDefined();
      expect(result.recommendations).toBeDefined();
      expect(result.raw_responses).toBeDefined();
      expect(result.metadata).toBeDefined();
    });
  });
});
