import type { Citation, DocumentInfo } from "@sourced/shared";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return "just now";
  if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 7) return relative.format(Math.round(seconds / 86400), "day");
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function pageLabel(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return end !== null && end !== start ? `pp. ${start}–${end}` : `p. ${start}`;
}

/** "Annual report · p. 3 · Revenue" */
export function citationLabel(c: Citation): string {
  return [c.documentTitle, pageLabel(c.pageStart, c.pageEnd), c.heading]
    .filter(Boolean)
    .join(" · ");
}

export function kindLabel(mimeType: string): string {
  if (mimeType === "application/pdf") return "PDF";
  if (mimeType.includes("wordprocessingml")) return "Word";
  if (mimeType === "text/markdown") return "Markdown";
  return "Text";
}

/** URL of the original file; PDFs open at the cited page. */
export function fileUrl(documentId: string, mimeType: string | null, page?: number | null): string {
  const base = `/api/documents/${documentId}/file`;
  return mimeType === "application/pdf" && page ? `${base}#page=${page}` : base;
}

export function progressLabel(doc: DocumentInfo): string {
  if (doc.status === "queued") return "Waiting to be processed";
  const p = doc.progress;
  if (!p) return "Processing";
  if (p.stage === "parsing") return p.total ? `Reading page ${p.done} of ${p.total}` : "Reading";
  if (p.stage === "embedding") {
    return p.total ? `Indexing ${Math.floor((p.done / p.total) * 100)}%` : "Indexing";
  }
  return "Writing an overview";
}

export function progressFraction(doc: DocumentInfo): number | null {
  const p = doc.progress;
  if (!p || !p.total) return null;
  const within = p.done / p.total;
  // Parsing is quick, indexing is most of the work, the overview is the last stretch.
  if (p.stage === "parsing") return 0.1 * within;
  if (p.stage === "embedding") return 0.1 + 0.8 * within;
  return 0.95;
}
