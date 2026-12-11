import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** Refuse to start if the database role bypasses row-level security. */
  REQUIRE_RLS: bool.default(true),

  /** Origins allowed to make state-changing requests (comma separated). */
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: bool.optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),

  ANTHROPIC_API_KEY: z.string().optional(),
  ANSWER_MODEL: z.string().default("claude-opus-5-5"),
  ANSWER_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  /** Low effort is enough for rewriting follow-up questions and summarising documents. */
  HELPER_EFFORT: z.enum(["low", "medium", "high"]).default("low"),

  EMBEDDING_MODEL: z.string().default("Xenova/multilingual-e5-small"),
  MODEL_CACHE_DIR: z.string().default("../../.cache/models"),

  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PAGES: z.coerce.number().int().positive().default(2000),
  WORKER_ENABLED: bool.default(true),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(1000),
});

export type Config = z.infer<typeof schema> & { cookieSecure: boolean; allowedOrigins: string[] };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${problems.join("\n")}`);
  }
  const c = parsed.data;
  return {
    ...c,
    ANTHROPIC_API_KEY: c.ANTHROPIC_API_KEY?.trim() || undefined,
    cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === "production",
    allowedOrigins: c.APP_ORIGIN.split(",")
      .map((o) => o.trim())
      .filter(Boolean),
  };
}
