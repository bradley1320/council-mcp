export interface ProviderResponse {
  provider: string;
  response: string;
  latencyMs: number;
  status: "success" | "timeout" | "error";
  error?: string;
}

export interface Provider {
  name: string;
  isAvailable(): Promise<boolean>;
  query(prompt: string, timeoutMs: number): Promise<ProviderResponse>;
}
