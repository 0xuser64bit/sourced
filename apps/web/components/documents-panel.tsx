"use client";

import { useEffect, useState } from "react";
import type { DeleteImpact, DocumentInfo } from "@sourced/shared";
import { api } from "@/lib/api";
import {
  fileUrl,
  formatBytes,
  kindLabel,
  progressFraction,
  progressLabel,
  timeAgo,
} from "@/lib/format";
import { useApp, useStore } from "@/lib/store";
import { Button, Dialog } from "./dialog";
import { AlertIcon, ExternalIcon, FileIcon, ShieldIcon, Spinner, TrashIcon, XIcon } from "./icons";
import { UploadButton } from "./upload";

function StatusLine({ doc }: { doc: DocumentInfo }) {
  if (doc.status === "ready") {
    return (
      <span className="truncate">
        {kindLabel(doc.mimeType)}
        {doc.pageCount ? ` · ${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}` : ""}
        {doc.version > 1 ? ` · v${doc.version}` : ""}
      </span>
    );
  }
  if (doc.status === "failed")
    return <span className="text-red-600">Couldn&apos;t be processed</span>;
  return (
    <span className="flex items-center gap-1.5 text-zinc-600">
      <Spinner size={12} />
      {progressLabel(doc)}
    </span>
  );
}

function DeleteDialog({ doc, onClose }: { doc: DocumentInfo | null; onClose: () => void }) {
  const store = useStore();
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setImpact(null);
    if (!doc) return;
    let cancelled = false;
    api
      .get<DeleteImpact>(`/api/documents/${doc.id}/delete-impact`)
      .then((i) => !cancelled && setImpact(i))
      .catch(() => !cancelled && setImpact({ answersToRedact: 0 }));
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const n = impact?.answersToRedact ?? 0;
  return (
    <Dialog open={Boolean(doc)} onClose={onClose} title={doc ? `Delete “${doc.title}”?` : ""}>
      {doc && (
        <div className="px-5 py-4">
          <ul className="space-y-1.5 text-sm leading-6 text-zinc-600">
            <li>The file and its search index are permanently deleted.</li>
            <li>
              {impact === null ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner size={12} /> Checking saved answers…
                </span>
              ) : n > 0 ? (
                <>
                  <strong className="font-medium text-zinc-900">
                    {n} saved answer{n === 1 ? "" : "s"}
                  </strong>{" "}
                  that cited it {n === 1 ? "is" : "are"} removed too.
                </>
              ) : (
                "No saved answers cite it."
              )}
            </li>
            <li>This can&apos;t be undone.</li>
          </ul>
          <div className="mt-5 flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="danger"
              disabled={busy || impact === null}
              onClick={async () => {
                setBusy(true);
                const ok = await store.deleteDocument(doc);
                setBusy(false);
                if (ok) onClose();
              }}
            >
              {busy && <Spinner size={14} />}
              Delete permanently
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function DocumentCard({
  doc,
  expanded,
  onToggle,
  onDelete,
}: {
  doc: DocumentInfo;
  expanded: boolean;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const store = useStore();
  const activeId = useApp((s) => s.activeId);
  const fraction = progressFraction(doc);
  const working = doc.status === "queued" || doc.status === "processing";

  return (
    <li
      className={`rounded-xl border transition ${expanded ? "border-zinc-300 bg-white shadow-sm" : "border-transparent hover:bg-zinc-100/70"}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-start gap-2.5 px-2.5 py-2.5 text-left"
      >
        <span
          className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ${
            doc.status === "failed"
              ? "bg-red-50 text-red-500"
              : "bg-white text-zinc-500 ring-1 ring-zinc-200"
          }`}
        >
          <FileIcon size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-zinc-900">{doc.title}</span>
            {doc.warnings.length > 0 && (
              <AlertIcon size={13} className="shrink-0 text-amber-500" aria-label="Has warnings" />
            )}
          </span>
          <span className="mt-0.5 flex text-xs text-zinc-500">
            <StatusLine doc={doc} />
          </span>
          {working && (
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-zinc-200">
              <span
                className={`block h-full rounded-full bg-amber-400 transition-[width] duration-500 ${fraction === null ? "w-1/4 animate-pulse" : ""}`}
                style={fraction === null ? undefined : { width: `${Math.max(4, fraction * 100)}%` }}
              />
            </span>
          )}
        </span>
      </button>

      {expanded && (
        <div className="space-y-3 px-3 pb-3 text-sm">
          {doc.status === "failed" && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-[13px] leading-5 text-red-800">
              {doc.error}
            </p>
          )}

          {doc.overview && (
            <div>
              <p className="text-[13px] leading-5 text-zinc-700">{doc.overview.summary}</p>
              {doc.overview.suggestedQuestions.length > 0 && (
                <div className="mt-2 flex flex-col gap-1">
                  {doc.overview.suggestedQuestions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => {
                        store.setScope([doc.id]);
                        void store.ask(activeId, q);
                      }}
                      className="rounded-lg bg-zinc-50 px-2.5 py-1.5 text-left text-[13px] leading-5 text-zinc-700 hover:bg-mark-soft"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
              <p className="mt-1.5 text-[11px] text-zinc-400">
                Overview written by AI from the document&apos;s text.
              </p>
            </div>
          )}

          {doc.warnings.map((w) => (
            <div
              key={w.code}
              className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[13px] leading-5 text-amber-900"
            >
              <AlertIcon size={14} className="mt-0.5 shrink-0 text-amber-600" />
              <span>
                {w.message}
                {w.pages?.length
                  ? ` (page${w.pages.length > 1 ? "s" : ""} ${w.pages.slice(0, 8).join(", ")}${w.pages.length > 8 ? "…" : ""})`
                  : ""}
              </span>
            </div>
          ))}

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-zinc-500">
            <dt>File</dt>
            <dd className="truncate text-zinc-700">{doc.filename}</dd>
            <dt>Size</dt>
            <dd className="text-zinc-700">{formatBytes(doc.sizeBytes)}</dd>
            <dt>Version</dt>
            <dd className="text-zinc-700">
              {doc.version} · uploaded {timeAgo(doc.versionCreatedAt)}
            </dd>
          </dl>

          <div className="flex flex-wrap gap-1.5">
            {doc.status === "ready" && (
              <Button size="sm" onClick={() => store.setScope([doc.id])}>
                Ask only this
              </Button>
            )}
            <a
              href={fileUrl(doc.id, doc.mimeType)}
              target="_blank"
              rel="noopener"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-zinc-800 ring-1 ring-inset ring-zinc-200 hover:bg-zinc-50"
            >
              <ExternalIcon size={14} /> Open
            </a>
            <UploadButton
              size="sm"
              label="New version"
              onFile={(f) => void store.uploadVersion(doc, f)}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={onDelete}
              className="text-red-600 hover:bg-red-50 hover:text-red-700"
            >
              <TrashIcon size={14} /> Delete
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function DocumentsPanel() {
  const store = useStore();
  const documents = useApp((s) => s.documents);
  const uploading = useApp((s) => s.uploading);
  const open = useApp((s) => s.overlay === "documents");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DocumentInfo | null>(null);

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-30 bg-zinc-900/20 xl:hidden"
          onClick={() => store.setOverlay(null)}
        />
      )}
      <aside
        aria-label="Documents"
        className={`${open ? "fixed inset-y-0 right-0 z-40 flex shadow-2xl" : "hidden"} w-[22rem] max-w-[92vw] shrink-0 flex-col border-l border-zinc-200 bg-zinc-50 xl:static xl:flex xl:shadow-none`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-4">
          <h2 className="text-sm font-semibold text-zinc-900">
            Documents
            {documents?.length ? (
              <span className="ml-1.5 font-normal text-zinc-400">{documents.length}</span>
            ) : null}
          </h2>
          <div className="flex items-center gap-1">
            <UploadButton size="sm" variant="primary" />
            <button
              type="button"
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200 xl:hidden"
              onClick={() => store.setOverlay(null)}
              aria-label="Close documents"
            >
              <XIcon size={16} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {documents === null ? (
            <div className="flex justify-center p-6 text-zinc-400">
              <Spinner size={18} />
            </div>
          ) : (
            <ul className="space-y-1">
              {uploading.map((u) => (
                <li key={u.key} className="flex items-center gap-2.5 px-2.5 py-2.5">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-white ring-1 ring-zinc-200">
                    <Spinner size={14} className="text-zinc-500" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-zinc-900">
                      {u.name}
                    </span>
                    <span className="block text-xs text-zinc-500">Uploading…</span>
                  </span>
                </li>
              ))}
              {documents.map((doc) => (
                <DocumentCard
                  key={doc.id}
                  doc={doc}
                  expanded={expanded === doc.id}
                  onToggle={() => setExpanded((e) => (e === doc.id ? null : doc.id))}
                  onDelete={() => setDeleting(doc)}
                />
              ))}
              {documents.length === 0 && uploading.length === 0 && (
                <li className="m-2 rounded-xl border border-dashed border-zinc-300 p-5 text-center text-sm text-zinc-500">
                  Drop files here, or use Upload.
                  <span className="mt-1 block text-xs text-zinc-400">
                    PDF, Word, Markdown, text · up to 25 MB
                  </span>
                </li>
              )}
            </ul>
          )}
        </div>

        <p className="flex gap-2 border-t border-zinc-200 px-4 py-3 text-[11px] leading-4 text-zinc-500">
          <ShieldIcon size={13} className="mt-px shrink-0" />
          Only you can see your documents. Deleting one removes the file, its index and every answer
          that used it.
        </p>
      </aside>
      <DeleteDialog doc={deleting} onClose={() => setDeleting(null)} />
    </>
  );
}
