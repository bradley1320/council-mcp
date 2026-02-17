import { Provider, ProviderResponse } from "./provider.js";

export class GeminiProvider implements Provider {
  name = "gemini";

  async isAvailable(): Promise<boolean> {
    // TODO: Phase 1 — check if gemini CLI is on PATH
    return false;
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    // TODO: Phase 1 — spawn gemini CLI subprocess
    return {
      provider: this.name,
      response: "",
      latencyMs: 0,
      status: "error",
      error: "Not implemented",
    };
  }
}
