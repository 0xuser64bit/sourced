/**
 * Turns positioned text runs from a PDF into blocks (headings, paragraphs, tables).
 *
 * PDFs have no paragraphs or tables, only text drawn at coordinates. This module rebuilds
 * structure from geometry:
 *   runs -> lines (same baseline) -> segments (runs split at wide horizontal gaps)
 *   -> bands (lines close together vertically) -> tables (bands with 2+ columns) or text.
 * Tables keep their rows and columns, so "Q3 revenue" stays next to its number instead of
 * being flattened into a stream of words.
 *
 * Pure functions over plain data, so the logic is unit-testable without PDF files.
 */
import type { Block } from "./types.js";

export interface Run {
  text: string;
  /** Left edge and baseline, in PDF points, origin bottom-left. */
  x: number;
  y: number;
  width: number;
  /** Font size in points. */
  size: number;
}

export interface PageRuns {
  page: number;
  width: number;
  height: number;
  runs: Run[];
}

interface Segment {
  x0: number;
  x1: number;
  text: string;
}

interface Line {
  page: number;
  y: number;
  size: number;
  segments: Segment[];
}

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

const lineText = (line: Line, sep = " | ") => line.segments.map((s) => s.text).join(sep);
const lineX0 = (line: Line) => line.segments[0]?.x0 ?? 0;
const lineX1 = (line: Line) => line.segments.at(-1)?.x1 ?? 0;

/** Bullets and list numbers are drawn apart from their text; they belong to it. */
const LIST_MARKER = /^([•◦▪●○■□·∙‣⁃–\-*]|\(?[0-9]{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])$/;

// ---------------------------------------------------------------------------
// runs -> lines -> segments
// ---------------------------------------------------------------------------

export function buildLines(page: PageRuns): Line[] {
  const runs = page.runs
    .filter((r) => r.text.trim().length > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const groups: Run[][] = [];
  let current: Run[] = [];
  let baseline = Number.NaN;
  for (const run of runs) {
    const tolerance = Math.max(1, 0.5 * Math.min(run.size, current[0]?.size ?? run.size));
    if (current.length > 0 && Math.abs(run.y - baseline) <= tolerance) {
      current.push(run);
    } else {
      if (current.length > 0) groups.push(current);
      current = [run];
      baseline = run.y;
    }
  }
  if (current.length > 0) groups.push(current);

  return groups.map((group) => {
    group.sort((a, b) => a.x - b.x);
    const size = median(group.map((r) => r.size));
    const segments: Segment[] = [];
    let seg: Segment | null = null;
    let prev: Run | null = null;
    for (const run of group) {
      const gap = prev ? run.x - (prev.x + prev.width) : 0;
      const isColumnGap =
        seg !== null && gap > Math.max(1.1 * size, 6) && !LIST_MARKER.test(seg.text.trim());
      if (!seg || isColumnGap) {
        seg = { x0: run.x, x1: run.x + run.width, text: run.text };
        segments.push(seg);
      } else {
        const needsSpace = gap > 0.15 * size && !/\s$/.test(seg.text) && !/^\s/.test(run.text);
        seg.text += (needsSpace ? " " : "") + run.text;
        seg.x1 = Math.max(seg.x1, run.x + run.width);
      }
      prev = run;
    }
    for (const s of segments) s.text = s.text.replace(/\s+/g, " ").trim();
    return { page: page.page, y: group[0]!.y, size, segments: segments.filter((s) => s.text) };
  });
}

// ---------------------------------------------------------------------------
// Running headers and footers ("Confidential", "Page 3 of 40") repeat on every page and
// would pollute every chunk. Lines in the top/bottom margin that repeat across pages go.
// ---------------------------------------------------------------------------

const PAGE_NUMBER = /^(page\s*)?#+(\s*(of|\/)\s*#+)?$|^[-–]\s*#+\s*[-–]$/i;
const marginKey = (line: Line) =>
  lineText(line, " ").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ");

export function removeRunningHeaders(pages: { page: PageRuns; lines: Line[] }[]): void {
  const inMargin = (line: Line, height: number) => line.y > height * 0.92 || line.y < height * 0.08;
  const pagesWithKey = new Map<string, Set<number>>();
  for (const { page, lines } of pages) {
    for (const line of lines) {
      if (!inMargin(line, page.height)) continue;
      const key = marginKey(line);
      if (!pagesWithKey.has(key)) pagesWithKey.set(key, new Set());
      pagesWithKey.get(key)!.add(page.page);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  for (const entry of pages) {
    entry.lines = entry.lines.filter((line) => {
      if (!inMargin(line, entry.page.height)) return true;
      const key = marginKey(line);
      if (PAGE_NUMBER.test(key)) return false;
      return (pagesWithKey.get(key)?.size ?? 0) < threshold;
    });
  }
}

// ---------------------------------------------------------------------------
// Two-column article layouts: read the left column, then the right one.
// ---------------------------------------------------------------------------

export function orderColumns(lines: Line[], pageWidth: number): Line[][] {
  const mid = pageWidth / 2;
  const slack = pageWidth * 0.04;
  let split = 0;
  let left = 0;
  let right = 0;
  let textChars = 0;
  let textSegs = 0;
  for (const line of lines) {
    const segs = line.segments;
    if (segs.length === 2 && segs[0]!.x1 < mid + slack && segs[1]!.x0 > mid - slack) split++;
    else if (lineX1(line) < mid + slack) left++;
    else if (lineX0(line) > mid - slack) right++;
    for (const s of segs) {
      textChars += s.text.length;
      textSegs++;
    }
  }
  const columnLines = split + left + right;
  const isTwoColumn =
    lines.length >= 8 &&
    columnLines / lines.length >= 0.7 &&
    split + Math.min(left, right) >= 5 &&
    textChars / Math.max(1, textSegs) >= 20;
  if (!isTwoColumn) return [lines];

  const top: Line[] = [];
  const leftCol: Line[] = [];
  const rightCol: Line[] = [];
  const bottom: Line[] = [];
  let seenColumns = false;
  for (const line of lines) {
    const segs = line.segments;
    if (segs.length === 2 && segs[0]!.x1 < mid + slack && segs[1]!.x0 > mid - slack) {
      leftCol.push({ ...line, segments: [segs[0]!] });
      rightCol.push({ ...line, segments: [segs[1]!] });
      seenColumns = true;
    } else if (lineX1(line) < mid + slack) {
      leftCol.push(line);
      seenColumns = true;
    } else if (lineX0(line) > mid - slack) {
      rightCol.push(line);
      seenColumns = true;
    } else {
      (seenColumns ? bottom : top).push(line);
    }
  }
  return [top, leftCol, rightCol, bottom].filter((group) => group.length > 0);
}

// ---------------------------------------------------------------------------
// lines -> bands -> table rows / text
// ---------------------------------------------------------------------------

const LIST_ITEM_START = /^([•◦▪●○■□·∙‣⁃–\-*]\s|\(?\d{1,3}[.)]\s|\(?[a-z][.)]\s)/;

/**
 * Lines that sit close together vertically: a paragraph, or one row of a table. A change
 * of font size (title -> body) or a new list item starts a new band even without a gap.
 */
function buildBands(lines: Line[]): Line[][] {
  const bands: Line[][] = [];
  for (const line of lines) {
    const band = bands.at(-1);
    const prev = band?.at(-1);
    const close =
      prev !== undefined &&
      prev.y >= line.y &&
      prev.y - line.y <= 1.45 * Math.max(prev.size, line.size);
    const sizeChange =
      prev !== undefined && Math.max(prev.size, line.size) / Math.min(prev.size, line.size) > 1.15;
    const newListItem =
      line.segments.length === 1 &&
      LIST_ITEM_START.test(line.segments[0]!.text) &&
      band !== undefined &&
      band.every((l) => l.segments.length === 1);
    if (band && close && !sizeChange && !newListItem) band.push(line);
    else bands.push([line]);
  }
  return bands;
}

/** Merges overlapping x-intervals into columns. */
function columnIntervals(segments: Segment[], tableWidth: number): [number, number][] {
  const spans = segments
    .filter((s) => s.x1 - s.x0 < tableWidth * 0.6) // cells spanning the table don't define columns
    .map((s): [number, number] => [s.x0, s.x1])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [x0, x1] of spans) {
    const last = merged.at(-1);
    if (last && x0 <= last[1]) last[1] = Math.max(last[1], x1);
    else merged.push([x0, x1]);
  }
  return merged;
}

const distinctColumns = (band: Line[], tableWidth: number) =>
  columnIntervals(
    band.flatMap((l) => l.segments),
    tableWidth,
  ).length;

type BandKind = "rows" | "row" | "text";

function classifyBand(band: Line[]): BandKind {
  const multi = band.filter((l) => l.segments.length >= 2).length;
  if (multi >= 2) return "rows";
  const width = Math.max(...band.map(lineX1)) - Math.min(...band.map(lineX0));
  if (multi === 1 || (band.length >= 2 && distinctColumns(band, width) >= 2)) return "row";
  return "text";
}

/** Splits a band into table rows: each a list of segments with their line order. */
function bandRows(band: Line[], kind: BandKind): Segment[][] {
  if (kind === "row") return [band.flatMap((l) => l.segments)];
  const rows: Segment[][] = [];
  for (const line of band) {
    if (line.segments.length >= 2 || rows.length === 0) rows.push([...line.segments]);
    else rows.at(-1)!.push(...line.segments); // wrapped cell text continues the row above
  }
  return rows;
}

function buildTable(rowsOfSegments: Segment[][]): string[][] {
  const all = rowsOfSegments.flat();
  const x0 = Math.min(...all.map((s) => s.x0));
  const x1 = Math.max(...all.map((s) => s.x1));
  const columns = columnIntervals(all, x1 - x0);
  if (columns.length < 2) return rowsOfSegments.map((r) => [r.map((s) => s.text).join(" ")]);

  const columnOf = (s: Segment) => {
    let best = 0;
    let bestOverlap = -Infinity;
    columns.forEach(([c0, c1], i) => {
      const overlap = Math.min(c1, s.x1) - Math.max(c0, s.x0);
      if (overlap > bestOverlap) {
        best = i;
        bestOverlap = overlap;
      }
    });
    return best;
  };

  return rowsOfSegments.map((segments) => {
    const cells: string[] = columns.map(() => "");
    for (const s of segments) {
      const i = columnOf(s);
      cells[i] = cells[i] ? `${cells[i]} ${s.text}` : s.text;
    }
    return cells;
  });
}

// ---------------------------------------------------------------------------
// Text bands -> headings and paragraphs
// ---------------------------------------------------------------------------

const NUMBERED_HEADING = /^((\d+\.)*\d+\.?|[A-Z]\.|[IVXLC]+\.)\s+\S/;
const ENDS_LIKE_SENTENCE = /[.:;,]$/;

function joinLines(lines: Line[]): string {
  let text = "";
  for (const line of lines) {
    const part = lineText(line);
    if (!text) text = part;
    else if (/[A-Za-z]-$/.test(text) && /^[a-z]/.test(part)) text = text.slice(0, -1) + part;
    else text += ` ${part}`;
  }
  return text;
}

export interface LayoutOptions {
  /** Font size of body text across the whole document. */
  bodySize: number;
  /** Distinct heading font sizes, largest first; index + 1 is the heading level. */
  headingSizes: number[];
}

function textBandToBlock(band: Line[], opts: LayoutOptions): Block {
  const text = joinLines(band);
  const page = band[0]!.page;
  const size = median(band.map((l) => l.size));
  const short = band.length <= 2 && text.length <= 150;

  if (short && size >= opts.bodySize * 1.15) {
    const rank = opts.headingSizes.findIndex((s) => Math.abs(s - size) < 0.5);
    return { kind: "heading", text, level: Math.min(rank === -1 ? 3 : rank + 1, 4), page };
  }
  if (band.length === 1 && text.length <= 80 && !ENDS_LIKE_SENTENCE.test(text)) {
    const numbered = NUMBERED_HEADING.exec(text);
    if (numbered && /[A-Za-z]{3}/.test(text)) {
      const depth = (numbered[1]!.match(/\d+/g) ?? []).length || 1;
      return { kind: "heading", text, level: Math.min(2 + depth, 5), page };
    }
    const letters = text.replace(/[^A-Za-z]/g, "");
    if (letters.length >= 4 && letters === letters.toUpperCase()) {
      return { kind: "heading", text, level: 3, page };
    }
  }
  return { kind: "paragraph", text, page };
}

export function pageBlocks(lines: Line[], pageWidth: number, opts: LayoutOptions): Block[] {
  const blocks: Block[] = [];
  for (const group of orderColumns(lines, pageWidth)) {
    const bands = buildBands(group);
    let i = 0;
    while (i < bands.length) {
      const kind = classifyBand(bands[i]!);
      if (kind === "text") {
        blocks.push(textBandToBlock(bands[i]!, opts));
        i++;
        continue;
      }
      // Collect consecutive table-like bands into one table.
      const rows: Segment[][] = [];
      let j = i;
      while (j < bands.length) {
        const k = classifyBand(bands[j]!);
        if (k === "text") break;
        rows.push(...bandRows(bands[j]!, k));
        j++;
      }
      const page = bands[i]![0]!.page;
      if (rows.length >= 2) {
        blocks.push({ kind: "table", rows: buildTable(rows), page, pageEnd: page });
      } else {
        // A single multi-column line ("Invoice 1042      Date: 3 May") is just text.
        for (const band of bands.slice(i, j)) {
          blocks.push({ kind: "paragraph", text: joinLines(band), page });
        }
      }
      i = j;
    }
  }
  return blocks;
}

/**
 * A table that runs onto the next page continues the same table. Joining the parts lets the
 * chunker repeat the header row in every chunk; a header repeated on the new page is dropped.
 */
export function mergeContinuedTables(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    const prev = out.at(-1);
    if (
      block.kind === "table" &&
      prev?.kind === "table" &&
      prev.pageEnd !== null &&
      block.page === prev.pageEnd + 1 &&
      block.rows[0]?.length === prev.rows[0]?.length
    ) {
      const sameHeader = block.rows[0]!.join("|") === prev.rows[0]!.join("|");
      const added = sameHeader ? block.rows.slice(1) : block.rows;
      prev.rowPages ??= prev.rows.map(() => prev.page);
      prev.rows.push(...added);
      prev.rowPages.push(...added.map(() => block.page));
      prev.pageEnd = block.page;
      continue;
    }
    out.push(block);
  }
  return out;
}

/** Body size is the size most characters are set in; headings are clearly larger. */
export function measureFonts(lines: Line[]): LayoutOptions {
  const charsBySize = new Map<number, number>();
  for (const line of lines) {
    const size = Math.round(line.size * 2) / 2;
    const chars = line.segments.reduce((n, s) => n + s.text.length, 0);
    charsBySize.set(size, (charsBySize.get(size) ?? 0) + chars);
  }
  let bodySize = 10;
  let most = -1;
  for (const [size, chars] of charsBySize) {
    if (chars > most) {
      most = chars;
      bodySize = size;
    }
  }
  const headingSizes = [...charsBySize.keys()]
    .filter((s) => s >= bodySize * 1.15)
    .sort((a, b) => b - a);
  return { bodySize, headingSizes };
}

export type { Line };
