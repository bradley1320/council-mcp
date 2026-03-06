import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { CircuitBreaker } from "../../src/router/circuit-breaker.js";

describe("CircuitBreaker", () => {
  let cb: CircuitBreaker;

  beforeEach(() => {
    cb = new CircuitBreaker({ failure_threshold: 3, recovery_cooldown_ms: 60000 });
  });

  describe("initial state", () => {
    it("should start healthy for new providers", () => {
      const health = cb.getHealth("deepseek");
      expect(health.status).toBe("healthy");
      expect(health.consecutiveFailures).toBe(0);
      expect(health.totalFailures).toBe(0);
      expect(health.totalSuccesses).toBe(0);
    });

    it("should be available for new providers", () => {
      expect(cb.isAvailable("deepseek")).toBe(true);
    });
  });

  describe("failure tracking", () => {
    it("should increment consecutive failures", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      const health = cb.getHealth("deepseek");
      expect(health.consecutiveFailures).toBe(2);
      expect(health.totalFailures).toBe(2);
      expect(health.status).toBe("healthy"); // not tripped yet
    });

    it("should trip to unhealthy after N consecutive failures", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      const health = cb.getHealth("deepseek");
      expect(health.status).toBe("unhealthy");
      expect(health.consecutiveFailures).toBe(3);
    });

    it("should mark provider unavailable when unhealthy", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      expect(cb.isAvailable("deepseek")).toBe(false);
    });
  });

  describe("success resets", () => {
    it("should reset consecutive failures on success", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordSuccess("deepseek");
      const health = cb.getHealth("deepseek");
      expect(health.consecutiveFailures).toBe(0);
      expect(health.status).toBe("healthy");
      expect(health.totalFailures).toBe(2);
      expect(health.totalSuccesses).toBe(1);
    });

    it("should prevent tripping if success intervenes", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordSuccess("deepseek");
      cb.recordFailure("deepseek");
      expect(cb.getHealth("deepseek").status).toBe("healthy");
    });
  });

  describe("recovery after cooldown", () => {
    it("should transition to recovering after cooldown elapses", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      expect(cb.isAvailable("deepseek")).toBe(false);

      // Fast-forward past cooldown
      const health = cb.getHealth("deepseek");
      // Manually set lastFailureTime to the past
      const internalHealth = (cb as any).health.get("deepseek");
      internalHealth.lastFailureTime = Date.now() - 61000;

      expect(cb.isAvailable("deepseek")).toBe(true);
      expect(cb.getHealth("deepseek").status).toBe("recovering");
    });

    it("should go back to healthy after successful probe", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");

      // Fast-forward past cooldown
      const internalHealth = (cb as any).health.get("deepseek");
      internalHealth.lastFailureTime = Date.now() - 61000;

      cb.isAvailable("deepseek"); // triggers recovering
      cb.recordSuccess("deepseek");
      expect(cb.getHealth("deepseek").status).toBe("healthy");
    });

    it("should go back to unhealthy after failed probe", () => {
      // Use threshold of 1 for simpler test
      const cb2 = new CircuitBreaker({ failure_threshold: 1, recovery_cooldown_ms: 1000 });
      cb2.recordFailure("deepseek");
      expect(cb2.getHealth("deepseek").status).toBe("unhealthy");

      // Fast-forward past cooldown
      const internalHealth = (cb2 as any).health.get("deepseek");
      internalHealth.lastFailureTime = Date.now() - 2000;

      cb2.isAvailable("deepseek"); // triggers recovering
      cb2.recordFailure("deepseek");
      expect(cb2.getHealth("deepseek").status).toBe("unhealthy");
    });
  });

  describe("multi-provider isolation", () => {
    it("should track providers independently", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");
      cb.recordFailure("deepseek");

      expect(cb.isAvailable("deepseek")).toBe(false);
      expect(cb.isAvailable("grok")).toBe(true);
      expect(cb.isAvailable("gemini")).toBe(true);
    });
  });

  describe("getAllHealth", () => {
    it("should return health for all tracked providers", () => {
      cb.recordSuccess("deepseek");
      cb.recordFailure("grok");

      const all = cb.getAllHealth();
      expect(all["deepseek"]).toBeDefined();
      expect(all["deepseek"]!.status).toBe("healthy");
      expect(all["grok"]).toBeDefined();
      expect(all["grok"]!.consecutiveFailures).toBe(1);
    });

    it("should return copies (not references)", () => {
      cb.recordSuccess("deepseek");
      const all = cb.getAllHealth();
      all["deepseek"]!.status = "unhealthy";
      expect(cb.getHealth("deepseek").status).toBe("healthy");
    });
  });

  describe("reset", () => {
    it("should clear all state", () => {
      cb.recordFailure("deepseek");
      cb.recordFailure("grok");
      cb.reset();

      expect(cb.getAllHealth()).toEqual({});
      expect(cb.isAvailable("deepseek")).toBe(true);
    });
  });

  describe("configurable threshold", () => {
    it("should respect custom failure threshold", () => {
      const cb5 = new CircuitBreaker({ failure_threshold: 5, recovery_cooldown_ms: 60000 });
      for (let i = 0; i < 4; i++) cb5.recordFailure("deepseek");
      expect(cb5.getHealth("deepseek").status).toBe("healthy");
      cb5.recordFailure("deepseek");
      expect(cb5.getHealth("deepseek").status).toBe("unhealthy");
    });
  });
});
