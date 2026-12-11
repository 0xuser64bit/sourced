import { createHash } from "node:crypto";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./index.js";

/**
 * Deterministic bag-of-words embeddings for tests: texts sharing words get similar vectors.
 * Good enough to test the retrieval plumbing without downloading a model.
 */
export class FakeEmbedder implements Embedder {
  readonly dimensions = EMBEDDING_DIMENSIONS;

  async ready(): Promise<void> {}

  countTokens(text: string): number {
    return Math.ceil(text.length / 3);
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const h = createHash("md5").update(word).digest();
      v[h.readUInt16BE(0) % this.dimensions]! += 1;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  }

  async embedPassages(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  async embedQuery(text: string): Promise<number[]> {
    return this.vector(text);
  }
}
