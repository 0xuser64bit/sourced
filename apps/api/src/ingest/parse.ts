import type { DocumentWarning } from "@sourced/shared";
import { chunkBlocks, type Chunk, type ChunkOptions } from "./chunker.js";
import type { FileKind } from "./detect.js";
import { parseDocx } from "./docx.js";
import { looksLikeInjection } from "./injection.js";
import { parsePdf } from "./pdf.js";
import { parseText } from "./text.js";
import type { ParsedDocument } from "./types.js";

export interface PreparedChunk extends Chunk {
  flagged: boolean;
}

export interface PreparedDocument {
  chunks: PreparedChunk[];
  pageCount: number | null;
  warnings: DocumentWarning[];
}

export interface PrepareOptions {
  maxPages: number;
  chunk?: Partial<ChunkOptions>;
  onParseProgress?: (done: number, total: number) => void;
}

export async function parseFile(
  kind: FileKind,
  data: Uint8Array,
  opts: PrepareOptions,
): Promise<ParsedDocument> {
  switch (kind) {
    case "pdf":
      return parsePdf(data, {
        maxPages: opts.maxPages,
        ...(opts.onParseProgress ? { onProgress: opts.onParseProgress } : {}),
      });
    case "docx":
      return parseDocx(data);
    case "markdown":
      return parseText(data, true);
    case "text":
      return parseText(data, false);
  }
}

/** Parse, chunk, and flag chunks containing text aimed at an AI assistant. */
export async function prepareDocument(
  kind: FileKind,
  data: Uint8Array,
  opts: PrepareOptions,
): Promise<PreparedDocument> {
  const parsed = await parseFile(kind, data, opts);
  const chunks = chunkBlocks(parsed.blocks, opts.chunk).map((c) => ({
    ...c,
    flagged: looksLikeInjection(c.content),
  }));

  const warnings = [...parsed.warnings];
  const flagged = chunks.filter((c) => c.flagged);
  if (flagged.length > 0) {
    const pages = [
      ...new Set(flagged.map((c) => c.pageStart).filter((p): p is number => p !== null)),
    ];
    warnings.push({
      code: "POSSIBLE_PROMPT_INJECTION",
      message:
        "Part of this document is written as instructions to an AI assistant. It is treated as " +
        "ordinary document text and never followed; answers that rely on it are marked.",
      ...(pages.length ? { pages } : {}),
    });
  }
  return { chunks, pageCount: parsed.pageCount, warnings };
}
