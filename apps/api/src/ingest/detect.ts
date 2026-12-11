import { IngestError } from "./types.js";

export type FileKind = "pdf" | "docx" | "markdown" | "text";

export const MIME_TYPES: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  markdown: "text/markdown",
  text: "text/plain",
};

/**
 * Decides the file type from its bytes, with the extension only choosing between
 * text and Markdown. A renamed executable doesn't get parsed as a PDF.
 */
export function detectFileKind(filename: string, data: Uint8Array): FileKind {
  const ext = filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
  const head = Buffer.from(data.subarray(0, 8));

  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    if (ext === ".docx") return "docx";
    throw new IngestError("Only .docx files are supported among Office formats.");
  }
  if (ext === ".pdf") throw new IngestError("This file has a .pdf name but isn't a PDF.");
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === ".txt" || ext === "") return "text";
  throw new IngestError("Supported files are PDF, Word (.docx), text (.txt) and Markdown (.md).");
}
