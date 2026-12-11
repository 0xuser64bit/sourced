import { describe, expect, it } from "vitest";
import {
  buildLines,
  measureFonts,
  pageBlocks,
  removeRunningHeaders,
  type PageRuns,
  type Run,
} from "./pdf-layout.js";

const run = (
  text: string,
  x: number,
  y: number,
  size = 10,
  width = text.length * size * 0.5,
): Run => ({
  text,
  x,
  y,
  width,
  size,
});
const page = (runs: Run[], n = 1): PageRuns => ({ page: n, width: 612, height: 792, runs });
const layout = (p: PageRuns) => {
  const lines = buildLines(p);
  return pageBlocks(lines, p.width, measureFonts(lines));
};

describe("pdf layout", () => {
  it("keeps a bullet with its text instead of splitting it into a table column", () => {
    const blocks = layout(
      page([
        run("•", 72, 700),
        run("First item of the list", 100, 700),
        run("•", 72, 686),
        run("Second item", 100, 686),
      ]),
    );
    expect(blocks).toEqual([
      { kind: "paragraph", text: "• First item of the list", page: 1 },
      { kind: "paragraph", text: "• Second item", page: 1 },
    ]);
  });

  it("puts a vertically centred cell with wrapped text into a single row", () => {
    // Like a Google Docs table: the label sits between the two lines of its value.
    const blocks = layout(
      page([
        run("Item", 72, 720),
        run("Details", 300, 720),
        run("Stack", 72, 667),
        run("TypeScript throughout: a Next.js", 200, 674),
        run("frontend and an Express backend", 200, 660),
      ]),
    );
    expect(blocks).toEqual([
      {
        kind: "table",
        rows: [
          ["Item", "Details"],
          ["Stack", "TypeScript throughout: a Next.js frontend and an Express backend"],
        ],
        page: 1,
        pageEnd: 1,
      },
    ]);
  });

  it("joins words hyphenated across lines", () => {
    const blocks = layout(page([run("The agree-", 72, 700), run("ment ends in May.", 72, 688)]));
    expect(blocks).toEqual([{ kind: "paragraph", text: "The agreement ends in May.", page: 1 }]);
  });

  it("treats a single multi-column line as text, not a one-row table", () => {
    const blocks = layout(page([run("Invoice 1042", 72, 700), run("Date: 3 May 2025", 400, 700)]));
    expect(blocks).toEqual([
      { kind: "paragraph", text: "Invoice 1042 | Date: 3 May 2025", page: 1 },
    ]);
  });

  it("removes lines repeated in the page margins", () => {
    const pages = [1, 2, 3, 4].map((n) => {
      const p = page(
        [
          run("ACME Corp internal", 72, 770, 8),
          run(`Body text of page ${n}.`, 72, 400),
          run(`${n}`, 300, 20, 8),
        ],
        n,
      );
      return { page: p, lines: buildLines(p) };
    });
    removeRunningHeaders(pages);
    for (const { lines } of pages) {
      expect(lines.map((l) => l.segments.map((s) => s.text).join(" "))).toEqual([
        expect.stringMatching(/^Body text/),
      ]);
    }
  });
});
