import { describe, expect, it } from "vitest";
import type { RetrievedChunk } from "../retrieval/search.js";
import { AnswerBuilder, type Emission, type Source } from "./answer-builder.js";
import { citableBlocks } from "./citations.js";

const chunk = (id: string, content: string): Source => {
  const c: RetrievedChunk = {
    id,
    documentId: `doc-${id}`,
    documentTitle: `Doc ${id}`,
    mimeType: "application/pdf",
    version: 1,
    pageStart: 2,
    pageEnd: 2,
    heading: "Terms",
    content,
    flagged: false,
    score: 1,
  };
  return { chunk: c, blocks: citableBlocks(content) };
};

const run = (
  builder: AnswerBuilder,
  events: Parameters<AnswerBuilder["handle"]>[0][],
): Emission[] => events.flatMap((e) => builder.handle(e));

describe("AnswerBuilder", () => {
  it("puts markers after the cited text, before the whitespace that follows it", () => {
    const builder = new AnswerBuilder([
      chunk("a", "Notice is 30 days."),
      chunk("b", "Pay is monthly."),
    ]);
    run(builder, [
      { type: "text", block: 0, text: "Here is what I found:\n\n" },
      { type: "block_stop", block: 0 },
      { type: "citation", block: 1, source: 1, start: 0, end: 1 },
      { type: "text", block: 1, text: "Pay is monthly.\n" },
      { type: "block_stop", block: 1 },
      { type: "text", block: 2, text: "\nAnd notice is " },
      { type: "block_stop", block: 2 },
      { type: "citation", block: 3, source: 0, start: 0, end: 1 },
      { type: "text", block: 3, text: "30 days." },
      { type: "block_stop", block: 3 },
    ]);
    expect(builder.text).toBe(
      "Here is what I found:\n\nPay is monthly.⟦c1⟧\n\nAnd notice is 30 days.⟦c2⟧",
    );
  });

  it("numbers sources by first use and reuses the number", () => {
    const builder = new AnswerBuilder([chunk("a", "A fact."), chunk("b", "B fact.")]);
    const out = run(builder, [
      { type: "citation", block: 0, source: 1, start: 0, end: 1 },
      { type: "text", block: 0, text: "B." },
      { type: "block_stop", block: 0 },
      { type: "citation", block: 1, source: 0, start: 0, end: 1 },
      { type: "citation", block: 1, source: 1, start: 0, end: 1 },
      { type: "text", block: 1, text: " Both." },
      { type: "block_stop", block: 1 },
    ]);
    expect(builder.text).toBe("B.⟦c1⟧ Both.⟦c1⟧⟦c2⟧");
    expect(builder.citations().map((c) => [c.number, c.documentId])).toEqual([
      [1, "doc-b"],
      [2, "doc-a"],
    ]);
    // Each source is announced to the client once per block it supports.
    expect(out.filter((e) => e.type === "citation")).toHaveLength(3);
  });

  it("builds cited text from the document, not from the model", () => {
    const builder = new AnswerBuilder([chunk("a", "First. Second. Third.")]);
    run(builder, [
      { type: "citation", block: 0, source: 0, start: 1, end: 2 },
      { type: "text", block: 0, text: "Second." },
      { type: "block_stop", block: 0 },
    ]);
    expect(builder.citations()[0]).toMatchObject({
      citedText: "Second.",
      pageStart: 2,
      heading: "Terms",
      chunkId: "a",
    });
  });

  it("ignores a citation to a source that doesn't exist", () => {
    const builder = new AnswerBuilder([chunk("a", "A.")]);
    run(builder, [
      { type: "citation", block: 0, source: 7, start: 0, end: 1 },
      { type: "text", block: 0, text: "Made up." },
      { type: "block_stop", block: 0 },
    ]);
    expect(builder.text).toBe("Made up.");
    expect(builder.citations()).toEqual([]);
  });
});
