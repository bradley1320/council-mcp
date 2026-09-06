import { Provider, ProviderHealthReport, ProviderResponse } from "./provider.js";
import { classifyHttpStatus, ready, truncateDetail, unavailable } from "./health.js";

/**
 * Listing models is the cheapest call that still presents the key. It costs no
 * tokens and returns in well under a second, so unlike the CLI providers there
 * is no reason for this probe to be anything less than a real authenticated
 * request.
 */
const MODELS_ENDPOINT = "https://api.x.ai/v1/models";

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

const NO_KEY_DETAIL = "XAI_API_KEY is not set.";
const NO_KEY_REMEDY = "Add XAI_API_KEY to .env. Keys are issued at https://console.x.ai.";

export class GrokProvider implements Provider {
  name = "grok";

  private getApiKey(): string | undefined {
    return process.env["XAI_API_KEY"];
  }

  /**
   * Cheap check only: is a key configured at all?
   *
   * A key being present says nothing about whether xAI will accept it — a
   * revoked key looks identical here. checkHealth() is what actually asks.
   */
  async isAvailable(): Promise<boolean> {
    return !!this.getApiKey();
  }

  /** Presents the key to xAI and reports what xAI says about it. */
  async checkHealth(): Promise<ProviderHealthReport> {
    const start = Date.now();
    const apiKey = this.getApiKey();

    if (!apiKey) {
      return unavailable(this.name, NO_KEY_DETAIL, NO_KEY_REMEDY, Date.now() - start);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_PROBE_TIMEOUT_MS);

    try {
      const response = await fetch(MODELS_ENDPOINT, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const elapsed = Date.now() - start;

      if (response.ok) {
        return ready(this.name, "xAI accepted the API key.", elapsed);
      }

      const body = await response.text().catch(() => "");
      return classifyHttpStatus(this.name, response.status, body, "XAI_API_KEY", elapsed);
    } catch (err) {
      clearTimeout(timer);
      const message = err instanceof Error ? err.message : String(err);
      return unavailable(
        this.name,
        `Could not reach ${MODELS_ENDPOINT}: ${truncateDetail(message)}`,
        "This is a network or DNS problem rather than a credentials one. Check connectivity, then retry.",
        Date.now() - start
      );
    }
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    const start = Date.now();
    const apiKey = this.getApiKey();

    if (!apiKey) {
      return {
        provider: this.name,
        response: "",
        latencyMs: Date.now() - start,
        status: "error",
        error: "xAI API key not set. Set XAI_API_KEY in your environment.",
        readiness: "unavailable",
        remedy: NO_KEY_REMEDY,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch("https://api.x.ai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: process.env["GROK_MODEL"] || "grok-4-1-fast-reasoning",
          messages: [{ role: "user", content: prompt }],
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        const body = await response.text();
        // Classified here, where the status code still exists. Once this is a
        // string, telling a revoked key from an outage is guesswork.
        const health = classifyHttpStatus(
          this.name,
          response.status,
          body,
          "XAI_API_KEY",
          Date.now() - start
        );
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `xAI API returned ${response.status}: ${body}`,
          readiness: health.readiness,
          ...(health.remedy ? { remedy: health.remedy } : {}),
        };
      }

      const data = await response.json() as {
        choices?: Array<{ message?: { content?: string } }>;
      };

      const content = data.choices?.[0]?.message?.content ?? "";

      return {
        provider: this.name,
        response: content,
        latencyMs: Date.now() - start,
        status: "success",
        readiness: "ready",
      };
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === "AbortError") {
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "timeout",
          error: `Timed out after ${timeoutMs}ms`,
        };
      }
      return {
        provider: this.name,
        response: "",
        latencyMs: Date.now() - start,
        status: "error",
        error: `Grok request failed: ${err instanceof Error ? err.message : String(err)}`,
        readiness: "unavailable",
        remedy: "The request never reached xAI. Check network connectivity, then retry.",
      };
    }
  }
}
