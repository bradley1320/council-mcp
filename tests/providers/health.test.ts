import { describe, it, expect, vi } from "vitest";
import {
  blocked,
  classifyHttpStatus,
  healthFromQuery,
  ready,
  reportFromAvailability,
  truncateDetail,
  unavailable,
} from "../../src/providers/health.js";
import type { Provider, ProviderResponse } from "../../src/providers/provider.js";

describe("health helpers", () => {
  describe("truncateDetail", () => {
    it("keeps a short message intact", () => {
      expect(truncateDetail("  boom  ")).toBe("boom");
    });

    it("collapses whitespace so multi-line stack traces stay readable", () => {
      expect(truncateDetail("line one\n   line two")).toBe("line one line two");
    });

    it("strips terminal colour codes, which JSON readers see as literal noise", () => {
      const esc = String.fromCharCode(27);
      const coloured = `${esc}[31mGemini CLI is not running in a trusted directory.${esc}[0m`;
      expect(truncateDetail(coloured)).toBe("Gemini CLI is not running in a trusted directory.");
    });

    it("leaves ordinary square brackets alone", () => {
      expect(truncateDetail("ineligibleTiers: [ { tierId: 'free-tier' } ]")).toBe(
        "ineligibleTiers: [ { tierId: 'free-tier' } ]"
      );
    });

    it("caps runaway bodies but keeps the head, where the message lives", () => {
      const detail = truncateDetail(`REAL MESSAGE ${"x".repeat(5000)}`);
      expect(detail.startsWith("REAL MESSAGE")).toBe(true);
      expect(detail).toContain("truncated");
      expect(detail.length).toBeLessThan(700);
    });
  });

  describe("classifyHttpStatus", () => {
    it("reads 401 as blocked and names the env var to check", () => {
      const health = classifyHttpStatus("grok", 401, "invalid key", "XAI_API_KEY", 5);
      expect(health.readiness).toBe("blocked");
      expect(health.remedy).toContain("XAI_API_KEY");
    });

    it("reads 403 as blocked", () => {
      expect(classifyHttpStatus("grok", 403, "forbidden", "XAI_API_KEY", 5).readiness).toBe("blocked");
    });

    it("reads 429 as blocked, not an outage — a spent quota needs a human", () => {
      const health = classifyHttpStatus("deepseek", 429, "slow down", "DEEPSEEK_API_KEY", 5);
      expect(health.readiness).toBe("blocked");
      expect(health.remedy).toMatch(/quota|limit/i);
    });

    it("reads 5xx as unavailable — the provider is down, credentials are fine", () => {
      expect(classifyHttpStatus("grok", 503, "bad gateway", "XAI_API_KEY", 5).readiness).toBe("unavailable");
    });

    it("keeps the provider's own body in the detail", () => {
      const health = classifyHttpStatus("grok", 401, "key revoked on 2026-01-02", "XAI_API_KEY", 5);
      expect(health.detail).toContain("key revoked on 2026-01-02");
      expect(health.detail).toContain("401");
    });
  });

  describe("report builders", () => {
    it("omits remedy entirely when there is nothing useful to say", () => {
      expect("remedy" in ready("grok", "fine", 1)).toBe(false);
    });

    it("carries remedy on both failure states", () => {
      expect(blocked("grok", "nope", "fix it", 1).remedy).toBe("fix it");
      expect(unavailable("grok", "gone", "install it", 1).remedy).toBe("install it");
    });
  });

  describe("reportFromAvailability", () => {
    const stub = (available: boolean): Provider => ({
      name: "stub",
      isAvailable: vi.fn().mockResolvedValue(available),
      query: vi.fn(),
    });

    it("maps a passing cheap check to ready, but says authentication is unverified", async () => {
      const health = await reportFromAvailability(stub(true));
      expect(health.readiness).toBe("ready");
      expect(health.detail).toMatch(/unverified/i);
    });

    it("never invents 'blocked' from a boolean it did not measure", async () => {
      const health = await reportFromAvailability(stub(false));
      expect(health.readiness).toBe("unavailable");
    });
  });

  describe("healthFromQuery", () => {
    const response = (over: Partial<ProviderResponse>): ProviderResponse => ({
      provider: "gemini",
      response: "",
      latencyMs: 10,
      status: "error",
      ...over,
    });

    it("treats a successful query as proof the provider is ready", () => {
      const health = healthFromQuery(response({ status: "success", response: "hi" }));
      expect(health?.readiness).toBe("ready");
    });

    it("ignores timeouts — a slow prompt is not a broken credential", () => {
      expect(healthFromQuery(response({ status: "timeout" }))).toBeNull();
    });

    it("ignores failures the provider could not classify", () => {
      expect(healthFromQuery(response({ error: "something" }))).toBeNull();
    });

    it("carries the provider's classification, error and remedy through", () => {
      const health = healthFromQuery(
        response({ readiness: "blocked", error: "IneligibleTierError", remedy: "re-auth" })
      );
      expect(health?.readiness).toBe("blocked");
      expect(health?.detail).toContain("IneligibleTierError");
      expect(health?.remedy).toBe("re-auth");
    });
  });
});
