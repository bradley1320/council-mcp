import { describe, it, expect } from "vitest";
import { ConsensusAnalyzer } from "../src/consensus-analyzer.js";

describe("ConsensusAnalyzer", () => {
  it("should create an instance", () => {
    const analyzer = new ConsensusAnalyzer();
    expect(analyzer).toBeDefined();
  });

  it("should return empty results for empty input", () => {
    const analyzer = new ConsensusAnalyzer();
    const result = analyzer.analyze([]);
    expect(result.consensus).toEqual([]);
    expect(result.disagreements).toEqual([]);
    expect(result.recommendations).toEqual([]);
  });
});
