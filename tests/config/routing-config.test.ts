import { describe, it, expect, afterAll } from "vitest";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { writeFileSync, mkdirSync, rmSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const tmpDir = resolve(__dirname, "..", ".tmp-test-configs");

function writeTmpConfig(name: string, content: string): string {
  mkdirSync(tmpDir, { recursive: true });
  const path = resolve(tmpDir, name);
  writeFileSync(path, content, "utf8");
  return path;
}

function cleanTmp(): void {
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

describe("loadRoutingConfig", () => {
  afterAll(() => cleanTmp());

  it("should load the default routing_config.yaml successfully", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);
    expect(config.version).toBe("2.0");
    expect(Object.keys(config.taxonomy)).toHaveLength(6);
    expect(Object.keys(config.providers)).toHaveLength(3);
  });

  it("should validate all six taxonomy categories", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);
    const categories = Object.keys(config.taxonomy);
    expect(categories).toContain("quick-check");
    expect(categories).toContain("code-reasoning");
    expect(categories).toContain("deep-research");
    expect(categories).toContain("multimodal");
    expect(categories).toContain("creative");
    expect(categories).toContain("audit");
  });

  it("should validate classifier thresholds", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);
    expect(config.classifier.semantic_confidence_threshold).toBe(0.85);
    expect(config.classifier.llm_confidence_threshold).toBe(0.70);
    expect(config.classifier.fallback_strategy).toBe("consensus");
    expect(config.classifier.exploration_rate).toBe(0.05);
  });

  it("should validate cost settings", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);
    expect(config.cost.auto_approve_threshold_usd).toBe(0.15);
    expect(config.cost.max_single_call_usd).toBe(1.00);
    expect(config.cost.consensus_always_requires_approval).toBe(false);
  });

  it("should validate provider profiles", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);
    expect(config.providers.deepseek.cost_per_million_input).toBe(0.14);
    expect(config.providers.gemini.max_context_tokens).toBe(2000000);
    expect(config.providers.grok.supports_vision).toBe(true);
    expect(config.providers.deepseek.supports_vision).toBe(false);
  });

  it("should validate taxonomy triggers", () => {
    const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
    const config = loadRoutingConfig(configPath);

    // quick-check has token_count trigger
    const qc = config.taxonomy["quick-check"];
    expect(qc.triggers).toHaveLength(1);
    expect(qc.triggers[0].type).toBe("token_count");

    // code-reasoning has regex + keyword triggers
    const cr = config.taxonomy["code-reasoning"];
    expect(cr.triggers).toHaveLength(2);
    expect(cr.triggers[0].type).toBe("regex");
    expect(cr.triggers[1].type).toBe("keyword");

    // audit has command + keyword triggers
    const audit = config.taxonomy.audit;
    expect(audit.triggers).toHaveLength(2);
    expect(audit.triggers[0].type).toBe("command");
  });

  it("should throw on missing config file", () => {
    expect(() => loadRoutingConfig("/nonexistent/path.yaml")).toThrow(
      "Failed to read routing config"
    );
  });

  it("should throw on invalid YAML", () => {
    const path = writeTmpConfig("bad.yaml", "{ invalid: yaml: syntax:");
    expect(() => loadRoutingConfig(path)).toThrow("Failed to parse");
  });

  it("should throw on schema violation with clear error", () => {
    const path = writeTmpConfig(
      "invalid-schema.yaml",
      `
version: "2.0"
classifier:
  semantic_confidence_threshold: 2.0
  llm_confidence_threshold: 0.70
  fallback_strategy: "consensus"
  exploration_rate: 0.05
cost:
  auto_approve_threshold_usd: 0.15
  max_single_call_usd: 1.00
  consensus_always_requires_approval: false
taxonomy: {}
providers: {}
`
    );
    expect(() => loadRoutingConfig(path)).toThrow("Invalid routing config");
  });

  it("should throw on missing required fields", () => {
    const path = writeTmpConfig(
      "missing-fields.yaml",
      `
version: "2.0"
`
    );
    expect(() => loadRoutingConfig(path)).toThrow("Invalid routing config");
  });
});
