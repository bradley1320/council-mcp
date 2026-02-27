import { describe, it, expect } from "vitest";
import { VectorIndex, cosineSimilarity } from "../../src/embeddings/vector-index.js";

describe("cosineSimilarity", () => {
  it("should return 1.0 for identical vectors", () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1.0, 5);
  });

  it("should return 0 for orthogonal vectors", () => {
    expect(cosineSimilarity([1, 0, 0], [0, 1, 0])).toBeCloseTo(0, 5);
  });

  it("should return -1 for opposite vectors", () => {
    expect(cosineSimilarity([1, 0, 0], [-1, 0, 0])).toBeCloseTo(-1.0, 5);
  });

  it("should handle non-unit vectors", () => {
    // [3, 4] and [6, 8] are the same direction
    expect(cosineSimilarity([3, 4], [6, 8])).toBeCloseTo(1.0, 5);
  });

  it("should return 0 for zero vectors", () => {
    expect(cosineSimilarity([0, 0, 0], [1, 2, 3])).toBe(0);
  });

  it("should throw on dimension mismatch", () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow("dimension mismatch");
  });
});

describe("VectorIndex", () => {
  it("should start empty", () => {
    const index = new VectorIndex();
    expect(index.size).toBe(0);
  });

  it("should add entries and track size", () => {
    const index = new VectorIndex();
    index.addEntry("quick-check", [1, 0, 0], "test prompt");
    expect(index.size).toBe(1);
  });

  it("should find closest category", () => {
    const index = new VectorIndex();
    // quick-check vectors point in x direction
    index.addEntry("quick-check", [1, 0, 0], "quick 1");
    index.addEntry("quick-check", [0.9, 0.1, 0], "quick 2");
    // code-reasoning vectors point in y direction
    index.addEntry("code-reasoning", [0, 1, 0], "code 1");
    index.addEntry("code-reasoning", [0.1, 0.9, 0], "code 2");

    // Query in x direction should match quick-check
    const results = index.findClosest([0.95, 0.05, 0]);
    expect(results[0].category).toBe("quick-check");
    expect(results[0].similarity).toBeGreaterThan(0.9);

    // Query in y direction should match code-reasoning
    const results2 = index.findClosest([0.05, 0.95, 0]);
    expect(results2[0].category).toBe("code-reasoning");
    expect(results2[0].similarity).toBeGreaterThan(0.9);
  });

  it("should return results sorted by descending similarity", () => {
    const index = new VectorIndex();
    index.addEntry("quick-check", [1, 0, 0], "q");
    index.addEntry("code-reasoning", [0, 1, 0], "c");
    index.addEntry("audit", [0, 0, 1], "a");

    const results = index.findClosest([0.1, 0.8, 0.1]);
    expect(results[0].category).toBe("code-reasoning");
    for (let i = 1; i < results.length; i++) {
      expect(results[i].similarity).toBeLessThanOrEqual(results[i - 1].similarity);
    }
  });

  it("should load from JSON", () => {
    const index = new VectorIndex();
    index.loadFromJson([
      { category: "audit", vector: [1, 0], label: "test" },
      { category: "creative", vector: [0, 1], label: "test2" },
    ]);
    expect(index.size).toBe(2);
  });

  it("should return empty array for empty index", () => {
    const index = new VectorIndex();
    const results = index.findClosest([1, 0, 0]);
    expect(results).toEqual([]);
  });
});
