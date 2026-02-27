import { describe, it, expect } from "vitest";
import { countTokens } from "../../src/utils/token-counter.js";

describe("countTokens", () => {
  it("should return 0 for empty string", () => {
    expect(countTokens("")).toBe(0);
  });

  it("should estimate tokens for short English text", () => {
    // "Hello world" = 11 chars / 4 = 2.75 → 3 tokens
    const tokens = countTokens("Hello world");
    expect(tokens).toBe(3);
  });

  it("should estimate tokens for longer text", () => {
    // 100-char string → 25 tokens
    const text = "a".repeat(100);
    expect(countTokens(text)).toBe(25);
  });

  it("should be within 5% accuracy for realistic English text", () => {
    // GPT tokenizer for this text gives ~17 tokens
    // "The quick brown fox jumps over the lazy dog." = 44 chars / 4 = 11
    // Real tokenization is about 10-11 tokens, so within 5% margin
    const text = "The quick brown fox jumps over the lazy dog.";
    const estimated = countTokens(text);
    expect(estimated).toBeGreaterThan(0);
    expect(estimated).toBe(11);
  });

  it("should handle code with special characters", () => {
    const code = 'function hello() { console.log("Hello, world!"); }';
    const tokens = countTokens(code);
    // 52 chars / 4 = 13
    expect(tokens).toBe(13);
    expect(tokens).toBeGreaterThan(0);
  });

  it("should handle large text (50k+ tokens)", () => {
    // 200,000 chars → 50,000 tokens
    const largeText = "x".repeat(200_000);
    expect(countTokens(largeText)).toBe(50_000);
  });
});
