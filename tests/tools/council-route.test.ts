import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import type { RoutingConfig } from "../../src/config/routing-config.js";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider } from "../../src/providers/provider.js";
import type { ClassificationResult } from "../../src/config/taxonomy.js";
import { clearPendingApprovals, getPendingApproval } from "../../src/router/approval-gate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");

/**
 * Exploration is pinned off, because the shipped config turns it on.
 *
 * `exploration_rate: 0.05` sends one single-strategy route in twenty to a
 * non-primary provider on purpose, so any test asserting *which* provider ran
 * fails about 5% of the time. Every other suite that asserts a provider
 * already pins this to 0; this file did not, and it went red on main while
 * passing on the PR immediately before it. Nothing here tests exploration --
 * v2-tools.test.ts covers that with a rate of 1.0.
 */
const shippedConfig = loadRoutingConfig(configPath);
const config: RoutingConfig = {
  ...shippedConfig,
  classifier: { ...shippedConfig.classifier, exploration_rate: 0 },
};

// Mock the classifier
vi.mock("../../src/router/classifier.js", () => ({
  classify: vi.fn(),
}));

vi.mock("../../src/router/semantic-layer.js", () => ({
  classifyWithSemantics: vi.fn(),
  isSemanticLayerReady: vi.fn().mockReturnValue(false),
}));

import { classify } from "../../src/router/classifier.js";
import { councilRoute } from "../../src/tools/council-route.js";

const mockClassify = vi.mocked(classify);

function makeOrchestratorResult(classification: ClassificationResult | null) {
  return {
    classification,
    attempts: [{ layer: "heuristic" as const, result: classification, latencyMs: 1 }],
    totalLatencyMs: 1,
  };
}

function mockProvider(name: string, response: string = `Response from ${name}: This is a detailed analysis of the given prompt with thorough reasoning`): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response,
      latencyMs: 100,
      status: "success" as const,
    }),
  };
}

describe("council_route", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingApprovals();
    registry = new ProviderRegistry();
    registry.register(mockProvider("deepseek"));
    registry.register(mockProvider("grok"));
    registry.register(mockProvider("gemini"));
  });

  describe("end-to-end execution", () => {
    it("should classify and execute a single-strategy task", async () => {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "Short prompt",
        })
      );

      const result = await councilRoute(config, registry, { prompt: "What is 2+2?" });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.task_type).toBe("quick-check");
        expect(result.strategy_used).toBe("single");
        expect(result.providers_used).toHaveLength(1);
        expect(result.providers_used[0]).toBe("deepseek");
        expect(result.response).toContain("Response from deepseek");
        expect(result.routing_metadata.classifier_method).toBe("heuristic");
        expect(result.routing_metadata.confidence).toBe(0.95);
      }
    });

    it("should execute for all 6 task categories", async () => {
      const categories = ["quick-check", "code-reasoning", "deep-research", "multimodal", "creative", "audit"] as const;

      for (const cat of categories) {
        mockClassify.mockResolvedValue(
          makeOrchestratorResult({
            taskType: cat,
            confidence: 0.90,
            classifierMethod: "semantic",
            rationale: "test",
          })
        );

        const result = await councilRoute(config, registry, { prompt: "test" });
        expect(result.status).toBe("completed");
        if (result.status === "completed") {
          expect(result.task_type).toBe(cat);
        }
      }
    });

    it("should include consensus analysis for audit strategy", async () => {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "heuristic",
          rationale: "/audit command",
        })
      );

      const result = await councilRoute(config, registry, { prompt: "/audit review" });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.strategy_used).toBe("consensus");
        expect(result.consensus).toBeDefined();
        expect(result.raw_responses).toBeDefined();
      }
    });
  });

  describe("approval gate integration", () => {
    it("should return pending_approval for high-cost operations", async () => {
      // Use a config with very low threshold to trigger approval.
      // Force consensus strategy so deepseek (non-zero cost) is included.
      const strictConfig = {
        ...config,
        cost: { ...config.cost, auto_approve_threshold_usd: 0.0001 },
      };

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "Audit task",
        })
      );

      const result = await councilRoute(strictConfig, registry, {
        prompt: "Analyze everything " + "x".repeat(10000), // Long prompt = higher cost
      });

      expect(result.status).toBe("pending_approval");
      if (result.status === "pending_approval") {
        expect(result.approval_id).toBeDefined();
        expect(result.estimated_cost_usd).toBeGreaterThan(0);
        expect(result.requires_approval_because.length).toBeGreaterThan(0);
      }
    });

    it("should execute immediately with auto_approve=true", async () => {
      const strictConfig = {
        ...config,
        cost: { ...config.cost, auto_approve_threshold_usd: 0.0001 },
      };

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "Audit task",
        })
      );

      const result = await councilRoute(strictConfig, registry, {
        prompt: "Analyze everything " + "x".repeat(10000),
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
    });

    it("should resume a pending approval", async () => {
      const strictConfig = {
        ...config,
        cost: { ...config.cost, auto_approve_threshold_usd: 0.0001 },
      };

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "Audit task",
        })
      );

      // Step 1: Get pending approval
      const pending = await councilRoute(strictConfig, registry, {
        prompt: "Analyze everything " + "x".repeat(10000),
      });
      expect(pending.status).toBe("pending_approval");
      const approvalId = (pending as any).approval_id;

      // Step 2: Approve it
      const result = await councilRoute(strictConfig, registry, {
        prompt: "",
        approval_id: approvalId,
        approved: true,
      });

      expect(result.status).toBe("completed");
    });

    it("should reject a pending approval", async () => {
      const strictConfig = {
        ...config,
        cost: { ...config.cost, auto_approve_threshold_usd: 0.0001 },
      };

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "Audit task",
        })
      );

      const pending = await councilRoute(strictConfig, registry, {
        prompt: "Analyze everything " + "x".repeat(10000),
      });
      const approvalId = (pending as any).approval_id;

      const result = await councilRoute(strictConfig, registry, {
        prompt: "",
        approval_id: approvalId,
        approved: false,
      });

      expect(result.status).toBe("rejected");
    });

    it("should return error for non-existent approval_id", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "",
        approval_id: "00000000-0000-0000-0000-000000000000",
        approved: true,
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("not found");
      }
    });

    it("should atomically consume approval (no race window)", async () => {
      const strictConfig = {
        ...config,
        cost: { ...config.cost, auto_approve_threshold_usd: 0.0001 },
      };

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "Audit task",
        })
      );

      // Get pending approval
      const pending = await councilRoute(strictConfig, registry, {
        prompt: "Analyze everything " + "x".repeat(10000),
      });
      expect(pending.status).toBe("pending_approval");
      const approvalId = (pending as any).approval_id;

      // First resolution succeeds
      const result1 = await councilRoute(strictConfig, registry, {
        prompt: "",
        approval_id: approvalId,
        approved: true,
      });
      expect(result1.status).toBe("completed");

      // Second resolution fails — approval already consumed
      const result2 = await councilRoute(strictConfig, registry, {
        prompt: "",
        approval_id: approvalId,
        approved: true,
      });
      expect(result2.status).toBe("error");
    });
  });

  describe("security: auto_approve audit logging", () => {
    it("should log a warning when auto_approve=true is used", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      await councilRoute(config, registry, {
        prompt: "test",
        auto_approve: true,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[council] auto_approve=true")
      );

      warnSpy.mockRestore();
    });

    it("should not log when auto_approve is false or omitted", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      await councilRoute(config, registry, { prompt: "test" });

      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining("[council] auto_approve=true")
      );

      warnSpy.mockRestore();
    });
  });

  describe("security: server-side cost calculation", () => {
    it("should compute cost server-side, never from caller", async () => {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      // The caller has NO way to pass a cost estimate — the tool computes it
      const result = await councilRoute(config, registry, { prompt: "test" });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(typeof result.routing_metadata.cost_usd).toBe("number");
      }
    });
  });

  describe("strategy and provider overrides", () => {
    it("should respect strategy_override", async () => {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      const result = await councilRoute(config, registry, {
        prompt: "test",
        strategy_override: "consensus",
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.strategy_used).toBe("consensus");
        expect(result.providers_used.length).toBeGreaterThan(1);
      }
    });

    it("should respect provider_override", async () => {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      const result = await councilRoute(config, registry, {
        prompt: "test",
        provider_override: "gemini",
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.providers_used).toEqual(["gemini"]);
      }
    });
  });

  describe("classifier fallback", () => {
    it("should fallback to consensus when classifier returns null", async () => {
      mockClassify.mockResolvedValue(makeOrchestratorResult(null));

      const result = await councilRoute(config, registry, {
        prompt: "ambiguous prompt",
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.strategy_used).toBe("consensus");
      }
    });
  });

  describe("focus framing", () => {
    it("should include focus in prompt when provided", async () => {
      const deepseek: Provider = {
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => ({
          provider: "deepseek",
          response: prompt.includes("[Focus: security]") ? "focused" : "unfocused",
          latencyMs: 100,
          status: "success" as const,
        })),
      };

      const focusRegistry = new ProviderRegistry();
      focusRegistry.register(deepseek);

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      const result = await councilRoute(config, focusRegistry, {
        prompt: "Review this code",
        focus: "security",
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.response).toBe("focused");
      }
    });
  });
});
