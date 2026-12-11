import { describe, expect, it } from "vitest";
import { OpenAiCompatibleLlm } from "./openai-compatible.js";
import { PROMPTED_ANSWER_SYSTEM_PROMPT } from "./prompts.js";
import { LlmError, type AnswerEvent, type AnswerRequest } from "./types.js";

interface Captured {
  url?: string;
  body?: Record<string, unknown>;
  headers?: Headers;
  calls: number;
}

/** A streamed chat completion, split into the given content pieces. */
function sse(pieces: string[], finish = "stop", extra: object = {}): string {
  const chunks: object[] = pieces.map((content) => ({
    model: "provider-model-1",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  }));
  chunks.push({
    model: "provider-model-1",
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    ...extra,
  });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

/** Replies with each response in turn (the last one repeats). */
function fakeFetch(responses: (() => Response)[], captured: Captured) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    captured.url = String(url);
    captured.body = JSON.parse(String(init?.body));
    captured.headers = new Headers(init?.headers);
    const respond = responses[Math.min(captured.calls, responses.length - 1)]!;
    captured.calls++;
    return respond();
  }) as typeof fetch;
}

const stream = (body: string) => () =>
  new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
const json =
  (body: object, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function llm(responses: (() => Response)[], captured: Captured, apiKey: string | null = "key-1") {
  return new OpenAiCompatibleLlm({
    providerName: "Gemini",
    baseUrl: "https://example.test/v1/",
    model: "model-x",
    fetch: fakeFetch(responses, captured),
    retryBaseMs: 1,
    ...(apiKey ? { apiKey } : {}),
  });
}

const REQUEST: AnswerRequest = {
  history: [
    { role: "user", content: "What is the notice period?" },
    { role: "assistant", content: "It's 30 days." },
  ],
  sources: [
    {
      title: "policy · version 2 · page 1",
      source: "chunk:a",
      blocks: ["Requests need 60 days' notice. ", "HR logs them."],
    },
  ],
  question: "And for contractors?",
};

async function collect(events: AsyncIterable<AnswerEvent>) {
  const out: AnswerEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

describe("OpenAiCompatibleLlm.answer", () => {
  it("sends the sources as labelled lines in the user turn, never in the system prompt", async () => {
    const captured: Captured = { calls: 0 };
    await collect(llm([stream(sse(["Sixty days [1.1]."]))], captured).answer(REQUEST));

    expect(captured.url).toBe("https://example.test/v1/chat/completions");
    expect(captured.headers!.get("authorization")).toBe("Bearer key-1");
    expect(captured.body).toMatchObject({ model: "model-x", stream: true });
    expect(captured.body).not.toHaveProperty("temperature");
    expect(captured.body).not.toHaveProperty("tools");

    const messages = captured.body!.messages as { role: string; content: string }[];
    expect(messages[0]).toEqual({ role: "system", content: PROMPTED_ANSWER_SYSTEM_PROMPT });
    expect(messages[0]!.content).not.toContain("Requests need");
    expect(messages[0]!.content).not.toContain("HR logs them");
    expect(messages.slice(1, 3).map((m) => m.role)).toEqual(["user", "assistant"]);
    const last = messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toContain("[1.1] Requests need 60 days' notice.");
    expect(last.content).toContain("[1.2] HR logs them.");
    expect(last.content).toMatch(/<question>\nAnd for contractors\?\n<\/question>$/);
  });

  it("streams text and turns labels into citations", async () => {
    const captured: Captured = { calls: 0 };
    const events = await collect(
      llm(
        [
          stream(
            sse(["Sixty days' notice [1", ".1]. Logged by HR [1.2]."], "stop", {
              usage: { prompt_tokens: 321, completion_tokens: 12 },
            }),
          ),
        ],
        captured,
      ).answer(REQUEST),
    );
    expect(events).toEqual([
      { type: "text", block: 0, text: "Sixty days' notice" },
      { type: "citation", block: 0, source: 0, start: 0, end: 1 },
      { type: "block_stop", block: 0 },
      { type: "text", block: 1, text: ". Logged by HR" },
      { type: "citation", block: 1, source: 0, start: 1, end: 2 },
      { type: "block_stop", block: 1 },
      { type: "text", block: 2, text: "." },
      {
        type: "done",
        stopReason: "end_turn",
        model: "provider-model-1",
        inputTokens: 321,
        outputTokens: 12,
      },
    ]);
  });

  it("works without an API key (a local Ollama)", async () => {
    const captured: Captured = { calls: 0 };
    await collect(llm([stream(sse(["Hi."]))], captured, null).answer(REQUEST));
    expect(captured.headers!.has("authorization")).toBe(false);
  });

  it("maps finish reasons to the stop reasons the chat service checks", async () => {
    for (const [finish, expected] of [
      ["content_filter", "refusal"],
      ["length", "max_tokens"],
    ] as const) {
      const events = await collect(
        llm([stream(sse(["Partial"], finish))], { calls: 0 }).answer(REQUEST),
      );
      expect(events.at(-1)).toMatchObject({ type: "done", stopReason: expected });
    }
  });

  it("hides a model's <think> section", async () => {
    const events = await collect(
      llm([stream(sse(["<think>plan the", " answer</think>", "Sixty days [1.1]."]))], {
        calls: 0,
      }).answer(REQUEST),
    );
    const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
    expect(text).toBe("Sixty days.");
  });

  it("retries rate limits and server errors, then succeeds", async () => {
    const captured: Captured = { calls: 0 };
    const events = await collect(
      llm(
        [json({ error: "busy" }, 429), json({ error: "oops" }, 503), stream(sse(["Ok [1.1]."]))],
        captured,
      ).answer(REQUEST),
    );
    expect(captured.calls).toBe(3);
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "end_turn" });
  });

  it("explains a rejected key without echoing anything from the provider", async () => {
    const run = collect(
      llm([json({ error: { message: "bad key key-1 for: Requests need 60 days" } }, 401)], {
        calls: 0,
      }).answer(REQUEST),
    );
    await expect(run).rejects.toThrow(LlmError);
    await expect(run).rejects.toThrow(
      "The server's Gemini API key was rejected. Check LLM_API_KEY.",
    );
  });

  it("names the model when the provider doesn't know it", async () => {
    const run = collect(llm([json({}, 404)], { calls: 0 }).answer(REQUEST));
    await expect(run).rejects.toThrow('Gemini doesn\'t know the model "model-x"');
  });

  it("reports a server it can't reach", async () => {
    const failing = new OpenAiCompatibleLlm({
      providerName: "Ollama",
      baseUrl: "http://localhost:1/v1",
      model: "m",
      maxRetries: 0,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(collect(failing.answer(REQUEST))).rejects.toThrow("Couldn't reach Ollama.");
  });
});

describe("OpenAiCompatibleLlm helpers", () => {
  it("rewrites a follow-up, and falls back to the question on failure", async () => {
    const ok = llm([json({ choices: [{ message: { content: "Contractor notice period" } }] })], {
      calls: 0,
    });
    expect(await ok.rewriteQuery(REQUEST.history, "And for contractors?")).toBe(
      "Contractor notice period",
    );
    const broken = llm([json({}, 400)], { calls: 0 });
    expect(await broken.rewriteQuery(REQUEST.history, "And for contractors?")).toBe(
      "And for contractors?",
    );
  });

  it("reads an overview from JSON wrapped in a code fence, and gives up on anything else", async () => {
    const reply =
      '```json\n{"summary": "A remote work policy.", "suggestedQuestions": ["a", "b", "c", "d"]}\n```';
    const ok = llm([json({ choices: [{ message: { content: reply } }] })], { calls: 0 });
    expect(await ok.describeDocument({ title: "policy", text: "..." })).toEqual({
      summary: "A remote work policy.",
      suggestedQuestions: ["a", "b", "c"],
    });
    const prose = llm([json({ choices: [{ message: { content: "It's a policy." } }] })], {
      calls: 0,
    });
    expect(await prose.describeDocument({ title: "policy", text: "..." })).toBeNull();
  });
});
