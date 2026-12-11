import type { ChatEvent, Conversation, Message } from "@sourced/shared";
import { stripCitationMarkers } from "@sourced/shared";
import type { AppContext } from "../context.js";
import type { Db } from "../db/pool.js";
import { withUser } from "../db/tx.js";
import { notFound, unavailable } from "../lib/errors.js";
import { LlmError, type HistoryTurn, type Llm } from "../llm/types.js";
import { countReadyDocuments, hybridSearch } from "../retrieval/search.js";
import { AnswerBuilder, type BuiltCitation, type Source } from "./answer-builder.js";
import { citableBlocks } from "./citations.js";
import * as repo from "./repo.js";

/** Chunks given to the model per question: enough for multi-part answers, small enough to stay focused. */
const SOURCES_PER_ANSWER = 10;
const SEARCH_CANDIDATES = 40;

export const NO_DOCUMENTS_ANSWER =
  "You don't have any documents ready to search yet. Upload one, and once it shows as ready, ask again.";
export const NOTHING_FOUND_ANSWER = "I couldn't find anything about that in your documents.";
export const STOPPED_ANSWER = "The answer was stopped before it finished.";

function titleFor(source: Source): string {
  const { chunk } = source;
  const pages =
    chunk.pageStart === null
      ? null
      : chunk.pageEnd !== null && chunk.pageEnd !== chunk.pageStart
        ? `pages ${chunk.pageStart}-${chunk.pageEnd}`
        : `page ${chunk.pageStart}`;
  return [chunk.documentTitle, `version ${chunk.version}`, pages, chunk.heading]
    .filter(Boolean)
    .join(" · ");
}

const toHistory = (rows: Awaited<ReturnType<typeof repo.recentHistory>>): HistoryTurn[] => {
  // Only real answers are useful context; drop the trailing user turn without an answer.
  const turns = rows
    .filter((r) => r.role === "user" || r.status === "complete" || r.status === "not_found")
    .map((r) => ({
      role: r.role,
      content: r.role === "assistant" ? stripCitationMarkers(r.content) : r.content,
    }));
  // The API needs alternating turns starting with the user.
  const out: HistoryTurn[] = [];
  for (const t of turns) {
    if (out.length === 0 && t.role !== "user") continue;
    if (out.at(-1)?.role === t.role) out[out.length - 1] = t;
    else out.push(t);
  }
  if (out.at(-1)?.role === "user") out.pop();
  return out;
};

export interface AskInput {
  userId: string;
  conversationId: string;
  question: string;
  documentIds?: string[] | undefined;
  signal: AbortSignal;
  emit: (event: ChatEvent) => void;
}

export class ChatService {
  constructor(
    private readonly ctx: AppContext,
    private readonly llm: Llm | null,
  ) {}

  /** Throws (before anything streams) if the conversation isn't the user's or no model is configured. */
  async assertCanAsk(userId: string, conversationId: string): Promise<void> {
    if (!this.llm) {
      throw unavailable(
        "Answering is unavailable: no AI model is set up on the server. Add an API key to .env (see the README).",
      );
    }
    const conv = await withUser(this.ctx.pool, userId, (db) =>
      repo.getConversation(db, userId, conversationId),
    );
    if (!conv) throw notFound("That conversation");
  }

  async ask(input: AskInput): Promise<void> {
    const { userId, conversationId, question, emit } = input;
    const { pool } = this.ctx;
    const llm = this.llm!;

    const { history, userMessage } = await withUser(pool, userId, async (db) => {
      const history = toHistory(await repo.recentHistory(db, userId, conversationId));
      const userMessage = await repo.insertMessage(db, userId, conversationId, {
        role: "user",
        content: question,
        status: "complete",
      });
      return { history, userMessage };
    });
    emit({ type: "user_message", message: userMessage });
    emit({ type: "status", stage: "searching" });

    const finish = async (
      message: Parameters<typeof repo.insertMessage>[3],
      citations: BuiltCitation[] = [],
    ) => {
      const { saved, conversation } = await withUser(pool, userId, async (db) => {
        const checked = await this.stillValid(db, userId, citations);
        const saved = checked.ok
          ? await repo.insertMessage(db, userId, conversationId, message, checked.citations)
          : await repo.insertMessage(db, userId, conversationId, {
              role: "assistant",
              content: "",
              status: "redacted",
            });
        const conversation = await repo.touchConversation(db, userId, conversationId, question);
        return { saved, conversation };
      });
      emit({ type: "done", message: saved, conversation });
    };

    try {
      const ready = await withUser(pool, userId, (db) =>
        countReadyDocuments(db, userId, input.documentIds),
      );
      if (ready === 0) {
        await finish({ role: "assistant", content: NO_DOCUMENTS_ANSWER, status: "not_found" });
        return;
      }

      // A follow-up like "and in 2023?" is searched as a full question.
      const query = history.length > 0 ? await llm.rewriteQuery(history, question) : question;
      const embedding = await this.ctx.embedder.embedQuery(query);
      const chunks = await withUser(pool, userId, (db) =>
        hybridSearch(db, userId, query, embedding, {
          limit: SOURCES_PER_ANSWER,
          candidates: SEARCH_CANDIDATES,
          documentIds: input.documentIds,
        }),
      );
      if (chunks.length === 0) {
        await finish({ role: "assistant", content: NOTHING_FOUND_ANSWER, status: "not_found" });
        return;
      }

      const sources: Source[] = chunks.map((chunk) => ({
        chunk,
        blocks: citableBlocks(chunk.content),
      }));
      const builder = new AnswerBuilder(sources);
      emit({ type: "status", stage: "writing" });

      let done: {
        stopReason: string | null;
        model: string;
        inputTokens: number;
        outputTokens: number;
      } | null = null;
      for await (const event of llm.answer({
        history,
        question,
        signal: input.signal,
        sources: sources.map((s) => ({
          title: titleFor(s),
          source: `chunk:${s.chunk.id}`,
          blocks: s.blocks.map((b) => b.text),
        })),
      })) {
        if (event.type === "done") done = event;
        for (const emission of builder.handle(event)) emit(emission);
      }
      if (input.signal.aborted) {
        // The user stopped it or left: a half-written answer is not kept.
        await finish({ role: "assistant", content: STOPPED_ANSWER, status: "error" });
        return;
      }

      if (done?.stopReason === "refusal") {
        await finish({
          role: "assistant",
          content: "I can't help with that request.",
          status: "error",
        });
        return;
      }
      const citations = builder.citations();
      const truncated =
        done?.stopReason === "max_tokens"
          ? "\n\n_(The answer was cut off because it was too long.)_"
          : "";
      await finish(
        {
          role: "assistant",
          content: (builder.text || NOTHING_FOUND_ANSWER) + truncated,
          // An answer that cites nothing is not presented as an answer.
          status: citations.length > 0 ? "complete" : "not_found",
          model: done?.model ?? null,
          inputTokens: done?.inputTokens ?? null,
          outputTokens: done?.outputTokens ?? null,
        },
        citations,
      );
    } catch (err) {
      if (input.signal.aborted) {
        await finish({ role: "assistant", content: STOPPED_ANSWER, status: "error" }).catch(
          () => {},
        );
        return;
      }
      const message =
        err instanceof LlmError
          ? err.message
          : "Something went wrong while answering. Please try again.";
      if (!(err instanceof LlmError))
        this.ctx.logger.error({ err, conversationId }, "answer failed");
      await finish({ role: "assistant", content: message, status: "error" }).catch(() =>
        emit({ type: "error", message }),
      );
    }
  }

  /**
   * Re-checks the cited sources at save time: a document deleted while the answer was being
   * written means the answer must not be kept; a replaced version only loses the chunk link.
   */
  private async stillValid(db: Db, userId: string, citations: BuiltCitation[]) {
    if (citations.length === 0) return { ok: true as const, citations };
    const docIds = [...new Set(citations.map((c) => c.documentId!))];
    const { rows: docs } = await db.query<{ id: string }>(
      // FOR KEY SHARE waits for a concurrent delete of these documents to finish.
      "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[]) FOR KEY SHARE",
      [userId, docIds],
    );
    if (docs.length !== docIds.length) return { ok: false as const };
    const { rows: chunks } = await db.query<{ id: string }>(
      "SELECT id FROM chunks WHERE user_id = $1 AND id = ANY($2::uuid[])",
      [userId, citations.flatMap((c) => (c.chunkId ? [c.chunkId] : []))],
    );
    const live = new Set(chunks.map((c) => c.id));
    return {
      ok: true as const,
      citations: citations.map((c) => ({
        ...c,
        chunkId: c.chunkId && live.has(c.chunkId) ? c.chunkId : null,
      })),
    };
  }
}

export type { Conversation, Message };
