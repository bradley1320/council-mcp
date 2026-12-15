#!/usr/bin/env npx tsx
/**
 * Offline analysis script for routing history.
 *
 * Usage: npx tsx scripts/analyze-history.ts [path-to-history]
 * Default: COUNCIL_HISTORY_PATH, else data/routing_history.json
 */
import { readFileSync } from "fs";
import { parseHistory, analyzeHistory } from "../src/telemetry/history-analyzer.js";
import { getHistoryPath } from "../src/telemetry/history-logger.js";

const historyPath = process.argv[2] ?? getHistoryPath();

try {
  const content = readFileSync(historyPath, "utf8");
  const records = parseHistory(content);
  const analysis = analyzeHistory(records);

  console.log("=== Council Routing History Analysis ===\n");
  console.log(`Total records: ${analysis.totalRecords}`);
  if (analysis.dateRange) {
    console.log(`Date range: ${analysis.dateRange.earliest} → ${analysis.dateRange.latest}`);
  }

  console.log("\n--- Answer Rate per Provider per Category ---");
  console.log("  (usable answers / times asked; reliability, not answer quality)");
  if (analysis.recordsWithoutFailureData > 0) {
    console.log(`  Skipped ${analysis.recordsWithoutFailureData} records written before failures were tracked.`);
  }
  for (const ar of analysis.answerRates) {
    console.log(`  ${ar.provider}/${ar.category}: ${(ar.answerRate * 100).toFixed(1)}% (${ar.answered}/${ar.asked})`);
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
