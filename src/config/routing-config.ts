/**
 * Loads and validates routing_config.yaml using Zod.
 */
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import yaml from "js-yaml";
import { z } from "zod";
import { TaskCategories, Strategies, ProviderNames } from "./taxonomy.js";

// --- Zod Schemas ---

const TriggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("token_count"),
    operator: z.enum(["lt", "gt", "eq"]),
    value: z.number(),
  }),
  z.object({
    type: z.literal("regex"),
    pattern: z.string(),
  }),
  z.object({
    type: z.literal("keyword"),
    terms: z.array(z.string()),
  }),
  z.object({
    type: z.literal("mime"),
    pattern: z.string(),
  }),
  z.object({
    type: z.literal("command"),
    pattern: z.string(),
  }),
]);

export type Trigger = z.infer<typeof TriggerSchema>;

const ProviderStrengthsSchema = z.record(
  z.enum(ProviderNames),
  z.number().min(0).max(10)
);

const TaxonomyCategorySchema = z.object({
  strategy: z.enum(Strategies),
  primary_provider: z.union([z.enum(ProviderNames), z.literal("all")]),
  fallback_provider: z.union([z.enum(ProviderNames), z.literal("all"), z.null()]),
  triggers: z.array(TriggerSchema),
  provider_strengths: ProviderStrengthsSchema,
});

export type TaxonomyCategoryConfig = z.infer<typeof TaxonomyCategorySchema>;

const ProviderProfileSchema = z.object({
  cost_per_million_input: z.number().min(0),
  cost_per_million_output: z.number().min(0),
  avg_latency_ms: z.number().min(0),
  max_context_tokens: z.number().min(0),
  supports_vision: z.boolean(),
  default_timeout_ms: z.number().min(1000).max(300000).optional(),
});

export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;

const RoutingConfigSchema = z.object({
  version: z.string(),
  classifier: z.object({
    semantic_confidence_threshold: z.number().min(0).max(1),
    llm_confidence_threshold: z.number().min(0).max(1),
    fallback_strategy: z.enum(Strategies),
    exploration_rate: z.number().min(0).max(1),
  }),
  cost: z.object({
    auto_approve_threshold_usd: z.number().min(0),
    max_single_call_usd: z.number().min(0),
    consensus_always_requires_approval: z.boolean(),
  }),
  taxonomy: z.record(z.enum(TaskCategories), TaxonomyCategorySchema),
  providers: z.record(z.enum(ProviderNames), ProviderProfileSchema),
  circuit_breaker: z.object({
    failure_threshold: z.number().int().min(1).default(3),
    recovery_cooldown_ms: z.number().min(1000).default(60000),
  }).optional().default({ failure_threshold: 3, recovery_cooldown_ms: 60000 }),
  consensus: z.object({
    min_providers: z.number().int().min(1).default(2),
  }).optional().default({ min_providers: 2 }),
});

export type RoutingConfig = z.infer<typeof RoutingConfigSchema>;

// --- Loader ---

/**
 * Load and validate routing config from a YAML file.
 * @param configPath Absolute path to routing_config.yaml. If omitted, defaults to config/routing_config.yaml relative to project root.
 */
export function loadRoutingConfig(configPath?: string): RoutingConfig {
  const resolvedPath =
    configPath ??
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "config",
      "routing_config.yaml"
    );

  let raw: string;
  try {
    raw = readFileSync(resolvedPath, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to read routing config at ${resolvedPath}: ${message}\n` +
        `Ensure config/routing_config.yaml exists. Copy from the spec if needed.`
    );
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to parse routing_config.yaml: ${message}\n` +
        `Check for YAML syntax errors (indentation, colons, quotes).`
    );
  }

  const result = RoutingConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Invalid routing config:\n${issues}\n` +
        `Ensure routing_config.yaml matches the v2 spec schema.`
    );
  }

  return result.data;
}
