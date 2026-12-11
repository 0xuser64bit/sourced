import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import mammoth from "mammoth";
import { IngestError, type Block, type ParsedDocument } from "./types.js";

/**
 * DOCX -> HTML (mammoth keeps headings, lists and tables) -> blocks.
 * DOCX files have no fixed pages, so blocks have no page number; citations point to the
 * section heading instead.
 */
export async function parseDocx(data: Uint8Array): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml(
      { buffer: Buffer.from(data) },
      // Images are dropped: we index text only, and inlining them as base64 wastes memory.
      { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) },
    ));
  } catch {
    throw new IngestError("This file couldn't be read as a Word document. It may be damaged.");
  }

  const blocks: Block[] = [];
  const walk = (nodes: ChildNode[]) => {
    for (const node of nodes) {
      if (node.type !== "tag") continue;
      const el = node as Element;
      const tag = el.name.toLowerCase();
      const heading = /^h([1-6])$/.exec(tag);
      if (heading) {
        const text = textOf(el);
        if (text) blocks.push({ kind: "heading", text, level: Number(heading[1]), page: null });
      } else if (tag === "p") {
        const text = textOf(el);
        if (text) blocks.push({ kind: "paragraph", text, page: null });
      } else if (tag === "li") {
        // Nested lists are walked separately so their items don't merge into the parent.
        const own = el.children.filter(
          (c) => !(c.type === "tag" && ["ul", "ol"].includes((c as Element).name)),
        );
        const text = own
          .map((c) => textOf(c))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (text) blocks.push({ kind: "paragraph", text: `• ${text}`, page: null });
        walk(
          el.children.filter((c) => c.type === "tag" && ["ul", "ol"].includes((c as Element).name)),
        );
      } else if (tag === "table") {
        const rows = tableRows(el);
        if (rows.length > 0) blocks.push({ kind: "table", rows, page: null, pageEnd: null });
      } else {
        walk(el.children);
      }
    }
  };
  walk(parseDocument(html).children);

  if (blocks.length === 0) throw new IngestError("This Word document doesn't contain any text.");
  return { blocks, pageCount: null, warnings: [] };
}

function textOf(node: ChildNode): string {
  if (node.type === "text") return node.data;
  if (node.type !== "tag") return "";
  const el = node as Element;
  const inner = el.children.map(textOf).join(el.name === "p" ? "" : " ");
  return (el.name === "br" ? " " : inner).replace(/\s+/g, " ").trim();
}

function tableRows(table: Element): string[][] {
  const rows: string[][] = [];
  const visit = (el: Element) => {
    for (const child of el.children) {
      if (child.type !== "tag") continue;
      const c = child as Element;
      if (c.name === "tr") {
        const cells = c.children
          .filter(
            (cell): cell is Element =>
              cell.type === "tag" && ["td", "th"].includes((cell as Element).name),
          )
          .map((cell) => textOf(cell));
        if (cells.some((t) => t.length > 0)) rows.push(cells);
      } else if (c.name !== "table") {
        visit(c); // thead / tbody; nested tables are flattened into their cell's text
      }
    }
  };
  visit(table);
  return rows;
}
