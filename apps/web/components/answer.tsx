"use client";

import { useCallback } from "react";
import { stripCitationMarkers, type Citation, type Message } from "@sourced/shared";
import { pageLabel } from "@/lib/format";
import { useStore, type PendingAnswer } from "@/lib/store";
import { AlertIcon, RefreshIcon, SearchIcon, Spinner, TrashIcon } from "./icons";
import { Markdown } from "./markdown";

export function UserMessage({ content }: { content: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-100 px-4 py-2.5 text-[15px] leading-6 whitespace-pre-wrap text-zinc-900">
        {content}
      </div>
    </div>
  );
}

function SourcesList({
  citations,
  onOpen,
}: {
  citations: Citation[];
  onOpen: (c: Citation) => void;
}) {
  if (citations.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 className="mb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase">Sources</h3>
      <ol className="grid gap-2 sm:grid-cols-2">
        {citations.map((c) => {
          const stale = c.currentVersion !== null && c.currentVersion !== c.version;
          return (
            <li key={c.number}>
              <button
                type="button"
                onClick={() => onOpen(c)}
                className="group flex h-full w-full gap-2.5 rounded-xl border border-zinc-200 bg-white p-2.5 text-left transition hover:border-amber-300 hover:bg-mark-soft/40"
              >
                <span className="mt-px inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-zinc-100 px-1 text-[11px] font-semibold text-zinc-600 group-hover:bg-mark">
                  {c.number}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium text-zinc-800">
                    <span className="truncate">{c.documentTitle}</span>
                    {pageLabel(c.pageStart, c.pageEnd) && (
                      <span className="shrink-0 font-normal text-zinc-500">
                        {pageLabel(c.pageStart, c.pageEnd)}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-xs leading-5 text-zinc-500">
                    {c.citedText.replace(/\|/g, " ").replace(/-{3,}/g, "")}
                  </span>
                  {(stale || c.flagged) && (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {stale && (
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">
                          From v{c.version} · now v{c.currentVersion}
                        </span>
                      )}
                      {c.flagged && (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800">
                          Contains instructions to AI
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function AnswerMessage({ message, onRetry }: { message: Message; onRetry?: () => void }) {
  const store = useStore();
  const open = useCallback((c: Citation) => store.openSource(c), [store]);

  if (message.status === "redacted") {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-zinc-200 px-4 py-3 text-sm text-zinc-500">
        <TrashIcon size={15} />
        This answer was removed because a document it relied on was deleted.
      </div>
    );
  }

  if (message.status === "error") {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-red-100 bg-red-50/60 px-4 py-3 text-sm text-red-900">
        <AlertIcon size={16} className="mt-0.5 shrink-0 text-red-500" />
        <div className="flex-1">{message.content}</div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-red-800 hover:bg-red-100"
          >
            <RefreshIcon size={14} /> Try again
          </button>
        )}
      </div>
    );
  }

  if (message.status === "not_found") {
    return (
      <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-medium text-zinc-800">
          <SearchIcon size={15} className="text-zinc-500" />
          Not found in your documents
        </div>
        <p className="mt-1 text-sm leading-6 text-zinc-600">
          {stripCitationMarkers(message.content)}
        </p>
        <p className="mt-2 text-xs text-zinc-500">
          Sourced only answers from your documents. Try other words, or check that the right
          document is uploaded and ready.
        </p>
      </div>
    );
  }

  return (
    <div>
      <Markdown text={message.content} citations={message.citations} onOpenCitation={open} />
      <SourcesList citations={message.citations} onOpen={open} />
    </div>
  );
}

export function PendingAnswerView({ pending }: { pending: PendingAnswer }) {
  const store = useStore();
  const open = useCallback((c: Citation) => store.openSource(c), [store]);

  if (pending.stage !== "writing" || !pending.text) {
    return (
      <div className="flex items-center gap-2 text-sm text-zinc-500" role="status">
        <Spinner />
        {pending.stage === "writing" ? "Writing the answer…" : "Searching your documents…"}
      </div>
    );
  }
  return (
    <div aria-busy="true">
      <Markdown
        text={pending.text}
        citations={pending.citations}
        onOpenCitation={open}
        className="prose-answer streaming-caret [&>*:last-child]:inline"
      />
    </div>
  );
}
