import { describe, it, expect } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { classifyWithHeuristics } from "../../src/router/heuristic-layer.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const config = loadRoutingConfig(configPath);

describe("HeuristicLayer", () => {
  describe("Rule 1: Image data → multimodal", () => {
    it("should classify image/jpeg MIME type as multimodal", () => {
      const result = classifyWithHeuristics(config, "Analyze this image/jpeg data");
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("multimodal");
      expect(result!.confidence).toBe(0.95);
      expect(result!.classifierMethod).toBe("heuristic");
    });

    it("should classify image/png MIME type as multimodal", () => {
      const result = classifyWithHeuristics(config, "Here is an image/png file");
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("multimodal");
    });

    it("should classify base64 image data as multimodal", () => {
      const result = classifyWithHeuristics(
        config,
        "Check this: data:image/png;base64,iVBORw0KGgo..."
      );
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("multimodal");
    });

    it("should classify image data in context as multimodal", () => {
      const result = classifyWithHeuristics(
        config,
        "What do you see?",
        "data:image/jpeg;base64,/9j/4AAQ..."
      );
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("multimodal");
    });
  });

  describe("Rule 2: Large token count → deep-research", () => {
    it("should classify 50k+ token input as deep-research", () => {
      // 200,001 chars → 50,001 tokens (exceeds 50,000)
      const largePrompt = "x".repeat(200_001);
      const result = classifyWithHeuristics(config, largePrompt);
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("deep-research");
      expect(result!.confidence).toBe(0.90);
    });

    it("should not classify exactly 50k tokens as deep-research", () => {
      // 200,000 chars → exactly 50,000 tokens (not > 50,000)
      const exactPrompt = "x".repeat(200_000);
      const result = classifyWithHeuristics(config, exactPrompt);
      // Should NOT be classified as deep-research (not > 50,000)
      if (result) {
        expect(result.taskType).not.toBe("deep-research");
      }
    });

    it("should count tokens from both prompt and context", () => {
      const prompt = "x".repeat(100_001);
      const context = "y".repeat(100_001);
      // 200,002 chars total → 50,001 tokens
      const result = classifyWithHeuristics(config, prompt, context);
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("deep-research");
    });
  });

  describe("Rule 3: /audit command → audit", () => {
    it("should classify /audit as audit with confidence 1.0", () => {
      const result = classifyWithHeuristics(config, "/audit Check this code for vulnerabilities");
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("audit");
      expect(result!.confidence).toBe(1.0);
    });

    it("should classify /audit with leading whitespace", () => {
      const result = classifyWithHeuristics(config, "  /audit Review security");
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("audit");
    });

    it("should NOT classify /audit in middle of prompt as audit", () => {
      const result = classifyWithHeuristics(config, "Please run /audit on this");
      // /audit is not at the start, so rule 3 doesn't match
      // It might match on keywords though
      if (result) {
        // If it matches, it should be via keywords, not the /audit command rule
        expect(result.confidence).not.toBe(1.0);
      }
    });
  });

  describe("Rule 4: Code blocks → code-reasoning", () => {
    it("should classify prompt with code blocks as code-reasoning", () => {
      const prompt = 'Here is my code:\n```python\ndef hello():\n    print("hi")\n```\nWhy does it fail?';
      const result = classifyWithHeuristics(config, prompt);
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("code-reasoning");
      expect(result!.confidence).toBe(0.90);
    });

    it("should classify code blocks in context as code-reasoning", () => {
      const prompt = "Review this function";
      const context = '```typescript\nfunction add(a: number, b: number) {\n  return a + b;\n}\n```';
      const result = classifyWithHeuristics(config, prompt, context);
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("code-reasoning");
    });

    it("should NOT match inline backticks as code blocks", () => {
      const result = classifyWithHeuristics(config, "Use the `console.log` function");
      // Inline backticks are not code blocks
      if (result) {
        expect(result.rationale).not.toContain("code block");
      }
    });
  });

  describe("Rule 5: Keyword matching", () => {
    it("should classify multiple code keywords as code-reasoning", () => {
      const result = classifyWithHeuristics(
        config,
        "I need to debug this function and refactor the class"
      );
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("code-reasoning");
      expect(result!.confidence).toBe(0.90);
    });

    it("should classify multiple creative keywords as creative", () => {
      const result = classifyWithHeuristics(
        config,
        "Brainstorm ideas and draft a creative story"
      );
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("creative");
    });

    it("should classify multiple audit keywords as audit", () => {
      const result = classifyWithHeuristics(
        config,
        "Review this for security vulnerability issues and compliance audit"
      );
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("audit");
    });

    it("should NOT classify with only one keyword match", () => {
      // Single keyword match is not enough — requires 2+
      const result = classifyWithHeuristics(config, "What is a function?");
      // "function" is one keyword match for code-reasoning, but 1 is not enough
      expect(result).toBeNull();
    });
  });

  describe("Ambiguous/unresolved inputs → null", () => {
    it("should return null for plain question with no strong signals", () => {
      const result = classifyWithHeuristics(config, "What is the capital of France?");
      expect(result).toBeNull();
    });

    it("should return null for generic short prompt", () => {
      const result = classifyWithHeuristics(config, "Hello there");
      expect(result).toBeNull();
    });

    it("should return null for ambiguous prompt with competing keywords", () => {
      // One match each for two categories — no clear winner
      const result = classifyWithHeuristics(
        config,
        "Write a function"
      );
      // "write" → creative (1 match), "function" → code-reasoning (1 match)
      // Neither has 2+ matches, so should be null
      expect(result).toBeNull();
    });
  });

  describe("Priority ordering", () => {
    it("should prioritize image detection over /audit", () => {
      const result = classifyWithHeuristics(
        config,
        "/audit this image/png screenshot"
      );
      // Image MIME is Rule 1 (higher priority than /audit Rule 3)
      expect(result).not.toBeNull();
      expect(result!.taskType).toBe("multimodal");
    });

    it("should prioritize large token count over code blocks", () => {
      // 200,001 chars with code blocks
      const prompt = "```python\nx\n```\n" + "a".repeat(200_001);
      const result = classifyWithHeuristics(config, prompt);
      expect(result).not.toBeNull();
      // Could be either deep-research (Rule 2) or multimodal is not applicable
      // Rule 2 fires first for token count
      expect(result!.taskType).toBe("deep-research");
    });
  });
});
