/**
 * council_pipeline — Sequential multi-model orchestration.
 *
 * Executes a chain of provider steps where each step's output feeds into the next.
 * Use for generate→evaluate, draft→refine, or research→synthesize workflows.
 */
import type { RoutingConfig } from "../config/routing-config.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { ProviderName } from "../config/taxonomy.js";
import type { Provider, ProviderResponse } from "../providers/provider.js";
import { estimateCost } from "../router/cost-estimator.js";
import { buildRecord, logRecord } from "../telemetry/history-logger.js";
import { getTimeoutForProvider } from "../router/strategy-executor.js";
import type { CircuitBreaker } from "../router/circuit-breaker.js";

export interface PipelineStep {
  provider: ProviderName;
  instruction: string;
  inject_previous?: boolean; // default true
}

export interface PipelineInput {
  initial_prompt: string;
  context?: string;
  steps: PipelineStep[];
  roles?: Record<string, string>;
}

export interface PipelineStepResult {
  step: number;
  provider: string;
  instruction: string;
  latency_ms: number;
  status: "success" | "error" | "timeout";
  output_preview: string;
  error?: string;
}

export interface PipelineOutputCompleted {
  status: "completed";
  steps_executed: number;
  final_output: string;
  pipeline_trace: PipelineStepResult[];
  total_cost_usd: number;
  total_latency_ms: number;
}

export interface PipelineOutputError {
  status: "error";
  message: string;
  steps_executed: number;
  pipeline_trace: PipelineStepResult[];
  total_latency_ms: number;
}

export type PipelineOutput = PipelineOutputCompleted | PipelineOutputError;

const PREVIEW_LENGTH = 200;

/**
 * Execute a sequential multi-model pipeline.
 */
export async function councilPipeline(
  config: RoutingConfig,
  registry: ProviderRegistry,
  input: PipelineInput,
  circuitBreaker?: CircuitBreaker
): Promise<PipelineOutput> {
  const startTime = Date.now();
  const available = await registry.getAvailableProviders();
  const availableMap = new Map(available.map((p) => [p.name, p]));

  const trace: PipelineStepResult[] = [];
  let currentInput = input.context
    ? `${input.initial_prompt}\n\nContext:\n${input.context}`
    : input.initial_prompt;
  let lastOutput = "";
  let totalCostUsd = 0;

  for (let i = 0; i < input.steps.length; i++) {
    const step = input.steps[i];
    const stepNum = i + 1;
    const injectPrevious = step.inject_previous !== false; // default true

    // Build the prompt for this step
    let stepPrompt: string;
    if (i === 0) {
      stepPrompt = `${step.instruction}\n\n${currentInput}`;
    } else if (injectPrevious && lastOutput) {
      stepPrompt = `${step.instruction}\n\n--- Previous step output ---\n${lastOutput}\n\n--- Original task ---\n${input.initial_prompt}`;
    } else {
      stepPrompt = `${step.instruction}\n\n${input.initial_prompt}`;
    }

    // Find the provider
    const provider = availableMap.get(step.provider);
    if (!provider) {
      trace.push({
        step: stepNum,
        provider: step.provider,
        instruction: step.instruction,
        latency_ms: 0,
        status: "error",
        output_preview: "",
        error: `Provider "${step.provider}" is not available`,
      });
      logPipelineRun(input.initial_prompt, trace, Date.now() - startTime, totalCostUsd, lastOutput);

      return {
        status: "error",
        message: `Pipeline failed at step ${stepNum}: provider "${step.provider}" is not available.`,
        steps_executed: i,
        pipeline_trace: trace,
        total_latency_ms: Date.now() - startTime,
      };
    }

    // Estimate cost for this step
    const stepCost = estimateCost(config, stepPrompt, "single", [step.provider]);
    totalCostUsd += stepCost.totalCostUsd;

    // Apply role if provided
    const role = input.roles?.[step.provider];
    const rolePrompt = role ? `${role}\n\n${stepPrompt}` : stepPrompt;

    // Execute the step with per-provider timeout
    const timeoutMs = getTimeoutForProvider(config, step.provider);
    const response = await safeQuery(provider, rolePrompt, timeoutMs, circuitBreaker, registry);

    trace.push({
      step: stepNum,
      provider: step.provider,
      instruction: step.instruction,
      latency_ms: response.latencyMs,
      status: response.status,
      output_preview: response.response.slice(0, PREVIEW_LENGTH),
      error: response.error,
    });

    if (response.status !== "success") {
      logPipelineRun(input.initial_prompt, trace, Date.now() - startTime, totalCostUsd, lastOutput);
      return {
        status: "error",
        message: `Pipeline failed at step ${stepNum} (${step.provider}): ${response.error ?? response.status}`,
        steps_executed: i,
        pipeline_trace: trace,
        total_latency_ms: Date.now() - startTime,
      };
    }

    lastOutput = response.response;
  }

  const totalLatencyMs = Date.now() - startTime;
  logPipelineRun(input.initial_prompt, trace, totalLatencyMs, totalCostUsd, lastOutput);

  return {
    status: "completed",
    steps_executed: input.steps.length,
    final_output: lastOutput,
    pipeline_trace: trace,
    total_cost_usd: totalCostUsd,
    total_latency_ms: totalLatencyMs,
  };
}

/**
 * Safely query a provider, catching all errors.
 * Integrates with circuit breaker for health tracking.
 */
async function safeQuery(
  provider: Provider,
  prompt: string,
  timeoutMs: number,
  circuitBreaker?: CircuitBreaker,
  registry?: ProviderRegistry
): Promise<ProviderResponse> {
  if (circuitBreaker && !circuitBreaker.isAvailable(provider.name)) {
    return {
      provider: provider.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: `Provider ${provider.name} is unhealthy (circuit breaker open)`,
    };
  }

  try {
    const response = await provider.query(prompt, timeoutMs);
    // The query is a better probe than anything synthetic — record its verdict.
    registry?.noteQueryOutcome(response);
    if (circuitBreaker) {
      if (response.status === "success") {
        circuitBreaker.recordSuccess(provider.name);
      } else {
        circuitBreaker.recordFailure(provider.name);
      }
    }
    return response;
  } catch (err) {
    if (circuitBreaker) {
      circuitBreaker.recordFailure(provider.name);
    }
    return {
      provider: provider.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * One record per step, then one for the run.
 *
 * Called on every exit, failed ones included. It used to run only after the
 * last step succeeded, so a step that failed was never written down and no
 * provider was ever charged with a pipeline failure.
 */
function logPipelineRun(
  prompt: string,
  trace: PipelineStepResult[],
  totalLatencyMs: number,
  totalCostUsd: number,
  lastOutput: string
): void {
  const answered = (s: PipelineStepResult): boolean => s.status === "success";

  for (const step of trace) {
    logRecord(buildRecord({
      prompt,
      taskType: "pipeline-step",
      classifierMethod: "override",
      classifierConfidence: 1.0,
      strategy: "pipeline",
      providersUsed: answered(step) ? [step.provider] : [],
      providersFailed: answered(step) ? [] : [step.provider],
      fallbackTriggered: false,
      explorationRoute: false,
      humanApproved: null,
      latencyMs: step.latency_ms,
      costUsd: 0,
      success: answered(step),
      agreementScore: null,
      responseText: step.output_preview,
    }));
  }

  logRecord(buildRecord({
    prompt,
    taskType: "pipeline",
    classifierMethod: "override",
    classifierConfidence: 1.0,
    strategy: "pipeline",
    providersUsed: trace.filter(answered).map((s) => s.provider),
    providersFailed: trace.filter((s) => !answered(s)).map((s) => s.provider),
    fallbackTriggered: false,
    explorationRoute: false,
    humanApproved: null,
    latencyMs: totalLatencyMs,
    costUsd: totalCostUsd,
    success: trace.length > 0 && trace.every(answered),
    agreementScore: null,
    responseText: lastOutput,
  }));
}
