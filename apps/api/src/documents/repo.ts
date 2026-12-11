import type {
  DocumentInfo,
  DocumentOverview,
  DocumentProgress,
  DocumentStatus,
  DocumentWarning,
} from "@sourced/shared";
import type { Db } from "../db/pool.js";
import { toVector } from "../db/pool.js";

/** All functions take a `Db` from `withUser`, and also filter by user id explicitly. */

interface DocumentRow {
  id: string;
  title: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  version: number;
  status: DocumentStatus;
  error: string | null;
  page_count: number | null;
  chunk_count: number;
  progress: DocumentProgress | null;
  warnings: DocumentWarning[];
  overview: DocumentOverview | null;
  created_at: Date;
  version_created_at: Date;
}

const COLUMNS = `id, title, filename, mime_type, size_bytes, version, status, error, page_count,
  chunk_count, progress, warnings, overview, created_at, version_created_at`;

export const toDocumentInfo = (r: DocumentRow): DocumentInfo => ({
  id: r.id,
  title: r.title,
  filename: r.filename,
  mimeType: r.mime_type,
  sizeBytes: r.size_bytes,
  version: r.version,
  status: r.status,
  error: r.error,
  pageCount: r.page_count,
  chunkCount: r.chunk_count,
  progress: r.progress,
  warnings: r.warnings,
  overview: r.overview,
  createdAt: r.created_at.toISOString(),
  versionCreatedAt: r.version_created_at.toISOString(),
});

export async function listDocuments(db: Db, userId: string): Promise<DocumentInfo[]> {
  const { rows } = await db.query<DocumentRow>(
    `SELECT ${COLUMNS} FROM documents WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return rows.map(toDocumentInfo);
}

export async function getDocument(
  db: Db,
  userId: string,
  id: string,
  forUpdate = false,
): Promise<DocumentInfo | null> {
  const { rows } = await db.query<DocumentRow>(
    `SELECT ${COLUMNS} FROM documents WHERE user_id = $1 AND id = $2 ${forUpdate ? "FOR UPDATE" : ""}`,
    [userId, id],
  );
  return rows[0] ? toDocumentInfo(rows[0]) : null;
}

export async function findDuplicate(
  db: Db,
  userId: string,
  filename: string,
  sha256: Buffer,
): Promise<{ sameContent: DocumentInfo | null; sameName: DocumentInfo | null }> {
  const { rows } = await db.query<DocumentRow & { same_content: boolean }>(
    `SELECT ${COLUMNS}, sha256 = $3 AS same_content FROM documents
      WHERE user_id = $1 AND (sha256 = $3 OR lower(filename) = lower($2))`,
    [userId, filename, sha256],
  );
  const content = rows.find((r) => r.same_content);
  const name = rows.find((r) => !r.same_content);
  return {
    sameContent: content ? toDocumentInfo(content) : null,
    sameName: name ? toDocumentInfo(name) : null,
  };
}

export interface NewFile {
  title: string;
  filename: string;
  mimeType: string;
  data: Buffer;
  sha256: Buffer;
}

export async function insertDocument(db: Db, userId: string, file: NewFile): Promise<DocumentInfo> {
  const { rows } = await db.query<DocumentRow>(
    `INSERT INTO documents (user_id, title, filename, mime_type, size_bytes, sha256)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
    [userId, file.title, file.filename, file.mimeType, file.data.length, file.sha256],
  );
  const doc = toDocumentInfo(rows[0]!);
  await db.query(
    "INSERT INTO document_files (document_id, user_id, version, data) VALUES ($1, $2, 1, $3)",
    [doc.id, userId, file.data],
  );
  await enqueueIngest(db, userId, doc.id, doc.version);
  return doc;
}

/**
 * Makes `file` the document's only version. In one transaction: the previous version's
 * chunks are deleted (so it can never be retrieved again), its file is overwritten, pending
 * work on it is cancelled, and the new version is queued.
 */
export async function replaceDocumentFile(
  db: Db,
  userId: string,
  id: string,
  file: NewFile,
): Promise<DocumentInfo> {
  await db.query("DELETE FROM chunks WHERE user_id = $1 AND document_id = $2", [userId, id]);
  await db.query("DELETE FROM ingest_jobs WHERE document_id = $1", [id]);
  const { rows } = await db.query<DocumentRow>(
    `UPDATE documents
        SET version = version + 1, filename = $3, mime_type = $4, size_bytes = $5, sha256 = $6,
            status = 'queued', error = NULL, page_count = NULL, chunk_count = 0, progress = NULL,
            warnings = '[]', overview = NULL, version_created_at = now()
      WHERE user_id = $1 AND id = $2
      RETURNING ${COLUMNS}`,
    [userId, id, file.filename, file.mimeType, file.data.length, file.sha256],
  );
  const doc = toDocumentInfo(rows[0]!);
  await db.query(
    "UPDATE document_files SET version = $3, data = $4 WHERE user_id = $1 AND document_id = $2",
    [userId, id, doc.version, file.data],
  );
  await enqueueIngest(db, userId, id, doc.version);
  return doc;
}

async function enqueueIngest(db: Db, userId: string, documentId: string, version: number) {
  await db.query("INSERT INTO ingest_jobs (document_id, user_id, version) VALUES ($1, $2, $3)", [
    documentId,
    userId,
    version,
  ]);
}

/** Stored answers that cite the document (they are redacted when it is deleted). */
export async function countCitingAnswers(db: Db, userId: string, id: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(DISTINCT message_id)::int AS n FROM message_citations WHERE user_id = $1 AND document_id = $2",
    [userId, id],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Deletes the document and everything derived from it, in one transaction:
 * answers that cited it are blanked and marked redacted (their citations go too), then the
 * document row is deleted, which cascades to its file, chunks, jobs and citations.
 */
export async function deleteDocument(
  db: Db,
  userId: string,
  id: string,
): Promise<{ redactedAnswers: number }> {
  const { rows } = await db.query<{ id: string }>(
    `UPDATE messages SET content = '', status = 'redacted'
      WHERE user_id = $1
        AND id IN (SELECT message_id FROM message_citations WHERE user_id = $1 AND document_id = $2)
      RETURNING id`,
    [userId, id],
  );
  const redacted = rows.map((r) => r.id);
  if (redacted.length > 0) {
    await db.query(
      "DELETE FROM message_citations WHERE user_id = $1 AND message_id = ANY($2::uuid[])",
      [userId, redacted],
    );
  }
  await db.query("DELETE FROM documents WHERE user_id = $1 AND id = $2", [userId, id]);
  return { redactedAnswers: redacted.length };
}

export async function getDocumentFile(
  db: Db,
  userId: string,
  id: string,
): Promise<{ data: Buffer; filename: string; mimeType: string; version: number } | null> {
  const { rows } = await db.query<{
    data: Buffer;
    filename: string;
    mime_type: string;
    version: number;
  }>(
    `SELECT f.data, d.filename, d.mime_type, d.version
       FROM document_files f JOIN documents d ON d.id = f.document_id
      WHERE d.user_id = $1 AND d.id = $2`,
    [userId, id],
  );
  const r = rows[0];
  return r
    ? { data: r.data, filename: r.filename, mimeType: r.mime_type, version: r.version }
    : null;
}

// ---------------------------------------------------------------------------
// Used by the ingestion worker
// ---------------------------------------------------------------------------

export async function setStatus(
  db: Db,
  userId: string,
  id: string,
  version: number,
  fields: { status?: DocumentStatus; error?: string | null; progress?: DocumentProgress | null },
): Promise<void> {
  await db.query(
    `UPDATE documents SET
        status = COALESCE($4, status),
        error = CASE WHEN $5 THEN $6 ELSE error END,
        progress = CASE WHEN $7 THEN $8::jsonb ELSE progress END
      WHERE user_id = $1 AND id = $2 AND version = $3`,
    [
      userId,
      id,
      version,
      fields.status ?? null,
      "error" in fields,
      fields.error ?? null,
      "progress" in fields,
      fields.progress ? JSON.stringify(fields.progress) : null,
    ],
  );
}

export interface ChunkInsert {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  flagged: boolean;
  embedding: number[];
}

export async function insertChunks(
  db: Db,
  userId: string,
  documentId: string,
  version: number,
  chunks: ChunkInsert[],
): Promise<void> {
  const BATCH = 200;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    await db.query(
      `INSERT INTO chunks (user_id, document_id, version, ordinal, page_start, page_end, heading, content, flagged, embedding)
       SELECT $1, $2, $3, t.ordinal, t.page_start, t.page_end, t.heading, t.content, t.flagged, t.embedding::vector
         FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::bool[], $10::text[])
           AS t(ordinal, page_start, page_end, heading, content, flagged, embedding)`,
      [
        userId,
        documentId,
        version,
        batch.map((c) => c.ordinal),
        batch.map((c) => c.pageStart),
        batch.map((c) => c.pageEnd),
        batch.map((c) => c.heading),
        batch.map((c) => c.content),
        batch.map((c) => c.flagged),
        batch.map((c) => toVector(c.embedding)),
      ],
    );
  }
}

export async function markReady(
  db: Db,
  userId: string,
  id: string,
  version: number,
  result: { chunkCount: number; pageCount: number | null; warnings: DocumentWarning[] },
): Promise<void> {
  await db.query(
    `UPDATE documents SET status = 'ready', error = NULL, progress = NULL,
            chunk_count = $4, page_count = $5, warnings = $6
      WHERE user_id = $1 AND id = $2 AND version = $3`,
    [userId, id, version, result.chunkCount, result.pageCount, JSON.stringify(result.warnings)],
  );
}

export async function setOverview(
  db: Db,
  userId: string,
  id: string,
  version: number,
  overview: DocumentOverview,
) {
  await db.query(
    "UPDATE documents SET overview = $4 WHERE user_id = $1 AND id = $2 AND version = $3",
    [userId, id, version, JSON.stringify(overview)],
  );
}
