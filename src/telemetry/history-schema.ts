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
  providers_used: z.array(z.string()),  // Providers that returned a usable answer
  // Providers that were asked and returned no usable answer: an error, a
  // timeout, an open circuit breaker, or a reply the junk filter dropped.
  // Absent on records written before failures were tracked; answer rates
  // skip those, because without it a failure looks the same as not asking.
  providers_failed: z.array(z.string()).optional(),
  fallback_triggered: z.boolean(),
  exploration_route: z.boolean(),
  human_approved: z.boolean().nullable(),   // true/false for gated ops, null for auto-approved
  latency_ms: z.number().nonnegative(),
  cost_usd: z.number().nonnegative(),
  success: z.boolean(),
  // Reserved for an agreement measure. Nothing computes one yet, so every
  // record carries null; do not read meaning into it.
  agreement_score: z.number().min(0).max(1).nullable(),
  output_tokens: z.number().int().nonnegative(),
});

export type RoutingRecord = z.infer<typeof RoutingRecordSchema>;
