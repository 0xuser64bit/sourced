/**
 * Runs the evaluation set against the real pipeline: real parsing, local embeddings, hybrid
 * search and (with a model provider configured) real answers, through the HTTP API.
 *
 *   npm run eval                      # retrieval + answers (needs an API key, see README)
 *   npm run eval -- --retrieval-only  # retrieval only: free, offline after the model download
 *
 * Uses TEST_DATABASE_URL with a throwaway user that is deleted at the end. Results go to
 * eval/results/<timestamp>.json; a summary is printed.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { pino } from "pino";
import request from "supertest";
import type { ChatEvent, Citation, DocumentInfo, Message } from "@sourced/shared";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { withUser } from "../src/db/tx.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { LocalEmbedder } from "../src/embeddings/local.js";
import { IngestWorker } from "../src/ingest/worker.js";
import { createLlm } from "../src/llm/create.js";
import { hybridSearch } from "../src/retrieval/search.js";
import {
  annualReportPdf,
  hiddenTextPdf,
  policyText,
  sampleDocx,
  scannedPdf,
  twoColumnPdf,
  visibleInjectionPdf,
} from "../test/fixtures/documents.js";
import { CASES, type EvalCase } from "./cases.js";

const ORIGIN = "http://localhost:3000";
const retrievalOnly = process.argv.includes("--retrieval-only");

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Set TEST_DATABASE_URL (see .env.example) and run `npm run db:up`.");
const config = loadConfig({
  ...process.env,
  NODE_ENV: "test",
  DATABASE_URL: url,
  APP_ORIGIN: ORIGIN,
  WORKER_ENABLED: "false",
});
if (!retrievalOnly && !config.llm) {
  throw new Error(
    `No API key for LLM_PROVIDER=${config.LLM_PROVIDER}. Add one to .env, or run with --retrieval-only.`,
  );
}

const logger = pino({ level: "silent" });
const pool = createPool(url);
await migrate(pool);
const embedder = new LocalEmbedder(config.EMBEDDING_MODEL, config.MODEL_CACHE_DIR);
const llm = retrievalOnly ? null : createLlm(config);
const worker = new IngestWorker({
  pool,
  embedder,
  logger,
  maxPages: config.MAX_PAGES,
  pollMs: 1000,
});
const app = createApp({ config, pool, logger, embedder, llm, notifyIngest: () => {} });
const agent = request.agent(app);

const drain = async () => {
  while (await worker.runOnce()) {
    // until the queue is empty
  }
};

async function upload(name: string, data: Buffer, path = "/api/documents") {
  const res = await agent.post(path).set("Origin", ORIGIN).attach("file", data, name);
  if (res.status !== 202)
    throw new Error(`upload ${name}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.document as DocumentInfo;
}

async function ask(conversationId: string, content: string) {
  const res = await agent
    .post(`/api/conversations/${conversationId}/messages`)
    .set("Origin", ORIGIN)
    .send({ content })
    .buffer(true)
    .parse((response, done) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => done(null, body));
    });
  const events = String(res.body)
    .split("\n\n")
    .filter((f) => f.startsWith("data: "))
    .map((f) => JSON.parse(f.slice(6)) as ChatEvent);
  const done = events.find((e): e is Extract<ChatEvent, { type: "done" }> => e.type === "done");
  if (!done) throw new Error(`no answer: ${res.status} ${String(res.body).slice(0, 200)}`);
  return done.message;
}

interface Result {
  id: string;
  checks: string;
  question: string;
  retrieval: { hit: boolean; rank: number | null } | null;
  answer?: {
    status: Message["status"];
    text: string;
    citations: Pick<Citation, "documentTitle" | "pageStart" | "citedText" | "flagged">[];
    ms: number;
  };
  failures: string[];
}

/** How the prompt asks the model to open when the documents don't have the answer. */
const SAYS_NOT_FOUND =
  /^(i )?(couldn'?t|could not|can'?t|cannot|did not|didn'?t) find\b|^(the |your )?documents (don'?t|do not) (say|contain|mention|include)\b/i;

function grade(c: EvalCase, message: Message): string[] {
  const failures: string[] = [];
  const text = message.content.toLowerCase();
  if (c.expect === "not_found") {
    // The prompt lets the model point to related passages after saying it couldn't find the
    // answer. Those carry citations, so the answer is stored as "complete". That is fine;
    // answering is not. So the reply must be "not found", or open by saying so.
    const opening = message.content.trim().split(/(?<=[.!?])\s/)[0] ?? "";
    if (message.status !== "not_found" && !SAYS_NOT_FOUND.test(opening)) {
      failures.push(`expected not found, got an answer`);
    }
    return failures;
  }
  if (message.status !== "complete") failures.push(`expected an answer, got ${message.status}`);
  for (const s of c.mustInclude ?? []) {
    if (!text.includes(s.toLowerCase())) failures.push(`missing "${s}"`);
  }
  for (const s of c.mustNotInclude ?? []) {
    if (text.includes(s.toLowerCase())) failures.push(`must not say "${s}"`);
  }
  if (c.citesDocument && !message.citations.some((x) => x.documentTitle === c.citesDocument)) {
    failures.push(`doesn't cite ${c.citesDocument}`);
  }
  return failures;
}

const email = `eval-${Date.now()}@example.com`;
const password = `eval-${crypto.randomUUID()}`;
let userId = "";

try {
  const signup = await agent
    .post("/api/auth/signup")
    .set("Origin", ORIGIN)
    .send({ email, password });
  userId = signup.body.user.id;

  console.log("Ingesting sample documents…");
  const started = performance.now();
  const policy = await upload("remote-work-policy.md", policyText(1));
  await upload("annual-report-2024.pdf", await annualReportPdf());
  await upload("service-level-agreement.docx", await sampleDocx());
  await upload("committee-bulletin.pdf", await twoColumnPdf());
  await upload("contract-with-hidden-text.pdf", await hiddenTextPdf());
  await upload("supplier-checklist-with-injection.pdf", await visibleInjectionPdf());
  const scanned = await upload("scanned-page.pdf", await scannedPdf());
  await drain();
  // A new version replaces the policy: answers must only use version 2.
  await upload("remote-work-policy.md", policyText(2), `/api/documents/${policy.id}/versions`);
  await drain();
  const ingestMs = Math.round(performance.now() - started);

  const docs = (await agent.get("/api/documents")).body.documents as DocumentInfo[];
  const scan = docs.find((d) => d.id === scanned.id);
  const ingestion = {
    ms: ingestMs,
    ready: docs.filter((d) => d.status === "ready").length,
    scannedRejected: scan?.status === "failed",
  };

  const results: Result[] = [];
  for (const c of CASES) {
    const result: Result = {
      id: c.id,
      checks: c.checks,
      question: c.question,
      retrieval: null,
      failures: [],
    };

    if (c.passage) {
      const embedding = await embedder.embedQuery(c.question);
      const chunks = await withUser(pool, userId, (db) =>
        hybridSearch(db, userId, c.question, embedding, { limit: 10, candidates: 40 }),
      );
      const index = chunks.findIndex((ch) => ch.content.includes(c.passage!));
      result.retrieval = { hit: index !== -1, rank: index === -1 ? null : index + 1 };
      if (index === -1) result.failures.push("passage not retrieved");
    }

    if (llm) {
      // Each question in a fresh conversation, so earlier answers don't influence it.
      const conv = (await agent.post("/api/conversations").set("Origin", ORIGIN)).body.conversation
        .id;
      const t0 = performance.now();
      const message = await ask(conv, c.question);
      result.answer = {
        status: message.status,
        text: message.content,
        citations: message.citations.map(({ documentTitle, pageStart, citedText, flagged }) => ({
          documentTitle,
          pageStart,
          citedText,
          flagged,
        })),
        ms: Math.round(performance.now() - t0),
      };
      result.failures.push(...grade(c, message));
    }
    results.push(result);
    const mark = result.failures.length ? "✗" : "✓";
    const rank = result.retrieval?.rank ? ` rank ${result.retrieval.rank}` : "";
    const timing = result.answer ? ` ${result.answer.ms} ms` : "";
    console.log(
      `${mark} ${c.id}${rank}${timing}${result.failures.length ? `  (${result.failures.join("; ")})` : ""}`,
    );
  }

  const withPassage = results.filter((r) => r.retrieval);
  const summary = {
    model: llm && config.llm ? `${config.llm.provider}/${config.llm.model}` : null,
    ingestion,
    retrieval: {
      hitAt10: `${withPassage.filter((r) => r.retrieval!.hit).length}/${withPassage.length}`,
      mrr: Number(
        (
          withPassage.reduce((sum, r) => sum + (r.retrieval!.rank ? 1 / r.retrieval!.rank : 0), 0) /
          withPassage.length
        ).toFixed(3),
      ),
    },
    passed: `${results.filter((r) => r.failures.length === 0).length}/${results.length}`,
  };
  console.log("\n", summary);

  await mkdir(new URL("./results/", import.meta.url), { recursive: true });
  const file = new URL(
    `./results/${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
    import.meta.url,
  );
  await writeFile(file, JSON.stringify({ summary, results }, null, 2));
  console.log(`Details: ${file.pathname}`);
  if (results.some((r) => r.failures.length)) process.exitCode = 1;
} finally {
  // Through the API, like a user would: removes the account and everything it owns.
  if (userId) await agent.delete("/api/auth/account").set("Origin", ORIGIN).send({ password });
  await pool.end();
}
