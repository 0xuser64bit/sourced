import { pino } from "pino";

/**
 * Logs carry ids, counts and timings only. Never log document text, questions or answers
 * (see CLAUDE.md, invariant 6). Request bodies are never serialized.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: undefined,
  redact: {
    paths: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
    remove: true,
  },
});

export type Logger = typeof logger;
