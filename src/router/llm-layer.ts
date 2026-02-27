/**
 * Layer 3: DeepSeek V3 Evaluator (Cognitive Fallback)
 *
 * Handles the remaining 10-20% of edge cases where heuristics and
 * semantic similarity couldn't resolve the classification.
 *
 * CRITICAL: Uses DeepSeek V3 (deepseek-chat), NOT R1 (deepseek-reasoner).
 * R1's chain-of-thought adds 10-60s latency — catastrophic for routing.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { ClassificationResult, TaskCategory } from "../config/taxonomy.js";
import { TaskCategories } from "../config/taxonomy.js";

const CLASSIFIER_MODEL = "deepseek-chat";
const CLASSIFIER_TIMEOUT_MS = 15_000; // 15 second timeout for classification

const CLASSIFICATION_PROMPT = `You are a task classifier for a multi-LLM routing system. Classify the following user prompt into exactly one category.

Categories:
1. quick-check — Simple Q&A, fact lookup, basic calculation, formatting, short summaries
2. code-reasoning — Code generation, debugging, refactoring, algorithm design, architecture review
3. deep-research — Large context synthesis, multi-document analysis, literature review, comprehensive comparison
4. multimodal — Tasks involving images, screenshots, diagrams, visual content
5. creative — Brainstorming, writing, persona design, marketing copy, ideation, game design
6. audit — Security review, compliance check, bias detection, consensus-critical verification

Respond with ONLY valid JSON. No other text.

{"task_type": "<category>", "confidence": <0.0-1.0>, "rationale": "<one sentence>"}

User prompt:
"""
{prompt}
"""`;

interface DeepSeekClassification {
  task_type: string;
  confidence: number;
  rationale: string;
}

/**
 * Classify a prompt using DeepSeek V3 as a structured classifier.
 * Returns a ClassificationResult if confidence exceeds the LLM threshold, or null.
 *
 * @param fetchFn Injectable fetch function for testing
 */
export async function classifyWithLlm(
  config: RoutingConfig,
  prompt: string,
  context?: string,
  fetchFn: typeof fetch = fetch
): Promise<ClassificationResult | null> {
  const apiKey = process.env["DEEPSEEK_API_KEY"];
  if (!apiKey) {
    return null;
  }

  const fullPrompt = context ? `${prompt}\n\nContext:\n${context}` : prompt;
  const classificationPrompt = CLASSIFICATION_PROMPT.replace("{prompt}", fullPrompt);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLASSIFIER_TIMEOUT_MS);

  try {
    const response = await fetchFn("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: CLASSIFIER_MODEL,
        messages: [{ role: "user", content: classificationPrompt }],
        temperature: 0,
        max_tokens: 200,
      }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!response.ok) {
      const status = response.status;
      if (status === 429) {
        console.warn("[council] DeepSeek classifier rate limited (429). Falling back to consensus.");
      } else {
        console.warn(`[council] DeepSeek classifier returned ${status}. Falling back to consensus.`);
      }
      return null;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      console.warn("[council] DeepSeek classifier returned empty response.");
      return null;
    }

    const classification = parseClassificationResponse(content);
    if (!classification) {
      console.warn(`[council] DeepSeek classifier returned invalid JSON: ${content.slice(0, 200)}`);
      return null;
    }

    const threshold = config.classifier.llm_confidence_threshold;
    if (classification.confidence >= threshold) {
      return {
        taskType: classification.task_type as TaskCategory,
        confidence: classification.confidence,
        classifierMethod: "llm",
        rationale: classification.rationale,
      };
    }

    // Below threshold — fall back to consensus
    return null;
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      console.warn("[council] DeepSeek classifier timed out. Falling back to consensus.");
    } else {
      console.warn(
        `[council] DeepSeek classifier error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return null;
  }
}

/**
 * Parse the structured JSON response from DeepSeek.
 * Handles edge cases like markdown code blocks around JSON.
 */
function parseClassificationResponse(content: string): DeepSeekClassification | null {
  // Strip markdown code blocks if present
  let jsonStr = content;
  const codeBlockMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    jsonStr = codeBlockMatch[1].trim();
  }

  try {
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>;

    const taskType = parsed.task_type;
    const confidence = parsed.confidence;
    const rationale = parsed.rationale;

    if (typeof taskType !== "string" || typeof confidence !== "number") {
      return null;
    }

    // Validate task_type is a known category
    if (!TaskCategories.includes(taskType as TaskCategory)) {
      return null;
    }

    // Clamp confidence to 0-1
    const clampedConfidence = Math.max(0, Math.min(1, confidence));

    return {
      task_type: taskType,
      confidence: clampedConfidence,
      rationale: typeof rationale === "string" ? rationale : "No rationale provided",
    };
  } catch {
    return null;
  }
}
