import type { DocumentOverview } from "@sourced/shared";
import type { PreparedChunk } from "../ingest/parse.js";
import type { Llm } from "./types.js";

/** Roughly the first 6,000 words: enough to say what a document is about. */
const OVERVIEW_CHAR_BUDGET = 36_000;

/** Builds the worker's `describe` hook: an overview from the start of the document. */
export function documentDescriber(llm: Llm) {
  return async ({
    title,
    chunks,
  }: {
    title: string;
    chunks: PreparedChunk[];
  }): Promise<DocumentOverview | null> => {
    let text = "";
    for (const chunk of chunks) {
      const piece = [chunk.heading, chunk.content].filter(Boolean).join("\n");
      if (text.length + piece.length > OVERVIEW_CHAR_BUDGET) break;
      text += `${piece}\n\n`;
    }
    if (!text.trim()) return null;
    return llm.describeDocument({ title, text });
  };
}
