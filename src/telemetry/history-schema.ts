/**
 * Zod schema for routing telemetry records.
 *
 * Every routing decision is logged as a RoutingRecord. Records are stored
 * in JSONL format (one JSON object per line) in data/routing_history.json.
 */
import { z } from "zod";

export const RoutingRecordSchema = z.object({
  timestamp: z.string(),                // ISO-8601
  prompt_hash: z.string(),              // SHA-256 of prompt (privacy — no raw prompts)
  input_tokens: z.number().int().nonnegative(),
  task_type: z.string(),
  classifier_method: z.enum(["heuristic", "semantic", "llm", "override", "fallback"]),
  classifier_confidence: z.number().min(0).max(1),
  selected_strategy: z.enum(["single", "consensus", "pipeline"]),
  providers_used: z.array(z.string()),
  fallback_triggered: z.boolean(),
  exploration_route: z.boolean(),
  human_approved: z.boolean().nullable(),   // true/false for gated ops, null for auto-approved
  latency_ms: z.number().nonnegative(),
  cost_usd: z.number().nonnegative(),
  success: z.boolean(),
  agreement_score: z.number().min(0).max(1).nullable(), // For consensus, null otherwise
  output_tokens: z.number().int().nonnegative(),
});

export type RoutingRecord = z.infer<typeof RoutingRecordSchema>;
