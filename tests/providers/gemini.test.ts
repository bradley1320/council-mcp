import { describe, it, expect } from "vitest";
import { GeminiProvider } from "../../src/providers/gemini.js";

describe("GeminiProvider", () => {
  it("should have the correct name", () => {
    const provider = new GeminiProvider();
    expect(provider.name).toBe("gemini");
  });
});
