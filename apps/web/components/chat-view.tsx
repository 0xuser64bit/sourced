"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocumentInfo, Message } from "@sourced/shared";
import { useApp, useStore } from "@/lib/store";
import { AnswerMessage, PendingAnswerView, UserMessage } from "./answer";
import { ArrowUpIcon, LibraryIcon, MenuIcon, ShieldIcon, StopIcon } from "./icons";
import { ScopePicker } from "./scope-picker";
import { UploadButton } from "./upload";

function Composer({
  conversationId,
  readyCount,
  hasDocuments,
}: {
  conversationId: string | null;
  readyCount: number;
  hasDocuments: boolean;
}) {
  const store = useStore();
  const pending = useApp((s) => (conversationId ? s.pending[conversationId] : undefined));
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  useEffect(() => {
    ref.current?.focus();
  }, [conversationId]);

  const disabled = readyCount === 0;
  const submit = () => {
    if (!draft.trim() || pending || disabled) return;
    void store.ask(conversationId, draft);
    setDraft("");
  };

  return (
    <div className="border-t border-zinc-100 bg-white px-4 pt-3 pb-4">
      <form
        className="mx-auto max-w-3xl"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-end gap-2 rounded-2xl border border-zinc-200 bg-white p-2 shadow-sm transition focus-within:border-zinc-400">
          <label htmlFor="question" className="sr-only">
            Question
          </label>
          <textarea
            id="question"
            ref={ref}
            rows={1}
            value={draft}
            maxLength={4000}
            disabled={disabled}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={
              disabled
                ? hasDocuments
                  ? "Your documents are still being processed…"
                  : "Upload a document to start asking questions"
                : "Ask a question about your documents"
            }
            className="max-h-[200px] min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] leading-6 outline-none placeholder:text-zinc-400 disabled:cursor-not-allowed"
          />
          {pending && conversationId ? (
            <button
              type="button"
              onClick={() => store.stop(conversationId)}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
              aria-label="Stop the answer"
            >
              <StopIcon size={16} />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!draft.trim() || disabled}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-ink text-white transition hover:bg-zinc-700 disabled:bg-zinc-200 disabled:text-zinc-400"
              aria-label="Ask"
            >
              <ArrowUpIcon size={18} />
            </button>
          )}
        </div>
        <p className="mt-2 flex items-center justify-center gap-1.5 text-center text-xs text-zinc-400">
          <ShieldIcon size={12} />
          Answers come only from your documents, with a source for every claim.
        </p>
      </form>
    </div>
  );
}

function Intro({ documents }: { documents: DocumentInfo[] | null }) {
  const store = useStore();
  const activeId = useApp((s) => s.activeId);

  const suggestions = useMemo(() => {
    const ready = (documents ?? []).filter((d) => d.status === "ready" && d.overview);
    const out: { question: string; title: string }[] = [];
    // One question per document first, then fill up.
    for (let round = 0; round < 3 && out.length < 4; round++) {
      for (const d of ready) {
        const q = d.overview!.suggestedQuestions[round];
        if (q && out.length < 4 && !out.some((o) => o.question === q)) {
          out.push({ question: q, title: d.title });
        }
      }
    }
    return out;
  }, [documents]);

  if (documents === null) return null;

  if (documents.length === 0) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center px-6 pt-[12vh] text-center">
        <div className="rounded-2xl bg-mark-soft p-3 text-amber-700">
          <LibraryIcon size={28} />
        </div>
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-zinc-900">
          Ask your documents. See the source.
        </h1>
        <p className="mt-3 text-[15px] leading-7 text-zinc-600">
          Upload contracts, reports or policies. Sourced answers only from what they say, and every
          claim links to the exact passage it came from. If the answer isn&apos;t in your documents,
          it tells you.
        </p>
        <div className="mt-7">
          <UploadButton variant="primary" label="Upload documents" />
        </div>
        <p className="mt-3 text-xs text-zinc-500">
          PDF, Word, Markdown or text · up to 25 MB · or drop files anywhere
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-6 pt-[14vh]">
      <h1 className="text-center text-2xl font-semibold tracking-tight text-zinc-900">
        What would you like to know?
      </h1>
      {suggestions.length > 0 && (
        <div className="mt-8 grid gap-2 sm:grid-cols-2">
          {suggestions.map((s) => (
            <button
              key={`${s.title}:${s.question}`}
              type="button"
              onClick={() => void store.ask(activeId, s.question)}
              className="rounded-xl border border-zinc-200 p-3 text-left transition hover:border-zinc-300 hover:bg-zinc-50"
            >
              <span className="block text-sm leading-5 text-zinc-800">{s.question}</span>
              <span className="mt-1 block truncate text-xs text-zinc-500">{s.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function previousQuestion(messages: Message[], index: number): string | null {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") return messages[i]!.content;
  }
  return null;
}

export function ChatView({ conversationId }: { conversationId: string | null }) {
  const store = useStore();
  const detail = useApp((s) => (conversationId ? s.details[conversationId] : undefined));
  const pending = useApp((s) => (conversationId ? s.pending[conversationId] : undefined));
  const documents = useApp((s) => s.documents);
  const docCount = documents?.length ?? 0;
  const readyCount = useMemo(
    () => (documents ?? []).filter((d) => d.status === "ready").length,
    [documents],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    store.setActive(conversationId);
    if (conversationId) void store.loadConversation(conversationId);
    stickToBottom.current = true;
  }, [store, conversationId]);

  // Follow the answer as it streams, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [detail?.messages.length, pending?.text, pending?.stage, conversationId]);

  const messages = detail?.messages ?? [];
  const showIntro = !conversationId || (detail && messages.length === 0 && !pending);
  const title = conversationId ? (detail?.title ?? "") : "New chat";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-zinc-100 px-3 sm:px-4">
        <button
          type="button"
          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 md:hidden"
          onClick={() => store.setOverlay("sidebar")}
          aria-label="Show conversations"
        >
          <MenuIcon size={18} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800">{title}</h2>
        <ScopePicker />
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] whitespace-nowrap text-zinc-600 hover:bg-zinc-100 xl:hidden"
          onClick={() => store.setOverlay("documents")}
          aria-label={`Documents (${docCount})`}
        >
          <LibraryIcon size={15} />
          <span className="hidden sm:inline">Documents</span>
          {docCount ? <span className="tabular-nums">{docCount}</span> : null}
        </button>
      </header>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        {showIntro ? (
          <Intro documents={documents} />
        ) : (
          <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 sm:px-6">
            {messages.map((m, i) =>
              m.role === "user" ? (
                <UserMessage key={m.id} content={m.content} />
              ) : (
                <AnswerMessage
                  key={m.id}
                  message={m}
                  onRetry={(() => {
                    const q = previousQuestion(messages, i);
                    return q && !pending && conversationId
                      ? () => void store.ask(conversationId, q)
                      : undefined;
                  })()}
                />
              ),
            )}
            {pending && (
              <>
                {!pending.saved && <UserMessage content={pending.question} />}
                <PendingAnswerView pending={pending} />
              </>
            )}
          </div>
        )}
      </div>

      <Composer
        conversationId={conversationId}
        readyCount={readyCount}
        hasDocuments={docCount > 0}
      />
    </div>
  );
}
