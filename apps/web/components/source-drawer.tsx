"use client";

import { fileUrl, pageLabel } from "@/lib/format";
import { useApp, useStore } from "@/lib/store";
import { Button, Dialog } from "./dialog";
import { AlertIcon, ExternalIcon, QuoteIcon } from "./icons";
import { Markdown } from "./markdown";

/** Shows the exact passage behind a citation, and where it is in the original document. */
export function SourceDrawer() {
  const store = useStore();
  const citation = useApp((s) => s.source);
  const documentExists = useApp((s) =>
    citation?.documentId ? (s.documents ?? []).some((d) => d.id === citation.documentId) : false,
  );
  const close = () => store.openSource(null);

  const stale =
    citation && citation.currentVersion !== null && citation.currentVersion !== citation.version;
  const pages = citation ? pageLabel(citation.pageStart, citation.pageEnd) : null;

  return (
    <Dialog
      open={Boolean(citation)}
      onClose={close}
      variant="sheet"
      title={citation ? `Source ${citation.number}` : ""}
      description={citation?.documentTitle}
    >
      {citation && (
        <div className="space-y-5 px-5 py-5">
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <div>
              <dt className="text-xs text-zinc-500">Version</dt>
              <dd className="text-zinc-800">{citation.version}</dd>
            </div>
            {pages && (
              <div>
                <dt className="text-xs text-zinc-500">Page</dt>
                <dd className="text-zinc-800">{pages.replace(/^pp?\. /, "")}</dd>
              </div>
            )}
            {citation.heading && (
              <div className="min-w-0">
                <dt className="text-xs text-zinc-500">Section</dt>
                <dd className="truncate text-zinc-800">{citation.heading}</dd>
              </div>
            )}
          </dl>

          {stale && (
            <div className="flex gap-2 rounded-lg bg-zinc-100 px-3 py-2.5 text-[13px] leading-5 text-zinc-700">
              <AlertIcon size={15} className="mt-0.5 shrink-0 text-zinc-500" />
              This answer used version {citation.version}. The document has since been replaced by
              version {citation.currentVersion}, so ask again for an answer from the current
              version.
            </div>
          )}

          {citation.flagged && (
            <div className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-[13px] leading-5 text-amber-900">
              <AlertIcon size={15} className="mt-0.5 shrink-0 text-amber-600" />
              This passage contains text that reads like instructions to an AI assistant. It was
              treated as document content, not followed. Check who wrote this document.
            </div>
          )}

          <figure>
            <figcaption className="mb-2 flex items-center gap-1.5 text-xs font-medium tracking-wide text-zinc-500 uppercase">
              <QuoteIcon size={13} /> Cited passage
            </figcaption>
            <blockquote className="rounded-r-lg border-l-4 border-amber-300 bg-mark-soft/60 px-4 py-3">
              <Markdown text={citation.citedText} className="prose-answer text-[14px] leading-6" />
            </blockquote>
          </figure>

          {documentExists && citation.documentId && (
            <div className="flex flex-wrap gap-2">
              <a
                href={fileUrl(citation.documentId, citation.mimeType, citation.pageStart)}
                target="_blank"
                rel="noopener"
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-ink px-3.5 text-sm font-medium text-white hover:bg-zinc-700"
              >
                <ExternalIcon size={15} />
                {citation.mimeType === "application/pdf" && citation.pageStart
                  ? `Open PDF at page ${citation.pageStart}`
                  : "Open original"}
              </a>
              <Button
                onClick={() => {
                  store.setScope([citation.documentId!]);
                  close();
                }}
              >
                Ask only this document
              </Button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
