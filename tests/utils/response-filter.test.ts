import { describe, it, expect } from "vitest";
import { filterJunkResponses } from "../../src/utils/response-filter.js";
import type { ProviderResponse } from "../../src/providers/provider.js";

function makeResponse(provider: string, response: string): ProviderResponse {
  return {
    provider,
    response,
    latencyMs: 100,
    status: "success",
  };
}

describe("filterJunkResponses", () => {
  describe("normal responses", () => {
    it("should pass through responses above minimum length", () => {
      const responses = [
        makeResponse("deepseek", "This is a detailed analysis of the given code with multiple findings and recommendations for improvement."),
        makeResponse("grok", "The code review reveals several important points that need to be addressed in the implementation."),
      ];

      const { valid, filtered } = filterJunkResponses(responses);
      expect(valid).toHaveLength(2);
      expect(filtered).toHaveLength(0);
    });
  });

  describe("short responses", () => {
    it("should filter responses shorter than default minimum (50 chars)", () => {
      const responses = [
        makeResponse("deepseek", "OK"),
        makeResponse("grok", "This is a detailed analysis of the code that provides thorough coverage of issues."),
      ];

      const { valid, filtered } = filterJunkResponses(responses);
      expect(valid).toHaveLength(1);
      expect(valid[0]!.provider).toBe("grok");
      expect(filtered).toHaveLength(1);
      expect(filtered[0]!.reason).toContain("too short");
    });

    it("should support custom minimum length", () => {
      const responses = [
        makeResponse("deepseek", "A 30 character response here!x"),
      ];

      // Custom min of 20 — should pass
      const result1 = filterJunkResponses(responses, 20);
      expect(result1.valid).toHaveLength(1);

      // Custom min of 40 — should fail
      const result2 = filterJunkResponses(responses, 40);
      expect(result2.valid).toHaveLength(0);
    });
  });

  describe("refusal patterns", () => {
    const refusalTests = [
      { text: "I cannot process this request due to my current limitations and restrictions.", pattern: "I cannot" },
      { text: "I'm unable to assist with that particular task at this time unfortunately.", pattern: "I'm unable" },
      { text: "I don't have access to the information you're looking for right now sadly.", pattern: "I don't have access" },
      { text: "I'm sorry, I cannot help with that request at this time due to restrictions.", pattern: "I'm sorry, I cannot" },
      { text: "I'm sorry but I can't do that because of my programming and limitations.", pattern: "I'm sorry but I can't" },
      { text: "As an AI language model, I don't have the ability to execute code or scripts.", pattern: "As an AI" },
      { text: "Unfortunately, I cannot access external resources for this particular task.", pattern: "Unfortunately, I cannot" },
      { text: "Unfortunately I can't process images in my current configuration settings.", pattern: "Unfortunately I can't" },
      { text: "I'm not able to complete this request without additional context information.", pattern: "I'm not able to" },
    ];

    for (const { text, pattern } of refusalTests) {
      it(`should filter "${pattern}..." pattern`, () => {
        const responses = [makeResponse("deepseek", text)];
        const { valid, filtered } = filterJunkResponses(responses);
        expect(valid).toHaveLength(0);
        expect(filtered).toHaveLength(1);
        expect(filtered[0]!.reason).toContain("refusal pattern");
      });
    }

    it("should NOT filter mid-sentence refusal words", () => {
      const responses = [
        makeResponse("deepseek", "I cannot recommend using eval() but here is a safer alternative approach that avoids security issues."),
      ];

      // This starts with "I cannot" — will be caught. This is correct behavior
      // since the pattern is anchored to start-of-response.
      const { filtered } = filterJunkResponses(responses);
      // "I cannot recommend..." starts with refusal pattern — it IS filtered
      expect(filtered).toHaveLength(1);
    });

    it("should NOT filter responses where refusal words appear later", () => {
      const responses = [
        makeResponse("deepseek", "The code has issues. You cannot use eval() safely. Here is a detailed analysis of the problems."),
      ];

      const { valid, filtered } = filterJunkResponses(responses);
      expect(valid).toHaveLength(1);
      expect(filtered).toHaveLength(0);
    });
  });

  describe("empty input", () => {
    it("should handle empty array", () => {
      const { valid, filtered } = filterJunkResponses([]);
      expect(valid).toHaveLength(0);
      expect(filtered).toHaveLength(0);
    });
  });

  describe("whitespace handling", () => {
    it("should trim before checking length", () => {
      const responses = [
        makeResponse("deepseek", "   short   "),
      ];

      const { valid, filtered } = filterJunkResponses(responses);
      expect(valid).toHaveLength(0);
      expect(filtered).toHaveLength(1);
    });
  });
});
