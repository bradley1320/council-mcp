import { describe, it, expect } from "vitest";
import { parseHistory, analyzeHistory } from "../../src/telemetry/history-analyzer.js";
import type { RoutingRecord } from "../../src/telemetry/history-schema.js";

function makeRecord(overrides: Partial<RoutingRecord> = {}): RoutingRecord {
  return {
    timestamp: "2026-02-27T10:00:00.000Z",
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

describe("HistoryAnalyzer", () => {
  describe("parseHistory", () => {
    it("should parse valid JSONL content", () => {
      const line1 = JSON.stringify(makeRecord());
      const line2 = JSON.stringify(makeRecord({ task_type: "audit" }));
      const records = parseHistory(`${line1}\n${line2}\n`);
      expect(records).toHaveLength(2);
    });

    it("should skip malformed lines", () => {
      const valid = JSON.stringify(makeRecord());
      const records = parseHistory(`${valid}\nnot json\n{"bad":"data"}\n`);
      expect(records).toHaveLength(1);
    });

    it("should handle empty input", () => {
      expect(parseHistory("")).toHaveLength(0);
      expect(parseHistory("\n\n")).toHaveLength(0);
    });
  });

  describe("analyzeHistory", () => {
    it("should return empty analysis for no records", () => {
      const result = analyzeHistory([]);
      expect(result.totalRecords).toBe(0);
      expect(result.dateRange).toBeNull();
    });

    it("should compute date range", () => {
      const records = [
        makeRecord({ timestamp: "2026-02-25T10:00:00.000Z" }),
        makeRecord({ timestamp: "2026-02-27T10:00:00.000Z" }),
        makeRecord({ timestamp: "2026-02-26T10:00:00.000Z" }),
      ];
      const result = analyzeHistory(records);
      expect(result.dateRange?.earliest).toBe("2026-02-25T10:00:00.000Z");
      expect(result.dateRange?.latest).toBe("2026-02-27T10:00:00.000Z");
    });

    it("should compute answer rates per provider per category", () => {
      const records = [
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning" }),
        makeRecord({ providers_used: ["grok"], task_type: "code-reasoning" }),
        makeRecord({ providers_used: ["deepseek"], providers_failed: ["grok"], task_type: "code-reasoning" }),
        makeRecord({ providers_used: ["deepseek"], task_type: "quick-check" }),
      ];
      const result = analyzeHistory(records);

      const grokCode = result.answerRates.find((w) => w.provider === "grok" && w.category === "code-reasoning");
      expect(grokCode).toBeDefined();
      expect(grokCode!.answerRate).toBeCloseTo(2 / 3);
      expect(grokCode!.asked).toBe(3);
      expect(grokCode!.answered).toBe(2);

      const dsQuick = result.answerRates.find((w) => w.provider === "deepseek" && w.category === "quick-check");
      expect(dsQuick).toBeDefined();
      expect(dsQuick!.answerRate).toBe(1);
    });

    it("leaves records without failure data out of answer rates", () => {
      // Without providers_failed a failure looks like never asking, so the
      // provider would read 100%. That record must not count at all.
      const legacy = makeRecord({ providers_used: ["grok"], success: false });
      delete legacy.providers_failed;

      const result = analyzeHistory([legacy]);
      expect(result.answerRates).toEqual([]);
      expect(result.recordsWithoutFailureData).toBe(1);
      expect(result.totalRecords).toBe(1);
    });

    it("should compute classifier statistics", () => {
      const records = [
        makeRecord({ classifier_method: "heuristic", classifier_confidence: 0.95 }),
        makeRecord({ classifier_method: "heuristic", classifier_confidence: 0.90 }),
        makeRecord({ classifier_method: "semantic", classifier_confidence: 0.85 }),
      ];
      const result = analyzeHistory(records);

      const heuristic = result.classifierStats.find((s) => s.method === "heuristic");
      expect(heuristic).toBeDefined();
      expect(heuristic!.count).toBe(2);
      expect(heuristic!.avgConfidence).toBeCloseTo(0.925);
      expect(heuristic!.percentage).toBeCloseTo(66.67, 0);

      const semantic = result.classifierStats.find((s) => s.method === "semantic");
      expect(semantic!.count).toBe(1);
    });

    it("should compute cost report", () => {
      const records = [
        makeRecord({ cost_usd: 0.01, selected_strategy: "single" }),
        makeRecord({ cost_usd: 0.05, selected_strategy: "consensus" }),
        makeRecord({ cost_usd: 0.02, selected_strategy: "single" }),
      ];
      const result = analyzeHistory(records);

      expect(result.costReport.totalCostUsd).toBeCloseTo(0.08);
      expect(result.costReport.totalRoutes).toBe(3);
      expect(result.costReport.avgCostPerRoute).toBeCloseTo(0.08 / 3);
      // Single routes would cost 3x if consensus: 0.01*2 + 0.02*2 = 0.06 extra
      expect(result.costReport.savingsUsd).toBeCloseTo(0.06);
    });

    it("should compute latency statistics", () => {
      const records = [
        makeRecord({ providers_used: ["grok"], latency_ms: 100 }),
        makeRecord({ providers_used: ["grok"], latency_ms: 200 }),
        makeRecord({ providers_used: ["grok"], latency_ms: 300 }),
        makeRecord({ providers_used: ["deepseek"], latency_ms: 50 }),
      ];
      const result = analyzeHistory(records);

      const grok = result.latencyStats.find((s) => s.provider === "grok");
      expect(grok).toBeDefined();
      expect(grok!.avg).toBe(200);
      expect(grok!.p50).toBe(200);
      expect(grok!.count).toBe(3);

      const ds = result.latencyStats.find((s) => s.provider === "deepseek");
      expect(ds!.avg).toBe(50);
    });
  });
});
