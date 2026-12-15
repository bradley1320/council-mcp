import { config } from "dotenv";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { CouncilEngine } from "./council-engine.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { ProviderRegistry } from "./providers/registry.js";
import { GeminiProvider } from "./providers/gemini.js";
import { GrokProvider } from "./providers/grok.js";
import { DeepSeekProvider } from "./providers/deepseek.js";
import { loadRoutingConfig } from "./config/routing-config.js";
import { preloadModel } from "./embeddings/model-loader.js";
import { initSemanticLayer } from "./router/semantic-layer.js";
import { councilClassify } from "./tools/council-classify.js";
import { councilRoute } from "./tools/council-route.js";
import { councilPipeline } from "./tools/council-pipeline.js";
import { buildRecord, logRecord, getHistoryPath } from "./telemetry/history-logger.js";
import { parseHistory, analyzeHistory } from "./telemetry/history-analyzer.js";
import { isSemanticLayerReady } from "./router/semantic-layer.js";
import { CircuitBreaker } from "./router/circuit-breaker.js";
import { truncateDetail } from "./providers/health.js";
import type { Strategy, ProviderName } from "./config/taxonomy.js";

// Load .env from project root
const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, "..", ".env") });

// Load routing config
const routingConfig = loadRoutingConfig();

// Set up providers
const registry = new ProviderRegistry();
registry.register(new GeminiProvider());
registry.register(new GrokProvider());
registry.register(new DeepSeekProvider());

const analyzer = new ConsensusAnalyzer();
const circuitBreaker = new CircuitBreaker(routingConfig.circuit_breaker);
const engine = new CouncilEngine(registry, analyzer, routingConfig, circuitBreaker);

const server = new McpServer({
  name: "council-mcp",
  version: "2.0.0",
});

// --- v2 Tools ---

// council_classify — dry-run classification preview
server.tool(
  "council_classify",
  "Classify a prompt and preview the recommended routing strategy without executing. Use this to check how the router would handle a task before committing tokens.",
  {
    prompt: z.string().max(50000).describe("The task to classify"),
    context: z.string().max(50000).optional().describe("Optional supporting context"),
  },
  async (args) => {
    const result = await councilClassify(routingConfig, {
      prompt: args.prompt,
      context: args.context,
    });

    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  }
);

// council_route — intelligent routing with execution
server.tool(
  "council_route",
  "Intelligently route a task to the optimal provider or strategy. The system classifies the task, selects the best approach, and executes. For high-cost operations, returns a pending approval state. " +
    "Consensus routes also return council_audit's word-overlap grouping, which shows shared wording between answers, not verified agreement.",
  {
    prompt: z.string().max(50000).describe("The task to route and execute"),
    context: z.string().max(50000).optional().describe("Optional supporting documentation or code"),
    focus: z.string().optional().describe("Optional focus area (e.g., 'security', 'performance')"),
    strategy_override: z.enum(["single", "consensus", "pipeline"]).optional()
      .describe("Force a specific strategy, bypassing the classifier"),
    provider_override: z.enum(["gemini", "grok", "deepseek"]).optional()
      .describe("Force a specific provider, bypassing the classifier"),
    auto_approve: z.boolean().default(false)
      .describe("Skip approval gate for this call (use with caution)"),
    approval_id: z.string().uuid().optional()
      .describe("Resume a pending approval by its ID"),
    approved: z.boolean().optional()
      .describe("Approve (true) or reject (false) a pending approval"),
    override_strategy: z.enum(["single", "consensus", "pipeline"]).optional()
      .describe("Override strategy when approving a pending request"),
    override_provider: z.enum(["gemini", "grok", "deepseek"]).optional()
      .describe("Override provider when approving a pending request"),
    roles: z.record(z.enum(["gemini", "grok", "deepseek"]), z.string().max(5000))
      .optional()
      .describe("Optional per-provider system prompts. Map of provider name to role instruction."),
    claude_analysis: z.string().max(50000).optional()
      .describe("Claude Code's own analysis, included as a 4th member's answer in raw_responses and in the word-overlap grouping"),
  },
  async (args) => {
    const result = await councilRoute(routingConfig, registry, {
      prompt: args.prompt,
      context: args.context,
      focus: args.focus,
      strategy_override: args.strategy_override as Strategy | undefined,
      provider_override: args.provider_override as ProviderName | undefined,
      auto_approve: args.auto_approve,
      approval_id: args.approval_id,
      approved: args.approved,
      override_strategy: args.override_strategy as Strategy | undefined,
      override_provider: args.override_provider as ProviderName | undefined,
      roles: args.roles as Record<string, string> | undefined,
      claude_analysis: args.claude_analysis,
    }, circuitBreaker);

    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  }
);

// council_pipeline — sequential multi-model orchestration
server.tool(
  "council_pipeline",
  "Execute a sequential multi-model pipeline. Each step's output feeds into the next step's input. Use for generate→evaluate, draft→refine, or research→synthesize workflows.",
  {
    initial_prompt: z.string().max(50000).describe("The starting task"),
    context: z.string().max(50000).optional().describe("Optional supporting context for all steps"),
    steps: z.array(z.object({
      provider: z.enum(["gemini", "grok", "deepseek"]).describe("Which provider executes this step"),
      instruction: z.string().max(10000).describe("What this step should do with the input"),
      inject_previous: z.boolean().default(true).describe("Include previous step's output"),
    })).min(2).max(5).describe("Pipeline steps executed in order"),
    roles: z.record(z.enum(["gemini", "grok", "deepseek"]), z.string().max(5000))
      .optional()
      .describe("Optional per-provider system prompts. Map of provider name to role instruction."),
  },
  async (args) => {
    const result = await councilPipeline(routingConfig, registry, {
      initial_prompt: args.initial_prompt,
      context: args.context,
      steps: args.steps.map((s) => ({
        provider: s.provider as ProviderName,
        instruction: s.instruction,
        inject_previous: s.inject_previous,
      })),
      roles: args.roles as Record<string, string> | undefined,
    }, circuitBreaker);

    return {
      content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    };
  }
);

// --- v1 Tools (backward compatible) ---

// council_audit — fan out a structured prompt to all providers
server.tool(
  "council_audit",
  "Fan out a structured prompt to multiple LLM providers (Gemini, Grok, DeepSeek) in parallel and return every answer in raw_responses. " +
    "The answers are also grouped by shared wording: `consensus` lists sentences whose key words overlap across providers, `disagreements` lists overlapping sentences where one side uses more negation words, " +
    "and `recommendations` lists the rest. That grouping is a word-overlap heuristic, not a check that the providers agree; read raw_responses before relying on it.",
  {
    brief: z.string().max(50000).describe(
      "The full context and question to send to all council members. Include relevant code, specs, or context."
    ),
    focus: z.enum([
      "security",
      "architecture",
      "sanity-check",
      "edge-cases",
      "general",
    ]).default("general").describe(
      "What kind of review is this? Helps frame the prompt to each provider."
    ),
    providers: z.array(z.enum(["gemini", "grok", "deepseek"]))
      .optional()
      .describe(
        "Specific providers to query. If omitted, queries all available providers."
      ),
    roles: z.record(z.enum(["gemini", "grok", "deepseek"]), z.string().max(5000))
      .optional()
      .describe("Optional per-provider system prompts. Map of provider name to role instruction."),
    claude_analysis: z.string().max(50000).optional()
      .describe("Claude Code's own analysis, included as a 4th member's answer in raw_responses and in the word-overlap grouping"),
  },
  async (args) => {
    const auditStart = Date.now();
    const result = await engine.audit({
      brief: args.brief,
      focus: args.focus,
      providers: args.providers,
      roles: args.roles,
      claude_analysis: args.claude_analysis,
    });

    // --- Telemetry ---
    logRecord(buildRecord({
      prompt: args.brief,
      taskType: "audit",
      classifierMethod: "override",
      classifierConfidence: 1.0,
      strategy: "consensus",
      providersUsed: result.providers_responded ?? [],
      // Asked and did not answer usably: errors, timeouts, junk-filtered
      // replies. Providers skipped before the fan-out were never asked.
      providersFailed: result.providers_queried.filter(
        (p) => !(result.providers_responded ?? []).includes(p)
      ),
      fallbackTriggered: false,
      explorationRoute: false,
      humanApproved: null,
      latencyMs: Date.now() - auditStart,
      costUsd: 0,
      success: (result.providers_responded?.length ?? 0) > 0,
      agreementScore: null,
      responseText: JSON.stringify(result.consensus ?? []),
    }));

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// council_status — show provider availability and router health
server.tool(
  "council_status",
  "Check provider availability, classifier layer health, routing history stats, and router configuration.",
  async () => {
    const allProviders = registry.getAllProviders();

    // Live probe, every time. This is the one place that authenticates, so
    // `available` here means "answered a real query", not "the binary starts".
    // It costs seconds; that is the price of the answer being true. The
    // routing hot path deliberately does not pay it.
    const health = await registry.checkAll({ force: true });

    const providerStatus = health.map((h) => ({
      name: h.provider,
      available: h.readiness === "ready",
      readiness: h.readiness,
      detail: h.detail,
      ...(h.remedy ? { remedy: h.remedy } : {}),
      probe_latency_ms: h.probeLatencyMs,
    }));

    const available = health.filter((h) => h.readiness === "ready");

    // A provider that runs but refuses every call is the failure this whole
    // check exists to catch. Say so at the top level so it cannot be missed
    // in a long status blob -- which means keeping it short. The full text is
    // already on the provider entry above; repeating all of it here just
    // rebuilds the wall of output this line is meant to cut through.
    const warnings = health
      .filter((h) => h.readiness === "blocked")
      .map((h) => `${h.provider} is reachable but refusing requests: ${truncateDetail(h.detail, 140)}`);

    // Classifier layer health
    const classifierHealth = {
      heuristic: { status: "ready" as const },
      semantic: {
        status: isSemanticLayerReady() ? "ready" as const : "unavailable" as const,
      },
      llm: {
        status: process.env["DEEPSEEK_API_KEY"] ? "ready" as const : "no_api_key" as const,
      },
    };

    // Routing history stats
    let historyStats: {
      totalRecords: number;
      dateRange: { earliest: string; latest: string } | null;
      recentSuccessRate: number | null;
    } = { totalRecords: 0, dateRange: null, recentSuccessRate: null };

    try {
      const content = readFileSync(getHistoryPath(), "utf8");
      const records = parseHistory(content);
      if (records.length > 0) {
        const analysis = analyzeHistory(records);
        const recent = records.slice(-100);
        const successCount = recent.filter((r) => r.success).length;
        historyStats = {
          totalRecords: analysis.totalRecords,
          dateRange: analysis.dateRange,
          recentSuccessRate: recent.length > 0 ? successCount / recent.length : null,
        };
      }
    } catch {
      // No history file yet — that's fine
    }

    // Router config summary
    const routerConfig = {
      version: routingConfig.version,
      exploration_rate: routingConfig.classifier.exploration_rate,
      auto_approve_threshold_usd: routingConfig.cost.auto_approve_threshold_usd,
      fallback_strategy: routingConfig.classifier.fallback_strategy,
    };

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            providers: providerStatus,
            available_count: available.length,
            total_count: allProviders.length,
            ...(warnings.length > 0 ? { warnings } : {}),
            classifier: classifierHealth,
            history: historyStats,
            router_config: routerConfig,
            circuit_breaker: circuitBreaker.getAllHealth(),
          }, null, 2),
        },
      ],
    };
  }
);

async function main(): Promise<void> {
  // Initialize semantic layer (non-blocking — server starts immediately)
  initializeSemanticLayer().catch((err) => {
    console.warn("[council] Semantic layer failed to initialize:", err instanceof Error ? err.message : String(err));
    console.warn("[council] Classification will fall back to heuristic + LLM layers.");
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

/**
 * Load the embedding model and reference vectors for the semantic classifier.
 * Runs in the background — the server is usable immediately without it.
 */
async function initializeSemanticLayer(): Promise<void> {
  const embeddingsPath = resolve(__dirname, "..", "config", "reference_embeddings.json");

  try {
    const raw = readFileSync(embeddingsPath, "utf8");
    const referenceData = JSON.parse(raw);
    initSemanticLayer(referenceData);
  } catch (err) {
    console.warn("[council] Could not load reference embeddings:", err instanceof Error ? err.message : String(err));
    return;
  }

  await preloadModel();
}

main().catch((error: unknown) => {
  console.error("Council MCP server failed to start:", error);
  process.exit(1);
});
