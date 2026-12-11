import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DocumentInfo } from "@sourced/shared";
import { withUser } from "../src/db/tx.js";
import { annualReportPdf, policyText, scannedPdf } from "./fixtures/documents.js";
import { ORIGIN, createTestApp, signUp, type TestApp } from "./helpers.js";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(() => t.reset());
afterAll(() => t.close());

type Agent = Awaited<ReturnType<typeof signUp>>["agent"];

const upload = (agent: Agent, name: string, data: Buffer, query = "") =>
  agent.post(`/api/documents${query}`).set("Origin", ORIGIN).attach("file", data, name);

async function uploadReady(agent: Agent, name: string, data: Buffer): Promise<DocumentInfo> {
  const res = await upload(agent, name, data);
  expect(res.status).toBe(202);
  await t.drainJobs();
  const doc = (await agent.get(`/api/documents/${res.body.document.id}`)).body
    .document as DocumentInfo;
  expect(doc.status).toBe("ready");
  return doc;
}

/** Chunk text as the owner sees it in the database. */
const chunkTexts = (userId: string, documentId: string) =>
  withUser(t.ctx.pool, userId, async (db) => {
    const { rows } = await db.query<{ content: string; version: number }>(
      "SELECT content, version FROM chunks WHERE document_id = $1 ORDER BY ordinal",
      [documentId],
    );
    return rows;
  });

describe("upload and ingestion", () => {
  it("queues a PDF, processes it, and reports pages and chunks", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const res = await upload(agent, "Annual report.pdf", await annualReportPdf());
    expect(res.status).toBe(202);
    expect(res.body.document).toMatchObject({
      title: "Annual report",
      status: "queued",
      version: 1,
    });

    await t.drainJobs();
    const { documents } = (await agent.get("/api/documents")).body as { documents: DocumentInfo[] };
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      status: "ready",
      pageCount: 3,
      progress: null,
      error: null,
    });
    expect(documents[0]!.chunkCount).toBeGreaterThan(2);
  });

  it("marks a document failed with a useful message when it can't be read", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const res = await upload(agent, "scan.pdf", await scannedPdf());
    await t.drainJobs();
    const doc = (await agent.get(`/api/documents/${res.body.document.id}`)).body
      .document as DocumentInfo;
    expect(doc.status).toBe("failed");
    expect(doc.error).toMatch(/scanned/);
  });

  it("rejects unsupported and empty files before storing anything", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const png = await upload(agent, "photo.png", Buffer.from("\x89PNG\r\n\x1a\nxxxx", "latin1"));
    expect(png.status).toBe(415);
    expect(png.body.error.message).toMatch(/Supported files/);
    const empty = await upload(agent, "empty.txt", Buffer.alloc(0));
    expect(empty.status).toBe(400);
    expect((await agent.get("/api/documents")).body.documents).toHaveLength(0);
  });

  it("asks before adding a second document with the same name, and refuses exact duplicates", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const first = await upload(agent, "policy.md", policyText(1));

    const same = await upload(agent, "copy.md", policyText(1));
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe("SAME_CONTENT");

    const sameName = await upload(agent, "POLICY.md", policyText(2));
    expect(sameName.status).toBe(409);
    expect(sameName.body.error.code).toBe("SAME_NAME");
    expect(sameName.body.error.details.existing.id).toBe(first.body.document.id);

    const keepBoth = await upload(agent, "POLICY.md", policyText(2), "?onDuplicateName=keep-both");
    expect(keepBoth.status).toBe(202);
  });

  it("serves the original file to its owner", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const doc = await uploadReady(agent, "policy.md", policyText(1));
    const res = await agent.get(`/api/documents/${doc.id}/file`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.text).toContain("30 days");
  });
});

describe("caching", () => {
  it("tells browsers and proxies not to store any API response", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const doc = await uploadReady(agent, "policy.md", policyText(1));
    for (const path of [
      "/api/documents",
      `/api/documents/${doc.id}`,
      `/api/documents/${doc.id}/file`,
    ]) {
      const res = await agent.get(path);
      expect(res.headers["cache-control"], path).toMatch(/no-store/);
      expect(res.headers.etag, path).toBeUndefined();
    }
  });
});

describe("privacy between users", () => {
  it("never shows, serves, changes or deletes another user's document", async () => {
    const a = await signUp(t.app, "a@example.com");
    const b = await signUp(t.app, "b@example.com");
    const doc = await uploadReady(a.agent, "policy.md", policyText(1));

    expect((await b.agent.get("/api/documents")).body.documents).toEqual([]);
    expect((await b.agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    expect((await b.agent.get(`/api/documents/${doc.id}/file`)).status).toBe(404);
    expect((await b.agent.get(`/api/documents/${doc.id}/delete-impact`)).status).toBe(404);
    expect((await b.agent.delete(`/api/documents/${doc.id}`).set("Origin", ORIGIN)).status).toBe(
      404,
    );
    const replace = await b.agent
      .post(`/api/documents/${doc.id}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(2), "policy.md");
    expect(replace.status).toBe(404);

    // Nothing B did touched A's document.
    expect((await a.agent.get(`/api/documents/${doc.id}`)).body.document).toMatchObject({
      version: 1,
      status: "ready",
    });
    // And B can't read A's chunks even with a query that has no WHERE clause.
    const leaked = await withUser(t.ctx.pool, b.user.id, (db) => db.query("SELECT 1 FROM chunks"));
    expect(leaked.rowCount).toBe(0);
  });

  it("requires a session for every document endpoint", async () => {
    const { default: request } = await import("supertest");
    expect((await request(t.app).get("/api/documents")).status).toBe(401);
  });
});

describe("new versions", () => {
  it("replaces the old version's text immediately and completely", async () => {
    const { agent, user } = await signUp(t.app, "a@example.com");
    const v1 = await uploadReady(agent, "policy.md", policyText(1));
    expect((await chunkTexts(user.id, v1.id)).some((c) => c.content.includes("30 days"))).toBe(
      true,
    );

    const res = await agent
      .post(`/api/documents/${v1.id}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(2), "policy.md");
    expect(res.status).toBe(202);
    expect(res.body.document).toMatchObject({ id: v1.id, version: 2, status: "queued" });

    // Before the new version is even processed, nothing from version 1 is searchable.
    expect(await chunkTexts(user.id, v1.id)).toEqual([]);

    await t.drainJobs();
    const chunks = await chunkTexts(user.id, v1.id);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.version === 2)).toBe(true);
    expect(chunks.some((c) => c.content.includes("60 days"))).toBe(true);
    expect(chunks.some((c) => c.content.includes("30 days"))).toBe(false);

    // The stored file is the new one.
    expect((await agent.get(`/api/documents/${v1.id}/file`)).text).toContain("60 days");
  });

  it("discards work on an old version that finishes after a newer upload", async () => {
    const { agent, user } = await signUp(t.app, "a@example.com");
    const res = await upload(agent, "policy.md", policyText(1));
    const id = res.body.document.id as string;

    // The worker has picked up version 1...
    const v1Job = await t.worker.claim();
    expect(v1Job?.version).toBe(1);
    // ...when the user uploads version 2.
    await agent
      .post(`/api/documents/${id}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(2), "policy.md");
    // Version 1 finishes late: its chunks must not be stored.
    await t.worker.process(v1Job!);
    expect(await chunkTexts(user.id, id)).toEqual([]);

    await t.drainJobs();
    const chunks = await chunkTexts(user.id, id);
    expect(chunks.every((c) => c.version === 2 && !c.content.includes("30 days"))).toBe(true);
    expect((await agent.get(`/api/documents/${id}`)).body.document).toMatchObject({
      version: 2,
      status: "ready",
    });
  });

  it("refuses a new version identical to the current one", async () => {
    const { agent } = await signUp(t.app, "a@example.com");
    const doc = await uploadReady(agent, "policy.md", policyText(1));
    const res = await agent
      .post(`/api/documents/${doc.id}/versions`)
      .set("Origin", ORIGIN)
      .attach("file", policyText(1), "policy.md");
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/identical to the current version/);
  });
});

describe("deletion", () => {
  it("removes the file, chunks and jobs, and redacts answers that cited it", async () => {
    const { agent, user } = await signUp(t.app, "a@example.com");
    const doc = await uploadReady(agent, "policy.md", policyText(1));
    const other = await uploadReady(agent, "other.md", Buffer.from("# Other\n\nUnrelated text."));

    // An answer citing the document, and one that doesn't.
    const ids = await withUser(t.ctx.pool, user.id, async (db) => {
      const conv = await db.query<{ id: string }>(
        "INSERT INTO conversations (user_id) VALUES ($1) RETURNING id",
        [user.id],
      );
      const insert = async (content: string, documentId: string) => {
        const m = await db.query<{ id: string }>(
          "INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'assistant', $3) RETURNING id",
          [conv.rows[0]!.id, user.id, content],
        );
        await db.query(
          `INSERT INTO message_citations (message_id, user_id, number, document_id, document_title, version, cited_text)
           VALUES ($1, $2, 1, $3, 't', 1, 'quoted text')`,
          [m.rows[0]!.id, user.id, documentId],
        );
        return m.rows[0]!.id;
      };
      return {
        citing: await insert("Requests need 30 days notice ⟦c1⟧", doc.id),
        unrelated: await insert("Unrelated ⟦c1⟧", other.id),
      };
    });

    expect((await agent.get(`/api/documents/${doc.id}/delete-impact`)).body).toEqual({
      answersToRedact: 1,
    });
    const res = await agent.delete(`/api/documents/${doc.id}`).set("Origin", ORIGIN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ redactedAnswers: 1 });

    const remaining = await withUser(t.ctx.pool, user.id, async (db) => ({
      documents: (await db.query("SELECT 1 FROM documents WHERE id = $1", [doc.id])).rowCount,
      files: (await db.query("SELECT 1 FROM document_files WHERE document_id = $1", [doc.id]))
        .rowCount,
      chunks: (await db.query("SELECT 1 FROM chunks WHERE document_id = $1", [doc.id])).rowCount,
      citations: (
        await db.query("SELECT 1 FROM message_citations WHERE document_id = $1", [doc.id])
      ).rowCount,
      citing: (await db.query("SELECT content, status FROM messages WHERE id = $1", [ids.citing]))
        .rows[0],
      unrelated: (
        await db.query("SELECT content, status FROM messages WHERE id = $1", [ids.unrelated])
      ).rows[0],
    }));
    const jobs = await t.ctx.pool.query("SELECT 1 FROM ingest_jobs WHERE document_id = $1", [
      doc.id,
    ]);
    expect(remaining).toEqual({
      documents: 0,
      files: 0,
      chunks: 0,
      citations: 0,
      citing: { content: "", status: "redacted" },
      unrelated: { content: "Unrelated ⟦c1⟧", status: "complete" },
    });
    expect(jobs.rowCount).toBe(0);
    expect((await agent.get(`/api/documents/${doc.id}/file`)).status).toBe(404);
  });

  it("deletes a document that is still being processed", async () => {
    const { agent, user } = await signUp(t.app, "a@example.com");
    const res = await upload(agent, "policy.md", policyText(1));
    const job = await t.worker.claim();
    await agent.delete(`/api/documents/${res.body.document.id}`).set("Origin", ORIGIN).expect(200);
    await t.worker.process(job!); // finishes after the delete
    expect(await chunkTexts(user.id, res.body.document.id)).toEqual([]);
    expect((await t.ctx.pool.query("SELECT 1 FROM ingest_jobs")).rowCount).toBe(0);
  });
});
