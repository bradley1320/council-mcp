import { Provider, ProviderResponse } from "./provider.js";

export class DeepSeekProvider implements Provider {
  name = "deepseek";

  async isAvailable(): Promise<boolean> {
    // TODO: Phase 1 — ping Ollama health endpoint
    return false;
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    // TODO: Phase 1 — HTTP POST to Ollama API
    return {
      provider: this.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: "Not implemented",
    };
  }
}
