import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, existsSync, unlinkSync, rmdirSync } from "fs";
import { resolve } from "path";
import { tmpdir } from "os";
import {
  buildRecord,
  logRecord,
  hashPrompt,
  setHistoryPath,
  resetHistoryPath,
  getHistoryPath,
} from "../../src/telemetry/history-logger.js";
import { RoutingRecordSchema } from "../../src/telemetry/history-schema.js";

describe("HistoryLogger", () => {
  const tmpPath = resolve(tmpdir(), `council-test-${Date.now()}`, "history.json");

  beforeEach(() => {
    setHistoryPath(tmpPath);
  });

  afterEach(() => {
    resetHistoryPath();
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
      const dir = resolve(tmpPath, "..");
      if (existsSync(dir)) rmdirSync(dir);
    } catch { /* ignore cleanup errors */ }
  });

  describe("getHistoryPath", () => {
    const realHistory = resolve(__dirname, "..", "..", "data", "routing_history.json");

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("never points the suite at the real history file", () => {
      // Every run used to append its mocked routes to data/routing_history.json.
      resetHistoryPath();
      expect(getHistoryPath()).not.toBe(realHistory);
    });

    it("honours COUNCIL_HISTORY_PATH", () => {
      resetHistoryPath();
      vi.stubEnv("COUNCIL_HISTORY_PATH", "/somewhere/else.jsonl");
      expect(getHistoryPath()).toBe("/somewhere/else.jsonl");
    });

    it("lets setHistoryPath outrank the environment", () => {
      vi.stubEnv("COUNCIL_HISTORY_PATH", "/somewhere/else.jsonl");
      expect(getHistoryPath()).toBe(tmpPath);
    });

    it("falls back to data/routing_history.json when nothing is set", () => {
      resetHistoryPath();
      vi.stubEnv("COUNCIL_HISTORY_PATH", "");
      expect(getHistoryPath()).toBe(realHistory);
    });
  });

  describe("hashPrompt", () => {
    it("should produce a SHA-256 hex string", () => {
      const hash = hashPrompt("test prompt");
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it("should produce different hashes for different prompts", () => {
      const h1 = hashPrompt("prompt A");
      const h2 = hashPrompt("prompt B");
      expect(h1).not.toBe(h2);
    });

    it("should produce the same hash for the same prompt", () => {
      const h1 = hashPrompt("same");
      const h2 = hashPrompt("same");
      expect(h1).toBe(h2);
    });
  });

  describe("buildRecord", () => {
    it("should create a valid RoutingRecord", () => {
      const record = buildRecord({
        prompt: "test prompt",
        taskType: "code-reasoning",
        classifierMethod: "semantic",
        classifierConfidence: 0.91,
        strategy: "single",
        providersFailed: [],
        providersUsed: ["grok"],
        fallbackTriggered: false,
        explorationRoute: false,
        humanApproved: null,
        latencyMs: 35000,
        costUsd: 0.002,
        success: true,
        agreementScore: null,
        responseText: "The response text here",
      });

      const result = RoutingRecordSchema.safeParse(record);
      expect(result.success).toBe(true);
      expect(record.prompt_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(record.input_tokens).toBeGreaterThan(0);
      expect(record.output_tokens).toBeGreaterThan(0);
      expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });

  describe("logRecord", () => {
    it("should write a record to JSONL file", () => {
      const record = buildRecord({
        prompt: "test",
        taskType: "quick-check",
        classifierMethod: "heuristic",
        classifierConfidence: 0.95,
        strategy: "single",
        providersFailed: [],
        providersUsed: ["deepseek"],
        fallbackTriggered: false,
        explorationRoute: false,
        humanApproved: null,
        latencyMs: 100,
        costUsd: 0,
        success: true,
        agreementScore: null,
        responseText: "ok",
      });

      logRecord(record);

      expect(existsSync(tmpPath)).toBe(true);
      const content = readFileSync(tmpPath, "utf8");
      const lines = content.trim().split("\n");
      expect(lines).toHaveLength(1);

      const parsed = JSON.parse(lines[0]);
      expect(parsed.task_type).toBe("quick-check");
    });

    it("should append multiple records", () => {
      for (let i = 0; i < 3; i++) {
        logRecord(buildRecord({
          prompt: `test ${i}`,
          taskType: "quick-check",
          classifierMethod: "heuristic",
          classifierConfidence: 0.95,
          strategy: "single",
          providersFailed: [],
          providersUsed: ["deepseek"],
          fallbackTriggered: false,
          explorationRoute: false,
          humanApproved: null,
          latencyMs: 100,
          costUsd: 0,
          success: true,
          agreementScore: null,
          responseText: "ok",
        }));
      }

      const content = readFileSync(tmpPath, "utf8");
      const lines = content.trim().split("\n");
      expect(lines).toHaveLength(3);
    });

    it("should not throw on logging failure", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Force Zod validation error by passing an invalid record (confidence > 1)
      const invalidRecord = {
        ...buildRecord({
          prompt: "test",
          taskType: "quick-check",
          classifierMethod: "heuristic",
          classifierConfidence: 0.95,
          strategy: "single",
          providersFailed: [],
          providersUsed: ["deepseek"],
          fallbackTriggered: false,
          explorationRoute: false,
          humanApproved: null,
          latencyMs: 100,
          costUsd: 0,
          success: true,
          agreementScore: null,
          responseText: "ok",
        }),
        classifier_confidence: 999, // Invalid: max is 1
      };

      // logRecord should catch the error and warn, never throw
      expect(() => {
        logRecord(invalidRecord as any);
      }).not.toThrow();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("[council] Failed to log routing record:"),
        expect.any(String)
      );

      warnSpy.mockRestore();
    });
  });
});
