import { z } from "zod";
import type { DocumentOverview } from "@sourced/shared";
import { CitationParser, formatSources, stripThinking, ThinkFilter } from "./prompted-citations.js";
import {
  DESCRIBE_JSON_INSTRUCTIONS,
  DESCRIBE_SYSTEM_PROMPT,
  PROMPTED_ANSWER_SYSTEM_PROMPT,
  REWRITE_SYSTEM_PROMPT,
} from "./prompts.js";
import {
  LlmError,
  type AnswerEvent,
  type AnswerRequest,
  type HistoryTurn,
  type Llm,
} from "./types.js";

/**
 * Any provider that speaks the OpenAI chat completions format: OpenAI, Gemini, Groq,
 * OpenRouter, or a local Ollama. Plain HTTP rather than a vendor SDK, because each of these
 * accepts only the common core of that format.
 *
 * These APIs have no citations feature, so citations come from labelled source lines the
 * model must quote back (see prompted-citations.ts) and are checked against what was sent.
 */
export interface OpenAiCompatibleOptions {
  /** For messages to the user, e.g. "Gemini". */
  providerName: string;
  baseUrl: string;
  /** Optional: a local Ollama needs none. */
  apiKey?: string;
  model: string;
  /** For tests: replaces the HTTP layer. */
  fetch?: typeof fetch;
  maxRetries?: number;
  retryBaseMs?: number;
  timeoutMs?: number;
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface StreamChunk {
  model?: string;
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: unknown;
}

interface Completion {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
}

const overviewSchema = z.object({
  summary: z.string(),
  suggestedQuestions: z.array(z.string()),
});

/** Our stop reasons follow the Anthropic names, which the chat service checks. */
const stopReason = (finish: string | null): string => {
  switch (finish) {
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case null:
    case "stop":
      return "end_turn";
    default:
      return finish;
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Yields the data of each server-sent event until [DONE]. */
async function* serverSentData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (line === "") {
          if (data.length) {
            const event = data.join("\n");
            data = [];
            if (event.trim() === "[DONE]") return;
            yield event;
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).trimStart());
        }
      }
      if (done) {
        if (data.length && data.join("\n").trim() !== "[DONE]") yield data.join("\n");
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Takes a JSON object out of a reply that may wrap it in prose or a code fence. */
function parseJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export class OpenAiCompatibleLlm implements Llm {
  private readonly url: string;
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: OpenAiCompatibleOptions) {
    this.url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.fetch = opts.fetch ?? globalThis.fetch;
  }

  async *answer(req: AnswerRequest): AsyncIterable<AnswerEvent> {
    const messages: ChatMessage[] = [
      { role: "system", content: PROMPTED_ANSWER_SYSTEM_PROMPT },
      ...req.history.map((t) => ({ role: t.role, content: t.content })),
      {
        role: "user",
        content: `${formatSources(req.sources)}\n\n<question>\n${req.question}\n</question>`,
      },
    ];
    const citations = new CitationParser(req.sources);
    const thinking = new ThinkFilter();
    let finish: string | null = null;
    let model = this.opts.model;
    let inputTokens = 0;
    let outputTokens = 0;

    try {
      const res = await this.post({ model: this.opts.model, messages, stream: true }, req.signal);
      if (!res.body) throw new LlmError("The AI service sent an empty response.", true);
      for await (const data of serverSentData(res.body)) {
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(data) as StreamChunk;
        } catch {
          continue; // keep-alive comments and the like
        }
        if (chunk.error) {
          throw new LlmError("The AI service had a problem. Try again in a moment.", true);
        }
        if (chunk.model) model = chunk.model;
        if (chunk.usage) {
          inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
          outputTokens = chunk.usage.completion_tokens ?? outputTokens;
        }
        const choice = chunk.choices?.[0];
        const delta = choice?.delta?.content;
        if (delta) yield* citations.push(thinking.push(delta));
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
      yield* citations.push(thinking.end());
      yield* citations.end();
      yield { type: "done", stopReason: stopReason(finish), model, inputTokens, outputTokens };
    } catch (err) {
      if (req.signal?.aborted) return;
      throw this.toLlmError(err);
    }
  }

  async rewriteQuery(history: HistoryTurn[], question: string): Promise<string> {
    try {
      const transcript = history
        .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`)
        .join("\n\n");
      const text = await this.complete(
        REWRITE_SYSTEM_PROMPT,
        `<conversation>\n${transcript}\n</conversation>\n\n<latest_message>\n${question}\n</latest_message>`,
      );
      return text && text.length < 1000 ? text : question;
    } catch {
      return question; // retrieval with the raw question is a fine fallback
    }
  }

  async describeDocument(input: { title: string; text: string }): Promise<DocumentOverview | null> {
    const text = await this.complete(
      `${DESCRIBE_SYSTEM_PROMPT}\n\n${DESCRIBE_JSON_INSTRUCTIONS}`,
      `<document title=${JSON.stringify(input.title)}>\n${input.text}\n</document>`,
    );
    const parsed = overviewSchema.safeParse(parseJsonObject(text));
    if (!parsed.success) return null;
    return {
      summary: parsed.data.summary.trim().slice(0, 1200),
      suggestedQuestions: parsed.data.suggestedQuestions
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, 3),
    };
  }

  private async complete(system: string, user: string): Promise<string> {
    const messages: ChatMessage[] = [
      { role: "system", content: system },
      { role: "user", content: user },
    ];
    try {
      const res = await this.post({ model: this.opts.model, messages });
      const body = (await res.json()) as Completion;
      return stripThinking(body.choices?.[0]?.message?.content ?? "").trim();
    } catch (err) {
      throw this.toLlmError(err);
    }
  }

  /** POSTs to /chat/completions, retrying rate limits, server errors and network failures. */
  private async post(body: object, signal?: AbortSignal): Promise<Response> {
    const maxRetries = this.opts.maxRetries ?? 2;
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 300_000);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;

    for (let attempt = 0; ; attempt++) {
      const delay = (this.opts.retryBaseMs ?? 1000) * 2 ** attempt;
      let res: Response;
      try {
        res = await this.fetch(this.url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (err) {
        if (signal?.aborted || timeout.aborted || attempt >= maxRetries) throw err;
        await sleep(delay);
        continue;
      }
      if (res.ok) return res;
      await res.body?.cancel().catch(() => undefined); // the body may echo our request: never read
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(retryAfter > 0 && retryAfter <= 30 ? retryAfter * 1000 : delay);
        continue;
      }
      throw this.httpError(res.status);
    }
  }

  /** Maps failures to messages a user can act on. Never includes request or response text. */
  private httpError(status: number): LlmError {
    const name = this.opts.providerName;
    if (status === 401 || status === 403) {
      return new LlmError(`The server's ${name} API key was rejected. Check LLM_API_KEY.`, false);
    }
    if (status === 404) {
      return new LlmError(
        `${name} doesn't know the model "${this.opts.model}". Check ANSWER_MODEL.`,
        false,
      );
    }
    if (status === 429) {
      return new LlmError(
        `${name} is busy, or the API key's quota is used up. Try again in a moment.`,
        true,
      );
    }
    if (status >= 500) {
      return new LlmError(`${name} had a problem. Try again in a moment.`, true);
    }
    return new LlmError(`${name} couldn't handle the request (HTTP ${status}).`, false);
  }

  private toLlmError(err: unknown): LlmError {
    if (err instanceof LlmError) return err;
    if (err instanceof Error && err.name === "TimeoutError") {
      return new LlmError(`${this.opts.providerName} took too long to answer.`, true);
    }
    if (err instanceof TypeError) {
      // fetch reports refused connections and DNS failures as TypeError.
      return new LlmError(`Couldn't reach ${this.opts.providerName}. Try again in a moment.`, true);
    }
    return new LlmError("Something went wrong while writing the answer.", false);
  }
}
