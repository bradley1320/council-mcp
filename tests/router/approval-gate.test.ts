import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import type { ClassificationResult } from "../../src/config/taxonomy.js";
import type { CostEstimate } from "../../src/router/cost-estimator.js";
import {
  checkApproval,
  createPendingApproval,
  getPendingApproval,
  resolvePendingApproval,
  getPendingApprovalCount,
  clearPendingApprovals,
} from "../../src/router/approval-gate.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

function makeClassification(confidence: number = 0.90): ClassificationResult {
  return {
    taskType: "audit",
    confidence,
    classifierMethod: "semantic",
    rationale: "Test classification",
  };
}

function makeCostEstimate(totalCostUsd: number = 0.01): CostEstimate {
  return {
    totalCostUsd,
    perProvider: [{ provider: "deepseek", inputCostUsd: totalCostUsd / 2, outputCostUsd: totalCostUsd / 2, totalCostUsd }],
    estimatedLatencyMs: 1500,
  };
}

describe("ApprovalGate", () => {
  beforeEach(() => {
    clearPendingApprovals();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("checkApproval", () => {
    it("should not require approval for cheap single route with high confidence", () => {
      const result = checkApproval(
        config,
        makeClassification(0.90),
        makeCostEstimate(0.01),
        "single"
      );

      expect(result.requiresApproval).toBe(false);
      expect(result.reasons).toHaveLength(0);
    });

    it("should require approval when cost exceeds threshold", () => {
      const result = checkApproval(
        config,
        makeClassification(0.90),
        makeCostEstimate(0.20), // threshold is $0.15
        "single"
      );

      expect(result.requiresApproval).toBe(true);
      expect(result.reasons).toHaveLength(1);
      expect(result.reasons[0]).toContain("cost");
    });

    it("should require approval for consensus when consensus_always_requires_approval is true", () => {
      const customConfig = {
        ...config,
        cost: { ...config.cost, consensus_always_requires_approval: true },
      };

      const result = checkApproval(
        customConfig,
        makeClassification(0.90),
        makeCostEstimate(0.01),
        "consensus"
      );

      expect(result.requiresApproval).toBe(true);
      expect(result.reasons.some((r) => r.includes("consensus"))).toBe(true);
    });

    it("should not require approval for consensus when consensus_always_requires_approval is false", () => {
      // Default config has consensus_always_requires_approval: false
      const result = checkApproval(
        config,
        makeClassification(0.90),
        makeCostEstimate(0.01),
        "consensus"
      );

      expect(result.requiresApproval).toBe(false);
    });

    it("should require approval for low confidence non-consensus route", () => {
      const result = checkApproval(
        config,
        makeClassification(0.55), // below 0.70
        makeCostEstimate(0.01),
        "single"
      );

      expect(result.requiresApproval).toBe(true);
      expect(result.reasons.some((r) => r.includes("confidence"))).toBe(true);
    });

    it("should not require approval for low confidence consensus route", () => {
      const result = checkApproval(
        config,
        makeClassification(0.55),
        makeCostEstimate(0.01),
        "consensus"
      );

      // Consensus is not penalized for low confidence
      expect(result.requiresApproval).toBe(false);
    });

    it("should accumulate multiple reasons", () => {
      const customConfig = {
        ...config,
        cost: { ...config.cost, consensus_always_requires_approval: true },
      };

      const result = checkApproval(
        customConfig,
        makeClassification(0.50),
        makeCostEstimate(0.50),
        "consensus"
      );

      // Should have both cost and consensus reasons (not confidence since consensus)
      expect(result.requiresApproval).toBe(true);
      expect(result.reasons.length).toBeGreaterThanOrEqual(2);
    });

    it("should use exact threshold boundary (cost at exactly threshold)", () => {
      // auto_approve_threshold_usd is 0.15
      const result = checkApproval(
        config,
        makeClassification(0.90),
        makeCostEstimate(0.15), // exactly at threshold
        "single"
      );

      expect(result.requiresApproval).toBe(true);
    });

    it("should use exact threshold boundary (cost just below threshold)", () => {
      const result = checkApproval(
        config,
        makeClassification(0.90),
        makeCostEstimate(0.149),
        "single"
      );

      expect(result.requiresApproval).toBe(false);
    });
  });

  describe("pending approval lifecycle", () => {
    it("should create a pending approval with unique ID", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      expect(approval.approvalId).toBeDefined();
      expect(typeof approval.approvalId).toBe("string");
      expect(approval.approvalId.length).toBeGreaterThan(0);
    });

    it("should retrieve a pending approval by ID", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const retrieved = getPendingApproval(approval.approvalId);
      expect(retrieved).not.toBeNull();
      expect(retrieved!.approvalId).toBe(approval.approvalId);
      expect(retrieved!.prompt).toBe("test prompt");
    });

    it("should return null for non-existent approval ID", () => {
      const result = getPendingApproval("non-existent-id");
      expect(result).toBeNull();
    });

    it("should resolve a pending approval and remove it", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const result = resolvePendingApproval(approval.approvalId, {
        decision: "approve",
      });

      expect(result.status).toBe("resolved");
      if (result.status === "resolved") {
        expect(result.approval.approvalId).toBe(approval.approvalId);
      }

      // Should be removed after resolution
      expect(getPendingApproval(approval.approvalId)).toBeNull();
    });

    it("should return not_found when resolving already-resolved approval", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      resolvePendingApproval(approval.approvalId, { decision: "approve" });
      const secondResolve = resolvePendingApproval(approval.approvalId, { decision: "approve" });

      expect(secondResolve.status).toBe("not_found");
    });

    it("should apply strategy override on resolution", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const result = resolvePendingApproval(approval.approvalId, {
        decision: "override",
        overrideStrategy: "consensus",
      });

      expect(result.status).toBe("resolved");
      if (result.status === "resolved") {
        expect(result.approval.strategy).toBe("consensus");
      }
    });

    it("should apply provider override on resolution", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const result = resolvePendingApproval(approval.approvalId, {
        decision: "override",
        overrideProvider: "gemini",
      });

      expect(result.status).toBe("resolved");
      if (result.status === "resolved") {
        expect(result.approval.providers).toEqual(["gemini"]);
      }
    });

    it("should track pending approval count", () => {
      expect(getPendingApprovalCount()).toBe(0);

      createPendingApproval(makeClassification(), makeCostEstimate(), "single", ["deepseek"], "p1");
      expect(getPendingApprovalCount()).toBe(1);

      createPendingApproval(makeClassification(), makeCostEstimate(), "single", ["grok"], "p2");
      expect(getPendingApprovalCount()).toBe(2);
    });

    it("should store context when provided", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "review this",
        "function login() {}"
      );

      const retrieved = getPendingApproval(approval.approvalId);
      expect(retrieved!.context).toBe("function login() {}");
    });
  });

  describe("override validation (security)", () => {
    it("should reject invalid strategy override", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const result = resolvePendingApproval(approval.approvalId, {
        decision: "override",
        overrideStrategy: "invalid-strategy" as any,
      });

      // Should reject — approval stays in store
      expect(result.status).toBe("invalid_override");
      // Approval should NOT have been consumed
      expect(getPendingApproval(approval.approvalId)).not.toBeNull();
    });

    it("should reject invalid provider override", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      const result = resolvePendingApproval(approval.approvalId, {
        decision: "override",
        overrideProvider: "unknown-provider" as any,
      });

      expect(result.status).toBe("invalid_override");
      expect(getPendingApproval(approval.approvalId)).not.toBeNull();
    });

    it("should accept valid strategy overrides", () => {
      for (const strategy of ["single", "consensus", "pipeline"] as const) {
        const approval = createPendingApproval(
          makeClassification(),
          makeCostEstimate(),
          "single",
          ["deepseek"],
          "test"
        );
        const result = resolvePendingApproval(approval.approvalId, {
          decision: "override",
          overrideStrategy: strategy,
        });
        expect(result.status).toBe("resolved");
        if (result.status === "resolved") {
          expect(result.approval.strategy).toBe(strategy);
        }
      }
    });

    it("should accept valid provider overrides", () => {
      for (const provider of ["gemini", "grok", "deepseek"] as const) {
        const approval = createPendingApproval(
          makeClassification(),
          makeCostEstimate(),
          "single",
          ["deepseek"],
          "test"
        );
        const result = resolvePendingApproval(approval.approvalId, {
          decision: "override",
          overrideProvider: provider,
        });
        expect(result.status).toBe("resolved");
        if (result.status === "resolved") {
          expect(result.approval.providers).toEqual([provider]);
        }
      }
    });
  });

  describe("pending approval cap (security)", () => {
    it("should throw when exceeding max pending approvals", () => {
      // Create 50 approvals (the cap)
      for (let i = 0; i < 50; i++) {
        createPendingApproval(
          makeClassification(),
          makeCostEstimate(),
          "single",
          ["deepseek"],
          `prompt-${i}`
        );
      }

      expect(getPendingApprovalCount()).toBe(50);

      // The 51st should throw
      expect(() =>
        createPendingApproval(
          makeClassification(),
          makeCostEstimate(),
          "single",
          ["deepseek"],
          "one-too-many"
        )
      ).toThrow(/Too many pending approvals/);
    });

    it("should allow new approvals after expired ones are pruned", () => {
      // Fill to cap
      for (let i = 0; i < 50; i++) {
        createPendingApproval(
          makeClassification(),
          makeCostEstimate(),
          "single",
          ["deepseek"],
          `prompt-${i}`
        );
      }

      // Expire all
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      // Should succeed — expired ones get pruned on create
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "fresh-after-expiry"
      );
      expect(approval.approvalId).toBeDefined();
    });
  });

  describe("approval expiry", () => {
    it("should expire pending approval after 5 minutes", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      // Advance time by 5 minutes + 1ms
      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      const retrieved = getPendingApproval(approval.approvalId);
      expect(retrieved).toBeNull();
    });

    it("should not expire approval before 5 minutes", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      // Advance time by 4 minutes 59 seconds
      vi.advanceTimersByTime(4 * 60 * 1000 + 59 * 1000);

      const retrieved = getPendingApproval(approval.approvalId);
      expect(retrieved).not.toBeNull();
    });

    it("should return expired status when resolving expired approval", () => {
      const approval = createPendingApproval(
        makeClassification(),
        makeCostEstimate(),
        "single",
        ["deepseek"],
        "test prompt"
      );

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      const result = resolvePendingApproval(approval.approvalId, { decision: "approve" });
      expect(result.status).toBe("expired");
    });

    it("should prune expired approvals from count", () => {
      createPendingApproval(makeClassification(), makeCostEstimate(), "single", ["deepseek"], "p1");
      createPendingApproval(makeClassification(), makeCostEstimate(), "single", ["grok"], "p2");

      expect(getPendingApprovalCount()).toBe(2);

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);

      expect(getPendingApprovalCount()).toBe(0);
    });
  });
});
