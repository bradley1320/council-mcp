import { Provider, ProviderResponse } from "./provider.js";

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
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `DeepSeek API returned ${response.status}: ${body}`,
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
        error: `Ollama not responding at ${this.getOllamaBaseUrl()}. Is it running? Start it: ollama serve`,
      };
    }
  }
}
