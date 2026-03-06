import { Provider, ProviderResponse } from "./provider.js";

export class GrokProvider implements Provider {
  name = "grok";

  private getApiKey(): string | undefined {
    return process.env["XAI_API_KEY"];
  }

  async isAvailable(): Promise<boolean> {
    return !!this.getApiKey();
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
        return {
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `xAI API returned ${response.status}: ${body}`,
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
      };
    }
  }
}
