import { describe, it, expect } from "vitest";
import { RoutingRecordSchema } from "../../src/telemetry/history-schema.js";

describe("RoutingRecordSchema", () => {
  const validRecord = {
    timestamp: "2026-02-27T10:00:00.000Z",
    prompt_hash: "abc123def456",
    input_tokens: 100,
    task_type: "code-reasoning",
    classifier_method: "semantic" as const,
    classifier_confidence: 0.91,
    selected_strategy: "single" as const,
    providers_used: ["grok"],
    fallback_triggered: false,
    exploration_route: false,
    human_approved: null,
    latency_ms: 35000,
    cost_usd: 0.002,
    success: true,
    agreement_score: null,
    output_tokens: 500,
  };

  it("should validate a correct record", () => {
    const result = RoutingRecordSchema.safeParse(validRecord);
    expect(result.success).toBe(true);
  });

  it("should accept all valid classifier methods", () => {
    for (const method of ["heuristic", "semantic", "llm", "override", "fallback"]) {
      const record = { ...validRecord, classifier_method: method };
      const result = RoutingRecordSchema.safeParse(record);
      expect(result.success).toBe(true);
    }
  });

  it("should accept all valid strategies", () => {
    for (const strategy of ["single", "consensus", "pipeline"]) {
      const record = { ...validRecord, selected_strategy: strategy };
      const result = RoutingRecordSchema.safeParse(record);
      expect(result.success).toBe(true);
    }
  });

  it("should accept human_approved as true, false, or null", () => {
    for (const val of [true, false, null]) {
      const record = { ...validRecord, human_approved: val };
      const result = RoutingRecordSchema.safeParse(record);
      expect(result.success).toBe(true);
    }
  });

  it("should accept agreement_score as number or null", () => {
    for (const val of [0.85, 0, 1, null]) {
      const record = { ...validRecord, agreement_score: val };
      const result = RoutingRecordSchema.safeParse(record);
      expect(result.success).toBe(true);
    }
  });

  it("should reject invalid classifier method", () => {
    const record = { ...validRecord, classifier_method: "invalid" };
    const result = RoutingRecordSchema.safeParse(record);
    expect(result.success).toBe(false);
  });

  it("should reject negative input_tokens", () => {
    const record = { ...validRecord, input_tokens: -1 };
    const result = RoutingRecordSchema.safeParse(record);
    expect(result.success).toBe(false);
  });

  it("should reject confidence > 1", () => {
    const record = { ...validRecord, classifier_confidence: 1.5 };
    const result = RoutingRecordSchema.safeParse(record);
    expect(result.success).toBe(false);
  });
});
