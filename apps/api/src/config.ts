import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");
/** Unset and empty are the same: docker compose passes empty strings for unset variables. */
const optionalText = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

/**
 * Where answers come from. "anthropic" uses Claude's citations API; the rest speak the
 * OpenAI chat completions format and use citations checked by us (see llm/prompted-citations).
 */
export const PROVIDERS = {
  anthropic: { label: "Claude", baseUrl: undefined, defaultModel: "claude-opus-5-5" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: undefined },
  gemini: {
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    // Measured on the free tier: as accurate on our eval as gemini-3.8-flash, and answers in
    // 1-6 s instead of 20-100 s.
    defaultModel: "gemini-3.5-flash-lite",
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "openai/gpt-oss-120b",
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: undefined,
  },
  ollama: { label: "Ollama", baseUrl: "http://localhost:11434/v1", defaultModel: undefined },
} as const;
export type Provider = keyof typeof PROVIDERS;

export type LlmSettings =
  | { provider: "anthropic"; label: string; model: string; apiKey: string }
  | {
      provider: Exclude<Provider, "anthropic">;
      label: string;
      model: string;
      baseUrl: string;
      apiKey: string | undefined;
    };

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

  LLM_PROVIDER: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(Object.keys(PROVIDERS) as [Provider, ...Provider[]]).default("anthropic"),
  ),
  ANTHROPIC_API_KEY: optionalText,
  /** The key for any provider other than Anthropic. */
  LLM_API_KEY: optionalText,
  /** Overrides the provider's address, e.g. Ollama on the Docker host. */
  LLM_BASE_URL: optionalText,
  /** Defaults per provider; required for those without a default. */
  ANSWER_MODEL: optionalText,
  /** Claude only. */
  ANSWER_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  /** Claude only. Low effort is enough for rewriting follow-ups and summarising documents. */
  HELPER_EFFORT: z.enum(["low", "medium", "high"]).default("low"),

  EMBEDDING_MODEL: z.string().default("Xenova/multilingual-e5-small"),
  MODEL_CACHE_DIR: z.string().default("../../.cache/models"),

  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  MAX_PAGES: z.coerce.number().int().positive().default(2000),
  WORKER_ENABLED: bool.default(true),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(1000),
});

export type Config = z.infer<typeof schema> & {
  cookieSecure: boolean;
  allowedOrigins: string[];
  /** Null when no key is configured: the app runs, answering is unavailable. */
  llm: LlmSettings | null;
};

function llmSettings(c: z.infer<typeof schema>): LlmSettings | null {
  const preset = PROVIDERS[c.LLM_PROVIDER];
  const model = c.ANSWER_MODEL ?? preset.defaultModel;
  if (c.LLM_PROVIDER === "anthropic") {
    return c.ANTHROPIC_API_KEY
      ? { provider: "anthropic", label: preset.label, model: model!, apiKey: c.ANTHROPIC_API_KEY }
      : null;
  }
  if (!c.LLM_API_KEY && c.LLM_PROVIDER !== "ollama") return null;
  if (!model) {
    throw new Error(
      `Invalid configuration:\n  ANSWER_MODEL: required with LLM_PROVIDER=${c.LLM_PROVIDER}`,
    );
  }
  return {
    provider: c.LLM_PROVIDER,
    label: preset.label,
    model,
    baseUrl: c.LLM_BASE_URL ?? preset.baseUrl!,
    apiKey: c.LLM_API_KEY,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${problems.join("\n")}`);
  }
  const c = parsed.data;
  return {
    ...c,
    llm: llmSettings(c),
    cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === "production",
    allowedOrigins: c.APP_ORIGIN.split(",")
      .map((o) => o.trim())
      .filter(Boolean),
  };
}
