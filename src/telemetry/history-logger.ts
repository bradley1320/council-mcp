/**
 * History Logger — JSONL append to data/routing_history.json.
 *
 * Writes one RoutingRecord per line for efficient appending.
 * Auto-creates the data directory if it doesn't exist.
 * Non-blocking: logging failures are warned but never throw.
 */
import { createHash } from "crypto";
import { appendFileSync, mkdirSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { RoutingRecordSchema, type RoutingRecord } from "./history-schema.js";
import { countTokens } from "../utils/token-counter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_HISTORY_PATH = resolve(__dirname, "..", "..", "data", "routing_history.json");

let historyPathOverride: string | null = null;

/**
 * Where routing records are written and read.
 *
 * COUNCIL_HISTORY_PATH is read on every call, not captured at import, so the
 * test suite can point it at a scratch file. Before it could, every run of
 * the suite appended its mocked routes to the real history -- about nine in
 * ten of the records on the machine where this was found, and those are what
 * council_status went on to report as the recent success rate.
 */
export function getHistoryPath(): string {
  return historyPathOverride ?? (process.env["COUNCIL_HISTORY_PATH"] || DEFAULT_HISTORY_PATH);
}

/**
 * Override the history file path (for testing).
 */
export function setHistoryPath(path: string): void {
  historyPathOverride = path;
}

/**
 * Drop any override set by setHistoryPath.
 */
export function resetHistoryPath(): void {
  historyPathOverride = null;
}

/**
 * Hash a prompt for privacy-safe logging.
 */
export function hashPrompt(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex");
}

/**
 * Build a RoutingRecord from execution results.
 */
export function buildRecord(params: {
  prompt: string;
  taskType: string;
  classifierMethod: string;
  classifierConfidence: number;
  strategy: string;
  providersUsed: string[];
  /**
   * Required, not defaulted: a caller that forgot it would log "nobody
   * failed", which is how every provider came to read 100% in the first place.
   */
  providersFailed: string[];
  fallbackTriggered: boolean;
  explorationRoute: boolean;
  humanApproved: boolean | null;
  latencyMs: number;
  costUsd: number;
  success: boolean;
  agreementScore: number | null;
  responseText: string;
}): RoutingRecord {
  return {
    timestamp: new Date().toISOString(),
    prompt_hash: hashPrompt(params.prompt),
    input_tokens: countTokens(params.prompt),
    task_type: params.taskType,
    classifier_method: params.classifierMethod as RoutingRecord["classifier_method"],
    classifier_confidence: params.classifierConfidence,
    selected_strategy: params.strategy as RoutingRecord["selected_strategy"],
    providers_used: params.providersUsed,
    providers_failed: params.providersFailed,
    fallback_triggered: params.fallbackTriggered,
    exploration_route: params.explorationRoute,
    human_approved: params.humanApproved,
    latency_ms: params.latencyMs,
    cost_usd: params.costUsd,
    success: params.success,
    agreement_score: params.agreementScore,
    output_tokens: countTokens(params.responseText),
  };
}

/**
 * Append a routing record to the history file.
 * Non-blocking: warns on failure, never throws.
 */
export function logRecord(record: RoutingRecord): void {
  try {
    // Validate before writing
    RoutingRecordSchema.parse(record);

    const historyPath = getHistoryPath();

    // Ensure data directory exists
    const dir = dirname(historyPath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    appendFileSync(historyPath, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    console.warn(
      "[council] Failed to log routing record:",
      err instanceof Error ? err.message : String(err)
    );
  }
}
