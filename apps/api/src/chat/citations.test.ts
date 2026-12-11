import { describe, expect, it } from "vitest";
import { citableBlocks, citedText } from "./citations.js";

describe("citableBlocks", () => {
  it("splits prose into sentences and keeps the text intact", () => {
    const content =
      "The notice period is 30 days. It starts on the day of notice.\n\nPay is monthly.";
    const blocks = citableBlocks(content);
    expect(blocks.map((b) => b.text)).toEqual([
      "The notice period is 30 days. ",
      "It starts on the day of notice.\n\n",
      "Pay is monthly.",
    ]);
    expect(blocks.map((b) => b.text).join("")).toBe(content);
  });

  it("makes each table row its own block, linked to the header", () => {
    const content =
      "Revenue by region:\n\n| Region | Q1 |\n| --- | --- |\n| North | 1000 |\n| South | 1137 |";
    const blocks = citableBlocks(content);
    expect(blocks.map((b) => b.text).join("")).toBe(content);
    const header = blocks.findIndex((b) => b.text.startsWith("| Region"));
    expect(blocks[header]!.text).toBe("| Region | Q1 |\n| --- | --- |\n");
    const south = blocks.find((b) => b.text.startsWith("| South"));
    expect(south).toEqual({ text: "| South | 1137 |", header });
  });
});

describe("citedText", () => {
  const content =
    "Intro sentence. Second sentence. Third sentence.\n\n| Region | Q1 |\n| --- | --- |\n| North | 1000 |\n| South | 1137 |";
  const blocks = citableBlocks(content);

  it("returns exactly the cited sentences", () => {
    expect(citedText(blocks, [[1, 2]])).toBe("Second sentence.");
  });

  it("joins separate pieces with an ellipsis", () => {
    expect(
      citedText(blocks, [
        [0, 1],
        [2, 3],
      ]),
    ).toBe("Intro sentence. … Third sentence.");
  });

  it("shows a cited table row under its header", () => {
    const south = blocks.findIndex((b) => b.text.startsWith("| South"));
    expect(citedText(blocks, [[south, south + 1]])).toBe(
      "| Region | Q1 |\n| --- | --- |\n| South | 1137 |",
    );
  });

  it("ignores ranges outside the source", () => {
    expect(citedText(blocks, [[50, 60]])).toBe("");
  });
});
