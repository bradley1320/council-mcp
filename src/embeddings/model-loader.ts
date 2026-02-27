/**
 * Loads a local embedding model using @xenova/transformers.
 * The model loads once on first use and is cached for subsequent calls.
 */

// @xenova/transformers uses dynamic imports internally
let pipelineInstance: any = null;
let loadingPromise: Promise<any> | null = null;

const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";

/**
 * Get the embedding pipeline, loading the model on first call.
 * Subsequent calls return the cached pipeline instantly.
 */
async function getPipeline(): Promise<any> {
  if (pipelineInstance) {
    return pipelineInstance;
  }

  if (loadingPromise) {
    return loadingPromise;
  }

  loadingPromise = (async () => {
    const { pipeline } = await import("@xenova/transformers");
    pipelineInstance = await pipeline("feature-extraction", MODEL_NAME, {
      quantized: true,
    });
    return pipelineInstance;
  })();

  return loadingPromise;
}

/**
 * Generate an embedding vector for a text string.
 * @param text The text to embed
 * @returns A normalized embedding vector (number[])
 */
export async function embedText(text: string): Promise<number[]> {
  const extractor = await getPipeline();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  // output.data is a Float32Array — convert to regular array
  return Array.from(output.data as Float32Array);
}

/**
 * Generate embeddings for multiple texts in batch.
 * @param texts Array of texts to embed
 * @returns Array of normalized embedding vectors
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const results: number[][] = [];
  for (const text of texts) {
    results.push(await embedText(text));
  }
  return results;
}

/**
 * Check if the embedding model is loaded and ready.
 */
export function isModelLoaded(): boolean {
  return pipelineInstance !== null;
}

/**
 * Pre-load the model. Call this during server startup.
 */
export async function preloadModel(): Promise<void> {
  await getPipeline();
}

/**
 * Reset the model (for testing purposes).
 */
export function resetModel(): void {
  pipelineInstance = null;
  loadingPromise = null;
}
