import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider } from "../../src/providers/provider.js";
import { councilPipeline } from "../../src/tools/council-pipeline.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

function mockProvider(
  name: string,
  responseFn?: (prompt: string) => string
): Provider {
  const defaultFn = (prompt: string) => `Response from ${name}: processed`;
  const fn = responseFn ?? defaultFn;
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockImplementation(async (prompt: string) => ({
      provider: name,
      response: fn(prompt),
      latencyMs: 100,
      status: "success" as const,
    })),
  };
}

describe("council_pipeline", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    registry = new ProviderRegistry();
  });

  describe("2-step pipeline", () => {
    it("should execute a generate → evaluate pipeline", async () => {
      registry.register(mockProvider("deepseek", () => "Generated draft content"));
      registry.register(mockProvider("grok", () => "Evaluation: draft looks good"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "Write a function to sort an array",
        steps: [
          { provider: "deepseek", instruction: "Generate initial draft" },
          { provider: "grok", instruction: "Evaluate and critique the draft" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.steps_executed).toBe(2);
        expect(result.final_output).toBe("Evaluation: draft looks good");
        expect(result.pipeline_trace).toHaveLength(2);
        expect(result.pipeline_trace[0].provider).toBe("deepseek");
        expect(result.pipeline_trace[1].provider).toBe("grok");
        expect(result.total_latency_ms).toBeGreaterThanOrEqual(0);
        expect(result.total_cost_usd).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe("3-step pipeline", () => {
    it("should execute a generate → evaluate → refine pipeline", async () => {
      registry.register(mockProvider("deepseek", () => "Initial draft"));
      registry.register(mockProvider("grok", () => "Critique: needs improvement in X"));
      registry.register(mockProvider("gemini", () => "Final polished version"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "Write a blog post",
        steps: [
          { provider: "deepseek", instruction: "Generate initial draft" },
          { provider: "grok", instruction: "Critique and improve the draft" },
          { provider: "gemini", instruction: "Final review and polish" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.steps_executed).toBe(3);
        expect(result.final_output).toBe("Final polished version");
        expect(result.pipeline_trace).toHaveLength(3);
        expect(result.pipeline_trace[0].step).toBe(1);
        expect(result.pipeline_trace[1].step).toBe(2);
        expect(result.pipeline_trace[2].step).toBe(3);
      }
    });
  });

  describe("output injection", () => {
    it("should inject step N output into step N+1 prompt", async () => {
      const step1Output = "UNIQUE_OUTPUT_FROM_STEP_1";
      let step2Prompt = "";

      registry.register(mockProvider("deepseek", () => step1Output));
      registry.register({
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => {
          step2Prompt = prompt;
          return {
            provider: "grok",
            response: "Step 2 done",
            latencyMs: 100,
            status: "success" as const,
          };
        }),
      });

      await councilPipeline(config, registry, {
        initial_prompt: "Original task",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Evaluate" },
        ],
      });

      // Step 2 should have received step 1's output
      expect(step2Prompt).toContain(step1Output);
      expect(step2Prompt).toContain("Previous step output");
      expect(step2Prompt).toContain("Original task");
    });

    it("should skip injection when inject_previous is false", async () => {
      let step2Prompt = "";

      registry.register(mockProvider("deepseek", () => "STEP_1_OUTPUT"));
      registry.register({
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => {
          step2Prompt = prompt;
          return {
            provider: "grok",
            response: "Step 2 done",
            latencyMs: 100,
            status: "success" as const,
          };
        }),
      });

      await councilPipeline(config, registry, {
        initial_prompt: "Original task",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Independent analysis", inject_previous: false },
        ],
      });

      // Step 2 should NOT have step 1's output
      expect(step2Prompt).not.toContain("STEP_1_OUTPUT");
      expect(step2Prompt).not.toContain("Previous step output");
      // But should still have the original task
      expect(step2Prompt).toContain("Original task");
    });
  });

  describe("cost and latency tracking", () => {
    it("should sum cost across all steps", async () => {
      // deepseek has non-zero cost ($0.14/M input)
      registry.register(mockProvider("deepseek", () => "Output"));
      registry.register(mockProvider("grok", () => "Output"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "x".repeat(5000),
        steps: [
          { provider: "deepseek", instruction: "Step 1" },
          { provider: "deepseek", instruction: "Step 2" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        // deepseek has cost, so total should be > 0 for two deepseek steps
        expect(result.total_cost_usd).toBeGreaterThan(0);
      }
    });

    it("should track latency per step", async () => {
      registry.register(mockProvider("deepseek", () => "Output"));
      registry.register(mockProvider("grok", () => "Output"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Step 1" },
          { provider: "grok", instruction: "Step 2" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.pipeline_trace[0].latency_ms).toBeGreaterThanOrEqual(0);
        expect(result.pipeline_trace[1].latency_ms).toBeGreaterThanOrEqual(0);
        expect(result.total_latency_ms).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe("context support", () => {
    it("should include context in the first step", async () => {
      let step1Prompt = "";

      registry.register({
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async (prompt: string) => {
          step1Prompt = prompt;
          return {
            provider: "deepseek",
            response: "Done",
            latencyMs: 100,
            status: "success" as const,
          };
        }),
      });
      registry.register(mockProvider("grok", () => "Done"));

      await councilPipeline(config, registry, {
        initial_prompt: "Analyze this code",
        context: "function foo() { return 42; }",
        steps: [
          { provider: "deepseek", instruction: "Review" },
          { provider: "grok", instruction: "Summarize" },
        ],
      });

      expect(step1Prompt).toContain("function foo() { return 42; }");
    });
  });

  describe("error handling", () => {
    it("should return error when a provider is unavailable", async () => {
      registry.register(mockProvider("deepseek", () => "Output"));
      // grok is NOT registered

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Evaluate" },
        ],
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("step 2");
        expect(result.message).toContain("grok");
        expect(result.steps_executed).toBe(1);
        expect(result.pipeline_trace).toHaveLength(2);
      }
    });

    it("should return error when a provider query fails", async () => {
      registry.register(mockProvider("deepseek", () => "Output"));
      registry.register({
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockResolvedValue({
          provider: "grok",
          response: "",
          latencyMs: 0,
          status: "error" as const,
          error: "Provider returned 500",
        }),
      });

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Evaluate" },
        ],
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("step 2");
        expect(result.steps_executed).toBe(1);
      }
    });

    it("should handle query exceptions gracefully", async () => {
      registry.register({
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockRejectedValue(new Error("Connection refused")),
      });
      registry.register(mockProvider("grok", () => "Output"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Evaluate" },
        ],
      });

      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.message).toContain("step 1");
        expect(result.message).toContain("Connection refused");
      }
    });
  });

  describe("output preview", () => {
    it("should truncate output_preview to 200 characters", async () => {
      const longOutput = "x".repeat(500);
      registry.register(mockProvider("deepseek", () => longOutput));
      registry.register(mockProvider("grok", () => "Done"));

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Generate" },
          { provider: "grok", instruction: "Evaluate" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.pipeline_trace[0].output_preview.length).toBe(200);
      }
    });
  });

  describe("same provider multiple steps", () => {
    it("should allow the same provider in multiple steps", async () => {
      let callCount = 0;
      registry.register({
        name: "deepseek",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async () => {
          callCount++;
          return {
            provider: "deepseek",
            response: `Call ${callCount}`,
            latencyMs: 100,
            status: "success" as const,
          };
        }),
      });

      const result = await councilPipeline(config, registry, {
        initial_prompt: "test",
        steps: [
          { provider: "deepseek", instruction: "Draft" },
          { provider: "deepseek", instruction: "Refine" },
        ],
      });

      expect(result.status).toBe("completed");
      if (result.status === "completed") {
        expect(result.steps_executed).toBe(2);
        expect(result.final_output).toBe("Call 2");
        expect(callCount).toBe(2);
      }
    });
  });
});
