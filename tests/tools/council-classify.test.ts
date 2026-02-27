import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import type { ClassificationResult } from "../../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

// Mock the classifier and its dependencies
vi.mock("../../src/router/classifier.js", () => ({
  classify: vi.fn(),
}));

vi.mock("../../src/router/semantic-layer.js", () => ({
  classifyWithSemantics: vi.fn(),
  isSemanticLayerReady: vi.fn().mockReturnValue(false),
}));

import { classify } from "../../src/router/classifier.js";
import { councilClassify } from "../../src/tools/council-classify.js";

const mockClassify = vi.mocked(classify);

function makeOrchestratorResult(
  classification: ClassificationResult | null,
  attempts = 1
) {
  return {
    classification,
    attempts: Array.from({ length: attempts }, (_, i) => ({
      layer: ["heuristic", "semantic", "llm"][i] as any,
      result: i === attempts - 1 ? classification : null,
      latencyMs: 1,
    })),
    totalLatencyMs: attempts,
  };
}

describe("council_classify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return classification for a resolved prompt", async () => {
    mockClassify.mockResolvedValue(
      makeOrchestratorResult({
        taskType: "code-reasoning",
        confidence: 0.91,
        classifierMethod: "semantic",
        rationale: "Semantic match to code-reasoning cluster",
      }, 2)
    );

    const result = await councilClassify(config, { prompt: "Fix this bug" });

    expect(result.task_type).toBe("code-reasoning");
    expect(result.confidence).toBe(0.91);
    expect(result.classifier_method).toBe("semantic");
    expect(result.recommended_strategy).toBe("single");
    expect(result.recommended_provider).toBe("grok");
    expect(result.fallback_provider).toBe("deepseek");
    expect(result.requires_approval).toBe(false);
    expect(result.classifier_layers_attempted).toBe(2);
  });

  it("should return fallback for unresolved prompt", async () => {
    mockClassify.mockResolvedValue(makeOrchestratorResult(null, 3));

    const result = await councilClassify(config, { prompt: "ambiguous" });

    expect(result.task_type).toBe("unknown");
    expect(result.confidence).toBe(0);
    expect(result.classifier_method).toBe("fallback");
    expect(result.recommended_strategy).toBe("consensus");
    expect(result.classifier_layers_attempted).toBe(3);
  });

  it("should include cost estimate", async () => {
    mockClassify.mockResolvedValue(
      makeOrchestratorResult({
        taskType: "quick-check",
        confidence: 0.95,
        classifierMethod: "heuristic",
        rationale: "Short prompt",
      })
    );

    const result = await councilClassify(config, { prompt: "What is 2+2?" });

    expect(typeof result.estimated_cost_usd).toBe("number");
    expect(typeof result.estimated_latency_ms).toBe("number");
    expect(result.estimated_cost_usd).toBeGreaterThanOrEqual(0);
  });

  it("should indicate approval requirement for audit/consensus", async () => {
    // Force consensus_always_requires_approval to true for this test
    const customConfig = {
      ...config,
      cost: { ...config.cost, consensus_always_requires_approval: true },
    };

    mockClassify.mockResolvedValue(
      makeOrchestratorResult({
        taskType: "audit",
        confidence: 0.90,
        classifierMethod: "heuristic",
        rationale: "/audit command",
      })
    );

    const result = await councilClassify(customConfig, { prompt: "/audit review" });

    expect(result.task_type).toBe("audit");
    expect(result.recommended_strategy).toBe("consensus");
    expect(result.requires_approval).toBe(true);
    expect(result.approval_reasons.length).toBeGreaterThan(0);
  });

  it("should classify all 6 task types", async () => {
    const categories = [
      { type: "quick-check", provider: "deepseek", strategy: "single" },
      { type: "code-reasoning", provider: "grok", strategy: "single" },
      { type: "deep-research", provider: "gemini", strategy: "single" },
      { type: "multimodal", provider: "gemini", strategy: "single" },
      { type: "creative", provider: "grok", strategy: "single" },
      { type: "audit", provider: "all", strategy: "consensus" },
    ];

    for (const cat of categories) {
      mockClassify.mockResolvedValue(
        makeOrchestratorResult({
          taskType: cat.type as any,
          confidence: 0.90,
          classifierMethod: "semantic",
          rationale: "test",
        })
      );

      const result = await councilClassify(config, { prompt: "test" });
      expect(result.task_type).toBe(cat.type);
      expect(result.recommended_strategy).toBe(cat.strategy);
    }
  });

  it("should include rationale from classifier", async () => {
    mockClassify.mockResolvedValue(
      makeOrchestratorResult({
        taskType: "creative",
        confidence: 0.85,
        classifierMethod: "llm",
        rationale: "Contains brainstorming request",
      }, 3)
    );

    const result = await councilClassify(config, { prompt: "Brainstorm ideas" });

    expect(result.rationale).toBe("Contains brainstorming request");
  });
});
