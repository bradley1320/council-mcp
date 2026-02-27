import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { classifyWithLlm } from "../../src/router/llm-layer.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

// Helper to create a mock fetch that returns a DeepSeek-style response
function mockDeepSeekResponse(content: string, status = 200): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({
      choices: [{ message: { content } }],
    }),
    text: async () => content,
  }) as unknown as typeof fetch;
}

function mockFetchError(error: Error): typeof fetch {
  return vi.fn().mockRejectedValue(error) as unknown as typeof fetch;
}

describe("LlmLayer", () => {
  const originalEnv = process.env["DEEPSEEK_API_KEY"];

  beforeEach(() => {
    process.env["DEEPSEEK_API_KEY"] = "test-api-key";
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env["DEEPSEEK_API_KEY"] = originalEnv;
    } else {
      delete process.env["DEEPSEEK_API_KEY"];
    }
  });

  describe("correct JSON parsing", () => {
    it("should classify a valid JSON response", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "code-reasoning", "confidence": 0.92, "rationale": "Contains debugging request"}'
      );

      const result = await classifyWithLlm(config, "Debug this function", undefined, fetchFn);

      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("code-reasoning");
      expect(result!.confidence).toBe(0.92);
      expect(result!.classifierMethod).toBe("llm");
      expect(result!.rationale).toBe("Contains debugging request");
    });

    it("should handle JSON wrapped in markdown code blocks", async () => {
      const fetchFn = mockDeepSeekResponse(
        '```json\n{"task_type": "audit", "confidence": 0.85, "rationale": "Security review"}\n```'
      );

      const result = await classifyWithLlm(config, "Check for vulnerabilities", undefined, fetchFn);

      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("audit");
    });

    it("should handle JSON wrapped in plain code blocks", async () => {
      const fetchFn = mockDeepSeekResponse(
        '```\n{"task_type": "creative", "confidence": 0.80, "rationale": "Writing task"}\n```'
      );

      const result = await classifyWithLlm(config, "Write a story", undefined, fetchFn);

      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("creative");
    });

    it("should classify all 6 task types correctly", async () => {
      const categories = [
        "quick-check",
        "code-reasoning",
        "deep-research",
        "multimodal",
        "creative",
        "audit",
      ];

      for (const category of categories) {
        const fetchFn = mockDeepSeekResponse(
          JSON.stringify({ task_type: category, confidence: 0.90, rationale: "test" })
        );
        const result = await classifyWithLlm(config, "test", undefined, fetchFn);
        expect(result).not.toBeNull();
        expect(result!.taskType).toBe(category);
      }
    });

    it("should clamp confidence to 0-1 range", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 1.5, "rationale": "test"}'
      );

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).not.toBeNull();
      expect(result!.confidence).toBe(1.0);
    });
  });

  describe("malformed JSON fallback", () => {
    it("should return null for invalid JSON", async () => {
      const fetchFn = mockDeepSeekResponse("This is not JSON at all");

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null for JSON with unknown task_type", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "unknown-category", "confidence": 0.90, "rationale": "test"}'
      );

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null for JSON missing required fields", async () => {
      const fetchFn = mockDeepSeekResponse('{"task_type": "audit"}');

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null for empty response content", async () => {
      const fetchFn = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: "" } }] }),
      }) as unknown as typeof fetch;

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null for missing choices", async () => {
      const fetchFn = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({}),
      }) as unknown as typeof fetch;

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });
  });

  describe("API errors", () => {
    it("should return null on HTTP 429 (rate limit)", async () => {
      const fetchFn = mockDeepSeekResponse("Rate limited", 429);

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null on HTTP 500 (server error)", async () => {
      const fetchFn = mockDeepSeekResponse("Internal error", 500);

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null on network error", async () => {
      const fetchFn = mockFetchError(new Error("Network error"));

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null on timeout (AbortError)", async () => {
      const abortError = new Error("The operation was aborted");
      abortError.name = "AbortError";
      const fetchFn = mockFetchError(abortError);

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });

    it("should return null when DEEPSEEK_API_KEY is not set", async () => {
      delete process.env["DEEPSEEK_API_KEY"];

      const fetchFn = mockDeepSeekResponse('{"task_type": "audit", "confidence": 0.9, "rationale": "test"}');
      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();

      // fetch should NOT have been called
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });

  describe("confidence threshold", () => {
    it("should return result when confidence >= llm threshold (0.70)", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.70, "rationale": "Exactly at threshold"}'
      );

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("audit");
    });

    it("should return null when confidence < llm threshold (0.70)", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.69, "rationale": "Below threshold"}'
      );

      const result = await classifyWithLlm(config, "test", undefined, fetchFn);
      expect(result).toBeNull();
    });
  });

  describe("model selection", () => {
    it("should use deepseek-chat model (V3), not deepseek-reasoner (R1)", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.90, "rationale": "test"}'
      );

      await classifyWithLlm(config, "test", undefined, fetchFn);

      expect(fetchFn).toHaveBeenCalledTimes(1);
      const callArgs = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.model).toBe("deepseek-chat");
    });

    it("should send to the correct API endpoint", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.90, "rationale": "test"}'
      );

      await classifyWithLlm(config, "test", undefined, fetchFn);

      const callArgs = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[0]).toBe("https://api.deepseek.com/chat/completions");
    });

    it("should include API key in authorization header", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.90, "rationale": "test"}'
      );

      await classifyWithLlm(config, "test", undefined, fetchFn);

      const callArgs = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[1].headers.Authorization).toBe("Bearer test-api-key");
    });
  });

  describe("prompt handling", () => {
    it("should include the user prompt in the classification request", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.90, "rationale": "test"}'
      );

      await classifyWithLlm(config, "Check for XSS vulnerabilities", undefined, fetchFn);

      const callArgs = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(callArgs[1].body as string);
      const messageContent = body.messages[0].content;
      expect(messageContent).toContain("Check for XSS vulnerabilities");
    });

    it("should include context when provided", async () => {
      const fetchFn = mockDeepSeekResponse(
        '{"task_type": "audit", "confidence": 0.90, "rationale": "test"}'
      );

      await classifyWithLlm(config, "Review this", "function login() { ... }", fetchFn);

      const callArgs = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
      const body = JSON.parse(callArgs[1].body as string);
      const messageContent = body.messages[0].content;
      expect(messageContent).toContain("Review this");
      expect(messageContent).toContain("function login() { ... }");
    });
  });
});
