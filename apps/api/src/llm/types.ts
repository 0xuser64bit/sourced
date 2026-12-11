import type { DocumentOverview } from "@sourced/shared";

/** One retrieved chunk, split into the smallest pieces the model may cite. */
export interface SourceInput {
  title: string;
  /** Opaque id echoed back in citations. */
  source: string;
  blocks: string[];
}

export interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AnswerRequest {
  history: HistoryTurn[];
  sources: SourceInput[];
  question: string;
  signal?: AbortSignal;
}

/**
 * The answer as it streams: text arrives in blocks, and each block may carry citations
 * pointing at a source (by index) and a range of its blocks.
 */
export type AnswerEvent =
  | { type: "text"; block: number; text: string }
  | { type: "citation"; block: number; source: number; start: number; end: number }
  | { type: "block_stop"; block: number }
  | {
      type: "done";
      stopReason: string | null;
      model: string;
      inputTokens: number;
      outputTokens: number;
    };

export interface Llm {
  answer(req: AnswerRequest): AsyncIterable<AnswerEvent>;
  /** Turns a follow-up ("and for 2023?") into a standalone search query. */
  rewriteQuery(history: HistoryTurn[], question: string): Promise<string>;
  describeDocument(input: { title: string; text: string }): Promise<DocumentOverview | null>;
}

/** An error whose message is safe and useful to show the user. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
