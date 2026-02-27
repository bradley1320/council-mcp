import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import type { ClassificationResult } from "../../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

// Mock all three layers
vi.mock("../../src/router/heuristic-layer.js", () => ({
  classifyWithHeuristics: vi.fn(),
}));

vi.mock("../../src/router/semantic-layer.js", () => ({
  classifyWithSemantics: vi.fn(),
  isSemanticLayerReady: vi.fn(),
}));

vi.mock("../../src/router/llm-layer.js", () => ({
  classifyWithLlm: vi.fn(),
}));

// Import mocked modules
import { classifyWithHeuristics } from "../../src/router/heuristic-layer.js";
import { classifyWithSemantics, isSemanticLayerReady } from "../../src/router/semantic-layer.js";
import { classifyWithLlm } from "../../src/router/llm-layer.js";
import { classify } from "../../src/router/classifier.js";

const mockHeuristic = vi.mocked(classifyWithHeuristics);
const mockSemantic = vi.mocked(classifyWithSemantics);
const mockSemanticReady = vi.mocked(isSemanticLayerReady);
const mockLlm = vi.mocked(classifyWithLlm);

// Helper results
function makeResult(
  method: "heuristic" | "semantic" | "llm",
  taskType: string = "audit",
  confidence: number = 0.90
): ClassificationResult {
  return {
    taskType: taskType as ClassificationResult["taskType"],
    confidence,
    classifierMethod: method,
    rationale: `Classified by ${method}`,
  };
}

describe("Classifier Orchestrator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: all layers return null, semantic layer ready
    mockHeuristic.mockReturnValue(null);
    mockSemantic.mockResolvedValue(null);
    mockSemanticReady.mockReturnValue(true);
    mockLlm.mockResolvedValue(null);
  });

  describe("Layer 1 short-circuit (heuristic)", () => {
    it("should return heuristic result and skip Layer 2 and 3", async () => {
      const heuristicResult = makeResult("heuristic", "multimodal", 0.95);
      mockHeuristic.mockReturnValue(heuristicResult);

      const result = await classify(config, "image/jpeg data here");

      expect(result.classification).toEqual(heuristicResult);
      expect(result.attempts).toHaveLength(1);
      expect(result.attempts[0].layer).toBe("heuristic");
      expect(result.attempts[0].result).toEqual(heuristicResult);

      // Layer 2 and 3 should NOT have been called
      expect(mockSemantic).not.toHaveBeenCalled();
      expect(mockLlm).not.toHaveBeenCalled();
    });

    it("should record classifierMethod as 'heuristic'", async () => {
      mockHeuristic.mockReturnValue(makeResult("heuristic"));

      const result = await classify(config, "test");

      expect(result.classification!.classifierMethod).toBe("heuristic");
    });

    it("should track latency for heuristic layer", async () => {
      mockHeuristic.mockReturnValue(makeResult("heuristic"));

      const result = await classify(config, "test");

      expect(result.totalLatencyMs).toBeGreaterThanOrEqual(0);
      expect(result.attempts[0].latencyMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe("Layer 2 short-circuit (semantic)", () => {
    it("should try Layer 2 when Layer 1 returns null and return semantic result", async () => {
      const semanticResult = makeResult("semantic", "code-reasoning", 0.72);
      mockSemantic.mockResolvedValue(semanticResult);

      const result = await classify(config, "Fix this bug in my code");

      expect(result.classification).toEqual(semanticResult);
      expect(result.attempts).toHaveLength(2);
      expect(result.attempts[0].layer).toBe("heuristic");
      expect(result.attempts[0].result).toBeNull();
      expect(result.attempts[1].layer).toBe("semantic");
      expect(result.attempts[1].result).toEqual(semanticResult);

      // Layer 3 should NOT have been called
      expect(mockLlm).not.toHaveBeenCalled();
    });

    it("should record classifierMethod as 'semantic'", async () => {
      mockSemantic.mockResolvedValue(makeResult("semantic", "creative"));

      const result = await classify(config, "Write a poem");

      expect(result.classification!.classifierMethod).toBe("semantic");
    });

    it("should skip semantic layer if not ready", async () => {
      mockSemanticReady.mockReturnValue(false);
      mockLlm.mockResolvedValue(makeResult("llm"));

      const result = await classify(config, "test");

      // Should have 3 attempts: heuristic (null), semantic (null/skipped), llm (result)
      expect(result.attempts).toHaveLength(3);
      expect(result.attempts[1].layer).toBe("semantic");
      expect(result.attempts[1].result).toBeNull();
      expect(result.attempts[1].latencyMs).toBe(0);

      // classifyWithSemantics should NOT have been called
      expect(mockSemantic).not.toHaveBeenCalled();

      // LLM should have been called
      expect(mockLlm).toHaveBeenCalled();
      expect(result.classification!.classifierMethod).toBe("llm");
    });
  });

  describe("Layer 3 (LLM fallback)", () => {
    it("should try Layer 3 when Layer 1 and 2 return null", async () => {
      const llmResult = makeResult("llm", "deep-research", 0.85);
      mockLlm.mockResolvedValue(llmResult);

      const result = await classify(config, "Analyze all dependencies");

      expect(result.classification).toEqual(llmResult);
      expect(result.attempts).toHaveLength(3);
      expect(result.attempts[0].layer).toBe("heuristic");
      expect(result.attempts[0].result).toBeNull();
      expect(result.attempts[1].layer).toBe("semantic");
      expect(result.attempts[1].result).toBeNull();
      expect(result.attempts[2].layer).toBe("llm");
      expect(result.attempts[2].result).toEqual(llmResult);
    });

    it("should record classifierMethod as 'llm'", async () => {
      mockLlm.mockResolvedValue(makeResult("llm"));

      const result = await classify(config, "test");

      expect(result.classification!.classifierMethod).toBe("llm");
    });

    it("should pass fetchFn through to LLM layer", async () => {
      const customFetch = vi.fn() as unknown as typeof fetch;
      mockLlm.mockResolvedValue(makeResult("llm"));

      await classify(config, "test", undefined, customFetch);

      expect(mockLlm).toHaveBeenCalledWith(config, "test", undefined, customFetch);
    });

    it("should pass context through to all layers", async () => {
      mockLlm.mockResolvedValue(makeResult("llm"));

      await classify(config, "Review this", "function login() {}");

      expect(mockHeuristic).toHaveBeenCalledWith(config, "Review this", "function login() {}");
      expect(mockSemantic).toHaveBeenCalledWith(config, "Review this", "function login() {}");
      expect(mockLlm).toHaveBeenCalledWith(
        config,
        "Review this",
        "function login() {}",
        expect.anything()
      );
    });
  });

  describe("Fallback to consensus (all layers fail)", () => {
    it("should return null classification when all layers return null", async () => {
      const result = await classify(config, "ambiguous prompt");

      expect(result.classification).toBeNull();
      expect(result.attempts).toHaveLength(3);
      expect(result.attempts.every((a) => a.result === null)).toBe(true);
    });

    it("should record all three layer attempts", async () => {
      const result = await classify(config, "ambiguous prompt");

      expect(result.attempts[0].layer).toBe("heuristic");
      expect(result.attempts[1].layer).toBe("semantic");
      expect(result.attempts[2].layer).toBe("llm");
    });

    it("should sum latencies from all three layers", async () => {
      const result = await classify(config, "ambiguous prompt");

      const summedLatency = result.attempts.reduce((sum, a) => sum + a.latencyMs, 0);
      expect(result.totalLatencyMs).toBeCloseTo(summedLatency, 1);
    });
  });

  describe("cascade ordering", () => {
    it("should call layers in order: heuristic → semantic → llm", async () => {
      const callOrder: string[] = [];

      mockHeuristic.mockImplementation(() => {
        callOrder.push("heuristic");
        return null;
      });

      mockSemantic.mockImplementation(async () => {
        callOrder.push("semantic");
        return null;
      });

      mockLlm.mockImplementation(async () => {
        callOrder.push("llm");
        return null;
      });

      await classify(config, "test");

      expect(callOrder).toEqual(["heuristic", "semantic", "llm"]);
    });

    it("should not call later layers after early resolution", async () => {
      const callOrder: string[] = [];

      mockHeuristic.mockImplementation(() => {
        callOrder.push("heuristic");
        return null;
      });

      mockSemantic.mockImplementation(async () => {
        callOrder.push("semantic");
        return makeResult("semantic");
      });

      mockLlm.mockImplementation(async () => {
        callOrder.push("llm");
        return makeResult("llm");
      });

      await classify(config, "test");

      expect(callOrder).toEqual(["heuristic", "semantic"]);
    });
  });

  describe("metadata tracking", () => {
    it("should include totalLatencyMs greater than zero", async () => {
      const result = await classify(config, "test");

      expect(result.totalLatencyMs).toBeGreaterThanOrEqual(0);
      expect(typeof result.totalLatencyMs).toBe("number");
    });

    it("should include latencyMs for each attempt", async () => {
      const result = await classify(config, "test");

      for (const attempt of result.attempts) {
        expect(typeof attempt.latencyMs).toBe("number");
        expect(attempt.latencyMs).toBeGreaterThanOrEqual(0);
      }
    });

    it("should include layer name for each attempt", async () => {
      const result = await classify(config, "test");

      const layers = result.attempts.map((a) => a.layer);
      expect(layers).toEqual(["heuristic", "semantic", "llm"]);
    });
  });
});
