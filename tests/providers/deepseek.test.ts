import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DeepSeekProvider } from "../../src/providers/deepseek.js";

describe("DeepSeekProvider", () => {
  let provider: DeepSeekProvider;
  const originalEnv = process.env;

  beforeEach(() => {
    provider = new DeepSeekProvider();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    delete process.env["DEEPSEEK_API_KEY"];
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("should have the correct name", () => {
    expect(provider.name).toBe("deepseek");
  });

  describe("Ollama mode (no API key)", () => {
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

      it("should call Ollama /api/generate endpoint", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({ response: "ok" }),
        } as Response);

        await provider.query("test prompt", 30000);

        expect(fetchSpy.mock.calls[0]![0]).toContain("/api/generate");
      });
    });
  });

  describe("Cloud API mode (with API key)", () => {
    beforeEach(() => {
      process.env["DEEPSEEK_API_KEY"] = "sk-test-key";
    });

    describe("isAvailable", () => {
      it("should return true when API key is set", async () => {
        const result = await provider.isAvailable();
        expect(result).toBe(true);
      });

      it("should not call Ollama when API key is set", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch");
        await provider.isAvailable();
        expect(fetchSpy).not.toHaveBeenCalled();
      });
    });

    describe("query", () => {
      it("should call DeepSeek cloud API", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({
            choices: [{ message: { content: "Cloud response" } }],
          }),
        } as Response);

        const result = await provider.query("test prompt", 30000);
        expect(result.status).toBe("success");
        expect(result.response).toBe("Cloud response");
        expect(fetchSpy.mock.calls[0]![0]).toBe(
          "https://api.deepseek.com/chat/completions"
        );
      });

      it("should send Authorization header with API key", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({
            choices: [{ message: { content: "ok" } }],
          }),
        } as Response);

        await provider.query("test prompt", 30000);

        const headers = (fetchSpy.mock.calls[0]![1] as RequestInit)
          .headers as Record<string, string>;
        expect(headers["Authorization"]).toBe("Bearer sk-test-key");
      });

      it("should use deepseek-chat as default cloud model", async () => {
        delete process.env["DEEPSEEK_MODEL"];
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({
            choices: [{ message: { content: "ok" } }],
          }),
        } as Response);

        await provider.query("test prompt", 30000);

        const callBody = JSON.parse(
          (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
        );
        expect(callBody.model).toBe("deepseek-chat");
      });

      it("should use DEEPSEEK_MODEL env override for cloud API", async () => {
        process.env["DEEPSEEK_MODEL"] = "deepseek-reasoner";
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({
            choices: [{ message: { content: "ok" } }],
          }),
        } as Response);

        await provider.query("test prompt", 30000);

        const callBody = JSON.parse(
          (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
        );
        expect(callBody.model).toBe("deepseek-reasoner");
      });

      it("should send messages in OpenAI format", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({
            choices: [{ message: { content: "ok" } }],
          }),
        } as Response);

        await provider.query("test prompt", 30000);

        const callBody = JSON.parse(
          (fetchSpy.mock.calls[0]![1] as RequestInit).body as string
        );
        expect(callBody.messages).toEqual([
          { role: "user", content: "test prompt" },
        ]);
      });

      it("should return error on non-OK response", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: false,
          status: 401,
          text: async () => "Unauthorized",
        } as Response);

        const result = await provider.query("test prompt", 30000);
        expect(result.status).toBe("error");
        expect(result.error).toContain("401");
        expect(result.error).toContain("DeepSeek API");
      });

      it("should handle timeout via AbortError", async () => {
        const abortError = new DOMException("The operation was aborted", "AbortError");
        vi.spyOn(globalThis, "fetch").mockRejectedValue(abortError);

        const result = await provider.query("test prompt", 50);
        expect(result.status).toBe("timeout");
        expect(result.error).toContain("Timed out");
      });

      it("should handle network errors", async () => {
        vi.spyOn(globalThis, "fetch").mockRejectedValue(
          new Error("Network error")
        );

        const result = await provider.query("test prompt", 30000);
        expect(result.status).toBe("error");
        expect(result.error).toContain("DeepSeek API request failed");
      });

      it("should handle empty choices gracefully", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => ({ choices: [] }),
        } as Response);

        const result = await provider.query("test prompt", 30000);
        expect(result.status).toBe("success");
        expect(result.response).toBe("");
      });
    });
  });

  /**
   * Cloud mode's cheap check is "is DEEPSEEK_API_KEY set?", which a revoked
   * key passes exactly as well as a working one. Ollama has no credentials,
   * so its equivalent question is whether the model is actually pulled — a
   * running server with no model is reachable and still cannot answer.
   */
  describe("checkHealth", () => {
    describe("cloud mode", () => {
      beforeEach(() => {
        process.env["DEEPSEEK_API_KEY"] = "test-key";
      });

      it("presents the key rather than merely noting that one exists", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          status: 200,
        } as Response);

        const health = await provider.checkHealth();
        expect(health.readiness).toBe("ready");
        expect(fetchSpy).toHaveBeenCalledWith(
          "https://api.deepseek.com/models",
          expect.objectContaining({
            headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
          })
        );
      });

      it("reports blocked when a configured key is rejected", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: false,
          status: 401,
          text: async () => "Authentication Fails",
        } as Response);

        const health = await provider.checkHealth();
        expect(health.readiness).toBe("blocked");
        expect(health.remedy).toContain("DEEPSEEK_API_KEY");
      });

      it("reports unavailable when DeepSeek itself is erroring", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: false,
          status: 500,
          text: async () => "internal error",
        } as Response);

        expect((await provider.checkHealth()).readiness).toBe("unavailable");
      });
    });

    describe("Ollama mode", () => {
      const tags = (names: string[]) =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ models: names.map((name) => ({ name })) }),
        }) as Response;

      it("reports ready when the configured model is pulled", async () => {
        process.env["OLLAMA_MODEL"] = "deepseek-r1:14b";
        vi.spyOn(globalThis, "fetch").mockResolvedValue(tags(["deepseek-r1:14b"]));

        expect((await provider.checkHealth()).readiness).toBe("ready");
      });

      it("resolves a bare model name against its tags, the way Ollama does", async () => {
        process.env["OLLAMA_MODEL"] = "deepseek-r1";
        vi.spyOn(globalThis, "fetch").mockResolvedValue(tags(["deepseek-r1:14b"]));

        expect((await provider.checkHealth()).readiness).toBe("ready");
      });

      it("reports blocked when the server runs but the model is missing", async () => {
        process.env["OLLAMA_MODEL"] = "deepseek-r1";
        vi.spyOn(globalThis, "fetch").mockResolvedValue(tags(["llama3:8b"]));

        const health = await provider.checkHealth();
        expect(health.readiness).toBe("blocked");
        expect(health.detail).toContain("llama3:8b");
        expect(health.remedy).toContain("ollama pull deepseek-r1");
      });

      it("does not invent a failure when the model list cannot be read", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({}),
        } as Response);

        expect((await provider.checkHealth()).readiness).toBe("ready");
      });

      it("reports unavailable when Ollama is not running", async () => {
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

        const health = await provider.checkHealth();
        expect(health.readiness).toBe("unavailable");
        expect(health.remedy).toContain("ollama serve");
      });
    });
  });
});
