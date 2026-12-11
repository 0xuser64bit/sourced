import type { DocumentWarning } from "@sourced/shared";

/** A structural piece of a document, in reading order. `page` is 1-based, null when unknown. */
export type Block =
  | { kind: "heading"; text: string; level: number; page: number | null }
  | { kind: "paragraph"; text: string; page: number | null }
  | {
      kind: "table";
      /** The first row is treated as the header. */
      rows: string[][];
      page: number | null;
      pageEnd: number | null;
      /** Page of each row, for tables that continue across pages. */
      rowPages?: (number | null)[];
    };

export interface ParsedDocument {
  blocks: Block[];
  pageCount: number | null;
  warnings: DocumentWarning[];
}

/** An expected failure with a message that is safe and useful to show the user. */
export class IngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IngestError";
  }
}
