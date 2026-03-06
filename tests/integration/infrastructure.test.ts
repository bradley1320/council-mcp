/**
 * Integration tests for the 5 infrastructure changes:
 * 1. Per-provider timeouts (covered in per-provider-timeout.test.ts)
 * 2. Circuit breaker (covered in circuit-breaker.test.ts)
 * 3. Junk response filter (covered in response-filter.test.ts)
 * 4. Min provider threshold / degraded flag
 * 5. Per-provider system prompts (roles)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { councilRoute } from "../../src/tools/council-route.js";
import { councilPipeline } from "../../src/tools/council-pipeline.js";
import { CouncilEngine } from "../../src/council-engine.js";
import { ConsensusAnalyzer } from "../../src/consensus-analyzer.js";
import { CircuitBreaker } from "../../src/router/circuit-breaker.js";
import { executeStrategy, getTimeoutForProvider } from "../../src/router/strategy-executor.js";
import { clearPendingApprovals } from "../../src/router/approval-gate.js";
import { setHistoryPath, resetHistoryPath } from "../../src/telemetry/history-logger.js";
import type { ProviderName } from "../../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

// Suppress telemetry writes during tests
const tmpHistoryPath = resolve(__dirname, "..", "..", "data", "test_infra_history.json");

vi.mock("../../src/router/classifier.js", () => ({
  classify: vi.fn(),
}));

vi.mock("../../src/router/semantic-layer.js", () => ({
  classifyWithSemantics: vi.fn(),
  isSemanticLayerReady: vi.fn().mockReturnValue(false),
}));

import { classify } from "../../src/router/classifier.js";
const mockClassify = vi.mocked(classify);

function makeOrchestratorResult(classification: any) {
  return {
    classification,
    attempts: [{ layer: "heuristic" as const, result: classification, latencyMs: 1 }],
    totalLatencyMs: 1,
  };
}

function mockProvider(name: string, response?: string): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: response ?? `Response from ${name}: This is a detailed analysis of the given prompt with thorough reasoning`,
      latencyMs: 100,
      status: "success" as const,
    } satisfies ProviderResponse),
  };
}

function mockFailingProvider(name: string): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: "",
      latencyMs: 0,
      status: "error" as const,
      error: "Provider failed",
    }),
  };
}

describe("Infrastructure changes integration", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingApprovals();
    registry = new ProviderRegistry();
    setHistoryPath(tmpHistoryPath);
  });

  afterEach(() => {
    resetHistoryPath();
  });

  describe("per-provider system prompts (roles)", () => {
    it("should prepend role to provider prompt in consensus", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      const gemini = mockProvider("gemini");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const roles = {
        gemini: "You are a security specialist.",
        grok: "You are a performance expert.",
      };

      await executeStrategy(
        deterministicConfig, registry, "consensus", "audit",
        "Review this code", undefined, undefined, undefined, roles
      );

      // Check gemini received role prepended
      const geminiCall = (gemini.query as any).mock.calls[0][0] as string;
      expect(geminiCall).toContain("You are a security specialist.");
      expect(geminiCall).toContain("Review this code");

      // Check grok received role prepended
      const grokCall = (grok.query as any).mock.calls[0][0] as string;
      expect(grokCall).toContain("You are a performance expert.");

      // Check deepseek did NOT get a role (none specified)
      const deepseekCall = (deepseek.query as any).mock.calls[0][0] as string;
      expect(deepseekCall).not.toContain("You are a");
      expect(deepseekCall).toContain("Review this code");
    });

    it("should pass roles through council_route", async () => {
      const deepseek = mockProvider("deepseek");
      registry.register(deepseek);
      registry.register(mockProvider("grok"));
      registry.register(mockProvider("gemini"));

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "quick-check",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      await councilRoute(deterministicConfig, registry, {
        prompt: "What is TypeScript?",
        roles: { deepseek: "You are a TypeScript expert." },
        auto_approve: true,
      });

      const deepseekCall = (deepseek.query as any).mock.calls[0][0] as string;
      expect(deepseekCall).toContain("You are a TypeScript expert.");
    });

    it("should pass roles through council_pipeline", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(mockProvider("gemini"));

      await councilPipeline(config, registry, {
        initial_prompt: "Write a function",
        steps: [
          { provider: "deepseek" as ProviderName, instruction: "Generate code" },
          { provider: "grok" as ProviderName, instruction: "Review code" },
        ],
        roles: { deepseek: "You are a code generator.", grok: "You are a code reviewer." },
      });

      const deepseekCall = (deepseek.query as any).mock.calls[0][0] as string;
      expect(deepseekCall).toContain("You are a code generator.");

      const grokCall = (grok.query as any).mock.calls[0][0] as string;
      expect(grokCall).toContain("You are a code reviewer.");
    });

    it("should pass roles through approval flow", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      const gemini = mockProvider("gemini");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      // Force approval by setting consensus_always_requires_approval
      const approvalConfig = {
        ...config,
        cost: { ...config.cost, consensus_always_requires_approval: true },
      };

      const result1 = await councilRoute(approvalConfig, registry, {
        prompt: "Security review",
        roles: { gemini: "You are a security auditor." },
      });

      expect(result1.status).toBe("pending_approval");
      if (result1.status !== "pending_approval") return;

      // Resume with approval
      const result2 = await councilRoute(approvalConfig, registry, {
        prompt: "",
        approval_id: result1.approval_id,
        approved: true,
      });

      expect(result2.status).toBe("completed");
      // Verify gemini got the role from the stored approval
      const geminiCall = (gemini.query as any).mock.calls[0][0] as string;
      expect(geminiCall).toContain("You are a security auditor.");
    });

    it("should apply roles in council_audit (engine)", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      registry.register(deepseek);
      registry.register(grok);

      const engine = new CouncilEngine(registry, new ConsensusAnalyzer(), config);

      await engine.audit({
        brief: "Review this code",
        focus: "security",
        roles: { deepseek: "You are a backend specialist." },
      });

      const deepseekCall = (deepseek.query as any).mock.calls[0][0] as string;
      expect(deepseekCall).toContain("You are a backend specialist.");

      const grokCall = (grok.query as any).mock.calls[0][0] as string;
      expect(grokCall).not.toContain("You are a backend specialist.");
    });
  });

  describe("per-provider timeout in consensus", () => {
    it("should use different timeouts for different providers", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      const gemini = mockProvider("gemini");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      await executeStrategy(config, registry, "consensus", "audit", "test");

      // deepseek timeout: 30000, grok: 60000, gemini: 180000
      const deepseekTimeout = (deepseek.query as any).mock.calls[0][1] as number;
      const grokTimeout = (grok.query as any).mock.calls[0][1] as number;
      const geminiTimeout = (gemini.query as any).mock.calls[0][1] as number;

      expect(deepseekTimeout).toBe(30000);
      expect(grokTimeout).toBe(60000);
      expect(geminiTimeout).toBe(180000);
    });
  });

  describe("circuit breaker integration", () => {
    it("should skip unhealthy providers in consensus", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      const gemini = mockProvider("gemini");
      registry.register(deepseek);
      registry.register(grok);
      registry.register(gemini);

      const cb = new CircuitBreaker({ failure_threshold: 1, recovery_cooldown_ms: 60000 });
      cb.recordFailure("grok"); // trips grok

      await executeStrategy(config, registry, "consensus", "audit", "test", undefined, undefined, cb);

      // grok should NOT have been queried
      expect(grok.query).not.toHaveBeenCalled();
      // deepseek and gemini should have been queried
      expect(deepseek.query).toHaveBeenCalled();
      expect(gemini.query).toHaveBeenCalled();
    });

    it("should fall back to next provider in single strategy when primary is unhealthy", async () => {
      const deepseek = mockProvider("deepseek");
      const grok = mockProvider("grok");
      registry.register(deepseek);
      registry.register(grok);

      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const cb = new CircuitBreaker({ failure_threshold: 1, recovery_cooldown_ms: 60000 });
      cb.recordFailure("deepseek"); // trips deepseek (primary for quick-check)

      const result = await executeStrategy(
        deterministicConfig, registry, "single", "quick-check", "test",
        undefined, undefined, cb
      );

      expect(deepseek.query).not.toHaveBeenCalled();
      expect(grok.query).toHaveBeenCalled();
      expect(result.fallbackTriggered).toBe(true);
    });

    it("should record success/failure in circuit breaker during execution", async () => {
      const deepseek = mockProvider("deepseek");
      registry.register(deepseek);

      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const cb = new CircuitBreaker({ failure_threshold: 3, recovery_cooldown_ms: 60000 });

      await executeStrategy(
        deterministicConfig, registry, "single", "quick-check", "test",
        undefined, undefined, cb
      );

      expect(cb.getHealth("deepseek").totalSuccesses).toBe(1);
    });
  });

  describe("consensus degraded flag", () => {
    it("should not be degraded when enough providers respond", async () => {
      registry.register(mockProvider("deepseek"));
      registry.register(mockProvider("grok"));
      registry.register(mockProvider("gemini"));

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.degraded).toBeUndefined();
      expect(result.degradedReason).toBeUndefined();
    });

    it("should be degraded when fewer than min_providers respond", async () => {
      registry.register(mockProvider("deepseek"));
      registry.register(mockFailingProvider("grok"));
      registry.register(mockFailingProvider("gemini"));

      // min_providers defaults to 2, only 1 will succeed
      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.degraded).toBe(true);
      expect(result.degradedReason).toContain("1");
      expect(result.degradedReason).toContain("2");
    });

    it("should be degraded with 0 responses", async () => {
      // No providers registered
      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      expect(result.degraded).toBe(true);
    });

    it("should respect custom min_providers from config", async () => {
      registry.register(mockProvider("deepseek"));
      registry.register(mockFailingProvider("grok"));
      registry.register(mockFailingProvider("gemini"));

      const customConfig = {
        ...config,
        consensus: { min_providers: 1 },
      };

      const result = await executeStrategy(customConfig, registry, "consensus", "audit", "test");

      // 1 succeeded, min is 1 → not degraded
      expect(result.degraded).toBeUndefined();
    });

    it("should propagate degraded flag through council_route", async () => {
      registry.register(mockProvider("deepseek"));
      registry.register(mockFailingProvider("grok"));
      registry.register(mockFailingProvider("gemini"));

      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: "audit",
          confidence: 0.95,
          classifierMethod: "heuristic",
          rationale: "test",
        })
      );

      const result = await councilRoute(config, registry, {
        prompt: "Security review",
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.degraded).toBe(true);
        expect(result.degraded_reason).toBeDefined();
      }
    });

    it("should count after junk filtering", async () => {
      // One valid, one junk (short response), one failure
      registry.register(mockProvider("deepseek"));
      registry.register(mockProvider("grok", "Too short")); // will be filtered
      registry.register(mockFailingProvider("gemini"));

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      // Only deepseek is valid (grok filtered, gemini failed) → 1 < 2 → degraded
      expect(result.degraded).toBe(true);
      expect(result.filteredResponses).toHaveLength(1);
      expect(result.filteredResponses![0]!.provider).toBe("grok");
    });
  });

  describe("junk filter in consensus flow", () => {
    it("should filter refusal responses from consensus", async () => {
      registry.register(mockProvider("deepseek"));
      registry.register(mockProvider("grok", "I cannot process this request due to my current limitations and configuration."));
      registry.register(mockProvider("gemini"));

      const result = await executeStrategy(config, registry, "consensus", "audit", "test");

      // grok's refusal should be filtered
      expect(result.responses).toHaveLength(2);
      expect(result.responses.map(r => r.provider)).not.toContain("grok");
      expect(result.filteredResponses).toHaveLength(1);
      expect(result.filteredResponses![0]!.provider).toBe("grok");
      expect(result.filteredResponses![0]!.reason).toContain("refusal");
    });
  });
});
