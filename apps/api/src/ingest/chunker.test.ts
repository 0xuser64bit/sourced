import { describe, expect, it } from "vitest";
import { chunkBlocks } from "./chunker.js";
import type { Block } from "./types.js";

/** One token per word keeps the arithmetic in these tests obvious. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const opts = { maxTokens: 50, overlapTokens: 12, minTokens: 10, countTokens: words };

const sentence = (n: number) => `Sentence number ${n} says something specific about clause ${n}.`; // 8 words

describe("chunkBlocks", () => {
  it("records the heading path and page range of each chunk", () => {
    const blocks: Block[] = [
      { kind: "heading", text: "Lease", level: 1, page: 1 },
      { kind: "heading", text: "Termination", level: 2, page: 1 },
      {
        kind: "paragraph",
        text: Array.from({ length: 3 }, (_, i) => sentence(i)).join(" "),
        page: 1,
      },
      { kind: "heading", text: "Rent", level: 2, page: 2 },
      {
        kind: "paragraph",
        text: Array.from({ length: 3 }, (_, i) => sentence(i + 10)).join(" "),
        page: 2,
      },
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks.map((c) => [c.heading, c.pageStart, c.pageEnd])).toEqual([
      ["Lease › Termination", 1, 1],
      ["Lease › Rent", 2, 2],
    ]);
  });

  it("splits long prose at sentence boundaries with overlap, and stays under the limit", () => {
    const text = Array.from({ length: 20 }, (_, i) => sentence(i)).join(" ");
    const chunks = chunkBlocks([{ kind: "paragraph", text, page: 3 }], opts);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks)
      expect(words(c.content)).toBeLessThanOrEqual(opts.maxTokens + opts.overlapTokens);
    // The next chunk starts by repeating the end of the previous one.
    const lastSentenceOfFirst = chunks[0]!.content.match(/Sentence number \d+[^.]*\.$/)![0];
    expect(chunks[1]!.content.startsWith(`…${lastSentenceOfFirst}`)).toBe(true);
    // Sentences of one paragraph stay one paragraph.
    expect(chunks[0]!.content).not.toContain("\n");
    // Nothing is lost.
    for (let i = 0; i < 20; i++)
      expect(chunks.some((c) => c.content.includes(sentence(i)))).toBe(true);
  });

  it("repeats a table's header row in every chunk and never splits a row", () => {
    const rows = [
      ["Invoice", "Amount", "Due date"],
      ...Array.from({ length: 30 }, (_, i) => [`INV-${i}`, `${i * 100}`, `2025-01-${i + 1}`]),
    ];
    const chunks = chunkBlocks(
      [
        {
          kind: "table",
          rows,
          page: 4,
          pageEnd: 5,
          rowPages: rows.map((_, i) => (i < 15 ? 4 : 5)),
        },
      ],
      opts,
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.content.startsWith("| Invoice | Amount | Due date |\n| --- | --- | --- |")).toBe(
        true,
      );
    }
    const bodyRows = chunks.flatMap((c) => c.content.split("\n").slice(2));
    expect(bodyRows).toHaveLength(30);
    expect(chunks[0]!.pageStart).toBe(4);
    expect(chunks.at(-1)!.pageEnd).toBe(5);
  });

  it("lets a tiny section share a chunk with the next one, keeping both headings visible", () => {
    const blocks: Block[] = [
      { kind: "heading", text: "Scope", level: 2, page: 1 },
      { kind: "paragraph", text: "Short.", page: 1 },
      { kind: "heading", text: "Definitions", level: 2, page: 1 },
      { kind: "paragraph", text: "Also short.", page: 1 },
    ];
    const chunks = chunkBlocks(blocks, opts);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.heading).toBe("Scope");
    expect(chunks[0]!.content).toBe("Short.\n\nDefinitions\n\nAlso short.");
  });
});
