import { Provider, ProviderHealthReport, ProviderResponse } from "./provider.js";
import { blocked, classifyHttpStatus, ready, truncateDetail, unavailable } from "./health.js";

const CLOUD_MODELS_ENDPOINT = "https://api.deepseek.com/models";

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

const NO_CLOUD_KEY_REMEDY =
  "Add DEEPSEEK_API_KEY to .env, or start Ollama locally for the offline fallback.";

/**
 * True when `configured` names `installed`.
 *
 * Ollama resolves a bare name to its `:latest` tag, so a config of
 * "deepseek-r1" is satisfied by any "deepseek-r1:*" that is pulled. Matching
 * loosely here is deliberate: reporting a working provider as broken would
 * silently drop it from the council, which is the failure this whole check
 * exists to stop.
 */
function modelIsInstalled(configured: string, installed: string[]): boolean {
  if (installed.includes(configured)) return true;
  if (configured.includes(":")) return false;
  return installed.some((name) => name.startsWith(`${configured}:`));
}

export class DeepSeekProvider implements Provider {
  name = "deepseek";

  private getApiKey(): string | undefined {
    return process.env["DEEPSEEK_API_KEY"];
  }

  private useCloudApi(): boolean {
    return !!this.getApiKey();
  }

  private getCloudModel(): string {
    return process.env["DEEPSEEK_MODEL"] || "deepseek-chat";
  }

  private getOllamaModel(): string {
    return process.env["OLLAMA_MODEL"] || "deepseek-r1";
  }

  private getOllamaBaseUrl(): string {
    const host = process.env["OLLAMA_HOST"] || "localhost";
    const port = parseInt(process.env["OLLAMA_PORT"] || "11434", 10);
    return `http://${host}:${port}`;
  }

  /**
   * Cheap check only. On the cloud path this is just "is a key set?" — which
   * a revoked key passes exactly as well as a working one. checkHealth() is
   * the one that presents the key and finds out.
   */
  async isAvailable(): Promise<boolean> {
    if (this.useCloudApi()) {
      return true;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(this.getOllamaBaseUrl(), {
        signal: controller.signal,
      });
      clearTimeout(timer);
      return response.ok;
    } catch {
      return false;
    }
  }

  async checkHealth(): Promise<ProviderHealthReport> {
    return this.useCloudApi() ? this.checkCloudHealth() : this.checkOllamaHealth();
  }

  /** Presents the key to DeepSeek and reports what DeepSeek says about it. */
  private async checkCloudHealth(): Promise<ProviderHealthReport> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_PROBE_TIMEOUT_MS);

    try {
      const response = await fetch(CLOUD_MODELS_ENDPOINT, {
        headers: { Authorization: `Bearer ${this.getApiKey()}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const elapsed = Date.now() - start;

      if (response.ok) {
        return ready(this.name, "DeepSeek accepted the API key.", elapsed);
      }

      const body = await response.text().catch(() => "");
      return classifyHttpStatus(this.name, response.status, body, "DEEPSEEK_API_KEY", elapsed);
    } catch (err) {
      clearTimeout(timer);
      const message = err instanceof Error ? err.message : String(err);
      return unavailable(
        this.name,
        `Could not reach ${CLOUD_MODELS_ENDPOINT}: ${truncateDetail(message)}`,
        "This is a network problem rather than a credentials one. Check connectivity, then retry. Unset DEEPSEEK_API_KEY to fall back to Ollama.",
        Date.now() - start
      );
    }
  }

  /**
   * Ollama needs no credentials, so the equivalent question is whether the
   * model is actually pulled. A running server with no matching model answers
   * every query with a 404 — reachable, and unable to answer.
   */
  private async checkOllamaHealth(): Promise<ProviderHealthReport> {
    const start = Date.now();
    const baseUrl = this.getOllamaBaseUrl();
    const model = this.getOllamaModel();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_PROBE_TIMEOUT_MS);

    try {
      const response = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      clearTimeout(timer);
      const elapsed = Date.now() - start;

      if (!response.ok) {
        return unavailable(
          this.name,
          `Ollama at ${baseUrl} returned HTTP ${response.status} for /api/tags.`,
          "Confirm Ollama is running and serving on that host and port: ollama serve",
          elapsed
        );
      }

      const data = (await response.json()) as { models?: Array<{ name?: string }> };
      const installed = (data.models ?? [])
        .map((m) => m.name)
        .filter((n): n is string => typeof n === "string");

      // No parseable list is not evidence of a missing model. Say reachable
      // and stop, rather than inventing a failure we did not observe.
      if (installed.length === 0) {
        return ready(this.name, `Ollama is reachable at ${baseUrl}. Installed models could not be listed.`, elapsed);
      }

      if (!modelIsInstalled(model, installed)) {
        return blocked(
          this.name,
          `Ollama is running at ${baseUrl} but has no model matching "${model}". Installed: ${installed.join(", ")}.`,
          `Pull it with: ollama pull ${model} — or point OLLAMA_MODEL at one of the models listed above.`,
          elapsed
        );
      }

      return ready(this.name, `Ollama is serving "${model}" at ${baseUrl}.`, elapsed);
    } catch (err) {
      clearTimeout(timer);
      const message = err instanceof Error ? err.message : String(err);
      return unavailable(
        this.name,
        `Could not reach Ollama at ${baseUrl}: ${truncateDetail(message)}`,
        "Start it with: ollama serve — or set DEEPSEEK_API_KEY to use the cloud API instead.",
        Date.now() - start
      );
    }
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    if (this.useCloudApi()) {
      return this.queryCloudApi(prompt, timeoutMs);
    }
    return this.queryOllama(prompt, timeoutMs);
  }

  private async queryCloudApi(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${this.getApiKey()}`,
        },
        body: JSON.stringify({
          model: this.getCloudModel(),
          messages: [{ role: "user", content: prompt }],
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        const body = await response.text();
        // Classified here, where the status code still exists.
        const health = classifyHttpStatus(
          this.name,
          response.status,
          body,
          "DEEPSEEK_API_KEY",
          Date.now() - start
        );
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `DeepSeek API returned ${response.status}: ${body}`,
          readiness: health.readiness,
          ...(health.remedy ? { remedy: health.remedy } : {}),
        };
      }

      const data = await response.json() as {
        choices?: Array<{ message?: { content?: string } }>;
      };

      return {
        provider: this.name,
        response: data.choices?.[0]?.message?.content ?? "",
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
        error: `DeepSeek API request failed: ${err instanceof Error ? err.message : String(err)}`,
        readiness: "unavailable",
        remedy: "The request never reached DeepSeek. Check network connectivity, then retry.",
      };
    }
  }

  private async queryOllama(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.getOllamaBaseUrl()}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.getOllamaModel(),
          prompt,
          stream: false,
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        const body = await response.text();
        // A reachable Ollama that 404s is a missing model, not an outage --
        // pulling it is a different job from starting the server.
        const missingModel = response.status === 404;
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `Ollama returned ${response.status}: ${body}`,
          readiness: missingModel ? "blocked" : "unavailable",
          remedy: missingModel
            ? `Ollama is running but has no model named "${this.getOllamaModel()}". Pull it with: ollama pull ${this.getOllamaModel()}`
            : "Ollama is running but erroring. Check its logs, then retry.",
        };
      }

      const data = await response.json() as { response?: string };

      return {
        provider: this.name,
        response: data.response ?? "",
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
        error: `Ollama not responding at ${this.getOllamaBaseUrl()}. Is it running? Start it: ollama serve`,
        readiness: "unavailable",
        remedy: NO_CLOUD_KEY_REMEDY,
      };
    }
  }
}
