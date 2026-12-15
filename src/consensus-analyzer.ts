/**
 * Word-overlap grouping of provider answers. Not an agreement check.
 *
 * What it does, exactly:
 *   1. Splits each answer into sentences and keeps each sentence's words,
 *      minus a stop-word list.
 *   2. For every pair of sentences from two different providers, takes the
 *      Jaccard overlap of those word sets.
 *   3. Pairs at 0.3 or above are grouped. If one sentence of the pair has
 *      more "negation" words (not, never, avoid, instead, but, however...)
 *      than the other, the pair goes in `disagreements`; otherwise the longer
 *      sentence goes in `consensus`. Every unpaired sentence goes in
 *      `recommendations`.
 *
 * So `consensus` means "these sentences share wording", and `disagreements`
 * means "these sentences share wording and differ in negation words". Neither
 * reads meaning. Pinned in tests/consensus-analyzer.test.ts: "hash passwords
 * with bcrypt" and "hash passwords with MD5" land in consensus; the same
 * advice with an added "but ..." lands in disagreements; "use SQL" against
 * "avoid relational databases, use NoSQL" lands in neither. Read
 * raw_responses before acting on any of the three lists.
 *
 * The output keys keep their v1 names so existing council_audit callers do
 * not break; the descriptions say what they hold.
 */
import { ProviderResponse } from "./providers/provider.js";
import { CouncilAuditOutput } from "./schemas/output.js";

type AnalysisResult = Pick<
  CouncilAuditOutput,
  "consensus" | "disagreements" | "recommendations"
>;

interface ExtractedPoint {
  provider: string;
  text: string;
  normalized: string;
  words: Set<string>;
}

// Words too common to contribute meaningful signal
const STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "must",
  "to", "of", "in", "for", "on", "with", "at", "by", "from", "as",
  "into", "through", "during", "before", "after", "above", "below",
  "between", "out", "off", "over", "under", "again", "further",
  "then", "once", "here", "there", "when", "where", "why", "how",
  "all", "each", "every", "both", "few", "more", "most", "other",
  "some", "such", "no", "not", "only", "own", "same", "so", "than",
  "too", "very", "just", "because", "but", "and", "or", "if", "while",
  "about", "up", "it", "its", "this", "that", "these", "those",
  "i", "you", "he", "she", "we", "they", "what", "which", "who",
  "also", "however", "well", "using", "use", "used",
]);

// Common negation words that signal disagreement
const NEGATION_WORDS = new Set([
  "not", "no", "never", "avoid", "don't", "doesn't", "shouldn't",
  "unnecessary", "instead", "rather", "but", "however", "although",
  "against", "without", "lack", "missing", "remove", "wrong",
]);

const SIMILARITY_THRESHOLD = 0.3;
const MIN_POINT_WORDS = 3;

export class ConsensusAnalyzer {
  analyze(responses: ProviderResponse[]): AnalysisResult {
    if (responses.length === 0) {
      return { consensus: [], disagreements: [], recommendations: [] };
    }

    if (responses.length === 1) {
      const points = this.extractPoints(responses[0]!);
      return {
        consensus: [],
        disagreements: [],
        recommendations: points.map((p) => ({
          provider: p.provider,
          recommendation: p.text,
        })),
      };
    }

    // Extract and normalize points from each response
    const allPoints: ExtractedPoint[] = [];
    for (const response of responses) {
      allPoints.push(...this.extractPoints(response));
    }

    // Group points by provider
    const byProvider = new Map<string, ExtractedPoint[]>();
    for (const point of allPoints) {
      const existing = byProvider.get(point.provider) ?? [];
      existing.push(point);
      byProvider.set(point.provider, existing);
    }

    const consensus: string[] = [];
    const disagreements: Array<{ topic: string; positions: Record<string, string> }> = [];
    const matched = new Set<ExtractedPoint>();

    // Compare points across providers for agreement/disagreement
    const providers = [...byProvider.keys()];
    for (let i = 0; i < providers.length; i++) {
      const providerA = providers[i]!;
      const pointsA = byProvider.get(providerA)!;

      for (let j = i + 1; j < providers.length; j++) {
        const providerB = providers[j]!;
        const pointsB = byProvider.get(providerB)!;

        for (const pointA of pointsA) {
          for (const pointB of pointsB) {
            if (matched.has(pointA) && matched.has(pointB)) continue;

            const similarity = this.jaccardSimilarity(pointA.words, pointB.words);
            if (similarity < SIMILARITY_THRESHOLD) continue;

            // Check if they agree or disagree
            if (this.detectContradiction(pointA, pointB)) {
              const topic = this.extractTopic(pointA, pointB);
              disagreements.push({
                topic,
                positions: {
                  [providerA]: pointA.text,
                  [providerB]: pointB.text,
                },
              });
            } else {
              // Pick the more detailed point for the consensus text
              const better = pointA.text.length >= pointB.text.length ? pointA : pointB;
              consensus.push(better.text);
            }

            matched.add(pointA);
            matched.add(pointB);
          }
        }
      }
    }

    // Individual recommendations = points not matched to any consensus/disagreement
    const recommendations = allPoints
      .filter((p) => !matched.has(p))
      .map((p) => ({ provider: p.provider, recommendation: p.text }));

    return {
      consensus: this.dedup(consensus),
      disagreements,
      recommendations,
    };
  }

  /** Split a provider response into discrete points. */
  extractPoints(response: ProviderResponse): ExtractedPoint[] {
    const text = response.response;
    const points: ExtractedPoint[] = [];

    // Split by line breaks, then by sentence boundaries
    const lines = text.split(/\n+/).filter((l) => l.trim());

    for (const line of lines) {
      const stripped = line
        .replace(/^[\s\-*•>#\d.]+/, "")  // Strip markdown bullets, numbers, headers
        .replace(/\*\*([^*]+)\*\*/g, "$1")  // Strip bold markdown
        .replace(/`([^`]+)`/g, "$1")  // Strip inline code
        .trim();

      if (!stripped) continue;

      // If line contains multiple sentences, split further
      const sentences = stripped.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
      for (const sentence of sentences) {
        const normalized = this.normalize(sentence);
        const words = this.extractWords(normalized);
        if (words.size >= MIN_POINT_WORDS) {
          points.push({
            provider: response.provider,
            text: sentence.trim(),
            normalized,
            words,
          });
        }
      }
    }

    return points;
  }

  /** Lowercase, normalize whitespace. Preserves tech terms like C#, node.js, 1.3. */
  private normalize(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^\w\s.#+-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Extract meaningful words (filter stop words), strip trailing punctuation. */
  private extractWords(normalized: string): Set<string> {
    return new Set(
      normalized
        .split(" ")
        .map((w) => w.replace(/[.,;!?]+$/, ""))
        .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
    );
  }

  /** Jaccard similarity between two word sets. */
  private jaccardSimilarity(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 && b.size === 0) return 0;
    let intersection = 0;
    for (const word of a) {
      if (b.has(word)) intersection++;
    }
    const union = a.size + b.size - intersection;
    return union === 0 ? 0 : intersection / union;
  }

  /** Detect if two similar points actually contradict each other. */
  private detectContradiction(a: ExtractedPoint, b: ExtractedPoint): boolean {
    const aNeg = this.countNegations(a.normalized);
    const bNeg = this.countNegations(b.normalized);
    // A single negation difference ("use X" vs "don't use X") is a strong signal
    return Math.abs(aNeg - bNeg) >= 1;
  }

  /** Count negation signals in normalized text. */
  private countNegations(text: string): number {
    let count = 0;
    for (const word of text.split(" ")) {
      if (NEGATION_WORDS.has(word)) count++;
    }
    return count;
  }

  /** Extract a short topic label from two matching points. */
  private extractTopic(a: ExtractedPoint, b: ExtractedPoint): string {
    // Find common words between the two points
    const common: string[] = [];
    for (const word of a.words) {
      if (b.words.has(word)) common.push(word);
    }
    if (common.length > 0) {
      return common.slice(0, 4).join(" ");
    }
    // Fallback: first few words of the first point
    return a.text.split(" ").slice(0, 5).join(" ");
  }

  /** Remove near-duplicate strings from consensus list. */
  private dedup(items: string[]): string[] {
    const result: string[] = [];
    const resultWords: Set<string>[] = [];

    for (const item of items) {
      const words = this.extractWords(this.normalize(item));
      const isDuplicate = resultWords.some(
        (existing) => this.jaccardSimilarity(words, existing) > 0.7
      );
      if (!isDuplicate) {
        result.push(item);
        resultWords.push(words);
      }
    }
    return result;
  }
}
