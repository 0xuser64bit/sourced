import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatEvent, ConversationDetail, Message } from "@sourced/shared";
import { NO_DOCUMENTS_ANSWER } from "../src/chat/service.js";
import { annualReportPdf, policyText } from "./fixtures/documents.js";
import type { FakeLlm } from "./fake-llm.js";
import { ORIGIN, createTestApp, signUp, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(() => t.reset());
afterAll(() => t.close());

type Agent = Awaited<ReturnType<typeof signUp>>["agent"];

async function uploadReady(agent: Agent, name: string, data: Buffer): Promise<string> {
  const res = await agent.post("/api/documents").set("Origin", ORIGIN).attach("file", data, name);
  expect(res.status).toBe(202);
  await t.drainJobs();
  return res.body.document.id;
}

async function newConversation(agent: Agent): Promise<string> {
  const res = await agent.post("/api/conversations").set("Origin", ORIGIN);
  expect(res.status).toBe(201);
  return res.body.conversation.id;
}

/** Asks a question and collects the server-sent events. */
async function ask(agent: Agent, conversationId: string, content: string, extra: object = {}) {
  const res = await agent
    .post(`/api/conversations/${conversationId}/messages`)
    .set("Origin", ORIGIN)
    .send({ content, ...extra })
    .buffer(true)
    .parse((response, done) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => done(null, body));
    });
  if (res.status !== 200)
    return { status: res.status, events: [] as ChatEvent[], answer: null, body: res.body };
  const events = (res.body as string)
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => JSON.parse(frame.slice(6)) as ChatEvent);
  const done = events.find((e) => e.type === "done");
  return {
    status: res.status,
    events,
    answer: done?.type === "done" ? done.message : null,
    body: null,
  };
}

const llm = () => t.ctx.llm as FakeLlm;
const NOTICE_QUESTION = "How many days in advance must remote work be requested?";

describe("asking questions", () => {
  it("streams a cited answer from the user's document", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const docId = await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);

    const { status, events, answer } = await ask(agent, conv, NOTICE_QUESTION);
    expect(status).toBe(200);
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["user_message", "status", "text", "citation", "done"]),
    );
    expect(events[0]!.type).toBe("user_message");
    expect(events.at(-1)!.type).toBe("done");

    expect(answer!.status).toBe("complete");
    expect(answer!.content).toMatch(/⟦c1⟧/);
    expect(answer!.citations).toHaveLength(1);
    expect(answer!.citations[0]).toMatchObject({
      number: 1,
      documentId: docId,
      documentTitle: "policy",
      version: 1,
    });
    expect(answer!.citations[0]!.citedText.length).toBeGreaterThan(0);

    // Document text reached the model only as search results.
    const request = llm().requests.at(-1)!;
    expect(request.sources.length).toBeGreaterThan(0);
    expect(request.sources[0]!.title).toMatch(/^policy · version 1/);

    // The document got an overview when it was processed.
    const doc = (await agent.get(`/api/documents/${docId}`)).body.document;
    expect(doc.overview).toEqual({
      summary: "A test document.",
      suggestedQuestions: ["What does it say?"],
    });

    // The conversation is saved, titled from the first question, with both messages.
    const detail = (await agent.get(`/api/conversations/${conv}`)).body
      .conversation as ConversationDetail;
    expect(detail.title).toBe(NOTICE_QUESTION);
    expect(detail.messages.map((m: Message) => [m.role, m.status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
    expect(detail.messages[1]!.citations[0]!.currentVersion).toBe(1);
  });

  it("finds exact figures inside large tables", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    await uploadReady(agent, "Annual report.pdf", await annualReportPdf());
    const conv = await newConversation(agent);
    const { answer } = await ask(agent, conv, "Territory 17 revenue");
    expect(answer!.status).toBe("complete");
    // The cited row keeps its header so the numbers stay readable.
    expect(answer!.citations[0]!.citedText).toMatch(/^\| Region .*\n\| --- .*\n\| Territory 17 \|/);
  });

  it("says so, without citations, when nothing relevant is found", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);
    const { answer } = await ask(agent, conv, "zebra xylophone");
    expect(answer!.status).toBe("not_found");
    expect(answer!.citations).toEqual([]);
  });

  it("explains that there is nothing to search before any document is ready", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const conv = await newConversation(agent);
    const { answer } = await ask(agent, conv, NOTICE_QUESTION);
    expect(answer).toMatchObject({ status: "not_found", content: NO_DOCUMENTS_ANSWER });
  });

  it("rewrites follow-up questions using the conversation", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);
    await ask(agent, conv, NOTICE_QUESTION);
    await ask(agent, conv, "And who provides the laptop?");
    const rewrite = llm().rewrites.at(-1)!;
    expect(rewrite.question).toBe("And who provides the laptop?");
    expect(rewrite.history.map((h) => h.role)).toEqual(["user", "assistant"]);
    // Earlier answers are passed back as plain text, without citation markers.
    expect(rewrite.history[1]!.content).not.toMatch(/⟦c\d+⟧/);
  });

  it("can be limited to chosen documents", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    await uploadReady(agent, "policy.md", policyText(1));
    const other = await uploadReady(
      agent,
      "other.md",
      Buffer.from("# Holidays\n\nThe notice period for holidays is two weeks."),
    );
    const conv = await newConversation(agent);
    const { answer } = await ask(agent, conv, "notice period", { documentIds: [other] });
    expect(answer!.citations.map((c) => c.documentId)).toEqual([other]);
    expect(
      llm()
        .requests.at(-1)!
        .sources.every((s) => s.title.startsWith("other")),
    ).toBe(true);
  });

  it("validates the question", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const conv = await newConversation(agent);
    expect((await ask(agent, conv, "   ")).status).toBe(400);
    expect((await ask(agent, conv, "x".repeat(4001))).status).toBe(400);
  });

  it("reports answering as unavailable when no model is configured", async () => {
    const saved = t.ctx.llm;
    const local = await createTestApp((ctx) => ({ ...ctx, llm: null }));
    try {
      const { agent } = await signUp(local.app, "c@example.com");
      const conv = (await agent.post("/api/conversations").set("Origin", ORIGIN)).body.conversation
        .id;
      const res = await agent
        .post(`/api/conversations/${conv}/messages`)
        .set("Origin", ORIGIN)
        .send({ content: "hi" });
      expect(res.status).toBe(503);
      expect(res.body.error.message).toMatch(/no AI model is set up/);
    } finally {
      await local.close();
    }
    expect(t.ctx.llm).toBe(saved);
  });
});

describe("versions", () => {
  it("answers from the new version only, and marks older answers as from a replaced version", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const docId = await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);
    const first = await ask(agent, conv, NOTICE_QUESTION);
    expect(first.answer!.citations[0]!.version).toBe(1);

    await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(2), "policy.md");
    await t.drainJobs();

    const second = await ask(agent, conv, NOTICE_QUESTION);
    expect(second.answer!.citations[0]).toMatchObject({ documentId: docId, version: 2 });
    const sources = llm().requests.at(-1)!.sources;
    expect(sources.every((s) => s.title.includes("version 2"))).toBe(true);
    expect(sources.some((s) => s.blocks.join("").includes("30 days"))).toBe(false);

    const detail = (await agent.get(`/api/conversations/${conv}`)).body
      .conversation as ConversationDetail;
    const [, oldAnswer, , newAnswer] = detail.messages;
    expect(oldAnswer!.citations[0]).toMatchObject({ version: 1, currentVersion: 2 });
    expect(newAnswer!.citations[0]).toMatchObject({ version: 2, currentVersion: 2 });
  });

  it("doesn't answer from a document whose new version is still processing", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const docId = await uploadReady(agent, "policy.md", policyText(1));
    await agent
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(2), "policy.md");
    const conv = await newConversation(agent);
    const { answer } = await ask(agent, conv, NOTICE_QUESTION);
    expect(answer).toMatchObject({ status: "not_found", content: NO_DOCUMENTS_ANSWER });
  });
});

describe("privacy", () => {
  it("never retrieves another user's documents or shows their conversations", async () => {
    const a = await signUp(t.app, "a@example.com");
    const b = await signUp(t.app, "b@example.com");
    await uploadReady(a.agent, "policy.md", policyText(1));
    await uploadReady(b.agent, "notes.md", Buffer.from("# Notes\n\nMy own notes about gardening."));
    const aConv = await newConversation(a.agent);
    await ask(a.agent, aConv, NOTICE_QUESTION);

    const bConv = await newConversation(b.agent);
    const { answer } = await ask(b.agent, bConv, NOTICE_QUESTION);
    expect(answer!.citations.every((c) => c.documentTitle === "notes")).toBe(true);
    expect(
      llm()
        .requests.at(-1)!
        .sources.every((s) => s.title.startsWith("notes")),
    ).toBe(true);

    expect(
      (await b.agent.get("/api/conversations")).body.conversations.map((c: { id: string }) => c.id),
    ).toEqual([bConv]);
    expect((await b.agent.get(`/api/conversations/${aConv}`)).status).toBe(404);
    expect((await ask(b.agent, aConv, NOTICE_QUESTION)).status).toBe(404);
    expect((await b.agent.delete(`/api/conversations/${aConv}`).set("Origin", ORIGIN)).status).toBe(
      404,
    );
  });
});

describe("deleting", () => {
  it("redacts answers that cited a deleted document", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const docId = await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);
    await ask(agent, conv, NOTICE_QUESTION);

    expect((await agent.get(`/api/documents/${docId}/delete-impact`)).body).toEqual({
      answersToRedact: 1,
    });
    await agent.delete(`/api/documents/${docId}`).set("Origin", ORIGIN).expect(200);

    const detail = (await agent.get(`/api/conversations/${conv}`)).body
      .conversation as ConversationDetail;
    expect(detail.messages[1]).toMatchObject({ status: "redacted", content: "", citations: [] });
  });

  it("deletes a conversation with its messages", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    await uploadReady(agent, "policy.md", policyText(1));
    const conv = await newConversation(agent);
    await ask(agent, conv, NOTICE_QUESTION);
    await agent.delete(`/api/conversations/${conv}`).set("Origin", ORIGIN).expect(204);
    expect((await agent.get(`/api/conversations/${conv}`)).status).toBe(404);
    expect((await t.ctx.pool.query("SELECT 1 FROM messages")).rowCount).toBe(0);
  });
});
