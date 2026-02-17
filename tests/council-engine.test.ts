import { describe, it, expect } from "vitest";
import { CouncilEngine } from "../src/council-engine.js";
import { ProviderRegistry } from "../src/providers/registry.js";
import { ConsensusAnalyzer } from "../src/consensus-analyzer.js";

describe("CouncilEngine", () => {
  it("should create an instance", () => {
    const registry = new ProviderRegistry();
    const analyzer = new ConsensusAnalyzer();
    const engine = new CouncilEngine(registry, analyzer);
    expect(engine).toBeDefined();
  });
});
