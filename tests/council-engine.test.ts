import { describe, it, expect, vi, beforeEach } from "vitest";
import { CouncilEngine } from "../src/council-engine.js";
import { ProviderRegistry } from "../src/providers/registry.js";
import { ConsensusAnalyzer } from "../src/consensus-analyzer.js";
import { Provider, ProviderResponse } from "../src/providers/provider.js";

function createMockProvider(
  name: string,
  available: boolean,
  queryResult?: Partial<ProviderResponse>,
  queryDelay = 0
): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(available),
    query: vi.fn().mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                provider: name,
                response: `Response from ${name}: This is a detailed analysis of the given prompt with thorough reasoning`,
                latencyMs: queryDelay || 50,
                status: "success" as const,
                ...queryResult,
              }),
            queryDelay
          )
        )
    ),
  };
}

describe("CouncilEngine", () => {
  let registry: ProviderRegistry;
  let analyzer: ConsensusAnalyzer;
  let engine: CouncilEngine;

  beforeEach(() => {
    registry = new ProviderRegistry();
    analyzer = new ConsensusAnalyzer();
    engine = new CouncilEngine(registry, analyzer);
    vi.restoreAllMocks();
  });

  it("should create an instance", () => {
    expect(engine).toBeDefined();
  });

  describe("all providers succeed", () => {
    it("should fan out to all available providers and collect responses", async () => {
      const gemini = createMockProvider("gemini", true);
      const grok = createMockProvider("grok", true);
      const deepseek = createMockProvider("deepseek", true);

      registry.register(gemini);
      registry.register(grok);
      registry.register(deepseek);

      const result = await engine.audit({
        brief: "Review this code",
        focus: "general",
      });

      expect(result.providers_queried).toEqual(["gemini", "grok", "deepseek"]);
      expect(result.providers_responded).toEqual(["gemini", "grok", "deepseek"]);
      expect(result.providers_failed).toEqual([]);
      expect(result.raw_responses).toHaveLength(3);
      expect(result.metadata.total_latency_ms).toBeGreaterThanOrEqual(0);
      expect(result.metadata.timestamp).toBeTruthy();
    });

    it("should include raw response data", async () => {
      const gemini = createMockProvider("gemini", true, {
        response: "Gemini says: looks good with solid architecture and well-structured code throughout",
        latencyMs: 100,
      });
      registry.register(gemini);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.raw_responses[0]).toEqual({
        provider: "gemini",
        response: "Gemini says: looks good with solid architecture and well-structured code throughout",
        latencyMs: 100,
      });
    });
  });

  describe("one provider fails", () => {
    it("should still return results from successful providers", async () => {
      const gemini = createMockProvider("gemini", true);
      const grok = createMockProvider("grok", true, {
        status: "error",
        error: "API key invalid",
        response: "",
      });
      const deepseek = createMockProvider("deepseek", true);

      registry.register(gemini);
      registry.register(grok);
      registry.register(deepseek);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.providers_queried).toEqual(["gemini", "grok", "deepseek"]);
      expect(result.providers_responded).toEqual(["gemini", "deepseek"]);
      expect(result.providers_failed).toEqual([
        { provider: "grok", reason: "API key invalid" },
      ]);
      expect(result.raw_responses).toHaveLength(2);
    });
  });

  describe("all providers fail", () => {
    it("should return empty results with failure info", async () => {
      const gemini = createMockProvider("gemini", true, {
        status: "error",
        error: "CLI not found",
        response: "",
      });
      const grok = createMockProvider("grok", true, {
        status: "error",
        error: "API down",
        response: "",
      });

      registry.register(gemini);
      registry.register(grok);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.providers_responded).toEqual([]);
      expect(result.providers_failed).toHaveLength(2);
      expect(result.raw_responses).toEqual([]);
      expect(result.consensus).toEqual([]);
    });
  });

  describe("no providers available", () => {
    it("should return a meaningful error when no providers are available", async () => {
      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.providers_queried).toEqual([]);
      expect(result.providers_failed).toHaveLength(1);
      expect(result.providers_failed[0]!.reason).toContain("All providers failed");
    });
  });

  describe("timeout handling", () => {
    it("should handle provider timeout without blocking others", async () => {
      const fast = createMockProvider("gemini", true, {
        response: "Fast response: This is a thorough analysis covering all key aspects of the review",
      });
      const slow = createMockProvider("grok", true, {
        status: "timeout",
        error: "Timed out after 120000ms",
        response: "",
      });

      registry.register(fast);
      registry.register(slow);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.providers_responded).toEqual(["gemini"]);
      expect(result.providers_failed).toEqual([
        { provider: "grok", reason: "Timed out after 120000ms" },
      ]);
    });
  });

  describe("provider rejection", () => {
    it("should handle promise rejections from providers", async () => {
      const good = createMockProvider("gemini", true);
      const bad: Provider = {
        name: "grok",
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockRejectedValue(new Error("Network failure")),
      };

      registry.register(good);
      registry.register(bad);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
      });

      expect(result.providers_responded).toEqual(["gemini"]);
      expect(result.providers_failed).toEqual([
        { provider: "grok", reason: "Network failure" },
      ]);
    });
  });

  describe("provider filtering", () => {
    it("should only query requested providers", async () => {
      const gemini = createMockProvider("gemini", true);
      const grok = createMockProvider("grok", true);
      const deepseek = createMockProvider("deepseek", true);

      registry.register(gemini);
      registry.register(grok);
      registry.register(deepseek);

      const result = await engine.audit({
        brief: "Review this",
        focus: "general",
        providers: ["gemini", "deepseek"],
      });

      expect(result.providers_queried).toEqual(["gemini", "deepseek"]);
      expect(grok.query).not.toHaveBeenCalled();
    });
  });

  describe("focus framing", () => {
    it("should include security framing for security focus", async () => {
      const provider = createMockProvider("gemini", true);
      registry.register(provider);

      await engine.audit({
        brief: "Check this auth code",
        focus: "security",
      });

      const prompt = (provider.query as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      expect(prompt).toContain("security");
      expect(prompt).toContain("Check this auth code");
    });

    it("should include architecture framing for architecture focus", async () => {
      const provider = createMockProvider("gemini", true);
      registry.register(provider);

      await engine.audit({
        brief: "Review module structure",
        focus: "architecture",
      });

      const prompt = (provider.query as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      expect(prompt).toContain("architectural");
    });
  });

  describe("parallel execution", () => {
    it("should dispatch to all providers in parallel (not sequentially)", async () => {
      const startTimes: number[] = [];
      const makeProvider = (name: string): Provider => ({
        name,
        isAvailable: vi.fn().mockResolvedValue(true),
        query: vi.fn().mockImplementation(async () => {
          startTimes.push(Date.now());
          await new Promise((r) => setTimeout(r, 50));
          return {
            provider: name,
            response: `Response from ${name}`,
            latencyMs: 50,
            status: "success" as const,
          };
        }),
      });

      registry.register(makeProvider("gemini"));
      registry.register(makeProvider("grok"));
      registry.register(makeProvider("deepseek"));

      const start = Date.now();
      await engine.audit({ brief: "test", focus: "general" });
      const elapsed = Date.now() - start;

      // If sequential, would take ~150ms. Parallel should be ~50ms (+overhead).
      // Use generous threshold to avoid flaky tests.
      expect(elapsed).toBeLessThan(200);

      // All queries should start within a few ms of each other
      const maxDiff = Math.max(...startTimes) - Math.min(...startTimes);
      expect(maxDiff).toBeLessThan(30);
    });
  });

  /**
   * An audit that quietly ran on two members looked identical to one that ran
   * on three. The provider that was dropped, and why, has to reach the caller.
   */
  describe("reporting providers that never got queried", () => {
    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("names a skipped provider and the reason in providers_failed", async () => {
      registry.register(createMockProvider("grok", true));
      registry.register(createMockProvider("gemini", true));
      registry.noteQueryOutcome({
        provider: "gemini",
        response: "",
        latencyMs: 5,
        status: "error",
        error: "IneligibleTierError: client no longer supported",
        readiness: "blocked",
        remedy: "Re-authenticate the CLI.",
      });

      const result = await engine.audit({ brief: "test", focus: "general" });

      expect(result.providers_queried).toEqual(["grok"]);
      const skipped = result.providers_failed.find((f) => f.provider === "gemini");
      expect(skipped?.reason).toContain("IneligibleTierError");
      expect(skipped?.reason).toContain("Re-authenticate the CLI.");
    });

    it("does not report providers the caller did not ask for", async () => {
      registry.register(createMockProvider("grok", true));
      registry.register(createMockProvider("gemini", true));
      registry.noteQueryOutcome({
        provider: "gemini",
        response: "",
        latencyMs: 5,
        status: "error",
        readiness: "blocked",
        error: "blocked",
      });

      const result = await engine.audit({
        brief: "test",
        focus: "general",
        providers: ["grok"],
      });

      expect(result.providers_failed).toHaveLength(0);
    });

    it("explains an empty council instead of returning a generic failure", async () => {
      registry.register(createMockProvider("gemini", true));
      registry.noteQueryOutcome({
        provider: "gemini",
        response: "",
        latencyMs: 5,
        status: "error",
        error: "IneligibleTierError",
        readiness: "blocked",
        remedy: "Re-authenticate the CLI.",
      });

      const result = await engine.audit({ brief: "test", focus: "general" });

      expect(result.providers_responded).toHaveLength(0);
      expect(result.providers_failed[0]!.reason).toContain("IneligibleTierError");
      expect(result.providers_failed[0]!.reason).not.toContain("Check provider availability");
    });

    it("attaches the remedy when a queried provider fails mid-audit", async () => {
      registry.register(
        createMockProvider("gemini", true, {
          status: "error",
          error: "IneligibleTierError",
          readiness: "blocked",
          remedy: "Re-authenticate the CLI.",
        })
      );

      const result = await engine.audit({ brief: "test", focus: "general" });

      expect(result.providers_failed[0]!.reason).toContain("Re-authenticate the CLI.");
    });
  });
});
