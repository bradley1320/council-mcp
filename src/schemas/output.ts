import { z } from "zod";

export const CouncilAuditOutput = z.object({
  providers_queried: z.array(z.string()),
  providers_responded: z.array(z.string()),
  providers_failed: z.array(z.object({
    provider: z.string(),
    reason: z.string(),
  })),
  consensus: z.array(z.string()).describe(
    "Points that 2+ providers agree on"
  ),
  disagreements: z.array(z.object({
    topic: z.string(),
    positions: z.record(z.string(), z.string()),
  })).describe(
    "Points where providers give conflicting advice"
  ),
  recommendations: z.array(z.object({
    provider: z.string(),
    recommendation: z.string(),
  })).describe(
    "Individual recommendations that didn't reach consensus"
  ),
  raw_responses: z.array(z.object({
    provider: z.string(),
    response: z.string(),
    latencyMs: z.number(),
  })).describe(
    "Full unprocessed responses for reference"
  ),
  metadata: z.object({
    total_latency_ms: z.number(),
    timestamp: z.string(),
  }),
  filtered_responses: z.array(z.object({
    provider: z.string(),
    reason: z.string(),
  })).optional().describe(
    "Responses that were filtered out before consensus analysis"
  ),
  degraded: z.boolean().optional().describe(
    "True if fewer than min_providers returned valid responses"
  ),
  degraded_reason: z.string().optional().describe(
    "Explanation of why the result is degraded"
  ),
  claude_analysis: z.string().optional().describe(
    "Claude Code's analysis that participated in consensus scoring"
  ),
});

export type CouncilAuditOutput = z.infer<typeof CouncilAuditOutput>;
