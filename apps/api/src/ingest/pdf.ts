import { createRequire } from "node:module";
import path from "node:path";
import type { DocumentWarning } from "@sourced/shared";
import {
  buildLines,
  measureFonts,
  mergeContinuedTables,
  pageBlocks,
  removeRunningHeaders,
  type Line,
  type PageRuns,
  type Run,
} from "./pdf-layout.js";
import { IngestError, type Block, type ParsedDocument } from "./types.js";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Promise<PdfJs> | undefined;
const loadPdfJs = () => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

const require = createRequire(import.meta.url);
const STANDARD_FONTS = path.join(
  path.dirname(require.resolve("pdfjs-dist/package.json")),
  "standard_fonts/",
);

/** Text smaller than this (in points) can't be read by a person: it is treated as hidden. */
const MIN_VISIBLE_SIZE = 1.5;

export interface PdfOptions {
  maxPages: number;
  onProgress?: (done: number, total: number) => void;
}

export async function parsePdf(data: Uint8Array, opts: PdfOptions): Promise<ParsedDocument> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    // pdf.js takes ownership of (and detaches) the buffer it is given
    data: new Uint8Array(data),
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONTS,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => undefined);
    const name = (err as { name?: string }).name;
    if (name === "PasswordException") {
      throw new IngestError(
        "This PDF is password-protected. Remove the password and upload it again.",
      );
    }
    throw new IngestError("This file couldn't be read as a PDF. It may be damaged.");
  }

  try {
    if (doc.numPages > opts.maxPages) {
      throw new IngestError(`This PDF has ${doc.numPages} pages; the limit is ${opts.maxPages}.`);
    }

    const pages: { page: PageRuns; lines: Line[] }[] = [];
    const emptyPages: number[] = [];
    const hiddenPages = new Set<number>();
    let hiddenRuns = 0;

    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const [vx0, vy0, vx1, vy1] = page.view as [number, number, number, number];
      const width = vx1 - vx0;
      const height = vy1 - vy0;
      const content = await page.getTextContent();
      const runs: Run[] = [];
      let chars = 0;

      for (const item of content.items) {
        if (!("str" in item) || item.str.trim() === "") continue;
        const [a, b, c, d, e, f] = item.transform as number[];
        const size = Math.hypot(c!, d!) || Math.hypot(a!, b!);
        const x = e! - vx0;
        const y = f! - vy0;
        // Text a reader can't see (microscopic, or placed off the page) is a classic way to
        // smuggle instructions to an AI. It never reaches the index.
        const offPage = x > width || x + item.width < 0 || y < 0 || y > height;
        if (size < MIN_VISIBLE_SIZE || offPage) {
          hiddenRuns++;
          hiddenPages.add(n);
          continue;
        }
        runs.push({ text: item.str, x, y, width: item.width, size });
        chars += item.str.trim().length;
      }

      if (chars < 10) emptyPages.push(n);
      const pageRuns: PageRuns = { page: n, width, height, runs };
      pages.push({ page: pageRuns, lines: buildLines(pageRuns) });
      page.cleanup();
      opts.onProgress?.(n, doc.numPages);
    }

    if (emptyPages.length === doc.numPages) {
      throw new IngestError(
        "No text could be found in this PDF. It looks like a scanned image, and scanned documents " +
          "aren't supported yet. Try a PDF with selectable text.",
      );
    }

    removeRunningHeaders(pages);
    const fonts = measureFonts(pages.flatMap((p) => p.lines));
    const blocks: Block[] = mergeContinuedTables(
      pages.flatMap(({ page, lines }) => pageBlocks(lines, page.width, fonts)),
    );

    const warnings: DocumentWarning[] = [];
    if (emptyPages.length > 0) {
      warnings.push({
        code: "PAGES_WITHOUT_TEXT",
        message:
          `${emptyPages.length} page${emptyPages.length === 1 ? " has" : "s have"} no selectable text ` +
          "(possibly scanned images or figures). Answers can't use what's on them.",
        pages: emptyPages,
      });
    }
    if (hiddenRuns > 0) {
      warnings.push({
        code: "HIDDEN_TEXT_REMOVED",
        message:
          "Some text in this PDF is invisible to a reader (tiny or placed off the page). " +
          "It was left out, so answers only use text a person can see.",
        pages: [...hiddenPages],
      });
    }
    return { blocks, pageCount: doc.numPages, warnings };
  } finally {
    await task.destroy();
  }
}
