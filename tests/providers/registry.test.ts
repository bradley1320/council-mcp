import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProviderRegistry } from "../../src/providers/registry.js";
import {
  Provider,
  ProviderReadiness,
  ProviderResponse,
} from "../../src/providers/provider.js";

function createMockProvider(
  name: string,
  available: boolean,
  response?: Partial<ProviderResponse>
): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(available),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: `Response from ${name}`,
      latencyMs: 100,
      status: "success" as const,
      ...response,
    }),
  };
}

describe("ProviderRegistry", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    registry = new ProviderRegistry();
    vi.restoreAllMocks();
  });

  it("should start with no providers", () => {
    expect(registry.getAllProviders()).toEqual([]);
  });

  it("should register providers", () => {
    const provider = createMockProvider("test", true);
    registry.register(provider);
    expect(registry.getAllProviders()).toHaveLength(1);
    expect(registry.getAllProviders()[0]!.name).toBe("test");
  });

  it("should return only available providers", async () => {
    const available = createMockProvider("available", true);
    const unavailable = createMockProvider("unavailable", false);
    registry.register(available);
    registry.register(unavailable);

    const result = await registry.getAvailableProviders();
    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe("available");
  });

  it("should return all available providers", async () => {
    const p1 = createMockProvider("p1", true);
    const p2 = createMockProvider("p2", true);
    const p3 = createMockProvider("p3", true);
    registry.register(p1);
    registry.register(p2);
    registry.register(p3);

    const result = await registry.getAvailableProviders();
    expect(result).toHaveLength(3);
  });

  it("should handle isAvailable() throwing an error gracefully", async () => {
    const flakyProvider: Provider = {
      name: "flaky",
      isAvailable: vi.fn().mockRejectedValue(new Error("check failed")),
      query: vi.fn(),
    };
    registry.register(flakyProvider);

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await registry.getAvailableProviders();
    expect(result).toHaveLength(0);
    consoleSpy.mockRestore();
  });

  it("should log warnings for unavailable providers", async () => {
    const unavailable = createMockProvider("down", false);
    registry.register(unavailable);

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await registry.getAvailableProviders();
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("should return a defensive copy from getAllProviders", () => {
    const provider = createMockProvider("test", true);
    registry.register(provider);
    const all = registry.getAllProviders();
    all.pop();
    expect(registry.getAllProviders()).toHaveLength(1);
  });

  /**
   * The registry used to answer one question — "is it available?" — with a
   * boolean it got from a check that never authenticated, and drop the reason
   * for any "no" into a console warning nobody reads. Both halves of that are
   * what let a provider fail 100% of calls while status reported it healthy.
   */
  describe("health reporting", () => {
    function createProbedProvider(
      name: string,
      readiness: ProviderReadiness,
      detail = "probe result"
    ): Provider {
      return {
        ...createMockProvider(name, readiness === "ready"),
        checkHealth: vi.fn().mockResolvedValue({
          provider: name,
          readiness,
          detail,
          remedy: "do the thing",
          probeLatencyMs: 1,
          checkedAt: Date.now(),
        }),
      };
    }

    it("prefers a provider's live probe over its cheap check", async () => {
      // The whole point: the cheap check says yes, the probe says no.
      const provider = createProbedProvider("gemini", "blocked", "IneligibleTierError");
      provider.isAvailable = vi.fn().mockResolvedValue(true);
      registry.register(provider);

      const health = await registry.checkAll({ force: true });
      expect(health[0]!.readiness).toBe("blocked");
      expect(provider.checkHealth).toHaveBeenCalled();
    });

    it("falls back to the cheap check for a provider with no probe", async () => {
      registry.register(createMockProvider("legacy", true));

      const health = await registry.checkAll({ force: true });
      expect(health[0]!.readiness).toBe("ready");
      expect(health[0]!.detail).toMatch(/unverified/i);
    });

    it("survives a probe that throws, and says which provider it was", async () => {
      const provider = createMockProvider("flaky", true);
      provider.checkHealth = vi.fn().mockRejectedValue(new Error("probe exploded"));
      registry.register(provider);

      const health = await registry.checkAll({ force: true });
      expect(health[0]!.readiness).toBe("unavailable");
      expect(health[0]!.detail).toContain("probe exploded");
    });

    it("reports why a provider was left out instead of dropping it silently", async () => {
      registry.register(createProbedProvider("gemini", "blocked", "IneligibleTierError"));
      registry.register(createProbedProvider("grok", "ready"));
      await registry.checkAll({ force: true });

      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { available, skipped } = await registry.resolveProviders();
      consoleSpy.mockRestore();

      expect(available.map((p) => p.name)).toEqual(["grok"]);
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.provider).toBe("gemini");
      expect(skipped[0]!.detail).toContain("IneligibleTierError");
      expect(skipped[0]!.remedy).toBe("do the thing");
    });

    it("reuses a fresh probe result rather than re-probing on the hot path", async () => {
      const provider = createProbedProvider("grok", "ready");
      registry.register(provider);

      await registry.checkAll({ force: true });
      await registry.checkAll();

      expect(provider.checkHealth).toHaveBeenCalledTimes(1);
    });

    it("re-probes once a cached result has aged out", async () => {
      const shortLived = new ProviderRegistry({ healthTtlMs: 0 });
      const provider = createProbedProvider("grok", "ready");
      shortLived.register(provider);

      await shortLived.checkAll();
      await shortLived.checkAll();

      expect(provider.checkHealth).toHaveBeenCalledTimes(2);
    });

    it("does not cache the cheap check — 'the binary starts' is not a finding", async () => {
      const provider = createMockProvider("legacy", true);
      registry.register(provider);

      await registry.resolveProviders();
      expect(registry.getCachedHealth()).toHaveLength(0);
    });

    it("learns from a real query and stops routing to a provider that refused", async () => {
      const provider = createMockProvider("gemini", true);
      registry.register(provider);

      registry.noteQueryOutcome({
        provider: "gemini",
        response: "",
        latencyMs: 5,
        status: "error",
        error: "IneligibleTierError",
        readiness: "blocked",
        remedy: "re-authenticate",
      });

      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { available, skipped } = await registry.resolveProviders();
      consoleSpy.mockRestore();

      expect(available).toHaveLength(0);
      expect(skipped[0]!.remedy).toBe("re-authenticate");
    });

    it("ignores a timeout, which says nothing durable about credentials", async () => {
      registry.register(createMockProvider("grok", true));
      registry.noteQueryOutcome({
        provider: "grok",
        response: "",
        latencyMs: 5,
        status: "timeout",
        error: "Timed out",
      });

      expect(registry.getCachedHealth()).toHaveLength(0);
    });

    it("lets a later success clear an earlier refusal", async () => {
      registry.register(createMockProvider("gemini", true));
      registry.noteQueryOutcome({
        provider: "gemini",
        response: "",
        latencyMs: 5,
        status: "error",
        readiness: "blocked",
        error: "nope",
      });
      registry.noteQueryOutcome({
        provider: "gemini",
        response: "hi",
        latencyMs: 5,
        status: "success",
      });

      expect((await registry.resolveProviders()).available).toHaveLength(1);
    });
  });
});
