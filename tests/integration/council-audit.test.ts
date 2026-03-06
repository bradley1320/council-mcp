import { describe, it, expect, vi, beforeEach } from "vitest";
import { CouncilEngine } from "../../src/council-engine.js";
import { ConsensusAnalyzer } from "../../src/consensus-analyzer.js";
import { ProviderRegistry } from "../../src/providers/registry.js";
import { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { CouncilAuditOutput } from "../../src/schemas/output.js";

function createMockProvider(
  name: string,
  response: string,
  latencyMs = 50
): Provider {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    query: vi.fn().mockResolvedValue({
      provider: name,
      response,
      latencyMs,
      status: "success" as const,
    } satisfies ProviderResponse),
  };
}

describe("council_audit integration", () => {
  let registry: ProviderRegistry;
  let analyzer: ConsensusAnalyzer;
  let engine: CouncilEngine;

  beforeEach(() => {
    registry = new ProviderRegistry();
    analyzer = new ConsensusAnalyzer();
    engine = new CouncilEngine(registry, analyzer);
  });

  it("should produce structured output matching the schema", async () => {
    registry.register(
      createMockProvider(
        "gemini",
        "The authentication system should use bcrypt for password hashing.\nAdd input validation on all API endpoints."
      )
    );
    registry.register(
      createMockProvider(
        "grok",
        "Password hashing with bcrypt is essential for security.\nImplement rate limiting on authentication endpoints."
      )
    );

    const result = await engine.audit({
      brief: "Review the auth module",
      focus: "security",
    });

    // Validate output structure matches schema
    const parsed = CouncilAuditOutput.safeParse(result);
    expect(parsed.success).toBe(true);
  });

  it("should find consensus across providers on shared recommendations", async () => {
    registry.register(
      createMockProvider(
        "gemini",
        `Security Review:
1. SQL injection vulnerability in the user query - use parameterized queries
2. Passwords stored in plain text - must hash with bcrypt
3. No CSRF protection on form submissions`
      )
    );
    registry.register(
      createMockProvider(
        "grok",
        `Findings:
- The user query is vulnerable to SQL injection attacks. Use parameterized queries instead.
- Password storage is insecure - implement bcrypt hashing immediately.
- Consider adding request logging for audit trails.`
      )
    );
    registry.register(
      createMockProvider(
        "deepseek",
        `Issues found:
* SQL injection risk in user query module - switch to parameterized queries
* Plain text password storage is a critical vulnerability - use bcrypt for hashing
* Missing rate limiting on login endpoint`
      )
    );

    const result = await engine.audit({
      brief: "Security audit of the auth module",
      focus: "security",
    });

    // Should have found consensus on SQL injection and password hashing
    expect(result.consensus.length).toBeGreaterThan(0);
    expect(result.providers_queried).toEqual(["gemini", "grok", "deepseek"]);
    expect(result.providers_responded).toEqual(["gemini", "grok", "deepseek"]);
    expect(result.providers_failed).toEqual([]);
    expect(result.raw_responses).toHaveLength(3);

    // Individual unique points should appear as recommendations
    expect(result.recommendations.length).toBeGreaterThan(0);
  });

  it("should handle mixed success/failure gracefully", async () => {
    registry.register(
      createMockProvider(
        "gemini",
        "The architecture looks solid. Consider adding caching for frequent queries."
      )
    );
    registry.register({
      name: "grok",
      isAvailable: vi.fn().mockResolvedValue(true),
      query: vi.fn().mockResolvedValue({
        provider: "grok",
        response: "",
        latencyMs: 120000,
        status: "timeout" as const,
        error: "Timed out after 120000ms",
      }),
    });

    const result = await engine.audit({
      brief: "Architecture review",
      focus: "architecture",
    });

    expect(result.providers_responded).toEqual(["gemini"]);
    expect(result.providers_failed).toHaveLength(1);
    expect(result.providers_failed[0]!.provider).toBe("grok");
    // Should still have recommendations from the successful provider
    expect(result.recommendations.length).toBeGreaterThan(0);
  });

  it("should respect provider filtering", async () => {
    registry.register(createMockProvider("gemini", "Gemini response: This is a detailed analysis of the code with thorough findings and recommendations."));
    registry.register(createMockProvider("grok", "Grok response: This is a comprehensive review with multiple findings and actionable suggestions."));
    registry.register(createMockProvider("deepseek", "DeepSeek response: The code has been thoroughly analyzed and here are the detailed results."));

    const result = await engine.audit({
      brief: "Quick check",
      focus: "general",
      providers: ["gemini"],
    });

    expect(result.providers_queried).toEqual(["gemini"]);
    // After junk filtering, "Gemini response..." should pass (>50 chars)
    expect(result.raw_responses).toHaveLength(1);
    expect(result.raw_responses[0]!.provider).toBe("gemini");
  });

  it("should include metadata with timing and timestamp", async () => {
    registry.register(createMockProvider("gemini", "Test response: A comprehensive analysis covering all aspects of the given code for review"));

    const before = new Date().toISOString();
    const result = await engine.audit({
      brief: "Test",
      focus: "general",
    });
    const after = new Date().toISOString();

    expect(result.metadata.total_latency_ms).toBeGreaterThanOrEqual(0);
    expect(result.metadata.timestamp >= before).toBe(true);
    expect(result.metadata.timestamp <= after).toBe(true);
  });
});
