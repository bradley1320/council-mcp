#!/usr/bin/env npx tsx
/**
 * Provider strength suggestions from answer rates.
 *
 * What this measures: for each provider and task category, how often the
 * provider came back with a usable answer when it was asked -- not an error,
 * not a timeout, not a reply the junk filter dropped. That is reliability. It
 * says nothing about whether an answer was right or good: nothing in the
 * routing history records answer quality.
 *
 * The answer rate (0-1) is scaled to 0-10 and blended into the configured
 * provider_strengths with an exponential moving average, then printed as a
 * diff for a human to review. Nothing is applied automatically.
 *
 * Records written before failures were tracked carry no providers_failed
 * field and are skipped. In them a provider that failed looks the same as one
 * that was never asked, which is how every provider used to read 100%.
 *
 * Usage: npx tsx scripts/bandit-update.ts [path-to-history] [--window-days=30] [--alpha=0.3]
 */
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { parseHistory } from "../src/telemetry/history-analyzer.js";
import { getHistoryPath } from "../src/telemetry/history-logger.js";
import type { RoutingRecord } from "../src/telemetry/history-schema.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface BanditConfig {
  windowDays: number;
  alpha: number; // EMA smoothing factor (0-1). Higher = more weight to recent data.
}

export interface ProviderScore {
  provider: string;
  category: string;
  /** Share of requests answered usably, 0-1. Reliability, not quality. */
  answerRate: number;
  /** How many times the provider was asked. */
  sampleCount: number;
  currentStrength: number;
  suggestedStrength: number;
  delta: number;
}

export interface BanditResult {
  scores: ProviderScore[];
  configDiff: string;
  totalRecordsAnalyzed: number;
  /** Records with no providers_failed field, so no way to see failures. */
  recordsWithoutFailureData: number;
  windowStart: string;
  windowEnd: string;
}

/** Claude's text is passed in by the caller, never requested by this server. */
const NOT_ASKED_BY_SERVER = new Set(["claude"]);

/**
 * Answered and asked counts per provider per category, inside the window.
 */
export function computeAnswerRates(
  records: RoutingRecord[],
  windowDays: number
): Map<string, { answered: number; asked: number }> {
  const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const map = new Map<string, { answered: number; asked: number }>();

  const tally = (provider: string, category: string, answered: boolean): void => {
    if (NOT_ASKED_BY_SERVER.has(provider)) return;
    const key = `${provider}:${category}`;
    const entry = map.get(key) ?? { answered: 0, asked: 0 };
    entry.asked++;
    if (answered) entry.answered++;
    map.set(key, entry);
  };

  for (const r of records) {
    if (new Date(r.timestamp) < cutoff) continue;
    if (r.providers_failed === undefined) continue;
    for (const provider of r.providers_used) tally(provider, r.task_type, true);
    for (const provider of r.providers_failed) tally(provider, r.task_type, false);
  }

  return map;
}

/**
 * Blend answer rates into the configured strengths.
 *
 * new_strength = alpha * (answer_rate * 10) + (1 - alpha) * current_strength
 */
export function computeSuggestedStrengths(
  answerRates: Map<string, { answered: number; asked: number }>,
  currentStrengths: Record<string, Record<string, number>>,
  alpha: number
): ProviderScore[] {
  const scores: ProviderScore[] = [];

  for (const [key, stats] of answerRates.entries()) {
    const [provider, category] = key.split(":");
    const answerRate = stats.asked > 0 ? stats.answered / stats.asked : 0;
    const currentStrength = currentStrengths[category]?.[provider] ?? 5.0;

    const suggested = alpha * (answerRate * 10) + (1 - alpha) * currentStrength;
    const clamped = Math.round(Math.max(0, Math.min(10, suggested)) * 10) / 10;

    scores.push({
      provider,
      category,
      answerRate,
      sampleCount: stats.asked,
      currentStrength,
      suggestedStrength: clamped,
      delta: Math.round((clamped - currentStrength) * 10) / 10,
    });
  }

  scores.sort((a, b) => a.category.localeCompare(b.category) || a.provider.localeCompare(b.provider));
  return scores;
}

/**
 * Generate a human-readable config diff showing suggested changes.
 */
export function generateConfigDiff(scores: ProviderScore[]): string {
  const lines: string[] = [];
  lines.push("# Suggested provider_strengths, from answer rates.");
  lines.push("# Answer rate = share of requests that came back with a usable answer");
  lines.push("# (not an error, timeout or junk-filtered reply). It measures reliability,");
  lines.push("# not answer quality.");
  lines.push("");

  const byCategory = new Map<string, ProviderScore[]>();
  for (const score of scores) {
    const arr = byCategory.get(score.category) ?? [];
    arr.push(score);
    byCategory.set(score.category, arr);
  }

  for (const [category, categoryScores] of byCategory.entries()) {
    lines.push(`  ${category}:`);
    lines.push(`    provider_strengths:`);

    for (const score of categoryScores) {
      const arrow = score.delta > 0 ? "↑" : score.delta < 0 ? "↓" : "=";
      const deltaStr = score.delta > 0 ? `+${score.delta}` : `${score.delta}`;
      const sign = score.delta !== 0 ? ` # was ${score.currentStrength} ${arrow} ${deltaStr}` : " # unchanged";
      lines.push(
        `      ${score.provider}: ${score.suggestedStrength}${sign} ` +
          `(asked ${score.sampleCount}, ${(score.answerRate * 100).toFixed(1)}% answered)`
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Run the full analysis.
 */
export function runBanditUpdate(
  records: RoutingRecord[],
  currentStrengths: Record<string, Record<string, number>>,
  banditConfig: BanditConfig
): BanditResult {
  const answerRates = computeAnswerRates(records, banditConfig.windowDays);
  const scores = computeSuggestedStrengths(answerRates, currentStrengths, banditConfig.alpha);
  const configDiff = generateConfigDiff(scores);

  const timestamps = records.map((r) => r.timestamp).sort();

  return {
    scores,
    configDiff,
    totalRecordsAnalyzed: records.length,
    recordsWithoutFailureData: records.filter((r) => r.providers_failed === undefined).length,
    windowStart: timestamps[0] ?? "",
    windowEnd: timestamps[timestamps.length - 1] ?? "",
  };
}

// --- CLI entry point ---
if (process.argv[1]?.includes("bandit-update")) {
  const args = process.argv.slice(2);

  let historyPath = getHistoryPath();
  let windowDays = 30;
  let alpha = 0.3;

  for (const arg of args) {
    if (arg.startsWith("--window-days=")) {
      windowDays = parseInt(arg.split("=")[1], 10) || 30;
    } else if (arg.startsWith("--alpha=")) {
      alpha = parseFloat(arg.split("=")[1]) || 0.3;
    } else if (arg.startsWith("--")) {
      console.error(`Unknown option ${arg}. Use --window-days=N and --alpha=X (with "=").`);
      process.exit(2);
    } else {
      historyPath = arg;
    }
  }

  try {
    const content = readFileSync(historyPath, "utf8");
    const records = parseHistory(content);

    const configPath = resolve(__dirname, "..", "config", "routing_config.yaml");
    const yaml = await import("js-yaml");
    const config = yaml.load(readFileSync(configPath, "utf8")) as {
      taxonomy?: Record<string, { provider_strengths?: Record<string, number> }>;
    };

    const currentStrengths: Record<string, Record<string, number>> = {};
    for (const [category, catConfig] of Object.entries(config.taxonomy ?? {})) {
      currentStrengths[category] = catConfig.provider_strengths ?? {};
    }

    const result = runBanditUpdate(records, currentStrengths, { windowDays, alpha });

    console.log("=== Provider strength suggestions (answer rate) ===\n");
    console.log(`Records read: ${result.totalRecordsAnalyzed}`);
    if (result.recordsWithoutFailureData > 0) {
      console.log(
        `Skipped: ${result.recordsWithoutFailureData} written before failures were tracked ` +
          "(they cannot tell a failure from not asking)."
      );
    }
    console.log(`Window: ${windowDays} days (alpha=${alpha})`);
    if (result.windowStart) {
      console.log(`Data range: ${result.windowStart} → ${result.windowEnd}`);
    }

    if (result.scores.length === 0) {
      console.log("\nNo usable records in the window yet. Route some tasks first.");
    } else {
      console.log("\n--- Suggested Config Changes ---\n");
      console.log(result.configDiff);
      const changed = result.scores.filter((s) => s.delta !== 0);
      console.log(
        changed.length === 0
          ? "No changes suggested."
          : `${changed.length} strength value(s) would change. Review the diff and edit config/routing_config.yaml by hand if it looks right.`
      );
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      console.log(`No routing history found at ${historyPath}`);
      console.log("Run some council_route calls first to accumulate routing data.");
    } else {
      console.error("Error running bandit update:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  }
}
