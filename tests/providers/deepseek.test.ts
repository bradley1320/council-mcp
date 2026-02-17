import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DeepSeekProvider } from "../../src/providers/deepseek.js";

describe("DeepSeekProvider", () => {
  let provider: DeepSeekProvider;
  const originalEnv = process.env;

  beforeEach(() => {
    provider = new DeepSeekProvider();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("should have the correct name", () => {
    expect(provider.name).toBe("deepseek");
  });

  describe("isAvailable", () => {
    it("should return true when Ollama is responding", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
      } as Response);

      const result = await provider.isAvailable();
      expect(result).toBe(true);
    });

    it("should return false when Ollama is not responding", async () => {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("Connection refused")
      );

      const result = await provider.isAvailable();
      expect(result).toBe(false);
    });

    it("should use custom host and port from env", async () => {
      process.env["OLLAMA_HOST"] = "192.168.1.100";
      process.env["OLLAMA_PORT"] = "9999";

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
      } as Response);

      await provider.isAvailable();
      expect(fetchSpy).toHaveBeenCalledWith(
        "http://192.168.1.100:9999",
        expect.anything()
      );
    });
  });

  describe("query", () => {
    it("should return a successful response", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ response: "DeepSeek response here" }),
      } as Response);

      const result = await provider.query("test prompt", 30000);
      expect(result.provider).toBe("deepseek");
      expect(result.status).toBe("success");
      expect(result.response).toBe("DeepSeek response here");
    });

    it("should return error on non-OK response", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => "Internal Server Error",
      } as Response);

      const result = await provider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("500");
    });

    it("should handle timeout via AbortError", async () => {
      const abortError = new DOMException("The operation was aborted", "AbortError");
      vi.spyOn(globalThis, "fetch").mockRejectedValue(abortError);

      const result = await provider.query("test prompt", 50);
      expect(result.status).toBe("timeout");
      expect(result.error).toContain("Timed out");
    });

    it("should handle connection refused", async () => {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("Connection refused")
      );

      const result = await provider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("Ollama not responding");
      expect(result.error).toContain("ollama serve");
    });

    it("should use custom model from env", async () => {
      process.env["OLLAMA_MODEL"] = "custom-model";
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ response: "ok" }),
      } as Response);

      await provider.query("test prompt", 30000);

      const callBody = JSON.parse(
        (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
      );
      expect(callBody.model).toBe("custom-model");
    });

    it("should send request with stream: false", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        json: async () => ({ response: "ok" }),
      } as Response);

      await provider.query("test prompt", 30000);

      const callBody = JSON.parse(
        (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
      );
      expect(callBody.stream).toBe(false);
    });
  });
});
