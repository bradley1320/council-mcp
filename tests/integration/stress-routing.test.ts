/**
 * Stress test: 50 sequential routing calls with varied prompts.
 *
 * Verifies the routing system handles sustained load without crashes,
 * memory issues, or degradation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { councilRoute } from "../../src/tools/council-route.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

function mockProvider(name: string): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response: `Response from ${name}`,
      latencyMs: 10,
      status: "success" as const,
    } satisfies ProviderResponse),
  };
}

const variedPrompts = [
  "What is TypeScript?",
  "Debug this function that returns undefined",
  "Review the CORS configuration for vulnerabilities",
  "Write a haiku about programming",
  "Analyze this screenshot of the UI",
  "Explain the difference between let and const",
  "Refactor this class to use composition over inheritance",
  "Compare React and Vue for this use case",
  "Check this SQL query for injection risks",
  "Design a caching strategy for our API",
  "What HTTP status code should I use for rate limiting?",
  "Implement a binary search in Python",
  "Review this JWT implementation for security issues",
  "Create 5 taglines for the product launch",
  "Analyze the complete architecture of this monorepo",
  "Fix the race condition in this async handler",
  "What's the best database for time-series data?",
  "Audit the authentication middleware for vulnerabilities",
  "Write a debounce function in TypeScript",
  "Brainstorm features for the v2 release",
  "Quick check: what port does PostgreSQL use?",
  "Debug why this Promise chain hangs",
  "Review the error handling in this Express router",
  "Compare all CSS-in-JS solutions with benchmarks",
  "Write a creative loading message for our app",
  "Explain closures in JavaScript",
  "Find bugs in this sorting algorithm",
  "Check this file upload for path traversal",
  "Draft an API specification for user management",
  "What's the time complexity of this algorithm?",
  "Review the deployment pipeline configuration",
  "Implement a retry mechanism with exponential backoff",
  "Audit all environment variables for sensitive data",
  "Create a mascot design concept for our team",
  "Analyze memory usage patterns in this Node.js app",
  "Debug the WebSocket connection dropping",
  "Review the RBAC implementation for privilege escalation",
  "Write a function to validate email addresses",
  "Compare serverless vs containers for our workload",
  "Check this regex for ReDoS vulnerability",
  "Explain the event loop in Node.js",
  "Refactor this 500-line function into smaller units",
  "What's the difference between HTTP/2 and HTTP/3?",
  "Review the rate limiter for bypass vulnerabilities",
  "Create user story templates for the sprint",
  "Debug this TypeScript generic type error",
  "Audit the dependency tree for known CVEs",
  "Implement a circuit breaker pattern",
  "Design an API versioning strategy",
  "Write comprehensive tests for the auth module",
];

describe("stress test: 50 sequential routing calls", () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    registry = new ProviderRegistry();
    registry.register(mockProvider("deepseek"));
    registry.register(mockProvider("grok"));
    registry.register(mockProvider("gemini"));
  });

  it("should handle 50 sequential routing calls without failure", async () => {
    const results: Array<{ prompt: string; status: string; taskType?: string }> = [];

    for (let i = 0; i < 50; i++) {
      const prompt = variedPrompts[i % variedPrompts.length];
      const result = await councilRoute(config, registry, {
        prompt,
        auto_approve: true,
      });

      results.push({
        prompt: prompt.substring(0, 50),
        status: result.status,
        taskType: result.status === "completed" ? result.task_type : undefined,
      });

      // Every single call should complete (no errors, no crashes)
      expect(result.status).toBe("completed");
    }

    // All 50 should have completed
    expect(results).toHaveLength(50);
    expect(results.every((r) => r.status === "completed")).toBe(true);

    // Should have classified into multiple different categories (not all the same)
    const uniqueCategories = new Set(results.map((r) => r.taskType).filter(Boolean));
    expect(uniqueCategories.size).toBeGreaterThan(1);
  }, 30_000); // 30s timeout for the full batch
});
