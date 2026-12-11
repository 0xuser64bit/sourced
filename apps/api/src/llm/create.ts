import type { Config } from "../config.js";
import { ClaudeLlm } from "./claude.js";
import { OpenAiCompatibleLlm } from "./openai-compatible.js";
import type { Llm } from "./types.js";

/** The configured model provider, or null when none is set up. */
export function createLlm(config: Config): Llm | null {
  const s = config.llm;
  if (!s) return null;
  if (s.provider === "anthropic") {
    return new ClaudeLlm({
      apiKey: s.apiKey,
      model: s.model,
      answerEffort: config.ANSWER_EFFORT,
      helperEffort: config.HELPER_EFFORT,
    });
  }
  return new OpenAiCompatibleLlm({
    providerName: s.label,
    baseUrl: s.baseUrl,
    model: s.model,
    ...(s.apiKey ? { apiKey: s.apiKey } : {}),
  });
}
