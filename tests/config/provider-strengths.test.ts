import { describe, it, expect } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import {
  getProviderCapabilities,
  getBestProvider,
  getCategoryProviders,
  getProvidersRankedByStrength,
} from "../../src/config/provider-strengths.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");

describe("ProviderStrengths", () => {
  const config = loadRoutingConfig(configPath);

  describe("getProviderCapabilities", () => {
    it("should return correct capabilities for deepseek on quick-check", () => {
      const caps = getProviderCapabilities(config, "deepseek", "quick-check");
      expect(caps.name).toBe("deepseek");
      expect(caps.strength).toBe(9.5);
      expect(caps.costPerMillionInput).toBe(0.14);
      expect(caps.supportsVision).toBe(false);
    });

    it("should return correct capabilities for gemini on multimodal", () => {
      const caps = getProviderCapabilities(config, "gemini", "multimodal");
      expect(caps.name).toBe("gemini");
      expect(caps.strength).toBe(9.8);
      expect(caps.supportsVision).toBe(true);
      expect(caps.maxContextTokens).toBe(2000000);
    });
  });

  describe("getBestProvider", () => {
    it("should return deepseek for quick-check", () => {
      expect(getBestProvider(config, "quick-check")).toBe("deepseek");
    });

    it("should return grok for code-reasoning", () => {
      expect(getBestProvider(config, "code-reasoning")).toBe("grok");
    });

    it("should return gemini for deep-research", () => {
      expect(getBestProvider(config, "deep-research")).toBe("gemini");
    });

    it("should return gemini for multimodal", () => {
      expect(getBestProvider(config, "multimodal")).toBe("gemini");
    });

    it("should return grok for creative", () => {
      expect(getBestProvider(config, "creative")).toBe("grok");
    });
  });

  describe("getCategoryProviders", () => {
    it("should return primary=deepseek, fallback=grok for quick-check", () => {
      const result = getCategoryProviders(config, "quick-check");
      expect(result.primary).toBe("deepseek");
      expect(result.fallback).toBe("grok");
    });

    it("should return primary=all, fallback=all for audit", () => {
      const result = getCategoryProviders(config, "audit");
      expect(result.primary).toBe("all");
      expect(result.fallback).toBe("all");
    });

    it("should return fallback=null for multimodal", () => {
      const result = getCategoryProviders(config, "multimodal");
      expect(result.primary).toBe("gemini");
      expect(result.fallback).toBeNull();
    });
  });

  describe("getProvidersRankedByStrength", () => {
    it("should rank providers correctly for quick-check", () => {
      const ranked = getProvidersRankedByStrength(config, "quick-check");
      expect(ranked[0]).toBe("deepseek"); // 9.5
      expect(ranked[1]).toBe("grok");     // 7.0
      expect(ranked[2]).toBe("gemini");   // 6.0
    });

    it("should rank providers correctly for deep-research", () => {
      const ranked = getProvidersRankedByStrength(config, "deep-research");
      expect(ranked[0]).toBe("gemini");   // 9.5
      expect(ranked[1]).toBe("grok");     // 7.5
      expect(ranked[2]).toBe("deepseek"); // 7.0
    });
  });
});
