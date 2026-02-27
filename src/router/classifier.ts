/**
 * Tri-Layer Hybrid Classifier Orchestrator
 *
 * Cascades through Layer 1 (heuristic) → Layer 2 (semantic) → Layer 3 (LLM)
 * in order of increasing latency and cost. Short-circuits at the first layer
 * that returns a confident classification.
 *
 * If all layers fail to classify, returns null — the caller should fall back
 * to the consensus strategy (original council_audit behavior).
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { ClassificationResult } from "../config/taxonomy.js";
import { classifyWithHeuristics } from "./heuristic-layer.js";
import { classifyWithSemantics, isSemanticLayerReady } from "./semantic-layer.js";
import { classifyWithLlm } from "./llm-layer.js";

export type ClassifierLayer = "heuristic" | "semantic" | "llm";

export interface ClassificationAttempt {
  layer: ClassifierLayer;
  result: ClassificationResult | null;
  latencyMs: number;
}

export interface OrchestratorResult {
  /** The winning classification, or null if all layers failed (fallback to consensus). */
  classification: ClassificationResult | null;
  /** Record of each layer attempt, in order. Stops after first successful classification. */
  attempts: ClassificationAttempt[];
  /** Total time across all attempted layers. */
  totalLatencyMs: number;
}

/**
 * Run the tri-layer classification cascade.
 *
 * @param config   Routing configuration (thresholds, taxonomy)
 * @param prompt   User prompt to classify
 * @param context  Optional context (code snippets, etc.)
 * @param fetchFn  Injectable fetch for LLM layer testing
 * @returns OrchestratorResult with classification and attempt metadata
 */
export async function classify(
  config: RoutingConfig,
  prompt: string,
  context?: string,
  fetchFn?: typeof fetch
): Promise<OrchestratorResult> {
  const attempts: ClassificationAttempt[] = [];

  // --- Layer 1: Heuristic (sync, <2ms) ---
  const l1Start = performance.now();
  const l1Result = classifyWithHeuristics(config, prompt, context);
  const l1Latency = performance.now() - l1Start;
  attempts.push({ layer: "heuristic", result: l1Result, latencyMs: l1Latency });

  if (l1Result) {
    return {
      classification: l1Result,
      attempts,
      totalLatencyMs: l1Latency,
    };
  }

  // --- Layer 2: Semantic (async, ~30ms) ---
  if (isSemanticLayerReady()) {
    const l2Start = performance.now();
    const l2Result = await classifyWithSemantics(config, prompt, context);
    const l2Latency = performance.now() - l2Start;
    attempts.push({ layer: "semantic", result: l2Result, latencyMs: l2Latency });

    if (l2Result) {
      return {
        classification: l2Result,
        attempts,
        totalLatencyMs: l1Latency + l2Latency,
      };
    }
  } else {
    // Semantic layer not initialized — skip to Layer 3
    attempts.push({ layer: "semantic", result: null, latencyMs: 0 });
  }

  // --- Layer 3: DeepSeek LLM (async, ~500ms) ---
  const l3Start = performance.now();
  const l3Result = await classifyWithLlm(
    config,
    prompt,
    context,
    fetchFn ?? globalThis.fetch
  );
  const l3Latency = performance.now() - l3Start;
  attempts.push({ layer: "llm", result: l3Result, latencyMs: l3Latency });

  if (l3Result) {
    const total = attempts.reduce((sum, a) => sum + a.latencyMs, 0);
    return {
      classification: l3Result,
      attempts,
      totalLatencyMs: total,
    };
  }

  // --- All layers failed — caller should use consensus ---
  const total = attempts.reduce((sum, a) => sum + a.latencyMs, 0);
  return {
    classification: null,
    attempts,
    totalLatencyMs: total,
  };
}
