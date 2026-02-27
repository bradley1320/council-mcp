/**
 * Layer 1: Deterministic Heuristic Classifier
 *
 * Executes in <2ms. Zero cost. Resolves 20-30% of traffic.
 * Rules evaluated in priority order — first match wins.
 */
import type { RoutingConfig, Trigger } from "../config/routing-config.js";
import type { ClassificationResult, TaskCategory } from "../config/taxonomy.js";
import { TaskCategories } from "../config/taxonomy.js";
import { countTokens } from "../utils/token-counter.js";

/**
 * Attempt deterministic classification using heuristic rules.
 * Returns a ClassificationResult if a rule matches, or null if unresolved.
 */
export function classifyWithHeuristics(
  config: RoutingConfig,
  prompt: string,
  context?: string
): ClassificationResult | null {
  const fullText = context ? `${prompt}\n${context}` : prompt;

  // Rule 1: Image MIME or base64 image data → multimodal
  if (containsImageData(fullText)) {
    return {
      taskType: "multimodal",
      confidence: 0.95,
      classifierMethod: "heuristic",
      rationale: "Payload contains image MIME type or base64 image data",
    };
  }

  // Rule 2: Token count > 50,000 → deep-research
  const tokenCount = countTokens(fullText);
  if (tokenCount > 50_000) {
    return {
      taskType: "deep-research",
      confidence: 0.90,
      classifierMethod: "heuristic",
      rationale: `Token count ${tokenCount} exceeds 50,000 threshold`,
    };
  }

  // Rule 3: Prompt starts with /audit → audit
  if (prompt.trimStart().startsWith("/audit")) {
    return {
      taskType: "audit",
      confidence: 1.0,
      classifierMethod: "heuristic",
      rationale: "Prompt starts with /audit command",
    };
  }

  // Rule 4: Contains markdown code blocks → code-reasoning
  if (containsCodeBlocks(prompt) || (context && containsCodeBlocks(context))) {
    return {
      taskType: "code-reasoning",
      confidence: 0.90,
      classifierMethod: "heuristic",
      rationale: "Prompt contains markdown code blocks",
    };
  }

  // Rule 5: Check token count < 2000 for quick-check (from config triggers)
  if (tokenCount < 2000) {
    // Only classify as quick-check if the prompt is simple (short and no other strong signals)
    const keywordResult = classifyByKeywords(config, prompt);
    if (keywordResult) {
      return keywordResult;
    }
    // Short prompts without strong keyword signals still pass through
    // to semantic layer — we don't want to misclassify a short audit request
  } else {
    // For longer prompts, still try keyword matching
    const keywordResult = classifyByKeywords(config, prompt);
    if (keywordResult) {
      return keywordResult;
    }
  }

  // No heuristic match — pass to Layer 2
  return null;
}

/**
 * Check if text contains image MIME types or base64-encoded image data.
 */
function containsImageData(text: string): boolean {
  // Image MIME types
  if (/image\/(jpeg|png|gif|webp|svg\+xml|bmp|tiff)/.test(text)) {
    return true;
  }
  // Base64 image data URIs
  if (/data:image\/[a-z+]+;base64,/.test(text)) {
    return true;
  }
  return false;
}

/**
 * Check if text contains markdown code blocks (``` delimiters).
 */
function containsCodeBlocks(text: string): boolean {
  // Match ``` with optional language identifier
  return /```[a-z]*\s*\n[\s\S]*?```/.test(text);
}

/**
 * Try to classify by keyword matching from config triggers.
 * Only returns a result if one category has significantly more matches than others.
 */
function classifyByKeywords(
  config: RoutingConfig,
  prompt: string
): ClassificationResult | null {
  const normalizedPrompt = prompt.toLowerCase();
  const scores: Map<TaskCategory, number> = new Map();

  for (const category of TaskCategories) {
    const categoryConfig = config.taxonomy[category];
    if (!categoryConfig) continue;

    let matchCount = 0;
    for (const trigger of categoryConfig.triggers) {
      if (trigger.type === "keyword") {
        for (const term of trigger.terms) {
          if (normalizedPrompt.includes(term.toLowerCase())) {
            matchCount++;
          }
        }
      }
    }

    if (matchCount > 0) {
      scores.set(category, matchCount);
    }
  }

  if (scores.size === 0) {
    return null;
  }

  // Find the category with the most matches
  let bestCategory: TaskCategory | null = null;
  let bestCount = 0;
  let secondBestCount = 0;

  for (const [category, count] of scores) {
    if (count > bestCount) {
      secondBestCount = bestCount;
      bestCount = count;
      bestCategory = category;
    } else if (count > secondBestCount) {
      secondBestCount = count;
    }
  }

  // Only return if there's a clear winner (2+ matches and at least 2x the runner-up)
  if (
    bestCategory &&
    bestCount >= 2 &&
    (secondBestCount === 0 || bestCount >= secondBestCount * 2)
  ) {
    return {
      taskType: bestCategory,
      confidence: 0.90,
      classifierMethod: "heuristic",
      rationale: `${bestCount} keyword matches for ${bestCategory}`,
    };
  }

  return null;
}
