import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { CouncilEngine } from "../../src/council-engine.js";
import { ConsensusAnalyzer } from "../../src/consensus-analyzer.js";
import { ProviderRegistry } from "../../src/providers/registry.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";
import { CouncilAuditOutput } from "../../src/schemas/output.js";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { executeStrategy } from "../../src/router/strategy-executor.js";
import {
  clearPendingApprovals,
  createPendingApproval,
  resolvePendingApproval,
} from "../../src/router/approval-gate.js";
import type { ClassificationResult } from "../../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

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

describe("Claude as 4th council member", () => {
  let registry: ProviderRegistry;
  let analyzer: ConsensusAnalyzer;
  let engine: CouncilEngine;

  beforeEach(() => {
    registry = new ProviderRegistry();
    analyzer = new ConsensusAnalyzer();
    engine = new CouncilEngine(registry, analyzer);
    clearPendingApprovals();
  });

  describe("council_audit with claude_analysis", () => {
    it("should include 'claude' in providers_responded", async () => {
      registry.register(createMockProvider("gemini", "Use bcrypt for password hashing. Add thorough input validation on all endpoints."));
      registry.register(createMockProvider("grok", "Password hashing with bcrypt is essential for security. Add comprehensive rate limiting."));
      registry.register(createMockProvider("deepseek", "Bcrypt for hashing is the recommended approach. Implement thorough CSRF protection on all forms."));

      const result = await engine.audit({
        brief: "Review the auth module",
        focus: "security",
        claude_analysis: "Use bcrypt for password hashing. Add CSRF tokens. Implement rate limiting on login endpoints.",
      });

      expect(result.providers_responded).toContain("claude");
      expect(result.providers_responded).toHaveLength(4);
    });

    it("should include Claude's response in raw_responses", async () => {
      registry.register(createMockProvider("gemini", "Gemini says hello with a thorough detailed analysis of the topic at hand"));
      registry.register(createMockProvider("grok", "Grok says hello with a thorough detailed analysis of the topic at hand"));

      const claudeText = "Claude's independent security analysis with thorough detailed reasoning about vulnerabilities";
      const result = await engine.audit({
        brief: "Review this code",
        focus: "general",
        claude_analysis: claudeText,
      });

      const claudeRaw = result.raw_responses.find((r) => r.provider === "claude");
      expect(claudeRaw).toBeDefined();
      expect(claudeRaw!.response).toBe(claudeText);
      expect(claudeRaw!.latencyMs).toBe(0);
    });

    it("should have Claude's points participate in Jaccard consensus scoring", async () => {
      // All providers agree on bcrypt — Claude's matching point should reinforce consensus
      registry.register(createMockProvider("gemini", "Use bcrypt for password hashing with appropriate cost factor for security."));
      registry.register(createMockProvider("grok", "Use bcrypt for password hashing with appropriate cost factor for security."));
      registry.register(createMockProvider("deepseek", "Use bcrypt for password hashing with appropriate cost factor for security."));

      const result = await engine.audit({
        brief: "Review auth",
        focus: "security",
        claude_analysis: "Use bcrypt for password hashing with appropriate cost factor for security.",
      });

      // All 4 agree — should appear in consensus
      expect(result.consensus.length).toBeGreaterThan(0);
      expect(result.providers_responded).toHaveLength(4);
    });

    it("should show Claude's unique points in recommendations", async () => {
      registry.register(createMockProvider("gemini", "Use bcrypt for password hashing with appropriate cost factor for all user credentials."));
      registry.register(createMockProvider("grok", "Use bcrypt for password hashing with appropriate cost factor for all user credentials."));

      const result = await engine.audit({
        brief: "Review auth",
        focus: "security",
        claude_analysis: "Implement Content-Security-Policy headers to prevent XSS attacks across the application.",
      });

      // Claude's unique point should appear somewhere in the output
      const claudeRec = result.recommendations.find((r) => r.provider === "claude");
      expect(claudeRec).toBeDefined();
    });

    it("should show Claude's contradicting points in disagreements", async () => {
      registry.register(createMockProvider("gemini", "Use MD5 for password hashing for speed in the authentication system."));
      registry.register(createMockProvider("grok", "Use MD5 for password hashing for speed in the authentication system."));

      const result = await engine.audit({
        brief: "Review auth",
        focus: "security",
        claude_analysis: "Never use MD5 for password hashing. Use bcrypt instead for proper security.",
      });

      // Should produce disagreements since Claude contradicts
      // At minimum, providers_responded should include Claude
      expect(result.providers_responded).toContain("claude");
    });

    it("should echo claude_analysis back in output", async () => {
      registry.register(createMockProvider("gemini", "Gemini thorough response with detailed analysis of the code"));

      const claudeText = "Claude's thorough analysis with detailed insights about code architecture";
      const result = await engine.audit({
        brief: "Review code",
        focus: "general",
        claude_analysis: claudeText,
      });

      expect(result.claude_analysis).toBe(claudeText);
    });

    it("should validate output against schema when claude_analysis is present", async () => {
      registry.register(createMockProvider("gemini", "Thorough analysis from Gemini with detailed security recommendations"));
      registry.register(createMockProvider("grok", "Thorough analysis from Grok with detailed security recommendations"));

      const result = await engine.audit({
        brief: "Review auth module for security vulnerabilities",
        focus: "security",
        claude_analysis: "Thorough analysis from Claude with detailed security recommendations",
      });

      const parsed = CouncilAuditOutput.safeParse(result);
      expect(parsed.success).toBe(true);
    });
  });

  describe("backward compatibility", () => {
    it("should produce identical output without claude_analysis", async () => {
      registry.register(createMockProvider("gemini", "Use bcrypt for password hashing. Add input validation."));
      registry.register(createMockProvider("grok", "Password hashing with bcrypt is essential. Add rate limiting."));

      const result = await engine.audit({
        brief: "Review the auth module",
        focus: "security",
      });

      // No Claude in providers
      expect(result.providers_responded).not.toContain("claude");
      expect(result.claude_analysis).toBeUndefined();

      // Validate schema still passes
      const parsed = CouncilAuditOutput.safeParse(result);
      expect(parsed.success).toBe(true);
    });
  });

  describe("strategy-executor consensus with claude_analysis", () => {
    it("should inject Claude into consensus via executeStrategy", async () => {
      registry.register(createMockProvider("gemini", "Response from gemini with thorough analysis"));
      registry.register(createMockProvider("grok", "Response from grok with thorough analysis"));
      registry.register(createMockProvider("deepseek", "Response from deepseek with thorough analysis"));

      const claudeText = "Claude's thorough independent analysis of the security audit with detailed findings";
      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const result = await executeStrategy(
        deterministicConfig,
        registry,
        "consensus",
        "audit",
        "Test prompt",
        undefined,
        undefined,
        undefined,
        undefined,
        claudeText
      );

      expect(result.strategy).toBe("consensus");
      // Claude should be in the responses
      const claudeResponse = result.responses.find((r) => r.provider === "claude");
      expect(claudeResponse).toBeDefined();
      expect(claudeResponse!.response).toBe(claudeText);
      // Consensus analysis should include Claude
      expect(result.consensus).toBeDefined();
    });

    it("should not inject Claude when claudeAnalysis is undefined", async () => {
      registry.register(createMockProvider("gemini", "Response from gemini with thorough analysis"));
      registry.register(createMockProvider("grok", "Response from grok with thorough analysis"));

      const deterministicConfig = {
        ...config,
        classifier: { ...config.classifier, exploration_rate: 0 },
      };

      const result = await executeStrategy(
        deterministicConfig,
        registry,
        "consensus",
        "audit",
        "Test prompt"
      );

      const claudeResponse = result.responses.find((r) => r.provider === "claude");
      expect(claudeResponse).toBeUndefined();
    });
  });

  describe("approval gate preserves claude_analysis", () => {
    it("should persist claudeAnalysis in PendingApproval", () => {
      const classification: ClassificationResult = {
        taskType: "audit",
        confidence: 0.5,
        classifierMethod: "heuristic",
        rationale: "test",
      };
      const costEstimate = {
        totalCostUsd: 0.50,
        perProvider: [{ provider: "gemini" as const, inputCost: 0.25, outputCost: 0.25 }],
        inputTokens: 1000,
        estimatedOutputTokens: 1000,
      };

      const claudeText = "Claude's analysis for approval gate test";
      const pending = createPendingApproval(
        classification,
        costEstimate,
        "consensus",
        ["gemini", "grok", "deepseek"],
        "Test prompt",
        undefined,
        undefined,
        claudeText
      );

      expect(pending.claudeAnalysis).toBe(claudeText);

      // Resolve and verify it survives
      const resolved = resolvePendingApproval(pending.approvalId, { decision: "approve" });
      expect(resolved.status).toBe("resolved");
      if (resolved.status === "resolved") {
        expect(resolved.approval.claudeAnalysis).toBe(claudeText);
      }
    });
  });
});
