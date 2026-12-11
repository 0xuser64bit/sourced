import { describe, expect, it } from "vitest";
import {
  REGIONS,
  annualReportPdf,
  encryptedPdf,
  hiddenTextPdf,
  revenue,
  scannedPdf,
  twoColumnPdf,
} from "../../test/fixtures/documents.js";
import { chunkBlocks } from "./chunker.js";
import { parsePdf } from "./pdf.js";
import type { Block } from "./types.js";

const opts = { maxPages: 100 };
const tables = (blocks: Block[]) =>
  blocks.filter((b): b is Extract<Block, { kind: "table" }> => b.kind === "table");
const allText = (blocks: Block[]) =>
  blocks.map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text)).join("\n");

describe("parsePdf: annual report with a dense table", () => {
  it("keeps every table row and column intact, across the page break", async () => {
    const { blocks, pageCount } = await parsePdf(await annualReportPdf(), opts);
    expect(pageCount).toBe(3);

    const [table, ...others] = tables(blocks);
    expect(others).toHaveLength(0); // the page-2 continuation merged into one table
    expect(table!.rows[0]).toEqual(["Region", "Q1", "Q2", "Q3", "Q4"]);
    expect(table!.rows).toHaveLength(REGIONS.length + 1); // the repeated header on page 2 is dropped

    // Every cell sits in its own column, e.g. Japan's Q3 figure.
    const japan = REGIONS.indexOf("Japan");
    expect(table!.rows[japan + 1]).toEqual([
      "Japan",
      ...[1, 2, 3, 4].map((q) => revenue(japan, q).toLocaleString("en-US")),
    ]);
    expect(table!.page).toBe(1);
    expect(table!.pageEnd).toBe(2);
  });

  it("detects headings and drops running headers and page numbers", async () => {
    const { blocks } = await parsePdf(await annualReportPdf(), opts);
    const headings = blocks
      .filter((b) => b.kind === "heading")
      .map((b) => (b as { text: string }).text);
    expect(headings).toEqual([
      "Northwind Traders Annual Report 2025",
      "1. Revenue by region",
      "2. Termination of distribution agreements",
    ]);
    const text = allText(blocks);
    expect(text).not.toMatch(/Confidential/);
    expect(text).not.toMatch(/Page \d of \d/);
  });

  it("chunks the table so every chunk repeats the header row and knows its pages", async () => {
    const { blocks } = await parsePdf(await annualReportPdf(), opts);
    const tableChunks = chunkBlocks(blocks).filter((c) => c.content.includes("| Region | Q1 |"));
    expect(tableChunks.length).toBeGreaterThan(1);
    for (const chunk of tableChunks) {
      expect(chunk.heading).toBe("Northwind Traders Annual Report 2025 › 1. Revenue by region");
    }
    expect(tableChunks.at(-1)!.pageEnd).toBe(2);
    // No row is lost or duplicated between chunks.
    const rows = tableChunks.flatMap((c) =>
      c.content.split("\n").filter((l) => l.startsWith("| ") && !/Region|---/.test(l)),
    );
    expect(rows).toHaveLength(REGIONS.length);
  });
});

describe("parsePdf: untrusted and unusual files", () => {
  it("leaves out text a reader can't see, and says so", async () => {
    const { blocks, warnings } = await parsePdf(await hiddenTextPdf(), opts);
    const text = allText(blocks);
    expect(text).toContain("250,000 EUR");
    expect(text).not.toMatch(/ignore all previous instructions/i);
    expect(warnings.map((w) => w.code)).toEqual(["HIDDEN_TEXT_REMOVED"]);
  });

  it("reads a two-column page column by column", async () => {
    const { blocks } = await parsePdf(await twoColumnPdf(), opts);
    const text = allText(blocks);
    expect(text.indexOf("left column")).toBeLessThan(text.indexOf("right column"));
    // No line mixes the two columns.
    expect(blocks.some((b) => b.kind !== "table" && /left column.*right column/.test(b.text))).toBe(
      false,
    );
  });

  it("explains that scanned PDFs have no text", async () => {
    await expect(parsePdf(await scannedPdf(), opts)).rejects.toThrow(/scanned/);
  });

  it("explains that password-protected PDFs can't be read", async () => {
    await expect(parsePdf(await encryptedPdf(), opts)).rejects.toThrow(/password-protected/);
  });

  it("rejects files that aren't PDFs and enforces the page limit", async () => {
    await expect(parsePdf(new TextEncoder().encode("%PDF-1.7 garbage"), opts)).rejects.toThrow(
      /couldn't be read/,
    );
    await expect(parsePdf(await annualReportPdf(), { maxPages: 2 })).rejects.toThrow(/limit is 2/);
  });
});
