import { IngestError, type Block, type ParsedDocument } from "./types.js";

/**
 * Plain text and Markdown. Markdown headings and pipe tables become real headings and
 * tables; everything else is split into paragraphs at blank lines.
 */
export function parseText(data: Uint8Array, markdown: boolean): ParsedDocument {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new IngestError(
      "This text file isn't valid UTF-8. Save it as UTF-8 and upload it again.",
    );
  }
  if (text.includes("\u0000")) throw new IngestError("This doesn't look like a text file.");

  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let table: string[][] = [];

  const flushParagraph = () => {
    const joined = paragraph.join(" ").replace(/\s+/g, " ").trim();
    if (joined) blocks.push({ kind: "paragraph", text: joined, page: null });
    paragraph = [];
  };
  const flushTable = () => {
    if (table.length > 0) blocks.push({ kind: "table", rows: table, page: null, pageEnd: null });
    table = [];
  };

  let inFence = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (markdown && /^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (markdown && !inFence) {
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (heading) {
        flushParagraph();
        flushTable();
        blocks.push({ kind: "heading", text: heading[2]!, level: heading[1]!.length, page: null });
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushParagraph();
        if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes("-")) continue; // |---|---|
        table.push(
          line
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((c) => c.trim()),
        );
        continue;
      }
      flushTable();
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        flushParagraph(); // each list item is its own paragraph
      }
    }
    if (line.trim() === "") {
      flushParagraph();
      flushTable();
    } else {
      paragraph.push(line.trim());
    }
  }
  flushParagraph();
  flushTable();

  if (blocks.length === 0) throw new IngestError("This file is empty.");
  return { blocks, pageCount: null, warnings: [] };
}
