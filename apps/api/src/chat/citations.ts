/**
 * The citations API cites whole text blocks of a search result, never part of one. So each
 * chunk is sent as many small blocks (sentences, table rows), which makes citations point at
 * the exact sentence or row an answer relies on, not the whole passage.
 */

export interface CitableBlock {
  text: string;
  /** For a table row: the index of its table's header block. */
  header?: number;
}

const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const TABLE_SEPARATOR = /^\|(\s*:?-+:?\s*\|)+\s*$/;

/** Splits chunk text into blocks; joining every block's text reproduces the chunk exactly. */
export function citableBlocks(content: string): CitableBlock[] {
  const blocks: CitableBlock[] = [];
  const paragraphs = content.split(/(\n{2,})/); // keep separators so the text round-trips
  for (let i = 0; i < paragraphs.length; i += 2) {
    const para = paragraphs[i]!;
    const sep = paragraphs[i + 1] ?? "";
    if (!para) continue;

    if (para.startsWith("|")) {
      const lines = para.split("\n");
      let header: number | undefined;
      let start = 0;
      if (lines.length >= 2 && TABLE_SEPARATOR.test(lines[1]!)) {
        header = blocks.length;
        blocks.push({ text: `${lines[0]}\n${lines[1]}\n` });
        start = 2;
      }
      for (let j = start; j < lines.length; j++) {
        const last = j === lines.length - 1;
        blocks.push({
          text: lines[j]! + (last ? sep : "\n"),
          ...(header !== undefined ? { header } : {}),
        });
      }
      continue;
    }

    const sentences = [...sentenceSegmenter.segment(para)].map((s) => s.segment);
    sentences.forEach((sentence, j) => {
      blocks.push({ text: sentence + (j === sentences.length - 1 ? sep : "") });
    });
  }
  return blocks.filter((b) => b.text.length > 0);
}

const MAX_CITED_CHARS = 3000;

/**
 * The text a citation refers to, rebuilt from the blocks we sent (so it is exactly the
 * document's text). Cited table rows get their header row, so the columns stay readable.
 */
export function citedText(blocks: CitableBlock[], ranges: [number, number][]): string {
  const indices = new Set<number>();
  for (const [start, end] of ranges) {
    for (let i = Math.max(0, start); i < Math.min(end, blocks.length); i++) {
      indices.add(i);
      const header = blocks[i]!.header;
      if (header !== undefined) indices.add(header);
    }
  }
  const sorted = [...indices].sort((a, b) => a - b);
  let text = "";
  let prev = -2;
  for (const i of sorted) {
    if (prev >= 0 && i !== prev + 1) {
      // Gap between cited pieces: keep table rows on their own lines, prose with an ellipsis.
      text = blocks[i]!.text.startsWith("|") ? text.replace(/\n*$/, "\n") : `${text.trimEnd()} … `;
    }
    text += blocks[i]!.text;
    prev = i;
  }
  text = text.trim();
  return text.length > MAX_CITED_CHARS ? `${text.slice(0, MAX_CITED_CHARS)}…` : text;
}
