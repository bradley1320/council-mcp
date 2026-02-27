/**
 * Task category definitions and strategy mappings for the v2 routing system.
 */

/** Six-pillar task taxonomy */
export const TaskCategories = [
  "quick-check",
  "code-reasoning",
  "deep-research",
  "multimodal",
  "creative",
  "audit",
] as const;

export type TaskCategory = (typeof TaskCategories)[number];

/** Routing strategies */
export const Strategies = ["single", "consensus", "pipeline"] as const;

export type Strategy = (typeof Strategies)[number];

/** Provider names */
export const ProviderNames = ["gemini", "grok", "deepseek"] as const;

export type ProviderName = (typeof ProviderNames)[number];

/** How the classifier resolved the task type */
export const ClassifierMethods = [
  "heuristic",
  "semantic",
  "llm",
  "override",
  "fallback",
] as const;

export type ClassifierMethod = (typeof ClassifierMethods)[number];

/** Result of classification */
export interface ClassificationResult {
  taskType: TaskCategory;
  confidence: number;
  classifierMethod: ClassifierMethod;
  rationale: string;
}

/** Routing decision produced by the classifier + config */
export interface RoutingDecision {
  classification: ClassificationResult;
  strategy: Strategy;
  primaryProvider: ProviderName;
  fallbackProvider: ProviderName | null;
  estimatedCostUsd: number;
  estimatedLatencyMs: number;
  requiresApproval: boolean;
}
