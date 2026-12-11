import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { DocumentOverview } from "@sourced/shared";
import { ANSWER_SYSTEM_PROMPT, DESCRIBE_SYSTEM_PROMPT, REWRITE_SYSTEM_PROMPT } from "./prompts.js";
import {
  LlmError,
  type AnswerEvent,
  type AnswerRequest,
  type HistoryTurn,
  type Llm,
} from "./types.js";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
  apiKey: string;
  model: string;
  answerEffort: Effort;
  helperEffort: Effort;
  /** For tests: replaces the HTTP layer. */
  fetch?: typeof fetch;
  maxRetries?: number;
}

/**
 * If the model declines a request for policy reasons, the API retries it on its default
 * fallback model inside the same call instead of failing.
 */
const fallback = () => ({
  betas: ["server-side-fallback-2026-07-01"] satisfies Anthropic.Beta.AnthropicBeta[],
  fallbacks: "default" as const,
});

const overviewSchema = z.object({
  summary: z.string(),
  suggestedQuestions: z.array(z.string()),
});

/** Maps API failures to messages a user can act on. Never echoes request content. */
function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return new LlmError(
      "The server's Anthropic API key was rejected. Check ANTHROPIC_API_KEY.",
      false,
    );
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new LlmError("The AI service is busy right now. Try again in a moment.", true);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new LlmError("Couldn't reach the AI service. Try again in a moment.", true);
  }
  if (err instanceof Anthropic.APIError && (err.status ?? 0) >= 500) {
    return new LlmError("The AI service had a problem. Try again in a moment.", true);
  }
  return new LlmError("Something went wrong while writing the answer.", false);
}

const historyMessages = (history: HistoryTurn[]): Anthropic.Beta.BetaMessageParam[] =>
  history.map((turn) => ({ role: turn.role, content: turn.content }));

export class ClaudeLlm implements Llm {
  private readonly client: Anthropic;

  constructor(private readonly opts: ClaudeOptions) {
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      maxRetries: opts.maxRetries ?? 2,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async *answer(req: AnswerRequest): AsyncIterable<AnswerEvent> {
    const searchResults: Anthropic.Beta.BetaSearchResultBlockParam[] = req.sources.map((s) => ({
      type: "search_result",
      source: s.source,
      title: s.title,
      content: s.blocks.map((text) => ({ type: "text", text })),
      citations: { enabled: true },
    }));

    const stream = this.client.beta.messages.stream(
      {
        model: this.opts.model,
        max_tokens: 16000,
        system: ANSWER_SYSTEM_PROMPT,
        output_config: { effort: this.opts.answerEffort },
        messages: [
          ...historyMessages(req.history),
          { role: "user", content: [...searchResults, { type: "text", text: req.question }] },
        ],
        ...fallback(),
      },
      { signal: req.signal },
    );

    // Indices of the content blocks that are answer text (thinking and fallback blocks are skipped).
    const textBlocks = new Set<number>();
    try {
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "text") {
          textBlocks.add(event.index);
          for (const c of event.content_block.citations ?? []) {
            if (c.type === "search_result_location") {
              yield {
                type: "citation",
                block: event.index,
                source: c.search_result_index,
                start: c.start_block_index,
                end: c.end_block_index,
              };
            }
          }
          if (event.content_block.text)
            yield { type: "text", block: event.index, text: event.content_block.text };
        } else if (event.type === "content_block_delta" && textBlocks.has(event.index)) {
          if (event.delta.type === "text_delta") {
            yield { type: "text", block: event.index, text: event.delta.text };
          } else if (
            event.delta.type === "citations_delta" &&
            event.delta.citation.type === "search_result_location"
          ) {
            const c = event.delta.citation;
            yield {
              type: "citation",
              block: event.index,
              source: c.search_result_index,
              start: c.start_block_index,
              end: c.end_block_index,
            };
          }
        } else if (event.type === "content_block_stop" && textBlocks.has(event.index)) {
          yield { type: "block_stop", block: event.index };
        }
      }
      const final = await stream.finalMessage();
      yield {
        type: "done",
        stopReason: final.stop_reason,
        model: final.model,
        inputTokens: final.usage.input_tokens,
        outputTokens: final.usage.output_tokens,
      };
    } catch (err) {
      if (req.signal?.aborted) return;
      throw toLlmError(err);
    }
  }

  async rewriteQuery(history: HistoryTurn[], question: string): Promise<string> {
    try {
      const transcript = history
        .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`)
        .join("\n\n");
      const res = await this.client.beta.messages.create({
        model: this.opts.model,
        max_tokens: 4000,
        system: REWRITE_SYSTEM_PROMPT,
        output_config: { effort: this.opts.helperEffort },
        messages: [
          {
            role: "user",
            content: `<conversation>\n${transcript}\n</conversation>\n\n<latest_message>\n${question}\n</latest_message>`,
          },
        ],
        ...fallback(),
      });
      if (res.stop_reason === "refusal") return question;
      const text = res.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
        .join("")
        .trim();
      return text && text.length < 1000 ? text : question;
    } catch {
      return question; // retrieval with the raw question is a fine fallback
    }
  }

  async describeDocument(input: { title: string; text: string }): Promise<DocumentOverview | null> {
    const res = await this.client.beta.messages.parse({
      model: this.opts.model,
      max_tokens: 8000,
      system: DESCRIBE_SYSTEM_PROMPT,
      output_config: {
        effort: this.opts.helperEffort,
        format: betaZodOutputFormat(overviewSchema),
      },
      messages: [
        {
          role: "user",
          content: `<document title=${JSON.stringify(input.title)}>\n${input.text}\n</document>`,
        },
      ],
      ...fallback(),
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return null;
    const { summary, suggestedQuestions } = res.parsed_output;
    return {
      summary: summary.trim().slice(0, 1200),
      suggestedQuestions: suggestedQuestions
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, 3),
    };
  }
}
