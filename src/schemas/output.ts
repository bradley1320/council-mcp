import { z } from "zod";

export const CouncilAuditOutput = z.object({
  providers_queried: z.array(z.string()),
  providers_responded: z.array(z.string()),
  providers_failed: z.array(z.object({
    provider: z.string(),
    reason: z.string(),
  })),
  consensus: z.array(z.string()).describe(
    "Sentences whose key words overlap (Jaccard >= 0.3) across 2+ providers. Shared wording, not verified agreement"
  ),
  disagreements: z.array(z.object({
    topic: z.string(),
    positions: z.record(z.string(), z.string()),
  })).describe(
    "Overlapping sentences where one side has more negation words (not, avoid, instead, but...). A wording signal, not verified conflict"
  ),
  recommendations: z.array(z.object({
    provider: z.string(),
    recommendation: z.string(),
  })).describe(
    "Sentences that did not overlap with any other provider's"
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
    "Responses dropped as junk (too short, refusal boilerplate) before the overlap grouping"
  ),
  degraded: z.boolean().optional().describe(
    "True if fewer than min_providers returned valid responses"
  ),
  degraded_reason: z.string().optional().describe(
    "Explanation of why the result is degraded"
  ),
  claude_analysis: z.string().optional().describe(
    "Claude Code's analysis, as passed in; it is also grouped with the provider answers"
  ),
});

export type CouncilAuditOutput = z.infer<typeof CouncilAuditOutput>;
