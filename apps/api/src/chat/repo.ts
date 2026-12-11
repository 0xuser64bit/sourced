import type {
  Citation,
  Conversation,
  ConversationDetail,
  Message,
  MessageStatus,
} from "@sourced/shared";
import type { Db } from "../db/pool.js";
import type { BuiltCitation } from "./answer-builder.js";

interface ConversationRow {
  id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

const toConversation = (r: ConversationRow): Conversation => ({
  id: r.id,
  title: r.title,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export async function listConversations(db: Db, userId: string): Promise<Conversation[]> {
  const { rows } = await db.query<ConversationRow>(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200",
    [userId],
  );
  return rows.map(toConversation);
}

export async function createConversation(db: Db, userId: string): Promise<Conversation> {
  const { rows } = await db.query<ConversationRow>(
    "INSERT INTO conversations (user_id) VALUES ($1) RETURNING id, title, created_at, updated_at",
    [userId],
  );
  return toConversation(rows[0]!);
}

export async function getConversation(
  db: Db,
  userId: string,
  id: string,
): Promise<Conversation | null> {
  const { rows } = await db.query<ConversationRow>(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 AND id = $2",
    [userId, id],
  );
  return rows[0] ? toConversation(rows[0]) : null;
}

export async function deleteConversation(db: Db, userId: string, id: string): Promise<boolean> {
  const res = await db.query("DELETE FROM conversations WHERE user_id = $1 AND id = $2", [
    userId,
    id,
  ]);
  return (res.rowCount ?? 0) > 0;
}

/** Sets the title from the first question, and moves the conversation to the top. */
export async function touchConversation(
  db: Db,
  userId: string,
  id: string,
  firstQuestion: string,
): Promise<Conversation> {
  const title = firstQuestion.replace(/\s+/g, " ").trim().slice(0, 80);
  const { rows } = await db.query<ConversationRow>(
    `UPDATE conversations
        SET updated_at = now(),
            title = CASE WHEN title = 'New chat' THEN $3 ELSE title END
      WHERE user_id = $1 AND id = $2
      RETURNING id, title, created_at, updated_at`,
    [userId, id, title],
  );
  return toConversation(rows[0]!);
}

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  created_at: Date;
}

interface CitationRow {
  message_id: string;
  number: number;
  document_id: string;
  document_title: string;
  version: number;
  current_version: number;
  mime_type: string;
  page_start: number | null;
  page_end: number | null;
  heading: string | null;
  cited_text: string;
  flagged: boolean;
}

const toCitation = (r: CitationRow): Citation => ({
  number: r.number,
  documentId: r.document_id,
  documentTitle: r.document_title,
  version: r.version,
  currentVersion: r.current_version,
  pageStart: r.page_start,
  pageEnd: r.page_end,
  heading: r.heading,
  citedText: r.cited_text,
  flagged: r.flagged,
  mimeType: r.mime_type,
});

export async function getConversationDetail(
  db: Db,
  userId: string,
  id: string,
): Promise<ConversationDetail | null> {
  const conversation = await getConversation(db, userId, id);
  if (!conversation) return null;

  const { rows: messages } = await db.query<MessageRow>(
    `SELECT id, role, content, status, created_at FROM messages
      WHERE user_id = $1 AND conversation_id = $2 ORDER BY created_at`,
    [userId, id],
  );
  // Citations carry the document's current version, so the UI can mark answers that
  // came from a version that has since been replaced.
  const { rows: citations } = await db.query<CitationRow>(
    `SELECT mc.message_id, mc.number, mc.document_id, mc.document_title, mc.version,
            d.version AS current_version, d.mime_type, mc.page_start, mc.page_end, mc.heading,
            mc.cited_text, mc.flagged
       FROM message_citations mc
       JOIN messages m ON m.id = mc.message_id
       JOIN documents d ON d.id = mc.document_id
      WHERE mc.user_id = $1 AND m.conversation_id = $2
      ORDER BY mc.number`,
    [userId, id],
  );

  const byMessage = new Map<string, Citation[]>();
  for (const c of citations) {
    if (!byMessage.has(c.message_id)) byMessage.set(c.message_id, []);
    byMessage.get(c.message_id)!.push(toCitation(c));
  }
  return {
    ...conversation,
    messages: messages.map((m) => toMessage(m, byMessage.get(m.id) ?? [])),
  };
}

const toMessage = (r: MessageRow, citations: Citation[]): Message => ({
  id: r.id,
  role: r.role,
  content: r.content,
  status: r.status,
  citations,
  createdAt: r.created_at.toISOString(),
});

/** The last few complete turns, oldest first, for follow-up questions. */
export async function recentHistory(db: Db, userId: string, conversationId: string, limit = 8) {
  const { rows } = await db.query<{
    role: "user" | "assistant";
    content: string;
    status: MessageStatus;
  }>(
    `SELECT role, content, status FROM (
        SELECT role, content, status, created_at FROM messages
         WHERE user_id = $1 AND conversation_id = $2
         ORDER BY created_at DESC LIMIT $3
     ) recent ORDER BY created_at`,
    [userId, conversationId, limit],
  );
  return rows;
}

export async function insertMessage(
  db: Db,
  userId: string,
  conversationId: string,
  message: {
    role: "user" | "assistant";
    content: string;
    status: MessageStatus;
    model?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
  },
  citations: BuiltCitation[] = [],
): Promise<Message> {
  const { rows } = await db.query<MessageRow>(
    `INSERT INTO messages (conversation_id, user_id, role, content, status, model, input_tokens, output_tokens)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, role, content, status, created_at`,
    [
      conversationId,
      userId,
      message.role,
      message.content,
      message.status,
      message.model ?? null,
      message.inputTokens ?? null,
      message.outputTokens ?? null,
    ],
  );
  const row = rows[0]!;
  for (const c of citations) {
    await db.query(
      `INSERT INTO message_citations
         (message_id, user_id, number, document_id, document_title, version, chunk_id, page_start, page_end, heading, cited_text, flagged)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        row.id,
        userId,
        c.number,
        c.documentId,
        c.documentTitle,
        c.version,
        c.chunkId,
        c.pageStart,
        c.pageEnd,
        c.heading,
        c.citedText,
        c.flagged,
      ],
    );
  }
  return toMessage(
    row,
    citations.map(({ chunkId: _chunkId, ...c }) => c),
  );
}
