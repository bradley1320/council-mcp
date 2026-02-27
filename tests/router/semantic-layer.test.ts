import { describe, it, expect, beforeAll } from "vitest";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { loadRoutingConfig } from "../../src/config/routing-config.js";
import { preloadModel, embedText } from "../../src/embeddings/model-loader.js";
import {
  initSemanticLayer,
  classifyWithSemantics,
  isSemanticLayerReady,
  getReferenceVectorCount,
  resetSemanticLayer,
} from "../../src/router/semantic-layer.js";
import type { TaskCategory } from "../../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "..", "..", "config", "routing_config.yaml");
const embeddingsPath = resolve(
  __dirname,
  "..",
  "..",
  "config",
  "reference_embeddings.json"
);

// Test prompts (different from reference prompts) — 10 per category
const TEST_PROMPTS: Record<TaskCategory, string[]> = {
  "quick-check": [
    "What color is the sky?",
    "How many feet in a yard?",
    "What does CORS stand for?",
    "Is this a valid URL?",
    "What's 15% of 200?",
    "Define 'polymorphism'",
    "What HTTP method is used to update a resource?",
    "How many bits in a byte?",
    "What's the boiling point of water in Celsius?",
    "What file extension does TypeScript use?",
  ],
  "code-reasoning": [
    "This JavaScript function returns undefined instead of the expected value",
    "How can I make this database query more efficient?",
    "Write a function to flatten a nested array",
    "Why does this Promise chain never resolve?",
    "Implement a stack data structure in Python",
    "What's wrong with this recursive Fibonacci implementation?",
    "Help me write a middleware for Express.js error handling",
    "Convert this for loop to use Array.map",
    "Find the bug in this sorting algorithm",
    "How do I implement a debounce function?",
  ],
  "deep-research": [
    "Read through this entire project and create a dependency graph",
    "Analyze all authentication patterns used in modern web frameworks",
    "Compare every database option for this use case with benchmarks",
    "Summarize all the changes in the last 200 commits",
    "Create a comprehensive guide to every CSS layout technique",
    "Analyze the complete test coverage of this monorepo",
    "Review all environment configuration across all services",
    "Map out the entire data flow from frontend to database",
    "Compare all available CI/CD platforms with feature matrices",
    "Document every API endpoint in this microservice architecture",
  ],
  multimodal: [
    "Tell me what this picture shows",
    "Parse the text from this scanned receipt",
    "What's wrong with the UI in this screenshot?",
    "Describe the flow shown in this flowchart",
    "Can you read the handwriting in this image?",
    "Analyze the color palette in this design",
    "What do the icons in this toolbar represent?",
    "Transcribe the code shown in this screenshot",
    "Identify the error message in this terminal capture",
    "What type of chart is shown in this visualization?",
  ],
  creative: [
    "Suggest 5 catchy headlines for our newsletter",
    "Write a short introduction for a podcast episode",
    "Come up with a fun mascot concept for our dev tools",
    "Draft a tweet thread announcing our product launch",
    "Create a dialogue for an interactive tutorial",
    "Invent a scoring system for a coding challenge",
    "Write a humorous error message for a 404 page",
    "Generate ideas for a hackathon project theme",
    "Design a badge system for community contributors",
    "Craft an elevator pitch for a new startup idea",
  ],
  audit: [
    "Check this endpoint for SQL injection vulnerabilities",
    "Is this session management implementation secure?",
    "Review the CORS configuration for potential issues",
    "Assess whether this password hashing approach is adequate",
    "Check this file upload handler for security risks",
    "Evaluate the rate limiting on this API",
    "Is this JWT implementation following best practices?",
    "Review this OAuth flow for security gaps",
    "Check if this input sanitization prevents XSS",
    "Assess the security of this WebSocket implementation",
  ],
};

describe("SemanticLayer", () => {
  let config: ReturnType<typeof loadRoutingConfig>;

  beforeAll(async () => {
    config = loadRoutingConfig(configPath);

    // Load the embedding model
    await preloadModel();

    // Load reference embeddings
    const raw = readFileSync(embeddingsPath, "utf8");
    const referenceData = JSON.parse(raw);
    initSemanticLayer(referenceData);
  }, 120_000); // 2 minute timeout for model loading

  it("should be ready after initialization", () => {
    expect(isSemanticLayerReady()).toBe(true);
    expect(getReferenceVectorCount()).toBe(72); // 12 prompts × 6 categories
  });

  it("should classify a clear quick-check prompt", async () => {
    const result = await classifyWithSemantics(config, "What does HTTP 200 mean?");
    expect(result).not.toBeNull();
    expect(result!.taskType).toBe("quick-check");
    expect(result!.classifierMethod).toBe("semantic");
  });

  it("should classify a clear code-reasoning prompt", async () => {
    const result = await classifyWithSemantics(
      config,
      "How can I make this database query more efficient and fix the performance bottleneck?"
    );
    expect(result).not.toBeNull();
    expect(result!.taskType).toBe("code-reasoning");
  });

  it("should classify a clear audit prompt", async () => {
    const result = await classifyWithSemantics(
      config,
      "Check this authentication code for security flaws"
    );
    expect(result).not.toBeNull();
    expect(result!.taskType).toBe("audit");
  });

  it("should return null for uninitialized layer", async () => {
    resetSemanticLayer();
    const result = await classifyWithSemantics(config, "test");
    expect(result).toBeNull();

    // Re-initialize for subsequent tests
    const raw = readFileSync(embeddingsPath, "utf8");
    initSemanticLayer(JSON.parse(raw));
  });

  // Classification test: semantic layer handles 50-60% of traffic
  // When it returns a result, it should be correct (high precision)
  // It's expected to return null for ambiguous prompts (Layer 3 handles those)
  it("should achieve high precision and resolve 40%+ of test prompts", async () => {
    let correct = 0;
    let resolved = 0;
    let misclassified = 0;
    let total = 0;
    const details: Array<{
      prompt: string;
      expected: string;
      got: string | null;
      status: string;
    }> = [];

    for (const [category, prompts] of Object.entries(TEST_PROMPTS)) {
      for (const prompt of prompts) {
        const result = await classifyWithSemantics(config, prompt);
        total++;
        if (result) {
          resolved++;
          if (result.taskType === category) {
            correct++;
            details.push({ prompt, expected: category, got: result.taskType, status: "correct" });
          } else {
            misclassified++;
            details.push({ prompt, expected: category, got: result.taskType, status: "WRONG" });
          }
        } else {
          details.push({ prompt, expected: category, got: null, status: "unresolved" });
        }
      }
    }

    const resolution = resolved / total;
    const precision = resolved > 0 ? correct / resolved : 0;
    console.log(`\nSemantic layer results:`);
    console.log(`  Resolved: ${resolved}/${total} (${(resolution * 100).toFixed(1)}%)`);
    console.log(`  Correct: ${correct}/${resolved} precision (${(precision * 100).toFixed(1)}%)`);
    console.log(`  Misclassified: ${misclassified}`);

    // Show misclassifications and unresolved for debugging
    const issues = details.filter((d) => d.status !== "correct");
    if (issues.length > 0) {
      console.log(`  Issues:`);
      for (const d of issues) {
        console.log(`    [${d.status}] "${d.prompt}" — expected ${d.expected}, got ${d.got}`);
      }
    }

    // Layer 2 should resolve at least 40% of prompts
    expect(resolution).toBeGreaterThanOrEqual(0.40);
    // When it returns a result, it should be correct >85% of the time
    expect(precision).toBeGreaterThan(0.85);
    // Misclassifications should be rare (<5 total)
    expect(misclassified).toBeLessThan(5);
  }, 60_000); // 60 second timeout for 60 classifications

  // Performance test: classification must complete in <50ms
  it("should classify within 50ms per prompt (after model load)", async () => {
    const start = performance.now();
    const iterations = 10;
    for (let i = 0; i < iterations; i++) {
      await classifyWithSemantics(config, "What is the capital of Japan?");
    }
    const elapsed = performance.now() - start;
    const avgMs = elapsed / iterations;

    console.log(`\nAverage classification latency: ${avgMs.toFixed(1)}ms`);
    expect(avgMs).toBeLessThan(50);
  });
});
