import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GrokProvider } from "../../src/providers/grok.js";

describe("GrokProvider", () => {
  let provider: GrokProvider;
  const originalEnv = process.env;

  beforeEach(() => {
    provider = new GrokProvider();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("should have the correct name", () => {
    expect(provider.name).toBe("grok");
  });

  describe("isAvailable", () => {
    it("should return true when XAI_API_KEY is set", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      const result = await provider.isAvailable();
      expect(result).toBe(true);
    });

    it("should return false when XAI_API_KEY is not set", async () => {
      delete process.env["XAI_API_KEY"];
      const result = await provider.isAvailable();
      expect(result).toBe(false);
    });

    it("should return false when XAI_API_KEY is empty", async () => {
      process.env["XAI_API_KEY"] = "";
      const result = await provider.isAvailable();
      expect(result).toBe(false);
    });
  });

  describe("query", () => {
    it("should return error when API key is not set", async () => {
      delete process.env["XAI_API_KEY"];
      const result = await provider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("XAI_API_KEY");
    });

    it("should return a successful response", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      const mockResponse = {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "Grok says hello" } }],
        }),
      };
      vi.spyOn(globalThis, "fetch").mockResolvedValue(mockResponse as Response);

      const result = await provider.query("test prompt", 30000);
      expect(result.provider).toBe("grok");
      expect(result.status).toBe("success");
      expect(result.response).toBe("Grok says hello");
    });

    it("should return error on non-OK response", async () => {
      process.env["XAI_API_KEY"] = "bad-key";
      const mockResponse = {
        ok: false,
        status: 401,
        text: async () => "Unauthorized",
      };
      vi.spyOn(globalThis, "fetch").mockResolvedValue(mockResponse as Response);

      const result = await provider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("401");
    });

    it("should handle timeout via AbortError", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      const abortError = new DOMException("The operation was aborted", "AbortError");
      vi.spyOn(globalThis, "fetch").mockRejectedValue(abortError);

      const result = await provider.query("test prompt", 50);
      expect(result.status).toBe("timeout");
      expect(result.error).toContain("Timed out");
    });

    it("should handle network errors", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"));

      const result = await provider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("Grok request failed");
    });

    it("should send correct request format", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: "ok" } }] }),
      } as Response);

      await provider.query("my prompt", 30000);

      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.x.ai/v1/chat/completions",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "Authorization": "Bearer test-key",
          }),
        })
      );

      const callBody = JSON.parse(
        (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
      );
      expect(callBody.messages[0].content).toBe("my prompt");
    });

    it("classifies a rejected key as blocked, so it reads differently from an outage", async () => {
      process.env["XAI_API_KEY"] = "revoked-key";
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => "invalid api key",
      } as Response);

      const result = await provider.query("test prompt", 30000);
      expect(result.readiness).toBe("blocked");
      expect(result.remedy).toContain("XAI_API_KEY");
    });
  });

  /**
   * A key being present in .env says nothing about xAI accepting it. This is
   * the same blindness that let a broken gemini report as available, and it
   * would apply here the moment a key is revoked or a quota runs out.
   */
  describe("checkHealth", () => {
    const okResponse = { ok: true, status: 200 } as Response;

    it("reports unavailable when no key is configured at all", async () => {
      delete process.env["XAI_API_KEY"];
      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(health.remedy).toContain("XAI_API_KEY");
    });

    it("presents the key rather than merely noting that one exists", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(okResponse);

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("ready");
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.x.ai/v1/models",
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
        })
      );
    });

    it("reports blocked when a configured key is rejected", async () => {
      process.env["XAI_API_KEY"] = "revoked-key";
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => "invalid api key",
      } as Response);

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.detail).toContain("invalid api key");
    });

    it("reports blocked on an exhausted quota", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => "rate limit exceeded",
      } as Response);

      expect((await provider.checkHealth()).readiness).toBe("blocked");
    });

    it("reports unavailable — not blocked — when xAI itself is erroring", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => "service unavailable",
      } as Response);

      expect((await provider.checkHealth()).readiness).toBe("unavailable");
    });

    it("reports unavailable when the network is the problem, and says so", async () => {
      process.env["XAI_API_KEY"] = "test-key";
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ENOTFOUND api.x.ai"));

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(health.remedy).toMatch(/network/i);
    });
  });
});
