/**
 * In-memory reference vector index.
 * Stores pre-computed embeddings per category and finds closest match via cosine similarity.
 */
import type { TaskCategory } from "../config/taxonomy.js";

export interface VectorEntry {
  category: TaskCategory;
  vector: number[];
  label: string;
}

export interface SimilarityResult {
  category: TaskCategory;
  similarity: number;
  bestMatchLabel: string;
}

/**
 * Compute cosine similarity between two vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}

export class VectorIndex {
  private entries: VectorEntry[] = [];

  /**
   * Add a reference vector to the index.
   */
  addEntry(category: TaskCategory, vector: number[], label: string): void {
    this.entries.push({ category, vector, label });
  }

  /**
   * Load entries from a pre-computed JSON structure.
   */
  loadFromJson(data: Array<{ category: TaskCategory; vector: number[]; label: string }>): void {
    this.entries = data.map((d) => ({
      category: d.category,
      vector: d.vector,
      label: d.label,
    }));
  }

  /**
   * Get the number of entries in the index.
   */
  get size(): number {
    return this.entries.length;
  }

  /**
   * Find the closest matching category for a query vector.
   * Returns the best match per category (averaged across all reference vectors for that category),
   * sorted by descending similarity.
   */
  findClosest(queryVector: number[]): SimilarityResult[] {
    if (this.entries.length === 0) {
      return [];
    }

    // Compute similarity against every reference vector
    const categoryScores = new Map<
      TaskCategory,
      { totalSimilarity: number; count: number; bestScore: number; bestLabel: string }
    >();

    for (const entry of this.entries) {
      const similarity = cosineSimilarity(queryVector, entry.vector);
      const existing = categoryScores.get(entry.category);

      if (existing) {
        existing.totalSimilarity += similarity;
        existing.count += 1;
        if (similarity > existing.bestScore) {
          existing.bestScore = similarity;
          existing.bestLabel = entry.label;
        }
      } else {
        categoryScores.set(entry.category, {
          totalSimilarity: similarity,
          count: 1,
          bestScore: similarity,
          bestLabel: entry.label,
        });
      }
    }

    // Use the max similarity per category (not average) for ranking
    // This gives better results because one strong match is more meaningful
    // than many weak matches
    const results: SimilarityResult[] = [];
    for (const [category, scores] of categoryScores) {
      results.push({
        category,
        similarity: scores.bestScore,
        bestMatchLabel: scores.bestLabel,
      });
    }

    // Sort by descending similarity
    results.sort((a, b) => b.similarity - a.similarity);
    return results;
  }
}
