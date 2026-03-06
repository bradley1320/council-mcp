import { describe, it, expect, vi, afterEach } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { getTimeoutForProvider } from "../../src/router/strategy-executor.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

describe("getTimeoutForProvider", () => {
  const originalTimeout = process.env["COUNCIL_TIMEOUT_MS"];

  afterEach(() => {
    if (originalTimeout !== undefined) {
      process.env["COUNCIL_TIMEOUT_MS"] = originalTimeout;
    } else {
      delete process.env["COUNCIL_TIMEOUT_MS"];
    }
  });

  it("should return per-provider config timeout when env is not set", () => {
    delete process.env["COUNCIL_TIMEOUT_MS"];
    // deepseek: 30000, grok: 60000, gemini: 180000
    expect(getTimeoutForProvider(config, "deepseek")).toBe(30000);
    expect(getTimeoutForProvider(config, "grok")).toBe(60000);
    expect(getTimeoutForProvider(config, "gemini")).toBe(180000);
  });

  it("should return env override when set", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "45000";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(45000);
    expect(getTimeoutForProvider(config, "grok")).toBe(45000);
    expect(getTimeoutForProvider(config, "gemini")).toBe(45000);
  });

  it("should fall back to 120s default for unknown providers", () => {
    delete process.env["COUNCIL_TIMEOUT_MS"];
    const configWithoutTimeout = {
      ...config,
      providers: {
        ...config.providers,
        deepseek: {
          ...config.providers.deepseek,
          default_timeout_ms: undefined,
        },
      },
    };
    expect(getTimeoutForProvider(configWithoutTimeout as any, "deepseek")).toBe(120000);
  });

  it("should clamp env override at 1s minimum", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "100";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(1000);
  });

  it("should clamp env override at 300s maximum", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "999999";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(300000);
  });

  it("should ignore non-numeric env values", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "abc";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(30000); // falls through to per-provider
  });

  it("should ignore zero env value", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "0";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(30000); // falls through to per-provider
  });

  it("should ignore negative env value", () => {
    process.env["COUNCIL_TIMEOUT_MS"] = "-5000";
    expect(getTimeoutForProvider(config, "deepseek")).toBe(30000); // falls through to per-provider
  });
});
