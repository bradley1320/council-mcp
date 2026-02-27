#!/usr/bin/env npx tsx
/**
 * Multi-Armed Bandit Weight Updater
 *
 * Reads routing_history.json, computes empirical win rates per provider
 * per category over a rolling window, applies exponential moving average,
 * and outputs suggested provider_strengths updates as a human-readable diff.
 *
 * Usage: npx tsx scripts/bandit-update.ts [path-to-history] [--window-days=30] [--alpha=0.3]
 *
 * Does NOT auto-apply changes — produces diffs for human review.
 */
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { parseHistory } from "../src/telemetry/history-analyzer.js";
import type { RoutingRecord } from "../src/telemetry/history-schema.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface BanditConfig {
  windowDays: number;
  alpha: number; // EMA smoothing factor (0-1). Higher = more weight to recent data.
}

export interface ProviderScore {
  provider: string;
  category: string;
  empiricalWinRate: number;
  sampleCount: number;
  currentStrength: number;
  suggestedStrength: number;
  delta: number;
}

export interface BanditResult {
  scores: ProviderScore[];
  configDiff: string;
  totalRecordsAnalyzed: number;
  windowStart: string;
  windowEnd: string;
}

/**
 * Compute empirical win rates from routing history within a time window.
 */
export function computeWinRates(
  records: RoutingRecord[],
  windowDays: number
): Map<string, { wins: number; total: number }> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);

  const windowed = records.filter((r) => new Date(r.timestamp) >= cutoff);
  const map = new Map<string, { wins: number; total: number }>();

  for (const r of windowed) {
    for (const provider of r.providers_used) {
      const key = `${provider}:${r.task_type}`;
      const entry = map.get(key) ?? { wins: 0, total: 0 };
      entry.total++;
      if (r.success) entry.wins++;
      map.set(key, entry);
    }
  }

  return map;
}

/**
 * Apply exponential moving average to blend current strengths with empirical data.
 *
 * Formula: new_strength = alpha * empirical_score + (1 - alpha) * current_strength
 * Where empirical_score is win_rate scaled to 0-10.
 */
export function computeSuggestedStrengths(
  winRates: Map<string, { wins: number; total: number }>,
  currentStrengths: Record<string, Record<string, number>>,
  alpha: number
): ProviderScore[] {
  const scores: ProviderScore[] = [];

  for (const [key, stats] of winRates.entries()) {
    const [provider, category] = key.split(":");
    const empiricalWinRate = stats.total > 0 ? stats.wins / stats.total : 0;
    const empiricalScore = empiricalWinRate * 10; // Scale to 0-10 range

    const currentStrength = currentStrengths[category]?.[provider] ?? 5.0;

    // EMA blend: higher alpha = more weight on empirical data
    const suggestedStrength = alpha * empiricalScore + (1 - alpha) * currentStrength;
    // Clamp to valid range and round to 1 decimal
    const clamped = Math.round(Math.max(0, Math.min(10, suggestedStrength)) * 10) / 10;

    scores.push({
      provider,
      category,
      empiricalWinRate,
      sampleCount: stats.total,
      currentStrength,
      suggestedStrength: clamped,
      delta: Math.round((clamped - currentStrength) * 10) / 10,
    });
  }

  // Sort by category, then provider
  scores.sort((a, b) => a.category.localeCompare(b.category) || a.provider.localeCompare(b.provider));

  return scores;
}

/**
 * Generate a human-readable config diff showing suggested changes.
 */
export function generateConfigDiff(scores: ProviderScore[]): string {
  const lines: string[] = [];
  lines.push("# Suggested provider_strengths updates");
  lines.push("# Based on empirical routing history analysis");
  lines.push("");

  // Group by category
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
      lines.push(`      ${score.provider}: ${score.suggestedStrength}${sign} (${score.sampleCount} samples, ${(score.empiricalWinRate * 100).toFixed(1)}% win rate)`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Run the full bandit update analysis.
 */
export function runBanditUpdate(
  records: RoutingRecord[],
  currentStrengths: Record<string, Record<string, number>>,
  banditConfig: BanditConfig
): BanditResult {
  const winRates = computeWinRates(records, banditConfig.windowDays);
  const scores = computeSuggestedStrengths(winRates, currentStrengths, banditConfig.alpha);
  const configDiff = generateConfigDiff(scores);

  const timestamps = records.map((r) => r.timestamp).sort();

  return {
    scores,
    configDiff,
    totalRecordsAnalyzed: records.length,
    windowStart: timestamps[0] ?? "",
    windowEnd: timestamps[timestamps.length - 1] ?? "",
  };
}

// --- CLI entry point ---
if (process.argv[1]?.includes("bandit-update")) {
  const defaultPath = resolve(__dirname, "..", "data", "routing_history.json");
  const args = process.argv.slice(2);

  // Parse args
  let historyPath = defaultPath;
  let windowDays = 30;
  let alpha = 0.3;

  for (const arg of args) {
    if (arg.startsWith("--window-days=")) {
      windowDays = parseInt(arg.split("=")[1], 10) || 30;
    } else if (arg.startsWith("--alpha=")) {
      alpha = parseFloat(arg.split("=")[1]) || 0.3;
    } else if (!arg.startsWith("--")) {
      historyPath = arg;
    }
  }

  try {
    const content = readFileSync(historyPath, "utf8");
    const records = parseHistory(content);

    // Extract current strengths from config
    const configPath = resolve(__dirname, "..", "config", "routing_config.yaml");
    const yaml = await import("js-yaml");
    const configRaw = readFileSync(configPath, "utf8");
    const config = yaml.load(configRaw) as any;

    const currentStrengths: Record<string, Record<string, number>> = {};
    for (const [category, catConfig] of Object.entries(config.taxonomy ?? {})) {
      currentStrengths[category] = (catConfig as any).provider_strengths ?? {};
    }

    const result = runBanditUpdate(records, currentStrengths, { windowDays, alpha });

    console.log("=== Council Bandit Weight Update ===\n");
    console.log(`Records analyzed: ${result.totalRecordsAnalyzed}`);
    console.log(`Window: ${windowDays} days (alpha=${alpha})`);
    if (result.windowStart) {
      console.log(`Data range: ${result.windowStart} → ${result.windowEnd}`);
    }
    console.log("\n--- Suggested Config Changes ---\n");
    console.log(result.configDiff);

    const changedScores = result.scores.filter((s) => s.delta !== 0);
    if (changedScores.length === 0) {
      console.log("No changes suggested — current config matches empirical data.");
    } else {
      console.log(`${changedScores.length} strength value(s) would change.`);
      console.log("\nReview the diff above and manually update config/routing_config.yaml if the changes look reasonable.");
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
