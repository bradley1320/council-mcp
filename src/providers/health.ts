/**
 * Shared vocabulary for provider health.
 *
 * Every provider answers the same question -- "can you actually answer?" --
 * but each one learns the answer differently: an exit code and stderr for a
 * spawned CLI, an HTTP status for an API. The classification rules that are
 * genuinely common live here; the provider-specific pattern matching stays in
 * the provider that owns it.
 */
import type {
  Provider,
  ProviderHealthReport,
  ProviderReadiness,
  ProviderResponse,
} from "./provider.js";

/**
 * Providers fail with whatever they feel like -- a sentence, a stack trace, or
 * a full HTML error page. Health output is read by a human in council_status,
 * so cap it. The head is kept because that is where every provider we use puts
 * the actual message.
 */
const MAX_DETAIL_CHARS = 600;

/**
 * CLI providers colour their errors for a terminal, and this text is not going
 * to one -- it lands in JSON, where the escapes survive as literal ESC[31m
 * noise wrapped around the message somebody is trying to read.
 */
const ESC = String.fromCharCode(27);
const ANSI_ESCAPE = new RegExp(ESC + "\\[[0-9;?]*[ -/]*[@-~]", "g");

export function truncateDetail(text: string, max = MAX_DETAIL_CHARS): string {
  const clean = text.replace(ANSI_ESCAPE, "").trim().replace(/\s+/g, " ");
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}… (truncated)`;
}

function report(
  provider: string,
  readiness: ProviderReadiness,
  detail: string,
  remedy: string | undefined,
  probeLatencyMs: number
): ProviderHealthReport {
  const built: ProviderHealthReport = {
    provider,
    readiness,
    detail: truncateDetail(detail),
    probeLatencyMs,
    checkedAt: Date.now(),
  };
  if (remedy) built.remedy = remedy;
  return built;
}

export function ready(provider: string, detail: string, probeLatencyMs: number): ProviderHealthReport {
  return report(provider, "ready", detail, undefined, probeLatencyMs);
}

/** Reached it, and it said no. A human has to change something. */
export function blocked(
  provider: string,
  detail: string,
  remedy: string,
  probeLatencyMs: number
): ProviderHealthReport {
  return report(provider, "blocked", detail, remedy, probeLatencyMs);
}

/** Never reached it: not installed, not configured, or not answering. */
export function unavailable(
  provider: string,
  detail: string,
  remedy: string,
  probeLatencyMs: number
): ProviderHealthReport {
  return report(provider, "unavailable", detail, remedy, probeLatencyMs);
}

/**
 * How an OpenAI-compatible API's status code maps onto readiness.
 *
 * 429 counts as blocked rather than unavailable on purpose: an exhausted quota
 * is not an outage, it is a thing on the account that somebody has to look at.
 */
export function classifyHttpStatus(
  provider: string,
  status: number,
  body: string,
  keyEnvVar: string,
  probeLatencyMs: number
): ProviderHealthReport {
  const detail = `HTTP ${status}: ${body}`;

  if (status === 401) {
    return blocked(
      provider,
      detail,
      `The API key was rejected. Check ${keyEnvVar} in .env — it may be revoked, mistyped, or belong to a different account.`,
      probeLatencyMs
    );
  }
  if (status === 403) {
    return blocked(
      provider,
      detail,
      `The key is valid but not permitted here. Check the account's plan and model access for ${provider}.`,
      probeLatencyMs
    );
  }
  if (status === 429) {
    return blocked(
      provider,
      detail,
      `Rate limited or out of quota. Wait for the limit to reset, or check billing and usage limits on the ${provider} account.`,
      probeLatencyMs
    );
  }
  if (status >= 500) {
    return unavailable(
      provider,
      detail,
      `${provider}'s API is erroring. This is usually transient — retry shortly, or use provider_override to route elsewhere.`,
      probeLatencyMs
    );
  }
  return blocked(
    provider,
    detail,
    `${provider} rejected the request. The message above is verbatim from the provider.`,
    probeLatencyMs
  );
}

/**
 * Coarse report for a provider that has not implemented `checkHealth`.
 *
 * Deliberately never returns "blocked": a bare boolean cannot distinguish a
 * refusal from an outage, and inventing a distinction we did not measure is
 * how the original bug read as healthy. Unknown stays unknown.
 */
export async function reportFromAvailability(provider: Provider): Promise<ProviderHealthReport> {
  const start = Date.now();
  const available = await provider.isAvailable();
  const elapsed = Date.now() - start;

  return available
    ? ready(
        provider.name,
        "Reachability check passed. This provider does not implement a live health probe, so authentication is unverified.",
        elapsed
      )
    : unavailable(
        provider.name,
        "Reachability check failed.",
        `Confirm ${provider.name} is installed and configured.`,
        elapsed
      );
}

/**
 * What a real query just taught us about a provider's health.
 *
 * Returns null for outcomes that say nothing durable -- a timeout means the
 * prompt was slow, not that credentials are wrong, and demoting health on one
 * would hide a working provider behind a stale "blocked".
 */
export function healthFromQuery(response: ProviderResponse): ProviderHealthReport | null {
  if (response.status === "success") {
    return ready(response.provider, "Last query succeeded.", response.latencyMs);
  }
  if (response.status === "timeout") return null;
  if (!response.readiness || response.readiness === "ready") return null;

  return report(
    response.provider,
    response.readiness,
    response.error ?? "Query failed.",
    response.remedy,
    response.latencyMs
  );
}
