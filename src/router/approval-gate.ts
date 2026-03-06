/**
 * Approval Gate — Human-in-the-Loop
 *
 * Determines whether a routing decision needs human approval before execution.
 * Manages pending approval state with 5-minute expiry.
 *
 * Auto-Advance (no approval) if ALL true:
 *   - Estimated cost < auto_approve_threshold_usd (default $0.15)
 *   - Strategy is "single"
 *   - Classifier confidence >= 0.70
 *
 * Requires Approval if ANY true:
 *   - Estimated cost >= auto_approve_threshold_usd
 *   - Strategy is "consensus" AND consensus_always_requires_approval is true
 *   - Classifier confidence < 0.70 and strategy is not "consensus"
 */
import { randomUUID } from "crypto";
import type { RoutingConfig } from "../config/routing-config.js";
import type { ClassificationResult, Strategy, ProviderName } from "../config/taxonomy.js";
import { Strategies, ProviderNames } from "../config/taxonomy.js";
import type { CostEstimate } from "./cost-estimator.js";

const APPROVAL_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const MAX_PENDING_APPROVALS = 50; // Prevent memory exhaustion from approval flooding

export interface ApprovalCheck {
  requiresApproval: boolean;
  reasons: string[];
}

export interface PendingApproval {
  approvalId: string;
  classification: ClassificationResult;
  costEstimate: CostEstimate;
  strategy: Strategy;
  providers: ProviderName[];
  prompt: string;
  context?: string;
  roles?: Record<string, string>;
  claudeAnalysis?: string;
  createdAt: number;
  expiresAt: number;
}

export type ApprovalDecision = "approve" | "reject" | "override";

export interface ApprovalResolution {
  decision: ApprovalDecision;
  overrideStrategy?: Strategy;
  overrideProvider?: ProviderName;
}

// In-memory store for pending approvals
const pendingApprovals = new Map<string, PendingApproval>();

/**
 * Check whether a routing decision requires human approval.
 */
export function checkApproval(
  config: RoutingConfig,
  classification: ClassificationResult,
  costEstimate: CostEstimate,
  strategy: Strategy
): ApprovalCheck {
  const reasons: string[] = [];

  // Check cost threshold
  if (costEstimate.totalCostUsd >= config.cost.auto_approve_threshold_usd) {
    reasons.push(
      `Estimated cost $${costEstimate.totalCostUsd.toFixed(4)} exceeds auto-approve threshold $${config.cost.auto_approve_threshold_usd.toFixed(2)}`
    );
  }

  // Check consensus approval requirement
  if (strategy === "consensus" && config.cost.consensus_always_requires_approval) {
    reasons.push("Consensus strategy requires approval (consensus_always_requires_approval is enabled)");
  }

  // Check low confidence for non-consensus routes
  if (classification.confidence < 0.70 && strategy !== "consensus") {
    reasons.push(
      `Low classifier confidence (${classification.confidence.toFixed(2)}) for non-consensus route`
    );
  }

  return {
    requiresApproval: reasons.length > 0,
    reasons,
  };
}

/**
 * Create a pending approval request.
 * Returns the approval ID that the caller can use to resolve later.
 */
export function createPendingApproval(
  classification: ClassificationResult,
  costEstimate: CostEstimate,
  strategy: Strategy,
  providers: ProviderName[],
  prompt: string,
  context?: string,
  roles?: Record<string, string>,
  claudeAnalysis?: string
): PendingApproval {
  // Clean up expired approvals
  pruneExpired();

  // Prevent memory exhaustion from approval flooding
  if (pendingApprovals.size >= MAX_PENDING_APPROVALS) {
    throw new Error(
      `Too many pending approvals (${MAX_PENDING_APPROVALS}). Resolve or wait for existing approvals to expire.`
    );
  }

  const now = Date.now();
  const approval: PendingApproval = {
    approvalId: randomUUID(),
    classification,
    costEstimate,
    strategy,
    providers,
    prompt,
    context,
    roles,
    claudeAnalysis,
    createdAt: now,
    expiresAt: now + APPROVAL_EXPIRY_MS,
  };

  pendingApprovals.set(approval.approvalId, approval);
  return approval;
}

/**
 * Retrieve a pending approval by ID.
 * Returns null if not found or expired.
 */
export function getPendingApproval(approvalId: string): PendingApproval | null {
  pruneExpired();
  return pendingApprovals.get(approvalId) ?? null;
}

export type ResolveResult =
  | { status: "resolved"; approval: PendingApproval }
  | { status: "expired" }
  | { status: "not_found" }
  | { status: "invalid_override" };

/**
 * Resolve a pending approval.
 * Returns a discriminated result indicating success, expiry, or not found.
 */
export function resolvePendingApproval(
  approvalId: string,
  resolution: ApprovalResolution
): ResolveResult {
  // Check if the approval exists but is expired BEFORE pruning
  const maybeExpired = pendingApprovals.get(approvalId);
  if (maybeExpired && Date.now() >= maybeExpired.expiresAt) {
    pendingApprovals.delete(approvalId);
    return { status: "expired" };
  }

  pruneExpired();

  const approval = pendingApprovals.get(approvalId);
  if (!approval) {
    return { status: "not_found" };
  }

  // Validate overrides before applying
  if (resolution.overrideStrategy && !Strategies.includes(resolution.overrideStrategy)) {
    return { status: "invalid_override" };
  }
  if (resolution.overrideProvider && !ProviderNames.includes(resolution.overrideProvider)) {
    return { status: "invalid_override" };
  }

  pendingApprovals.delete(approvalId);

  // Apply validated overrides
  if (resolution.overrideStrategy) {
    approval.strategy = resolution.overrideStrategy;
  }
  if (resolution.overrideProvider) {
    approval.providers = [resolution.overrideProvider];
  }

  return { status: "resolved", approval };
}

/**
 * Get the number of active (non-expired) pending approvals.
 */
export function getPendingApprovalCount(): number {
  pruneExpired();
  return pendingApprovals.size;
}

/**
 * Clear all pending approvals (for testing).
 */
export function clearPendingApprovals(): void {
  pendingApprovals.clear();
}

/**
 * Remove expired approvals from the store.
 */
function pruneExpired(): void {
  const now = Date.now();
  for (const [id, approval] of pendingApprovals) {
    if (now >= approval.expiresAt) {
      pendingApprovals.delete(id);
    }
  }
}
