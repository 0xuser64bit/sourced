/**
 * Turns text into vectors for semantic search.
 *
 * The default runs multilingual-e5-small locally (ONNX on CPU): document text never leaves
 * the server to be embedded, there is no second API key to configure, and it handles
 * ~100 languages. Tests use a deterministic fake so they don't download a model.
 */
export interface Embedder {
  readonly dimensions: number;
  embedPassages(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
  countTokens(text: string): number;
  /** Resolves once the model is loaded (it is downloaded on first use). */
  ready(): Promise<void>;
}

export const EMBEDDING_DIMENSIONS = 384;
