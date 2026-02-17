import { ProviderResponse } from "./providers/provider.js";
import { CouncilAuditOutput } from "./schemas/output.js";

export class ConsensusAnalyzer {
  analyze(responses: ProviderResponse[]): Pick<
    CouncilAuditOutput,
    "consensus" | "disagreements" | "recommendations"
  > {
    // TODO: Phase 3 — algorithmic consensus detection
    return {
      consensus: [],
      disagreements: [],
      recommendations: [],
    };
  }
}
