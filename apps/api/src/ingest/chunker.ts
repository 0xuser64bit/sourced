/**
 * Splits blocks into chunks small enough to embed (the embedding model reads at most 512
 * tokens) while keeping meaning together:
 *   - a chunk stays within one section where possible, and remembers its heading path;
 *   - long paragraphs split at sentence boundaries, with a little overlap so a fact that
 *     straddles the split is still found;
 *   - tables split between rows, and every piece repeats the header row, so a chunk holding
 *     rows 40-60 still says which column is "Amount" and which is "Due date".
 */
import type { Block } from "./types.js";

export interface Chunk {
  content: string;
  /** Section path, e.g. "4 Termination › 4.2 Notice period". */
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
}

export interface ChunkOptions {
  maxTokens: number;
  /** Tokens of trailing context repeated at the start of the next chunk of prose. */
  overlapTokens: number;
  /** A chunk smaller than this absorbs the next section instead of standing alone. */
  minTokens: number;
  countTokens: (text: string) => number;
}

/** Rough count for tests and as a fallback: multilingual tokenizers average ~3-4 chars/token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3);

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = {
  maxTokens: 380,
  overlapTokens: 60,
  minTokens: 80,
  countTokens: estimateTokens,
};

const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const splitSentences = (text: string) =>
  [...sentenceSegmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);

const renderRow = (cells: string[]) =>
  `| ${cells.map((c) => c.replace(/\|/g, "/") || " ").join(" | ")} |`;

export function chunkBlocks(blocks: Block[], options: Partial<ChunkOptions> = {}): Chunk[] {
  const opts = { ...DEFAULT_CHUNK_OPTIONS, ...options };
  const count = opts.countTokens;
  const chunks: Chunk[] = [];
  const headings: { level: number; text: string }[] = [];

  let parts: string[] = [];
  let tokens = 0;
  let pages: number[] = [];
  let chunkHeading: string | null = null;
  // Prose added to the current chunk since the last heading or table: the source of the
  // overlap carried into the next chunk.
  let proseTail: string[] = [];

  const headingPath = () => (headings.length ? headings.map((h) => h.text).join(" › ") : null);

  const flush = () => {
    if (parts.length > 0) {
      chunks.push({
        content: parts.join("\n\n"),
        heading: chunkHeading,
        pageStart: pages.length ? Math.min(...pages) : null,
        pageEnd: pages.length ? Math.max(...pages) : null,
      });
    }
    parts = [];
    tokens = 0;
    pages = [];
  };

  /** `inline` continues the previous part (same paragraph) instead of starting a new one. */
  const add = (text: string, page: number | null, t = count(text), inline = false) => {
    if (parts.length === 0) chunkHeading = headingPath();
    if (inline && parts.length > 0) parts[parts.length - 1] += ` ${text}`;
    else parts.push(text);
    tokens += t;
    if (page !== null) pages.push(page);
  };

  /** Trailing sentences of the previous prose, up to the overlap budget. */
  const overlapFrom = (text: string): string | null => {
    const sentences = splitSentences(text);
    const kept: string[] = [];
    let t = 0;
    for (let i = sentences.length - 1; i >= 0; i--) {
      const st = count(sentences[i]!);
      if (t + st > opts.overlapTokens) break;
      kept.unshift(sentences[i]!);
      t += st;
    }
    return kept.length > 0 && kept.length < sentences.length ? kept.join(" ") : null;
  };

  /** `continuation`: this text continues the same paragraph as the previous call. */
  const addProse = (text: string, page: number | null, continuation = false) => {
    const t = count(text);
    if (t > opts.maxTokens) {
      // Too long for one chunk: split by sentence, and very long sentences by words.
      const sentences = splitSentences(text);
      const pieces = sentences.length > 1 ? sentences : splitWords(text, opts.maxTokens, count);
      if (pieces.length > 1) {
        pieces.forEach((piece, i) => addProse(piece, page, continuation || i > 0));
        return;
      }
    }
    let inline = continuation;
    if (parts.length > 0 && tokens + t > opts.maxTokens) {
      const overlap = proseTail.length > 0 ? overlapFrom(proseTail.join(" ")) : null;
      flush();
      proseTail = [];
      if (overlap) add(`…${overlap}`, page);
      else inline = false;
    }
    add(text, page, t, inline);
    proseTail.push(text);
  };

  const addTable = (block: Extract<Block, { kind: "table" }>) => {
    const [header, ...body] = block.rows;
    if (!header) return;
    const pageOf = (i: number) => block.rowPages?.[i] ?? block.page;
    if (body.length === 0) {
      addProse(header.join(" | "), block.page);
      return;
    }
    const headerText = `${renderRow(header)}\n${renderRow(header.map(() => "---"))}`;
    const headerTokens = count(headerText);

    let rows: string[] = [];
    let rowTokens = 0;
    let rowPages: number[] = [];
    const emitTable = () => {
      if (rows.length === 0) return;
      for (const p of rowPages) pages.push(p);
      add(`${headerText}\n${rows.join("\n")}`, null, headerTokens + rowTokens);
      rows = [];
      rowTokens = 0;
      rowPages = [];
    };

    const first = renderRow(body[0]!);
    if (parts.length > 0 && tokens + headerTokens + count(first) > opts.maxTokens) flush();

    body.forEach((cells, i) => {
      const row = renderRow(cells);
      const t = count(row);
      if (rows.length > 0 && tokens + headerTokens + rowTokens + t > opts.maxTokens) {
        emitTable();
        flush();
      }
      rows.push(row);
      rowTokens += t;
      const p = pageOf(i + 1);
      if (p !== null) rowPages.push(p);
    });
    emitTable();
    proseTail = [];
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      if (tokens >= opts.minTokens) flush();
      while (headings.length > 0 && headings.at(-1)!.level >= block.level) headings.pop();
      headings.push({ level: block.level, text: block.text });
      // A short chunk carries on into the new section; keep the heading visible in its text.
      if (parts.length > 0) add(block.text, block.page);
      proseTail = [];
    } else if (block.kind === "paragraph") {
      addProse(block.text, block.page);
    } else {
      addTable(block);
    }
  }
  flush();
  return chunks;
}

function splitWords(text: string, maxTokens: number, count: (s: string) => number): string[] {
  const pieces: string[] = [];
  let current: string[] = [];
  for (const word of text.split(/\s+/)) {
    if (current.length > 0 && count([...current, word].join(" ")) > maxTokens) {
      pieces.push(current.join(" "));
      current = [];
    }
    current.push(word);
  }
  if (current.length > 0) pieces.push(current.join(" "));
  return pieces;
}
