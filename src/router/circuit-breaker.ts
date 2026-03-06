/**
 * Circuit Breaker — Per-provider failure tracking.
 *
 * N consecutive failures marks a provider unhealthy.
 * Excluded from routing until recovery cooldown elapses.
 * Successful probe after cooldown → back to healthy.
 */

export type HealthStatus = "healthy" | "unhealthy" | "recovering";

export interface CircuitBreakerConfig {
  failure_threshold: number;       // default 3
  recovery_cooldown_ms: number;    // default 60000
}

export interface ProviderHealth {
  status: HealthStatus;
  consecutiveFailures: number;
  lastFailureTime: number | null;
  lastSuccessTime: number | null;
  totalFailures: number;
  totalSuccesses: number;
}

export class CircuitBreaker {
  private config: CircuitBreakerConfig;
  private health: Map<string, ProviderHealth> = new Map();

  constructor(config: CircuitBreakerConfig) {
    this.config = config;
  }

  private getOrCreate(provider: string): ProviderHealth {
    let h = this.health.get(provider);
    if (!h) {
      h = {
        status: "healthy",
        consecutiveFailures: 0,
        lastFailureTime: null,
        lastSuccessTime: null,
        totalFailures: 0,
        totalSuccesses: 0,
      };
      this.health.set(provider, h);
    }
    return h;
  }

  getHealth(provider: string): ProviderHealth {
    return { ...this.getOrCreate(provider) };
  }

  /**
   * Check if a provider is available for routing.
   * Returns false if unhealthy and cooldown has not elapsed.
   * Returns true (as recovering) if cooldown has elapsed — allows one probe.
   */
  isAvailable(provider: string): boolean {
    const h = this.getOrCreate(provider);

    if (h.status === "healthy" || h.status === "recovering") {
      return true;
    }

    // unhealthy — check if cooldown has elapsed
    if (h.lastFailureTime !== null) {
      const elapsed = Date.now() - h.lastFailureTime;
      if (elapsed >= this.config.recovery_cooldown_ms) {
        h.status = "recovering";
        return true;
      }
    }

    return false;
  }

  recordSuccess(provider: string): void {
    const h = this.getOrCreate(provider);
    h.consecutiveFailures = 0;
    h.lastSuccessTime = Date.now();
    h.totalSuccesses++;
    h.status = "healthy";
  }

  recordFailure(provider: string): void {
    const h = this.getOrCreate(provider);
    h.consecutiveFailures++;
    h.lastFailureTime = Date.now();
    h.totalFailures++;

    if (h.consecutiveFailures >= this.config.failure_threshold) {
      h.status = "unhealthy";
    }
  }

  getAllHealth(): Record<string, ProviderHealth> {
    const result: Record<string, ProviderHealth> = {};
    for (const [name, health] of this.health) {
      result[name] = { ...health };
    }
    return result;
  }

  reset(): void {
    this.health.clear();
  }
}
