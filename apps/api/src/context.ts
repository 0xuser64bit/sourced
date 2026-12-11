import type pg from "pg";
import type { Config } from "./config.js";
import type { Logger } from "./lib/logger.js";

/** Everything a request handler or the worker needs. Built once at startup (or per test). */
export interface AppContext {
  config: Config;
  pool: pg.Pool;
  logger: Logger;
}
