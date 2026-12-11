import type { DocumentOverview, DocumentProgress } from "@sourced/shared";
import type pg from "pg";
import { withUser } from "../db/tx.js";
import { insertChunks, markReady, setOverview, setStatus } from "../documents/repo.js";
import type { Embedder } from "../embeddings/index.js";
import type { Logger } from "../lib/logger.js";
import type { FileKind } from "./detect.js";
import { prepareDocument, type PreparedChunk } from "./parse.js";
import { IngestError } from "./types.js";

export interface IngestJob {
  id: string;
  documentId: string;
  userId: string;
  version: number;
  attempts: number;
}

export interface WorkerDeps {
  pool: pg.Pool;
  embedder: Embedder;
  logger: Logger;
  maxPages: number;
  pollMs: number;
  /** Optional short description of a document, generated after it is ready. */
  describe?: (input: {
    title: string;
    chunks: PreparedChunk[];
  }) => Promise<DocumentOverview | null>;
}

const MAX_ATTEMPTS = 3;
/** A job locked longer than this belongs to a worker that died; it is retried. */
const STALE_LOCK_MINUTES = 15;
const EMBED_BATCH = 32;

const KIND_BY_MIME: Record<string, FileKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/markdown": "markdown",
  "text/plain": "text",
};

/** Thrown when a newer version (or a delete) overtook the job: its results are discarded. */
class Superseded extends Error {}

/**
 * Background ingestion: parse -> chunk -> embed -> store. Jobs live in Postgres
 * (`ingest_jobs`), claimed with FOR UPDATE SKIP LOCKED, so several API instances can run
 * workers safely and a crash only means the job is retried.
 */
export class IngestWorker {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = true;

  constructor(private readonly deps: WorkerDeps) {}

  start(): void {
    this.stopped = false;
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Called after an upload so the job starts now instead of at the next poll. */
  wake(): void {
    if (!this.stopped && !this.running) this.schedule(0);
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick() {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      while (!this.stopped && (await this.runOnce())) {
        // keep draining the queue
      }
    } catch (err) {
      this.deps.logger.error({ err }, "ingest worker loop failed");
    } finally {
      this.running = false;
      if (!this.stopped) this.schedule(this.deps.pollMs);
    }
  }

  /** Claims and processes one job. Returns false when the queue is empty. */
  async runOnce(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    await this.process(job);
    return true;
  }

  async claim(): Promise<IngestJob | null> {
    const { rows } = await this.deps.pool.query<{
      id: string;
      document_id: string;
      user_id: string;
      version: number;
      attempts: number;
    }>(
      `UPDATE ingest_jobs SET locked_at = now(), attempts = attempts + 1
        WHERE id = (
          SELECT id FROM ingest_jobs
           WHERE run_after <= now()
             AND (locked_at IS NULL OR locked_at < now() - make_interval(mins => $1))
           ORDER BY id
           FOR UPDATE SKIP LOCKED
           LIMIT 1)
        RETURNING id, document_id, user_id, version, attempts`,
      [STALE_LOCK_MINUTES],
    );
    const r = rows[0];
    return r
      ? {
          id: r.id,
          documentId: r.document_id,
          userId: r.user_id,
          version: r.version,
          attempts: r.attempts,
        }
      : null;
  }

  async process(job: IngestJob): Promise<void> {
    const { pool, embedder, logger } = this.deps;
    const log = logger.child({ jobId: job.id, documentId: job.documentId, version: job.version });
    const started = Date.now();
    const progress = this.progressReporter(job);

    try {
      const source = await withUser(pool, job.userId, async (db) => {
        const { rows } = await db.query<{ title: string; mime_type: string; data: Buffer }>(
          `SELECT d.title, d.mime_type, f.data FROM documents d
             JOIN document_files f ON f.document_id = d.id AND f.version = d.version
            WHERE d.user_id = $1 AND d.id = $2 AND d.version = $3`,
          [job.userId, job.documentId, job.version],
        );
        if (!rows[0]) return null;
        await setStatus(db, job.userId, job.documentId, job.version, {
          status: "processing",
          progress: { stage: "parsing", done: 0, total: 1 },
        });
        return rows[0];
      });
      if (!source) throw new Superseded();

      const kind = KIND_BY_MIME[source.mime_type];
      if (!kind) throw new IngestError("Unsupported file type.");

      await embedder.ready(); // exact token counts for chunking need the tokenizer
      const prepared = await prepareDocument(kind, source.data, {
        maxPages: this.deps.maxPages,
        chunk: { countTokens: (t) => embedder.countTokens(t) },
        onParseProgress: (done, total) => progress({ stage: "parsing", done, total }),
      });
      if (prepared.chunks.length === 0)
        throw new IngestError("No readable text was found in this document.");

      // What gets embedded: title and section path give each chunk its context.
      const texts = prepared.chunks.map((c) =>
        [source.title, c.heading, c.content].filter(Boolean).join("\n"),
      );
      const embeddings: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        embeddings.push(...(await embedder.embedPassages(texts.slice(i, i + EMBED_BATCH))));
        progress({
          stage: "embedding",
          done: Math.min(i + EMBED_BATCH, texts.length),
          total: texts.length,
        });
      }

      await progress.settle(); // no late progress write may land after "ready"
      await withUser(pool, job.userId, async (db) => {
        // Re-check under a row lock: if a newer version was uploaded (or the document was
        // deleted) while we worked, these results must not be stored.
        const { rows } = await db.query<{ version: number }>(
          "SELECT version FROM documents WHERE user_id = $1 AND id = $2 FOR UPDATE",
          [job.userId, job.documentId],
        );
        if (rows[0]?.version !== job.version) throw new Superseded();
        await db.query("DELETE FROM chunks WHERE user_id = $1 AND document_id = $2", [
          job.userId,
          job.documentId,
        ]);
        await insertChunks(
          db,
          job.userId,
          job.documentId,
          job.version,
          prepared.chunks.map((c, i) => ({ ...c, ordinal: i, embedding: embeddings[i]! })),
        );
        await markReady(db, job.userId, job.documentId, job.version, {
          chunkCount: prepared.chunks.length,
          pageCount: prepared.pageCount,
          warnings: prepared.warnings,
        });
        await db.query("DELETE FROM ingest_jobs WHERE id = $1", [job.id]);
      });
      log.info(
        { chunks: prepared.chunks.length, pages: prepared.pageCount, ms: Date.now() - started },
        "document ready",
      );

      await this.addOverview(job, source.title, prepared.chunks);
    } catch (err) {
      await progress.settle();
      await this.fail(job, err, log);
    }
  }

  /** The overview is a nice-to-have: the document is already searchable without it. */
  private async addOverview(job: IngestJob, title: string, chunks: PreparedChunk[]) {
    if (!this.deps.describe) return;
    try {
      const overview = await this.deps.describe({ title, chunks });
      if (overview) {
        await withUser(this.deps.pool, job.userId, (db) =>
          setOverview(db, job.userId, job.documentId, job.version, overview),
        );
      }
    } catch (err) {
      this.deps.logger.warn({ err, documentId: job.documentId }, "overview failed");
    }
  }

  private async fail(job: IngestJob, err: unknown, log: Logger) {
    const { pool } = this.deps;
    if (err instanceof Superseded) {
      log.info("job superseded by a newer version or a delete");
      await pool.query("DELETE FROM ingest_jobs WHERE id = $1", [job.id]);
      return;
    }
    const expected = err instanceof IngestError;
    if (!expected && job.attempts < MAX_ATTEMPTS) {
      log.warn({ err, attempt: job.attempts }, "ingest failed, will retry");
      await pool.query(
        `UPDATE ingest_jobs SET locked_at = NULL, last_error = $2,
                run_after = now() + make_interval(secs => $3) WHERE id = $1`,
        [job.id, String((err as Error)?.message ?? err).slice(0, 500), 10 * 2 ** job.attempts],
      );
      return;
    }
    if (!expected) log.error({ err }, "ingest failed permanently");
    const message = expected
      ? (err as IngestError).message
      : "Something went wrong while processing this file. Try uploading it again.";
    await withUser(pool, job.userId, (db) =>
      setStatus(db, job.userId, job.documentId, job.version, {
        status: "failed",
        error: message,
        progress: null,
      }),
    ).catch(() => undefined);
    await pool.query("DELETE FROM ingest_jobs WHERE id = $1", [job.id]);
  }

  /** Writes progress at most twice a second, in order; `settle()` waits for the last write. */
  private progressReporter(job: IngestJob) {
    let last = 0;
    let pending: Promise<unknown> = Promise.resolve();
    const report = (progress: DocumentProgress) => {
      const now = Date.now();
      if (now - last < 500 && progress.done < progress.total) return;
      last = now;
      pending = pending
        .then(() =>
          withUser(this.deps.pool, job.userId, (db) =>
            setStatus(db, job.userId, job.documentId, job.version, { progress }),
          ),
        )
        .catch(() => undefined);
    };
    return Object.assign(report, { settle: () => pending });
  }
}
