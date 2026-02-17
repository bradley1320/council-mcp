import { Provider, ProviderResponse } from "./provider.js";

export class DeepSeekProvider implements Provider {
  name = "deepseek";

  private getHost(): string {
    return process.env["OLLAMA_HOST"] || "localhost";
  }

  private getPort(): number {
    return parseInt(process.env["OLLAMA_PORT"] || "11434", 10);
  }

  private getModel(): string {
    return process.env["OLLAMA_MODEL"] || "deepseek-r1";
  }

  private getBaseUrl(): string {
    return `http://${this.getHost()}:${this.getPort()}`;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(this.getBaseUrl(), {
        signal: controller.signal,
      });
      clearTimeout(timer);
      return response.ok;
    } catch {
      return false;
    }
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.getBaseUrl()}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.getModel(),
          prompt,
          stream: false,
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        const body = await response.text();
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `Ollama returned ${response.status}: ${body}`,
        };
      }

      const data = await response.json() as { response?: string };

      return {
        provider: this.name,
        response: data.response ?? "",
        latencyMs: Date.now() - start,
        status: "success",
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
        error: `Ollama not responding at ${this.getBaseUrl()}. Is it running? Start it: ollama serve`,
      };
    }
  }
}
