import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProviderRegistry } from "../../src/providers/registry.js";
import { Provider, ProviderResponse } from "../../src/providers/provider.js";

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
});
