import { Provider } from "./provider.js";

export class ProviderRegistry {
  private providers: Provider[] = [];

  register(provider: Provider): void {
    this.providers.push(provider);
  }

  async getAvailableProviders(): Promise<Provider[]> {
    const results = await Promise.allSettled(
      this.providers.map(async (provider) => {
        const available = await provider.isAvailable();
        return { provider, available };
      })
    );

    const available: Provider[] = [];

    for (const result of results) {
      if (result.status === "fulfilled") {
        if (result.value.available) {
          available.push(result.value.provider);
        } else {
          console.warn(`[council] Provider "${result.value.provider.name}" is not available, skipping`);
        }
      } else {
        console.warn(`[council] Provider health-check failed:`, result.reason);
      }
    }

    return available;
  }

  getAllProviders(): Provider[] {
    return [...this.providers];
  }
}
