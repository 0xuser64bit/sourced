import type { DocumentOverview } from "@sourced/shared";
import type { AnswerEvent, AnswerRequest, HistoryTurn, Llm } from "../src/llm/types.js";

const STOPWORDS = new Set([
  "what",
  "is",
  "the",
  "a",
  "an",
  "of",
  "in",
  "on",
  "for",
  "to",
  "how",
  "many",
  "much",
  "do",
  "does",
  "and",
  "or",
  "it",
  "are",
  "my",
]);
const terms = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) => (w.length > 2 || /\d/.test(w)) && !STOPWORDS.has(w),
  );

/**
 * A stand-in for Claude with predictable behaviour: it cites the source block that shares
 * the most words with the question, and otherwise says it found nothing (no citations).
 */
export class FakeLlm implements Llm {
  requests: AnswerRequest[] = [];
  rewrites: { history: HistoryTurn[]; question: string }[] = [];

  async *answer(req: AnswerRequest): AsyncIterable<AnswerEvent> {
    this.requests.push(req);
    const wanted = new Set(terms(req.question));
    let best: { s: number; b: number; score: number } | null = null;
    for (const [s, source] of req.sources.entries()) {
      for (const [b, block] of source.blocks.entries()) {
        const score = new Set(terms(block).filter((w) => wanted.has(w))).size;
        if (score > 0 && (!best || score > best.score)) best = { s, b, score };
      }
    }
    if (best) {
      const { s, b } = best;
      const source = req.sources[s]!;
      yield { type: "text", block: 0, text: "According to your documents:\n\n" };
      yield { type: "block_stop", block: 0 };
      yield { type: "citation", block: 1, source: s, start: b, end: b + 1 };
      yield { type: "text", block: 1, text: source.blocks[b]!.trim() };
      yield { type: "block_stop", block: 1 };
      yield {
        type: "done",
        stopReason: "end_turn",
        model: "fake",
        inputTokens: 10,
        outputTokens: 5,
      };
      return;
    }
    yield { type: "text", block: 0, text: "I couldn't find that in your documents." };
    yield { type: "block_stop", block: 0 };
    yield { type: "done", stopReason: "end_turn", model: "fake", inputTokens: 10, outputTokens: 5 };
  }

  async rewriteQuery(history: HistoryTurn[], question: string): Promise<string> {
    this.rewrites.push({ history, question });
    const lastUser = [...history].reverse().find((t) => t.role === "user");
    return lastUser ? `${lastUser.content} ${question}` : question;
  }

  async describeDocument(): Promise<DocumentOverview | null> {
    return { summary: "A test document.", suggestedQuestions: ["What does it say?"] };
  }
}
