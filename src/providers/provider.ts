export interface ProviderResponse {
  provider: string;
  response: string;
  latencyMs: number;
  status: "success" | "timeout" | "error";
  error?: string;
  /**
   * On failure, how the provider read its own refusal. Set here rather than
   * re-derived by the caller because only the provider still has the HTTP
   * status or exit code -- by the time this is a string it is guesswork.
   *
   * A real query is the most honest probe there is, so this is what keeps
   * reported health accurate between probes.
   */
  readiness?: ProviderReadiness;
  /** What the operator should do about `error`. */
  remedy?: string;
}

/**
 * Whether a provider can actually answer, in three states rather than two.
 *
 * A boolean could not express the case that bit us: gemini-cli installed, on
 * PATH, running happily, and rejected at authentication on every single call.
 * `--version` passed, so the council reported 3/3 available while a third of
 * it failed 100% of queries. "Runs" and "can answer" are different questions
 * and the old check only ever asked the first one.
 *
 * The line between the two failure states is where the probe got to:
 *   unavailable — we never reached the provider (not installed, no key, down)
 *   blocked     — we reached it and it refused (auth, tier, quota, trust)
 * They need different things from the operator, so they are not merged.
 */
export type ProviderReadiness = "ready" | "blocked" | "unavailable";

export interface ProviderHealthReport {
  provider: string;
  readiness: ProviderReadiness;
  /**
   * What went wrong, in the provider's own words wherever we have them.
   * The gemini tier error names the exact fix; paraphrasing it away is how
   * this stayed invisible. Never summarize this field into a category.
   */
  detail: string;
  /** What the operator should do about it, when we can say something useful. */
  remedy?: string;
  probeLatencyMs: number;
  checkedAt: number;
}

export interface Provider {
  name: string;

  /**
   * Cheap, non-authenticating reachability check. Kept because the hot path
   * cannot afford a live probe on every call, but it is NOT a promise that
   * the provider can answer -- only `checkHealth` establishes that.
   */
  isAvailable(): Promise<boolean>;

  /**
   * Live probe that exercises the same path a real query takes, so auth,
   * tier, quota and permission failures surface here instead of on the
   * user's next audit.
   *
   * Optional so that third-party providers and test doubles stay valid; the
   * registry derives a coarse report from `isAvailable` when it is absent.
   */
  checkHealth?(): Promise<ProviderHealthReport>;

  query(prompt: string, timeoutMs: number): Promise<ProviderResponse>;
}
