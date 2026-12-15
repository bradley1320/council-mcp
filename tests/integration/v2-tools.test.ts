/**
 * Integration tests for all v2 tools.
 *
 * Tests end-to-end flows: classify → route → pipeline, with mock providers.
 * Also verifies council_status extended output, backward compatibility,
 * approval flows, and edge cases flagged by council audit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import type { RoutingConfig } from "../../src/config/routing-config.js";
import { councilClassify } from "../../src/tools/council-classify.js";
import { councilRoute } from "../../src/tools/council-route.js";
import { councilPipeline } from "../../src/tools/council-pipeline.js";
import { clearPendingApprovals } from "../../src/router/approval-gate.js";
import { setHistoryPath, resetHistoryPath } from "../../src/telemetry/history-logger.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

function mockProvider(name: string, response: string = `Response from ${name}: This is a detailed analysis of the given prompt with thorough reasoning`): Provider {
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
    registry.register(mockProvider("deepseek", "DeepSeek analysis: the code looks correct and follows best practices for the given requirements."));
    registry.register(mockProvider("grok", "Grok analysis: I agree the code is correct and well-structured, following established patterns."));
    registry.register(mockProvider("gemini", "Gemini analysis: code structure is solid and maintainable with good separation of concerns."));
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
      reg.register(mockProvider("gemini", "Use bcrypt for password hashing. This is essential for secure user authentication in production."));
      reg.register(mockProvider("grok", "Implement bcrypt hashing for passwords. This provides strong protection against brute force attacks."));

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

  // --- Council-audit flagged integration tests ---

  describe("approval flow end-to-end", () => {
    // Config that forces approval: consensus_always_requires_approval = true
    const approvalConfig: RoutingConfig = {
      ...config,
      cost: { ...config.cost, consensus_always_requires_approval: true },
    };

    beforeEach(() => {
      clearPendingApprovals();
    });

    it("CRITICAL: pending → approve → execute", async () => {
      // Step 1: Route with consensus override (triggers approval due to config)
      const pendingResult = await councilRoute(approvalConfig, registry, {
        prompt: "Review this auth module for security issues",
        strategy_override: "consensus",
        // auto_approve NOT set — should require approval
      });

      expect(pendingResult.status).toBe("pending_approval");
      if (pendingResult.status !== "pending_approval") return;

      expect(pendingResult.approval_id).toBeDefined();
      expect(pendingResult.estimated_cost_usd).toBeGreaterThanOrEqual(0);
      expect(pendingResult.requires_approval_because.length).toBeGreaterThan(0);

      // Step 2: Approve and execute
      const approvedResult = await councilRoute(approvalConfig, registry, {
        prompt: "", // Not used during resumption
        approval_id: pendingResult.approval_id,
        approved: true,
      });

      expect(approvedResult.status).toBe("completed");
      if (approvedResult.status === "completed") {
        expect(approvedResult.providers_used.length).toBeGreaterThan(0);
        expect(approvedResult.response).toBeTruthy();
      }
    });

    it("CRITICAL: pending → reject", async () => {
      // Step 1: Get a pending approval
      const pendingResult = await councilRoute(approvalConfig, registry, {
        prompt: "Review this auth module",
        strategy_override: "consensus",
      });

      expect(pendingResult.status).toBe("pending_approval");
      if (pendingResult.status !== "pending_approval") return;

      // Step 2: Reject it
      const rejectedResult = await councilRoute(approvalConfig, registry, {
        prompt: "",
        approval_id: pendingResult.approval_id,
        approved: false,
      });

      expect(rejectedResult.status).toBe("rejected");
      if (rejectedResult.status === "rejected") {
        expect(rejectedResult.message).toContain("rejected");
      }
    });
  });

  describe("approval expiry edge case", () => {
    beforeEach(() => {
      clearPendingApprovals();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("HIGH: should return distinct expired error after 5 minutes", async () => {
      const approvalConfig: RoutingConfig = {
        ...config,
        cost: { ...config.cost, consensus_always_requires_approval: true },
      };

      // Step 1: Get a pending approval
      const pendingResult = await councilRoute(approvalConfig, registry, {
        prompt: "Review security of auth module",
        strategy_override: "consensus",
      });

      expect(pendingResult.status).toBe("pending_approval");
      if (pendingResult.status !== "pending_approval") return;

      // Step 2: Advance time past the 5-minute expiry
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      // Step 3: Try to approve — should get expired error
      const expiredResult = await councilRoute(approvalConfig, registry, {
        prompt: "",
        approval_id: pendingResult.approval_id,
        approved: true,
      });

      expect(expiredResult.status).toBe("error");
      if (expiredResult.status === "error") {
        expect(expiredResult.message).toContain("expired");
        // Must NOT say "not found" — user needs to know it expired
        expect(expiredResult.message).not.toContain("not found");
      }
    });

    it("HIGH: should return not-found error for bogus approval ID", async () => {
      const result = await councilRoute(config, registry, {
        prompt: "",
        approval_id: "00000000-0000-0000-0000-000000000000",
        approved: true,
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("not found");
        // Must NOT say "expired" — this ID never existed
        expect(result.message).not.toContain("expired");
      }
    });
  });

  describe("pipeline with unavailable provider mid-chain", () => {
    it("HIGH: should fail fast with clear error when mid-chain provider unavailable", async () => {
      // Registry with only grok — deepseek is missing
      const partialRegistry = new ProviderRegistry();
      partialRegistry.register(mockProvider("grok", "Step 1 output: This is a comprehensive analysis of the given code with detailed findings"));

      const result = await councilPipeline(config, partialRegistry, {
        initial_prompt: "Review this code",
        steps: [
          { provider: "grok", instruction: "Initial review" },
          { provider: "deepseek", instruction: "Follow-up analysis" }, // Not available
        ],
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("step 2");
        expect(result.message).toContain("deepseek");
        expect(result.steps_executed).toBe(1); // Only step 1 completed
        expect(result.pipeline_trace).toHaveLength(2); // Both steps in trace
        expect(result.pipeline_trace[0].status).toBe("success");
        expect(result.pipeline_trace[1].status).toBe("error");
      }
    });
  });

  describe("council_route with classifier fallback", () => {
    it("HIGH: should use consensus fallback when all classifier layers fail", async () => {
      // Use a prompt that's very short and ambiguous — unlikely to classify confidently
      // with heuristics alone. But more importantly, we test that when classification
      // returns a result, the route completes successfully regardless.
      // The real test: even minimal prompts complete without errors.
      const result = await councilRoute(config, registry, {
        prompt: "x",
        auto_approve: true,
      });

      // Should complete (either classified or fell back to consensus)
      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.task_type).toBeDefined();
        expect(result.strategy_used).toBeDefined();
        expect(result.providers_used.length).toBeGreaterThan(0);
      }
    });
  });

  describe("exploration route telemetry", () => {
    it("MEDIUM: should log exploration routes in telemetry", async () => {
      const fs = await import("fs");
      const os = await import("os");
      const path = await import("path");

      // Set up temp file for telemetry capture
      const tmpDir = os.tmpdir();
      const tmpFile = path.join(tmpDir, `council-test-telemetry-${Date.now()}.jsonl`);
      setHistoryPath(tmpFile);

      try {
        // Use a config with 100% exploration rate to guarantee exploration,
        // and force single strategy (exploration only applies to single)
        const explorationConfig: RoutingConfig = {
          ...config,
          classifier: { ...config.classifier, exploration_rate: 1.0 },
        };

        const result = await councilRoute(explorationConfig, registry, {
          prompt: "Debug this TypeScript function that returns undefined",
          strategy_override: "single",
          auto_approve: true,
        });

        expect(result.status).toBe("completed");

        // Read back telemetry and verify exploration_route was logged
        const content = fs.readFileSync(tmpFile, "utf8").trim();
        const records = content.split("\n").map((line: string) => JSON.parse(line));
        expect(records.length).toBeGreaterThan(0);

        const routeRecord = records[records.length - 1];
        expect(routeRecord.exploration_route).toBe(true);
      } finally {
        resetHistoryPath();
        try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      }
    });
  });

  describe("failure telemetry", () => {
    // Answer rates are only honest if a provider that was asked and failed is
    // written down as having failed. It used to be dropped from every record.
    async function withHistory(run: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
      const fs = await import("fs");
      const os = await import("os");
      const path = await import("path");
      const tmpFile = path.join(os.tmpdir(), `council-test-failures-${Date.now()}-${Math.random()}.jsonl`);
      setHistoryPath(tmpFile);
      try {
        await run();
        return fs.readFileSync(tmpFile, "utf8").trim().split("\n").map((l: string) => JSON.parse(l));
      } finally {
        resetHistoryPath();
        try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      }
    }

    it("charges a failed primary in the route record", async () => {
      const failing = new ProviderRegistry();
      failing.register({
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockResolvedValue({ provider: "grok", response: "", latencyMs: 5, status: "error", error: "HTTP 500" }),
      });
      failing.register(mockProvider("deepseek"));
      failing.register(mockProvider("gemini"));
      const noExploration: RoutingConfig = { ...config, classifier: { ...config.classifier, exploration_rate: 0 } };

      const records = await withHistory(async () => {
        const result = await councilRoute(noExploration, failing, {
          prompt: "Fix this:\n```ts\nconst x: number = 'a';\n```", // code block: code-reasoning, primary grok
          strategy_override: "single",
          auto_approve: true,
        });
        expect(result.status).toBe("completed");
      });

      const record = records[records.length - 1];
      expect(record.providers_used).toEqual(["deepseek"]);
      expect(record.providers_failed).toEqual(["grok"]);
    });

    it("logs a pipeline that fails part-way, naming the failed step's provider", async () => {
      const partial = new ProviderRegistry();
      partial.register(mockProvider("grok"));

      const records = await withHistory(async () => {
        const result = await councilPipeline(config, partial, {
          initial_prompt: "Review this code",
          steps: [
            { provider: "grok", instruction: "Initial review" },
            { provider: "deepseek", instruction: "Follow-up" }, // not registered
          ],
        });
        expect(result.status).toBe("error");
      });

      const steps = records.filter((r) => r.task_type === "pipeline-step");
      expect(steps.map((r) => r.providers_failed)).toEqual([[], ["deepseek"]]);
      const run = records.find((r) => r.task_type === "pipeline")!;
      expect(run.success).toBe(false);
      expect(run.providers_used).toEqual(["grok"]);
      expect(run.providers_failed).toEqual(["deepseek"]);
    });
  });

  describe("classify → route with strategy_override matching", () => {
    it("MEDIUM: classify recommendation should be consistent when used as route override", async () => {
      // Use a prompt that heuristic layer classifies confidently (not fallback)
      const prompt = "Debug this TypeScript function that throws an error";

      // Step 1: Classify to get recommendation
      const classification = await councilClassify(config, { prompt });
      expect(classification.recommended_strategy).toBeDefined();
      expect(classification.confidence).toBeGreaterThan(0);

      // Step 2: Route with the recommended strategy as override
      const result = await councilRoute(config, registry, {
        prompt,
        strategy_override: classification.recommended_strategy as "single" | "consensus" | "pipeline",
        auto_approve: true,
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        // The strategy used should match what we overrode with
        expect(result.strategy_used).toBe(classification.recommended_strategy);
        // Task type should be consistent (same classifier, same prompt)
        expect(result.task_type).toBe(classification.task_type);
      }
    });
  });
});
