import { describe, it, expect } from "vitest";
import { GrokProvider } from "../../src/providers/grok.js";

describe("GrokProvider", () => {
  it("should have the correct name", () => {
    const provider = new GrokProvider();
    expect(provider.name).toBe("grok");
  });
});
