import type pg from "pg";
import type { Config } from "./config.js";
import type { Embedder } from "./embeddings/index.js";
import type { Llm } from "./llm/types.js";
import type { Logger } from "./lib/logger.js";

/** Everything a request handler or the worker needs. Built once at startup (or per test). */
export interface AppContext {
  config: Config;
  pool: pg.Pool;
  logger: Logger;
  embedder: Embedder;
  /** Null when no ANTHROPIC_API_KEY is configured: the app runs, answering is unavailable. */
  llm: Llm | null;
  /** Tells the ingestion worker a job is waiting, so it doesn't wait for its next poll. */
  notifyIngest: () => void;
}
