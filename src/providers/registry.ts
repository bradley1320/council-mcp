import { Provider, ProviderHealthReport, ProviderResponse } from "./provider.js";
import { healthFromQuery, reportFromAvailability } from "./health.js";

/**
 * How long a verified health report is trusted before it is worth re-probing.
 * Long, because probing gemini means spawning a CLI and waiting seconds, and
 * because nothing that lands in here (a revoked key, a refused tier) fixes
 * itself on a short timer. Transient runtime failures are the circuit
 * breaker's job, not this cache's.
 */
const DEFAULT_HEALTH_TTL_MS = 5 * 60_000;

export interface ResolvedProviders {
  available: Provider[];
  /** Why each of the others was left out — never silently dropped. */
  skipped: ProviderHealthReport[];
}

export class ProviderRegistry {
  private providers: Provider[] = [];

  /**
   * Only ever holds health we actually measured: a live probe, or the outcome
   * of a real query. Results from the cheap `isAvailable` check are not stored,
   * because "the binary starts" is not a finding about whether it can answer
   * and caching it as one is how the original bug persisted.
   */
  private healthCache = new Map<string, ProviderHealthReport>();
  private readonly healthTtlMs: number;

  constructor(options: { healthTtlMs?: number } = {}) {
    this.healthTtlMs = options.healthTtlMs ?? DEFAULT_HEALTH_TTL_MS;
  }

  register(provider: Provider): void {
    this.providers.push(provider);
  }

  private freshHealth(name: string): ProviderHealthReport | null {
    const cached = this.healthCache.get(name);
    if (!cached) return null;
    return Date.now() - cached.checkedAt < this.healthTtlMs ? cached : null;
  }

  /**
   * Which providers to query, and why the rest were left out.
   *
   * Uses verified health when it is fresh, and otherwise falls back to the
   * cheap reachability check rather than blocking on a live probe — the hot
   * path cannot afford seconds per provider per call.
   *
   * Falling back optimistically is deliberate. A real query is a better probe
   * than any synthetic one, and when it fails the error reaches the caller
   * with the provider's own words attached, which is more use than quietly
   * dropping the provider and reporting a smaller council.
   */
  async resolveProviders(): Promise<ResolvedProviders> {
    const results = await Promise.allSettled(
      this.providers.map(async (provider) => {
        const cached = this.freshHealth(provider.name);
        if (cached) return { provider, health: cached };
        return { provider, health: await reportFromAvailability(provider) };
      })
    );

    const available: Provider[] = [];
    const skipped: ProviderHealthReport[] = [];

    for (let i = 0; i < results.length; i++) {
      const result = results[i]!;
      const name = this.providers[i]!.name;

      if (result.status === "rejected") {
        const reason =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        console.warn(`[council] Provider health-check failed:`, result.reason);
        skipped.push({
          provider: name,
          readiness: "unavailable",
          detail: `Health check threw: ${reason}`,
          remedy: `Check ${name}'s configuration.`,
          probeLatencyMs: 0,
          checkedAt: Date.now(),
        });
        continue;
      }

      const { provider, health } = result.value;
      if (health.readiness === "ready") {
        available.push(provider);
      } else {
        console.warn(
          `[council] Provider "${provider.name}" is not available (${health.readiness}), skipping: ${health.detail}`
        );
        skipped.push(health);
      }
    }

    return { available, skipped };
  }

  async getAvailableProviders(): Promise<Provider[]> {
    return (await this.resolveProviders()).available;
  }

  /**
   * Live probe of every provider, for operators asking what is actually wrong.
   *
   * This is the slow, honest path — it authenticates. council_status calls it;
   * the routing hot path must not.
   */
  async checkAll(options: { force?: boolean } = {}): Promise<ProviderHealthReport[]> {
    const results = await Promise.allSettled(
      this.providers.map(async (provider) => {
        if (!options.force) {
          const cached = this.freshHealth(provider.name);
          if (cached) return cached;
        }
        const health = provider.checkHealth
          ? await provider.checkHealth()
          : await reportFromAvailability(provider);
        this.healthCache.set(provider.name, health);
        return health;
      })
    );

    return results.map((result, i) => {
      if (result.status === "fulfilled") return result.value;
      const name = this.providers[i]!.name;
      const reason =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      return {
        provider: name,
        readiness: "unavailable" as const,
        detail: `Health probe threw: ${reason}`,
        remedy: `Check ${name}'s configuration.`,
        probeLatencyMs: 0,
        checkedAt: Date.now(),
      };
    });
  }

  /**
   * Record what a real query just revealed about a provider.
   *
   * Without this, reported health is only ever as fresh as the last explicit
   * probe, and a provider can go on failing every single call while status
   * still shows the last good result. The query is the better probe; this is
   * how its verdict gets kept.
   */
  noteQueryOutcome(response: ProviderResponse): void {
    const health = healthFromQuery(response);
    if (health) {
      this.healthCache.set(response.provider, health);
    }
  }

  /** Last verified health per provider, without probing. */
  getCachedHealth(): ProviderHealthReport[] {
    return [...this.healthCache.values()];
  }

  clearHealthCache(): void {
    this.healthCache.clear();
  }

  getAllProviders(): Provider[] {
    return [...this.providers];
  }
}
