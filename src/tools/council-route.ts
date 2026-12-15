/**
 * council_route — Intelligent routing with execution.
 *
 * The primary v2 entry point. Classifies, gates, and executes.
 *
 * Security (HIGH findings from council audit resolved here):
 * 1. Cost estimates are computed server-side — never accepted from caller.
 * 2. Approval gate and execution are an atomic flow — cannot be bypassed.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { ProviderName, Strategy, TaskCategory } from "../config/taxonomy.js";
import { classify } from "../router/classifier.js";
import { estimateCost, getProvidersForStrategy } from "../router/cost-estimator.js";
import {
  checkApproval,
  createPendingApproval,
  resolvePendingApproval,
} from "../router/approval-gate.js";
import { executeStrategy, type ExecutionResult } from "../router/strategy-executor.js";
import { buildRecord, logRecord } from "../telemetry/history-logger.js";
import type { CircuitBreaker } from "../router/circuit-breaker.js";

export interface RouteInput {
  prompt: string;
  context?: string;
  focus?: string;
  strategy_override?: Strategy;
  provider_override?: ProviderName;
  auto_approve?: boolean;
  roles?: Record<string, string>;
  claude_analysis?: string;
  // For resuming a pending approval
  approval_id?: string;
  approved?: boolean;
  override_strategy?: Strategy;
  override_provider?: ProviderName;
}

export interface RouteOutputCompleted {
  status: "completed";
  task_type: string;
  strategy_used: string;
  providers_used: string[];
  response: string;
  consensus?: {
    consensus: string[];
    disagreements: Array<{ topic: string; positions: Record<string, string> }>;
    recommendations: Array<{ provider: string; recommendation: string }>;
  };
  raw_responses?: Array<{
    provider: string;
    response: string;
    latencyMs: number;
  }>;
  routing_metadata: {
    classifier_method: string;
    confidence: number;
    cost_usd: number;
    latency_ms: number;
    fallback_triggered: boolean;
  };
  filtered_responses?: Array<{ provider: string; reason: string }>;
  degraded?: boolean;
  degraded_reason?: string;
}

export interface RouteOutputPending {
  status: "pending_approval";
  approval_id: string;
  task_type: string;
  recommended_strategy: string;
  providers: string[];
  estimated_cost_usd: number;
  requires_approval_because: string[];
  message: string;
}

export interface RouteOutputRejected {
  status: "rejected";
  message: string;
}

export interface RouteOutputError {
  status: "error";
  message: string;
}

export type RouteOutput =
  | RouteOutputCompleted
  | RouteOutputPending
  | RouteOutputRejected
  | RouteOutputError;

/**
 * Route a prompt through the classification → approval → execution pipeline.
 */
export async function councilRoute(
  config: RoutingConfig,
  registry: ProviderRegistry,
  input: RouteInput,
  circuitBreaker?: CircuitBreaker
): Promise<RouteOutput> {
  // --- Handle pending approval resumption ---
  if (input.approval_id) {
    return handleApprovalResumption(config, registry, input, circuitBreaker);
  }

  // --- Step 1: Classify ---
  const { classification } = await classify(config, input.prompt, input.context);

  // Determine task type, strategy, and providers
  let taskType: TaskCategory;
  let strategy: Strategy;

  if (classification) {
    taskType = classification.taskType;
    strategy = input.strategy_override ?? config.taxonomy[taskType]?.strategy ?? "consensus";
  } else {
    // Classifier failed — fallback to consensus
    taskType = "audit"; // default category for consensus
    strategy = input.strategy_override ?? config.classifier.fallback_strategy;
  }

  // Apply provider override
  const providers = input.provider_override
    ? [input.provider_override]
    : getProvidersForStrategy(config, strategy, taskType);

  // --- Step 2: Server-side cost estimation (HIGH fix #1 — never trust caller) ---
  const costEstimate = estimateCost(config, input.prompt, strategy, providers as ProviderName[]);

  // --- Step 3: Approval gate (HIGH fix #2 — atomic gate + execute) ---
  const classificationForGate = classification ?? {
    taskType,
    confidence: 0,
    classifierMethod: "fallback" as const,
    rationale: "Classifier fallback",
  };

  // Skip approval gate if auto_approve is explicitly true
  if (input.auto_approve) {
    console.warn(
      `[council] auto_approve=true for ${taskType}/${strategy} (est. $${costEstimate.totalCostUsd.toFixed(4)})`
    );
  }

  if (!input.auto_approve) {
    const approvalCheck = checkApproval(config, classificationForGate, costEstimate, strategy);

    if (approvalCheck.requiresApproval) {
      const pending = createPendingApproval(
        classificationForGate,
        costEstimate,
        strategy,
        providers as ProviderName[],
        input.prompt,
        input.context,
        input.roles,
        input.claude_analysis
      );

      return {
        status: "pending_approval",
        approval_id: pending.approvalId,
        task_type: taskType,
        recommended_strategy: strategy,
        providers: providers,
        estimated_cost_usd: costEstimate.totalCostUsd,
        requires_approval_because: approvalCheck.reasons,
        message: `This operation requires approval. ${approvalCheck.reasons.join(". ")}.`,
      };
    }
  }

  // --- Step 4: Execute ---
  return executeAndFormat(
    config,
    registry,
    strategy,
    taskType,
    input.prompt,
    input.context,
    input.focus,
    classificationForGate.classifierMethod,
    classificationForGate.confidence,
    input.provider_override,
    circuitBreaker,
    input.roles,
    input.claude_analysis
  );
}

/**
 * Handle resumption of a pending approval.
 *
 * Uses a single resolvePendingApproval() call for atomic check-and-consume,
 * preventing race conditions between concurrent approval requests.
 */
async function handleApprovalResumption(
  config: RoutingConfig,
  registry: ProviderRegistry,
  input: RouteInput,
  circuitBreaker?: CircuitBreaker
): Promise<RouteOutput> {
  if (!input.approval_id) {
    return { status: "error", message: "No approval_id provided." };
  }

  // Determine resolution decision upfront
  const decision: "reject" | "approve" | "override" = input.approved === false
    ? "reject"
    : (input.override_strategy || input.override_provider ? "override" : "approve");

  const resolution = {
    decision,
    overrideStrategy: input.override_strategy,
    overrideProvider: input.override_provider,
  };

  // Atomic check-and-consume — no separate getPendingApproval() call
  const resolveResult = resolvePendingApproval(input.approval_id, resolution);

  if (resolveResult.status === "expired") {
    return {
      status: "error",
      message: "Approval expired. The 5-minute approval window has passed. Please re-initiate the request.",
    };
  }
  if (resolveResult.status === "not_found") {
    return {
      status: "error",
      message: "Approval not found. The approval ID does not match any pending request.",
    };
  }
  if (resolveResult.status === "invalid_override") {
    return {
      status: "error",
      message: "Invalid override. The specified strategy or provider override is not valid.",
    };
  }

  const resolved = resolveResult.approval;

  // Handle rejection
  if (input.approved === false) {
    return { status: "rejected", message: "Request rejected by user." };
  }

  // Use overridden provider if only one was set
  const resolvedProviderOverride = resolved.providers.length === 1 ? resolved.providers[0] : undefined;

  return executeAndFormat(
    config,
    registry,
    resolved.strategy,
    resolved.classification.taskType,
    resolved.prompt,
    resolved.context,
    undefined,
    resolved.classification.classifierMethod,
    resolved.classification.confidence,
    resolvedProviderOverride,
    circuitBreaker,
    resolved.roles,
    resolved.claudeAnalysis
  );
}

/**
 * Execute the strategy and format the response.
 */
async function executeAndFormat(
  config: RoutingConfig,
  registry: ProviderRegistry,
  strategy: Strategy,
  taskType: TaskCategory,
  prompt: string,
  context: string | undefined,
  focus: string | undefined,
  classifierMethod: string,
  confidence: number,
  providerOverride?: ProviderName,
  circuitBreaker?: CircuitBreaker,
  roles?: Record<string, string>,
  claudeAnalysis?: string
): Promise<RouteOutputCompleted | RouteOutputError> {
  // Add focus framing to prompt if provided
  const framedPrompt = focus ? `[Focus: ${focus}] ${prompt}` : prompt;

  let result: ExecutionResult;
  try {
    result = await executeStrategy(config, registry, strategy, taskType, framedPrompt, context, providerOverride, circuitBreaker, roles, claudeAnalysis);
  } catch (err) {
    return {
      status: "error",
      message: `Execution failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Build the primary response text
  const successfulResponses = result.responses.filter((r) => r.status === "success");
  const primaryResponse = successfulResponses.length > 0
    ? successfulResponses.map((r) => r.response).join("\n\n---\n\n")
    : "No providers returned a successful response.";

  const output: RouteOutputCompleted = {
    status: "completed",
    task_type: taskType,
    strategy_used: strategy,
    providers_used: successfulResponses.map((r) => r.provider),
    response: primaryResponse,
    routing_metadata: {
      classifier_method: classifierMethod,
      confidence,
      cost_usd: 0, // Actual cost tracked post-execution
      latency_ms: result.totalLatencyMs,
      fallback_triggered: result.fallbackTriggered,
    },
  };

  // Include consensus analysis for consensus strategy
  if (result.consensus) {
    output.consensus = result.consensus;
  }

  // Include filtered responses if any were removed
  if (result.filteredResponses && result.filteredResponses.length > 0) {
    output.filtered_responses = result.filteredResponses;
  }

  // Include degraded flag if set
  if (result.degraded) {
    output.degraded = result.degraded;
    output.degraded_reason = result.degradedReason;
  }

  // Include raw responses for consensus and pipeline strategies
  if (strategy !== "single") {
    output.raw_responses = result.responses.map((r) => ({
      provider: r.provider,
      response: r.response,
      latencyMs: r.latencyMs,
    }));
  }

  // --- Telemetry ---
  logRecord(buildRecord({
    prompt,
    taskType,
    classifierMethod,
    classifierConfidence: confidence,
    strategy,
    providersUsed: successfulResponses.map((r) => r.provider),
    providersFailed: result.failedProviders,
    fallbackTriggered: result.fallbackTriggered,
    explorationRoute: result.explorationRoute,
    humanApproved: null, // TODO: pass through from approval flow
    latencyMs: result.totalLatencyMs,
    costUsd: 0,
    success: successfulResponses.length > 0,
    agreementScore: null,
    responseText: primaryResponse,
  }));

  return output;
}
