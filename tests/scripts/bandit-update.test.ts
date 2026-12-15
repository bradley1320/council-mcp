import { describe, it, expect } from "vitest";
import {
  computeAnswerRates,
  computeSuggestedStrengths,
  generateConfigDiff,
  runBanditUpdate,
} from "../../scripts/bandit-update.js";
import type { RoutingRecord } from "../../src/telemetry/history-schema.js";

/**
 * Shaped like what the logger really writes: providers_used holds only the
 * providers that answered, and failures sit in providers_failed. The old
 * fixtures paired providers_used: ["grok"] with success: false, a record the
 * logger never produced, which is how the tests passed while every real
 * provider read 100%.
 */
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
    providers_failed: [],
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
  describe("computeAnswerRates", () => {
    it("counts answers and failures per provider per category", () => {
      const records = [
        makeRecord({ providers_used: ["grok"] }),
        makeRecord({ providers_used: ["grok"] }),
        // grok failed, deepseek (fallback) answered
        makeRecord({ providers_used: ["deepseek"], providers_failed: ["grok"], fallback_triggered: true }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check" }),
      ];

      const rates = computeAnswerRates(records, 30);

      expect(rates.get("grok:code-reasoning")).toEqual({ answered: 2, asked: 3 });
      expect(rates.get("deepseek:code-reasoning")).toEqual({ answered: 1, asked: 1 });
      expect(rates.get("deepseek:quick-check")).toEqual({ answered: 1, asked: 1 });
    });

    it("charges a failure even when nobody answered", () => {
      const records = [
        makeRecord({ providers_used: [], providers_failed: ["grok", "deepseek"], success: false }),
      ];

      const rates = computeAnswerRates(records, 30);
      expect(rates.get("grok:code-reasoning")).toEqual({ answered: 0, asked: 1 });
      expect(rates.get("deepseek:code-reasoning")).toEqual({ answered: 0, asked: 1 });
    });

    it("skips records written before failures were tracked", () => {
      const legacy = makeRecord({ providers_used: ["grok"] });
      delete legacy.providers_failed;

      const rates = computeAnswerRates([legacy], 30);
      expect(rates.size).toBe(0);
    });

    it("never scores claude, whose text is passed in rather than asked for", () => {
      const rates = computeAnswerRates(
        [makeRecord({ providers_used: ["grok", "claude"], selected_strategy: "consensus" })],
        30
      );
      expect(rates.has("claude:code-reasoning")).toBe(false);
      expect(rates.get("grok:code-reasoning")).toEqual({ answered: 1, asked: 1 });
    });

    it("filters records outside the time window", () => {
      const oldDate = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
      const records = [
        makeRecord({ timestamp: oldDate }),
        makeRecord(),
      ];

      const rates = computeAnswerRates(records, 30);
      expect(rates.get("grok:code-reasoning")!.asked).toBe(1);
    });

    it("handles empty records", () => {
      expect(computeAnswerRates([], 30).size).toBe(0);
    });
  });

  describe("computeSuggestedStrengths", () => {
    it("blends the answer rate with current strengths using EMA", () => {
      const rates = new Map([["grok:code-reasoning", { answered: 9, asked: 10 }]]);
      const scores = computeSuggestedStrengths(rates, { "code-reasoning": { grok: 7.0 } }, 0.3);

      expect(scores).toHaveLength(1);
      expect(scores[0].answerRate).toBeCloseTo(0.9);
      expect(scores[0].sampleCount).toBe(10);
      // 0.3 * 9.0 + 0.7 * 7.0 = 7.6
      expect(scores[0].suggestedStrength).toBeCloseTo(7.6, 1);
      expect(scores[0].delta).toBeCloseTo(0.6, 1);
    });

    it("defaults to 5.0 when no current strength exists", () => {
      const rates = new Map([["gemini:creative", { answered: 8, asked: 10 }]]);
      const scores = computeSuggestedStrengths(rates, {}, 0.5);
      // 0.5 * 8.0 + 0.5 * 5.0 = 6.5
      expect(scores[0].suggestedStrength).toBeCloseTo(6.5, 1);
    });

    it("clamps values to the 0-10 range", () => {
      const rates = new Map([["grok:code-reasoning", { answered: 10, asked: 10 }]]);
      const scores = computeSuggestedStrengths(rates, { "code-reasoning": { grok: 9.5 } }, 1.0);
      expect(scores[0].suggestedStrength).toBeLessThanOrEqual(10);
      expect(scores[0].suggestedStrength).toBeGreaterThanOrEqual(0);
    });
  });

  describe("generateConfigDiff", () => {
    const scores = [
      { provider: "grok", category: "code-reasoning", answerRate: 0.9, sampleCount: 10, currentStrength: 9.0, suggestedStrength: 9.3, delta: 0.3 },
      { provider: "deepseek", category: "code-reasoning", answerRate: 0.7, sampleCount: 5, currentStrength: 8.5, suggestedStrength: 7.9, delta: -0.6 },
    ];

    it("generates a human-readable diff in answer-rate terms", () => {
      const diff = generateConfigDiff(scores);

      expect(diff).toContain("code-reasoning:");
      expect(diff).toContain("grok: 9.3");
      expect(diff).toContain("deepseek: 7.9");
      expect(diff).toContain("↑");
      expect(diff).toContain("↓");
      expect(diff).toContain("asked 10, 90.0% answered");
    });

    it("says what it does not measure", () => {
      const diff = generateConfigDiff(scores);
      expect(diff).toContain("not answer quality");
      expect(diff).not.toMatch(/win rate/i);
    });

    it("shows unchanged for zero delta", () => {
      const diff = generateConfigDiff([
        { provider: "gemini", category: "audit", answerRate: 0.9, sampleCount: 20, currentStrength: 9.0, suggestedStrength: 9.0, delta: 0 },
      ]);
      expect(diff).toContain("unchanged");
    });
  });

  describe("runBanditUpdate", () => {
    it("produces a complete analysis result", () => {
      const legacy = makeRecord({ providers_used: ["grok"] });
      delete legacy.providers_failed;

      const records = [
        makeRecord({ providers_used: ["grok"] }),
        makeRecord({ providers_used: ["deepseek"], providers_failed: ["grok"] }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check" }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check" }),
        legacy,
      ];

      const result = runBanditUpdate(
        records,
        {
          "code-reasoning": { grok: 9.0, deepseek: 8.5, gemini: 8.0 },
          "quick-check": { deepseek: 9.5, grok: 7.0, gemini: 6.0 },
        },
        { windowDays: 30, alpha: 0.3 }
      );

      expect(result.totalRecordsAnalyzed).toBe(5);
      expect(result.recordsWithoutFailureData).toBe(1);
      expect(result.configDiff).toContain("provider_strengths");

      const grokCode = result.scores.find((s) => s.provider === "grok" && s.category === "code-reasoning");
      expect(grokCode!.answerRate).toBeCloseTo(0.5);

      const dsQuick = result.scores.find((s) => s.provider === "deepseek" && s.category === "quick-check");
      expect(dsQuick!.answerRate).toBe(1);
    });

    it("handles empty history", () => {
      const result = runBanditUpdate([], {}, { windowDays: 30, alpha: 0.3 });
      expect(result.totalRecordsAnalyzed).toBe(0);
      expect(result.recordsWithoutFailureData).toBe(0);
      expect(result.scores).toHaveLength(0);
    });
  });
});
