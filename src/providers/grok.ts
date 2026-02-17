import { Provider, ProviderResponse } from "./provider.js";

export class GrokProvider implements Provider {
  name = "grok";

  async isAvailable(): Promise<boolean> {
    // TODO: Phase 1 — check XAI_API_KEY presence
    return false;
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    // TODO: Phase 1 — HTTP POST to xAI API
    return {
      provider: this.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: "Not implemented",
    };
  }
}
