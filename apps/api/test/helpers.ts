import { pino } from "pino";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AppContext } from "../src/context.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { FakeEmbedder } from "../src/embeddings/fake.js";
import { IngestWorker } from "../src/ingest/worker.js";
import { documentDescriber } from "../src/llm/describe.js";
import { FakeLlm } from "./fake-llm.js";

export const ORIGIN = "http://localhost:3000";

export interface TestApp {
  ctx: AppContext;
  app: Express;
  worker: IngestWorker;
  /** Processes every queued ingestion job. */
  drainJobs(): Promise<void>;
  /** Removes every user, which cascades to all of their data. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestApp(
  extend: (ctx: AppContext) => Partial<AppContext> = () => ({}),
): Promise<TestApp> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new Error(
      "TEST_DATABASE_URL is not set. Run `npm run db:up` and copy .env.example to .env.",
    );

  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: url,
    APP_ORIGIN: ORIGIN,
    WORKER_ENABLED: "false",
    // Tests bring their own model; a provider set in a developer's .env must not matter.
    LLM_PROVIDER: "",
  });
  const pool = createPool(url);
  await migrate(pool);

  const logger = pino({ level: "silent" });
  const embedder = new FakeEmbedder();
  const base: AppContext = {
    config,
    pool,
    logger,
    embedder,
    llm: new FakeLlm(),
    notifyIngest: () => {},
  };
  const ctx: AppContext = { ...base, ...extend(base) };
  const worker = new IngestWorker({
    pool,
    embedder: ctx.embedder,
    logger,
    maxPages: 100,
    pollMs: 1000,
    ...(ctx.llm ? { describe: documentDescriber(ctx.llm) } : {}),
  });
  const app = createApp(ctx);

  return {
    ctx,
    app,
    worker,
    drainJobs: async () => {
      while (await worker.runOnce()) {
        // until the queue is empty
      }
    },
    reset: async () => {
      await pool.query("TRUNCATE users, ingest_jobs CASCADE");
    },
    close: () => pool.end(),
  };
}

/** Signs up a fresh user and returns an agent that carries their session cookie. */
export async function signUp(app: Express, email: string, password = "correct horse battery") {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").set("Origin", ORIGIN).send({ email, password });
  if (res.status !== 201)
    throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user as { id: string; email: string } };
}
