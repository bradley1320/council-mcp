/**
 * History Analyzer — Offline analysis of routing history.
 *
 * Reads routing_history.json (JSONL) and produces:
 * 1. Answer rate per provider per category: the share of requests that came
 *    back with a usable answer. Reliability, not answer quality.
 * 2. Classifier accuracy audit
 * 3. Cost savings report
 * 4. Latency distribution
 */
import { RoutingRecordSchema, type RoutingRecord } from "./history-schema.js";

export interface ProviderAnswerRate {
  provider: string;
  category: string;
  /** Times the provider was asked. */
  asked: number;
  /** Times it came back with a usable answer. */
  answered: number;
  answerRate: number;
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
  answerRates: ProviderAnswerRate[];
  /** Records written before failures were tracked; left out of answerRates. */
  recordsWithoutFailureData: number;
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
      answerRates: [],
      recordsWithoutFailureData: 0,
      classifierStats: [],
      costReport: { totalCostUsd: 0, totalRoutes: 0, avgCostPerRoute: 0, hypotheticalConsensusCost: 0, savingsUsd: 0 },
      latencyStats: [],
    };
  }

  return {
    totalRecords: records.length,
    dateRange: getDateRange(records),
    answerRates: computeAnswerRates(records),
    recordsWithoutFailureData: records.filter((r) => r.providers_failed === undefined).length,
    classifierStats: computeClassifierStats(records),
    costReport: computeCostReport(records),
    latencyStats: computeLatencyStats(records),
  };
}

function getDateRange(records: RoutingRecord[]): { earliest: string; latest: string } {
  const sorted = records.map((r) => r.timestamp).sort();
  return { earliest: sorted[0], latest: sorted[sorted.length - 1] };
}

/**
 * answered / asked, per provider per category.
 *
 * providers_used lists only the providers that answered, so counting it
 * against r.success (as this once did) scored every listed provider 100%.
 * Failures have to come from providers_failed, and records without that field
 * are skipped. Claude is passed in by the caller, never asked, so never scored.
 */
function computeAnswerRates(records: RoutingRecord[]): ProviderAnswerRate[] {
  const map = new Map<string, { asked: number; answered: number }>();
  const tally = (provider: string, category: string, answered: boolean): void => {
    if (provider === "claude") return;
    const key = `${provider}:${category}`;
    const entry = map.get(key) ?? { asked: 0, answered: 0 };
    entry.asked++;
    if (answered) entry.answered++;
    map.set(key, entry);
  };

  for (const r of records) {
    if (r.providers_failed === undefined) continue;
    for (const provider of r.providers_used) tally(provider, r.task_type, true);
    for (const provider of r.providers_failed) tally(provider, r.task_type, false);
  }

  return Array.from(map.entries()).map(([key, stats]) => {
    const [provider, category] = key.split(":");
    return {
      provider,
      category,
      asked: stats.asked,
      answered: stats.answered,
      answerRate: stats.asked > 0 ? stats.answered / stats.asked : 0,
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
