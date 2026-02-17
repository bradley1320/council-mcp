import { Provider } from "./provider.js";

export class ProviderRegistry {
  private providers: Provider[] = [];

  register(provider: Provider): void {
    this.providers.push(provider);
  }

  async getAvailableProviders(): Promise<Provider[]> {
    // TODO: Phase 1 — health-check each provider
    return [];
  }

  getAllProviders(): Provider[] {
    return [...this.providers];
  }
}
