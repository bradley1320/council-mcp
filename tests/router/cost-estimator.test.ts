import { describe, it, expect } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import {
  estimateCost,
  getProvidersForStrategy,
} from "../../src/router/cost-estimator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");

describe("CostEstimator", () => {
  const config = loadRoutingConfig(configPath);

  describe("estimateCost", () => {
    it("should estimate zero cost for free providers (gemini, grok)", () => {
      const result = estimateCost(config, "Hello world", "single", ["gemini"]);
      expect(result.totalCostUsd).toBe(0);
      expect(result.perProvider).toHaveLength(1);
      expect(result.perProvider[0].totalCostUsd).toBe(0);
    });

    it("should estimate non-zero cost for deepseek", () => {
      // "Hello world" = 11 chars → 3 tokens input, ~5 tokens output
      const result = estimateCost(config, "Hello world", "single", ["deepseek"]);
      expect(result.totalCostUsd).toBeGreaterThan(0);
      expect(result.perProvider[0].inputCostUsd).toBeGreaterThan(0);
    });

    it("should sum costs for consensus strategy (all 3 providers)", () => {
      const result = estimateCost(config, "Test prompt", "consensus", [
        "gemini",
        "grok",
        "deepseek",
      ]);
      expect(result.perProvider).toHaveLength(3);
      // Gemini is free, grok and deepseek have cost
      const providerCostSum = result.perProvider.reduce(
        (sum, p) => sum + p.totalCostUsd,
        0
      );
      expect(result.totalCostUsd).toBeCloseTo(providerCostSum, 10);
    });

    it("should use max latency for consensus strategy (parallel)", () => {
      const result = estimateCost(config, "Test prompt", "consensus", [
        "gemini",
        "grok",
        "deepseek",
      ]);
      // Gemini has highest avg_latency_ms (80000)
      expect(result.estimatedLatencyMs).toBe(80000);
    });

    it("should sum latencies for pipeline strategy (sequential)", () => {
      const result = estimateCost(config, "Test prompt", "pipeline", [
        "deepseek",
        "grok",
      ]);
      // deepseek: 1500 + grok: 15000 = 16500
      expect(result.estimatedLatencyMs).toBe(16500);
    });

    it("should use single provider latency for single strategy", () => {
      const result = estimateCost(config, "Test prompt", "single", ["deepseek"]);
      expect(result.estimatedLatencyMs).toBe(1500);
    });

    it("should accept custom output token count", () => {
      const result = estimateCost(
        config,
        "Test",
        "single",
        ["deepseek"],
        1000
      );
      // With 1000 output tokens, output cost = 1000/1M * 0.28 = 0.00028
      expect(result.perProvider[0].outputCostUsd).toBeCloseTo(0.00028, 6);
    });
  });

  describe("getProvidersForStrategy", () => {
    it("should return all providers for consensus strategy", () => {
      const providers = getProvidersForStrategy(config, "consensus", "audit");
      expect(providers).toHaveLength(3);
      expect(providers).toContain("gemini");
      expect(providers).toContain("grok");
      expect(providers).toContain("deepseek");
    });

    it("should return primary provider for single strategy", () => {
      const providers = getProvidersForStrategy(
        config,
        "single",
        "quick-check"
      );
      expect(providers).toEqual(["deepseek"]);
    });

    it("should return grok for code-reasoning single strategy", () => {
      const providers = getProvidersForStrategy(
        config,
        "single",
        "code-reasoning"
      );
      expect(providers).toEqual(["grok"]);
    });

    it("should respect provider override", () => {
      const providers = getProvidersForStrategy(
        config,
        "consensus",
        "audit",
        "gemini"
      );
      expect(providers).toEqual(["gemini"]);
    });

    it("should return all providers for audit category (primary=all)", () => {
      // When audit has primary_provider: all and strategy is single,
      // it should still return all
      const providers = getProvidersForStrategy(config, "single", "audit");
      expect(providers).toHaveLength(3);
    });
  });
});
