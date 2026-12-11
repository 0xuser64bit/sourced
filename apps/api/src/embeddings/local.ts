import path from "node:path";
import type { FeatureExtractionPipeline, PreTrainedTokenizer } from "@huggingface/transformers";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./index.js";

const BATCH_SIZE = 16;

/**
 * multilingual-e5-small, quantised to 8 bits, running in-process on CPU (~35 chunks/s).
 * e5 expects "query: " and "passage: " prefixes: they are part of how the model was trained
 * to match questions with the passages that answer them.
 */
export class LocalEmbedder implements Embedder {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private extractor: Promise<FeatureExtractionPipeline> | undefined;
  private tokenizer: PreTrainedTokenizer | undefined;

  constructor(
    private readonly model: string,
    private readonly cacheDir: string,
  ) {}

  private load(): Promise<FeatureExtractionPipeline> {
    this.extractor ??= (async () => {
      const { env, pipeline } = await import("@huggingface/transformers");
      env.cacheDir = path.resolve(this.cacheDir);
      const extractor = (await pipeline("feature-extraction", this.model, {
        dtype: "q8",
      })) as FeatureExtractionPipeline;
      this.tokenizer = extractor.tokenizer;
      return extractor;
    })();
    this.extractor.catch(() => (this.extractor = undefined)); // allow a retry after a failed download
    return this.extractor;
  }

  async ready(): Promise<void> {
    await this.load();
  }

  /** Exact once the model has loaded (the worker awaits ready() before chunking). */
  countTokens(text: string): number {
    return this.tokenizer ? this.tokenizer.encode(text).length : Math.ceil(text.length / 3);
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const tensor = await extractor(texts.slice(i, i + BATCH_SIZE), {
        pooling: "mean",
        normalize: true,
      });
      out.push(...(tensor.tolist() as number[][]));
    }
    return out;
  }

  embedPassages(texts: string[]): Promise<number[][]> {
    return this.embed(texts.map((t) => `passage: ${t}`));
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embed([`query: ${text}`]);
    return vector!;
  }
}
