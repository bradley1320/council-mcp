import { describe, it, expect } from "vitest";
import {
  computeWinRates,
  computeSuggestedStrengths,
  generateConfigDiff,
  runBanditUpdate,
} from "../../scripts/bandit-update.js";
import type { RoutingRecord } from "../../src/telemetry/history-schema.js";

function makeRecord(overrides: Partial<RoutingRecord> = {}): RoutingRecord {
  return {
    timestamp: new Date().toISOString(),
    prompt_hash: "abc123",
    input_tokens: 100,
    task_type: "code-reasoning",
    classifier_method: "semantic",
    classifier_confidence: 0.91,
    selected_strategy: "single",
    providers_used: ["grok"],
    fallback_triggered: false,
    exploration_route: false,
    human_approved: null,
    latency_ms: 35000,
    cost_usd: 0.002,
    success: true,
    agreement_score: null,
    output_tokens: 500,
    ...overrides,
  };
}

describe("BanditUpdate", () => {
  describe("computeWinRates", () => {
    it("should compute win rates from recent records", () => {
      const records = [
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning", success: true }),
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning", success: true }),
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning", success: false }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check", success: true }),
      ];

      const rates = computeWinRates(records, 30);

      const grokCode = rates.get("grok:code-reasoning");
      expect(grokCode).toBeDefined();
      expect(grokCode!.wins).toBe(2);
      expect(grokCode!.total).toBe(3);

      const dsQuick = rates.get("deepseek:quick-check");
      expect(dsQuick).toBeDefined();
      expect(dsQuick!.wins).toBe(1);
      expect(dsQuick!.total).toBe(1);
    });

    it("should filter records outside the time window", () => {
      const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(); // 60 days ago
      const records = [
        makeRecord({ timestamp: oldDate, providers_used: ["grok"], success: true }),
        makeRecord({ providers_used: ["grok"], success: true }), // today
      ];

      const rates = computeWinRates(records, 30);
      const grok = rates.get("grok:code-reasoning");
      expect(grok!.total).toBe(1); // Only the recent one
    });

    it("should handle empty records", () => {
      const rates = computeWinRates([], 30);
      expect(rates.size).toBe(0);
    });
  });

  describe("computeSuggestedStrengths", () => {
    it("should blend empirical data with current strengths using EMA", () => {
      const winRates = new Map([
        ["grok:code-reasoning", { wins: 9, total: 10 }], // 90% win rate → 9.0 empirical
      ]);

      const currentStrengths = {
        "code-reasoning": { grok: 7.0, deepseek: 8.0 },
      };

      const scores = computeSuggestedStrengths(winRates, currentStrengths, 0.3);
      expect(scores).toHaveLength(1);

      const grok = scores[0];
      expect(grok.provider).toBe("grok");
      expect(grok.category).toBe("code-reasoning");
      expect(grok.empiricalWinRate).toBeCloseTo(0.9);
      // EMA: 0.3 * 9.0 + 0.7 * 7.0 = 2.7 + 4.9 = 7.6
      expect(grok.suggestedStrength).toBeCloseTo(7.6, 0);
      expect(grok.delta).toBeCloseTo(0.6, 0);
    });

    it("should default to 5.0 when no current strength exists", () => {
      const winRates = new Map([
        ["gemini:creative", { wins: 8, total: 10 }],
      ]);

      const scores = computeSuggestedStrengths(winRates, {}, 0.5);
      const gemini = scores[0];
      // EMA: 0.5 * 8.0 + 0.5 * 5.0 = 4.0 + 2.5 = 6.5
      expect(gemini.suggestedStrength).toBeCloseTo(6.5, 0);
    });

    it("should clamp values to 0-10 range", () => {
      const winRates = new Map([
        ["grok:code-reasoning", { wins: 10, total: 10 }], // 100% → 10.0
      ]);

      const currentStrengths = {
        "code-reasoning": { grok: 9.5 },
      };

      // EMA: 1.0 * 10.0 + 0.0 * 9.5 = 10.0 (at boundary)
      const scores = computeSuggestedStrengths(winRates, currentStrengths, 1.0);
      expect(scores[0].suggestedStrength).toBeLessThanOrEqual(10);
      expect(scores[0].suggestedStrength).toBeGreaterThanOrEqual(0);
    });
  });

  describe("generateConfigDiff", () => {
    it("should generate human-readable diff", () => {
      const scores = [
        {
          provider: "grok",
          category: "code-reasoning",
          empiricalWinRate: 0.9,
          sampleCount: 10,
          currentStrength: 9.0,
          suggestedStrength: 9.3,
          delta: 0.3,
        },
        {
          provider: "deepseek",
          category: "code-reasoning",
          empiricalWinRate: 0.7,
          sampleCount: 5,
          currentStrength: 8.5,
          suggestedStrength: 7.9,
          delta: -0.6,
        },
      ];

      const diff = generateConfigDiff(scores);

      expect(diff).toContain("code-reasoning:");
      expect(diff).toContain("grok: 9.3");
      expect(diff).toContain("deepseek: 7.9");
      expect(diff).toContain("↑");
      expect(diff).toContain("↓");
      expect(diff).toContain("90.0% win rate");
      expect(diff).toContain("10 samples");
    });

    it("should show unchanged for zero delta", () => {
      const scores = [
        {
          provider: "gemini",
          category: "audit",
          empiricalWinRate: 0.9,
          sampleCount: 20,
          currentStrength: 9.0,
          suggestedStrength: 9.0,
          delta: 0,
        },
      ];

      const diff = generateConfigDiff(scores);
      expect(diff).toContain("unchanged");
    });
  });

  describe("runBanditUpdate", () => {
    it("should produce a complete analysis result", () => {
      const records = [
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning", success: true }),
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning", success: false }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check", success: true }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check", success: true }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check", success: true }),
      ];

      const currentStrengths = {
        "code-reasoning": { grok: 9.0, deepseek: 8.5, gemini: 8.0 },
        "quick-check": { deepseek: 9.5, grok: 7.0, gemini: 6.0 },
      };

      const result = runBanditUpdate(records, currentStrengths, {
        windowDays: 30,
        alpha: 0.3,
      });

      expect(result.totalRecordsAnalyzed).toBe(5);
      expect(result.scores.length).toBeGreaterThan(0);
      expect(result.configDiff).toContain("provider_strengths");

      // Verify grok's win rate for code-reasoning: 1/2 = 50%
      const grokCode = result.scores.find(
        (s) => s.provider === "grok" && s.category === "code-reasoning"
      );
      expect(grokCode).toBeDefined();
      expect(grokCode!.empiricalWinRate).toBeCloseTo(0.5);

      // Verify deepseek's win rate for quick-check: 3/3 = 100%
      const dsQuick = result.scores.find(
        (s) => s.provider === "deepseek" && s.category === "quick-check"
      );
      expect(dsQuick).toBeDefined();
      expect(dsQuick!.empiricalWinRate).toBe(1);
    });

    it("should handle empty history", () => {
      const result = runBanditUpdate([], {}, { windowDays: 30, alpha: 0.3 });
      expect(result.totalRecordsAnalyzed).toBe(0);
      expect(result.scores).toHaveLength(0);
    });
  });
});
