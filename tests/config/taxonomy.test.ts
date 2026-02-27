import { describe, it, expect } from "vitest";
import {
  TaskCategories,
  Strategies,
  ProviderNames,
  ClassifierMethods,
} from "../../src/config/taxonomy.js";

describe("Taxonomy", () => {
  it("should define exactly 6 task categories", () => {
    expect(TaskCategories).toHaveLength(6);
    expect(TaskCategories).toContain("quick-check");
    expect(TaskCategories).toContain("code-reasoning");
    expect(TaskCategories).toContain("deep-research");
    expect(TaskCategories).toContain("multimodal");
    expect(TaskCategories).toContain("creative");
    expect(TaskCategories).toContain("audit");
  });

  it("should define exactly 3 strategies", () => {
    expect(Strategies).toHaveLength(3);
    expect(Strategies).toContain("single");
    expect(Strategies).toContain("consensus");
    expect(Strategies).toContain("pipeline");
  });

  it("should define exactly 3 provider names", () => {
    expect(ProviderNames).toHaveLength(3);
    expect(ProviderNames).toContain("gemini");
    expect(ProviderNames).toContain("grok");
    expect(ProviderNames).toContain("deepseek");
  });

  it("should define exactly 5 classifier methods", () => {
    expect(ClassifierMethods).toHaveLength(5);
    expect(ClassifierMethods).toContain("heuristic");
    expect(ClassifierMethods).toContain("semantic");
    expect(ClassifierMethods).toContain("llm");
    expect(ClassifierMethods).toContain("override");
    expect(ClassifierMethods).toContain("fallback");
  });
});
