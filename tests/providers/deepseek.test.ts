import { describe, it, expect } from "vitest";
import { DeepSeekProvider } from "../../src/providers/deepseek.js";

describe("DeepSeekProvider", () => {
  it("should have the correct name", () => {
    const provider = new DeepSeekProvider();
    expect(provider.name).toBe("deepseek");
  });
});
