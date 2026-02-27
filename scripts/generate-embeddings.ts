/**
 * Generate reference embeddings from seed prompts.
 * Outputs config/reference_embeddings.json.
 *
 * Run: npx tsx scripts/generate-embeddings.ts
 */
import { writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { REFERENCE_PROMPTS } from "../src/embeddings/reference-prompts.js";
import { embedText, preloadModel } from "../src/embeddings/model-loader.js";
import type { TaskCategory } from "../src/config/taxonomy.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outputPath = resolve(__dirname, "..", "config", "reference_embeddings.json");

async function main(): Promise<void> {
  console.log("Loading embedding model...");
  await preloadModel();
  console.log("Model loaded.");

  const entries: Array<{ category: TaskCategory; vector: number[]; label: string }> = [];
  let total = 0;

  for (const [category, prompts] of Object.entries(REFERENCE_PROMPTS)) {
    console.log(`\nGenerating embeddings for ${category} (${prompts.length} prompts)...`);
    for (const prompt of prompts) {
      const vector = await embedText(prompt);
      entries.push({
        category: category as TaskCategory,
        vector,
        label: prompt,
      });
      total++;
      process.stdout.write(".");
    }
  }

  console.log(`\n\nGenerated ${total} embeddings.`);
  console.log(`Writing to ${outputPath}...`);
  writeFileSync(outputPath, JSON.stringify(entries, null, 2), "utf8");
  console.log("Done.");
}

main().catch((err) => {
  console.error("Failed to generate embeddings:", err);
  process.exit(1);
});
