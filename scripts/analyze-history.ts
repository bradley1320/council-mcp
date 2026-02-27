#!/usr/bin/env npx tsx
/**
 * Offline analysis script for routing history.
 *
 * Usage: npx tsx scripts/analyze-history.ts [path-to-history]
 * Default: data/routing_history.json
 */
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { parseHistory, analyzeHistory } from "../src/telemetry/history-analyzer.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const defaultPath = resolve(__dirname, "..", "data", "routing_history.json");
const historyPath = process.argv[2] ?? defaultPath;

try {
  const content = readFileSync(historyPath, "utf8");
  const records = parseHistory(content);
  const analysis = analyzeHistory(records);

  console.log("=== Council Routing History Analysis ===\n");
  console.log(`Total records: ${analysis.totalRecords}`);
  if (analysis.dateRange) {
    console.log(`Date range: ${analysis.dateRange.earliest} → ${analysis.dateRange.latest}`);
  }

  console.log("\n--- Win Rate per Provider per Category ---");
  for (const wr of analysis.winRates) {
    console.log(`  ${wr.provider}/${wr.category}: ${(wr.winRate * 100).toFixed(1)}% (${wr.successfulRoutes}/${wr.totalRoutes})`);
  }

  console.log("\n--- Classifier Distribution ---");
  for (const cs of analysis.classifierStats) {
    console.log(`  ${cs.method}: ${cs.count} routes (${cs.percentage.toFixed(1)}%), avg confidence: ${cs.avgConfidence.toFixed(2)}`);
  }

  console.log("\n--- Cost Report ---");
  console.log(`  Total cost: $${analysis.costReport.totalCostUsd.toFixed(4)}`);
  console.log(`  Avg cost/route: $${analysis.costReport.avgCostPerRoute.toFixed(4)}`);
  console.log(`  Hypothetical consensus cost: $${analysis.costReport.hypotheticalConsensusCost.toFixed(4)}`);
  console.log(`  Savings from smart routing: $${analysis.costReport.savingsUsd.toFixed(4)}`);

  console.log("\n--- Latency Distribution ---");
  for (const ls of analysis.latencyStats) {
    console.log(`  ${ls.provider}: p50=${ls.p50}ms, p90=${ls.p90}ms, p99=${ls.p99}ms, avg=${ls.avg.toFixed(0)}ms (${ls.count} samples)`);
  }
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === "ENOENT") {
    console.log(`No routing history found at ${historyPath}`);
    console.log("Run some council_route/council_pipeline/council_audit calls first.");
  } else {
    console.error("Error analyzing history:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
