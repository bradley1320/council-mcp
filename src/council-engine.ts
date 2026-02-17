import { ProviderRegistry } from "./providers/registry.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { CouncilAuditInput } from "./schemas/input.js";
import { CouncilAuditOutput } from "./schemas/output.js";

export class CouncilEngine {
  private registry: ProviderRegistry;
  private analyzer: ConsensusAnalyzer;

  constructor(registry: ProviderRegistry, analyzer: ConsensusAnalyzer) {
    this.registry = registry;
    this.analyzer = analyzer;
  }

  async audit(input: CouncilAuditInput): Promise<CouncilAuditOutput> {
    // TODO: Phase 2 — fan-out, collect, analyze
    return {
      providers_queried: [],
      providers_responded: [],
      providers_failed: [],
      consensus: [],
      disagreements: [],
      recommendations: [],
      raw_responses: [],
      metadata: {
        total_latency_ms: 0,
        timestamp: new Date().toISOString(),
      },
    };
  }
}
