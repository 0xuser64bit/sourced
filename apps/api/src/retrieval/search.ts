import type { Db } from "../db/pool.js";
import { toVector } from "../db/pool.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  mimeType: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  flagged: boolean;
  score: number;
}

export interface SearchOptions {
  /** Final number of chunks returned. */
  limit: number;
  /** Candidates taken from each of the two searches before fusion. */
  candidates: number;
  /** Restrict to these documents (still only the user's own). */
  documentIds?: string[] | undefined;
}

/** Reciprocal Rank Fusion constant; 60 is the value from the original paper and works well. */
const RRF_K = 60;

/**
 * Keyword query for Postgres full-text search: every meaningful word OR-ed together, so a
 * chunk doesn't need to contain all of them. websearch_to_tsquery never fails on odd input.
 */
export function keywordQuery(question: string): string {
  const words = question.match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-/]*/gu) ?? [];
  return words.filter((w) => !/^(or|and|not)$/i.test(w)).join(" or ");
}

/**
 * Hybrid search over the user's current documents: vector similarity (meaning) and
 * full-text search (exact terms, names, numbers, clause ids), fused by rank.
 *
 * Only chunks of each document's current version, from documents that are ready, can be
 * returned: `c.version = d.version AND d.status = 'ready'`.
 */
export async function hybridSearch(
  db: Db,
  userId: string,
  question: string,
  embedding: number[],
  opts: SearchOptions,
): Promise<RetrievedChunk[]> {
  const scope = opts.documentIds?.length ? "AND d.id = ANY($5::uuid[])" : "";
  const { rows } = await db.query<{
    id: string;
    document_id: string;
    title: string;
    mime_type: string;
    version: number;
    page_start: number | null;
    page_end: number | null;
    heading: string | null;
    content: string;
    flagged: boolean;
    score: number;
  }>(
    `WITH vector_hits AS (
       SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> $2::vector) AS rank
         FROM chunks c
         JOIN documents d ON d.id = c.document_id AND d.version = c.version AND d.status = 'ready'
        WHERE c.user_id = $1 AND d.user_id = $1 ${scope}
        ORDER BY c.embedding <=> $2::vector
        LIMIT $4
     ),
     keyword_hits AS (
       SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q) DESC) AS rank
         FROM chunks c
         JOIN documents d ON d.id = c.document_id AND d.version = c.version AND d.status = 'ready',
              websearch_to_tsquery('english', $3) q
        WHERE c.user_id = $1 AND d.user_id = $1 ${scope} AND c.tsv @@ q
        ORDER BY ts_rank_cd(c.tsv, q) DESC
        LIMIT $4
     ),
     fused AS (
       SELECT id, sum(1.0 / (${RRF_K} + rank)) AS score
         FROM (SELECT * FROM vector_hits UNION ALL SELECT * FROM keyword_hits) hits
        GROUP BY id
     )
     SELECT c.id, c.document_id, d.title, d.mime_type, c.version, c.page_start, c.page_end,
            c.heading, c.content, c.flagged, f.score::float8 AS score
       FROM fused f
       JOIN chunks c ON c.id = f.id
       JOIN documents d ON d.id = c.document_id
      ORDER BY f.score DESC, c.ordinal
      LIMIT ${Number(opts.limit)}`,
    [
      userId,
      toVector(embedding),
      keywordQuery(question),
      opts.candidates,
      ...(scope ? [opts.documentIds] : []),
    ],
  );

  return rows.map((r) => ({
    id: r.id,
    documentId: r.document_id,
    documentTitle: r.title,
    mimeType: r.mime_type,
    version: r.version,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    heading: r.heading,
    content: r.content,
    flagged: r.flagged,
    score: r.score,
  }));
}

export async function countReadyDocuments(
  db: Db,
  userId: string,
  documentIds?: string[],
): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM documents
      WHERE user_id = $1 AND status = 'ready' ${documentIds?.length ? "AND id = ANY($2::uuid[])" : ""}`,
    documentIds?.length ? [userId, documentIds] : [userId],
  );
  return rows[0]?.n ?? 0;
}
