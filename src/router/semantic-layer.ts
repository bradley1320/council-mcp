/**
 * Layer 2: Semantic Router
 *
 * Uses local embedding model (MiniLM) to classify prompts by cosine similarity
 * against reference embeddings for each taxonomy category.
 * Executes in ~30ms after model is loaded. Negligible cost.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { ClassificationResult, TaskCategory } from "../config/taxonomy.js";
import { embedText } from "../embeddings/model-loader.js";
import { VectorIndex } from "../embeddings/vector-index.js";

let vectorIndex: VectorIndex | null = null;

/**
 * Initialize the semantic layer with pre-computed reference embeddings.
 * Call this once during server startup.
 */
export function initSemanticLayer(
  referenceData: Array<{ category: TaskCategory; vector: number[]; label: string }>
): void {
  vectorIndex = new VectorIndex();
  vectorIndex.loadFromJson(referenceData);
}

/**
 * Check if the semantic layer is initialized.
 */
export function isSemanticLayerReady(): boolean {
  return vectorIndex !== null && vectorIndex.size > 0;
}

/**
 * Get the number of reference vectors loaded.
 */
export function getReferenceVectorCount(): number {
  return vectorIndex?.size ?? 0;
}

/**
 * Classify a prompt using semantic similarity against reference embeddings.
 * Returns a ClassificationResult if confidence exceeds the threshold, or null.
 */
export async function classifyWithSemantics(
  config: RoutingConfig,
  prompt: string,
  context?: string
): Promise<ClassificationResult | null> {
  if (!vectorIndex || vectorIndex.size === 0) {
    return null;
  }

  const textToEmbed = context ? `${prompt}\n${context}` : prompt;
  const queryVector = await embedText(textToEmbed);
  const results = vectorIndex.findClosest(queryVector);

  if (results.length === 0) {
    return null;
  }

  const best = results[0];
  const secondBest = results.length > 1 ? results[1] : null;
  const threshold = config.classifier.semantic_confidence_threshold;
  const margin = secondBest ? best.similarity - secondBest.similarity : best.similarity;

  // Accept if:
  // 1. Absolute similarity exceeds threshold, AND
  // 2. There's a meaningful margin over the second-best category (>0.05)
  //    OR the absolute similarity is very high (>0.6)
  const hasMargin = margin >= 0.05 || best.similarity >= 0.6;

  if (best.similarity >= threshold && hasMargin) {
    return {
      taskType: best.category,
      confidence: best.similarity,
      classifierMethod: "semantic",
      rationale: `Semantic similarity ${best.similarity.toFixed(3)} to ${best.category} cluster (margin: ${margin.toFixed(3)}, best match: "${best.bestMatchLabel}")`,
    };
  }

  // Below threshold or no clear margin — return null so Layer 3 can try
  return null;
}

/**
 * Reset the semantic layer (for testing).
 */
export function resetSemanticLayer(): void {
  vectorIndex = null;
}
