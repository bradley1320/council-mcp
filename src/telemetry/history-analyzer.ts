/**
 * History Analyzer — Offline analysis of routing history.
 *
 * Reads routing_history.json (JSONL) and produces:
 * 1. Win rate per provider per category
 * 2. Classifier accuracy audit
 * 3. Cost savings report
 * 4. Latency distribution
 */
import { RoutingRecordSchema, type RoutingRecord } from "./history-schema.js";

export interface ProviderWinRate {
  provider: string;
  category: string;
  totalRoutes: number;
  successfulRoutes: number;
  winRate: number;
}

export interface ClassifierStats {
  method: string;
  count: number;
  avgConfidence: number;
  percentage: number;
}

export interface CostReport {
  totalCostUsd: number;
  totalRoutes: number;
  avgCostPerRoute: number;
  hypotheticalConsensusCost: number;
  savingsUsd: number;
}

export interface LatencyStats {
  provider: string;
  p50: number;
  p90: number;
  p99: number;
  avg: number;
  count: number;
}

export interface AnalysisResult {
  totalRecords: number;
  dateRange: { earliest: string; latest: string } | null;
  winRates: ProviderWinRate[];
  classifierStats: ClassifierStats[];
  costReport: CostReport;
  latencyStats: LatencyStats[];
}

/**
 * Parse JSONL content into validated RoutingRecords.
 */
export function parseHistory(jsonlContent: string): RoutingRecord[] {
  const records: RoutingRecord[] = [];
  const lines = jsonlContent.split("\n").filter((l) => l.trim());

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      const record = RoutingRecordSchema.parse(parsed);
      records.push(record);
    } catch {
      // Skip malformed lines
    }
  }

  return records;
}

/**
 * Analyze routing history records.
 */
export function analyzeHistory(records: RoutingRecord[]): AnalysisResult {
  if (records.length === 0) {
    return {
      totalRecords: 0,
      dateRange: null,
      winRates: [],
      classifierStats: [],
      costReport: { totalCostUsd: 0, totalRoutes: 0, avgCostPerRoute: 0, hypotheticalConsensusCost: 0, savingsUsd: 0 },
      latencyStats: [],
    };
  }

  return {
    totalRecords: records.length,
    dateRange: getDateRange(records),
    winRates: computeWinRates(records),
    classifierStats: computeClassifierStats(records),
    costReport: computeCostReport(records),
    latencyStats: computeLatencyStats(records),
  };
}

function getDateRange(records: RoutingRecord[]): { earliest: string; latest: string } {
  const sorted = records.map((r) => r.timestamp).sort();
  return { earliest: sorted[0], latest: sorted[sorted.length - 1] };
}

function computeWinRates(records: RoutingRecord[]): ProviderWinRate[] {
  const map = new Map<string, { total: number; success: number }>();

  for (const r of records) {
    for (const provider of r.providers_used) {
      const key = `${provider}:${r.task_type}`;
      const entry = map.get(key) ?? { total: 0, success: 0 };
      entry.total++;
      if (r.success) entry.success++;
      map.set(key, entry);
    }
  }

  return Array.from(map.entries()).map(([key, stats]) => {
    const [provider, category] = key.split(":");
    return {
      provider,
      category,
      totalRoutes: stats.total,
      successfulRoutes: stats.success,
      winRate: stats.total > 0 ? stats.success / stats.total : 0,
    };
  });
}

function computeClassifierStats(records: RoutingRecord[]): ClassifierStats[] {
  const map = new Map<string, { count: number; totalConfidence: number }>();

  for (const r of records) {
    const entry = map.get(r.classifier_method) ?? { count: 0, totalConfidence: 0 };
    entry.count++;
    entry.totalConfidence += r.classifier_confidence;
    map.set(r.classifier_method, entry);
  }

  return Array.from(map.entries()).map(([method, stats]) => ({
    method,
    count: stats.count,
    avgConfidence: stats.count > 0 ? stats.totalConfidence / stats.count : 0,
    percentage: (stats.count / records.length) * 100,
  }));
}

function computeCostReport(records: RoutingRecord[]): CostReport {
  const totalCostUsd = records.reduce((sum, r) => sum + r.cost_usd, 0);
  // Hypothetical: if every route used consensus (3 providers), cost would be 3x single
  const singleRoutes = records.filter((r) => r.selected_strategy === "single");
  const hypotheticalExtra = singleRoutes.reduce((sum, r) => sum + r.cost_usd * 2, 0); // 2x more for the extra 2 providers
  const hypotheticalConsensusCost = totalCostUsd + hypotheticalExtra;

  return {
    totalCostUsd,
    totalRoutes: records.length,
    avgCostPerRoute: records.length > 0 ? totalCostUsd / records.length : 0,
    hypotheticalConsensusCost,
    savingsUsd: hypotheticalConsensusCost - totalCostUsd,
  };
}

function computeLatencyStats(records: RoutingRecord[]): LatencyStats[] {
  const map = new Map<string, number[]>();

  for (const r of records) {
    for (const provider of r.providers_used) {
      const arr = map.get(provider) ?? [];
      arr.push(r.latency_ms);
      map.set(provider, arr);
    }
  }

  return Array.from(map.entries()).map(([provider, latencies]) => {
    latencies.sort((a, b) => a - b);
    return {
      provider,
      p50: percentile(latencies, 50),
      p90: percentile(latencies, 90),
      p99: percentile(latencies, 99),
      avg: latencies.reduce((a, b) => a + b, 0) / latencies.length,
      count: latencies.length,
    };
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}
