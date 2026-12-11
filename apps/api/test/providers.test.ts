/**
 * The whole chat pipeline with a provider that has no citations API: real ingestion,
 * retrieval, saving and "not found" rules, with a scripted OpenAI-compatible server.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatEvent, DocumentInfo, Message } from "@sourced/shared";
import { OpenAiCompatibleLlm } from "../src/llm/openai-compatible.js";
import { policyText } from "./fixtures/documents.js";
import { ORIGIN, createTestApp, signUp, type TestApp } from "./helpers.js";

type Reply = (userTurn: string) => string;

/** What the fake provider answers next, given the labelled sources it was sent. */
let reply: Reply;

/** Cites the first line mentioning "in advance", the way a model following the prompt would. */
const citingReply: Reply = (userTurn) => {
  const line = userTurn.split("\n").find((l) => /^\[\d+\.\d+\] .*in advance/.test(l));
  if (!line) return "I couldn't find that in your documents.";
  const label = line.slice(0, line.indexOf("]") + 1);
  return `Remote work must be requested 30 days ahead ${label}.`;
};

const fakeProvider = (async (_url: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as {
    stream?: boolean;
    messages: { role: string; content: string }[];
  };
  const system = body.messages[0]!.content;
  const last = body.messages.at(-1)!.content;
  if (!body.stream) {
    const content = system.includes("JSON object")
      ? JSON.stringify({ summary: "A remote work policy.", suggestedQuestions: ["When?"] })
      : last;
    return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
  }
  const text = reply(last);
  // Stream in small pieces so labels arrive split across chunks.
  const pieces = text.match(/[\s\S]{1,7}/g) ?? [];
  const chunks: object[] = pieces.map((p) => ({ choices: [{ delta: { content: p } }] }));
  chunks.push({ choices: [{ delta: {}, finish_reason: "stop" }] });
  const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("");
  return new Response(`${sse}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}) as typeof fetch;

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp(() => ({
    llm: new OpenAiCompatibleLlm({
      providerName: "Test provider",
      baseUrl: "https://provider.test/v1",
      model: "test-model",
      fetch: fakeProvider,
    }),
  }));
});
beforeEach(async () => {
  reply = citingReply;
  await t.reset();
});
afterAll(() => t.close());

async function setup() {
  const { agent } = await signUp(t.app, "a@example.com");
  const up = await agent
    .post("/api/documents")
    .set("Origin", ORIGIN)
    .attach("file", policyText(1), "policy.md");
  await t.drainJobs();
  const conv = await agent.post("/api/conversations").set("Origin", ORIGIN);
  return { agent, documentId: up.body.document.id as string, conv: conv.body.conversation.id };
}

async function ask(agent: Awaited<ReturnType<typeof setup>>["agent"], conv: string, q: string) {
  const res = await agent
    .post(`/api/conversations/${conv}/messages`)
    .set("Origin", ORIGIN)
    .send({ content: q })
    .buffer(true)
    .parse((response, done) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => done(null, body));
    });
  const events = (res.body as string)
    .split("\n\n")
    .filter((f) => f.startsWith("data: "))
    .map((f) => JSON.parse(f.slice(6)) as ChatEvent);
  const done = events.find((e) => e.type === "done");
  return (done as Extract<ChatEvent, { type: "done" }>).message as Message;
}

describe("answering with an OpenAI-compatible provider", () => {
  it("gives a cited answer, with the quote taken from our copy of the document", async () => {
    const { agent, documentId, conv } = await setup();
    const doc = (await agent.get(`/api/documents/${documentId}`)).body.document as DocumentInfo;
    expect(doc.overview?.summary).toBe("A remote work policy.");

    const answer = await ask(agent, conv, "How far ahead must remote work be requested?");
    expect(answer.status).toBe("complete");
    expect(answer.content).toBe("Remote work must be requested 30 days ahead⟦c1⟧.");
    expect(answer.citations).toHaveLength(1);
    expect(answer.citations[0]).toMatchObject({ documentId, documentTitle: "policy", version: 1 });
    expect(answer.citations[0]!.citedText).toBe(
      "Employees must request remote work at least 30 days in advance.",
    );
  });

  it("shows an answer whose citations are all invented as not found", async () => {
    const { agent, conv } = await setup();
    reply = () => "Remote work needs 90 days' notice [7.7] per policy [1.99].";
    const answer = await ask(agent, conv, "How far ahead must remote work be requested?");
    expect(answer.status).toBe("not_found");
    expect(answer.citations).toHaveLength(0);
  });

  it("shows an answer with no citations as not found", async () => {
    const { agent, conv } = await setup();
    reply = () => "Probably about a month, as is common.";
    const answer = await ask(agent, conv, "How far ahead must remote work be requested?");
    expect(answer.status).toBe("not_found");
  });
});
