"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Conversation } from "@sourced/shared";
import { ApiError } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useApp, useStore } from "@/lib/store";
import { Button, Dialog } from "./dialog";
import { ChatIcon, Logo, LogoutIcon, PlusIcon, Spinner, TrashIcon, XIcon } from "./icons";

function DeleteAccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useStore();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setError(null);
    }
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} title="Delete your account?">
      <form
        className="px-5 py-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await store.deleteAccount(password);
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Something went wrong.");
            setBusy(false);
          }
        }}
      >
        <p className="text-sm leading-6 text-zinc-600">
          Your account, every document and file, their search index, and all conversations are
          permanently deleted. This can&apos;t be undone.
        </p>
        <label htmlFor="confirm-password" className="mt-4 block text-sm font-medium text-zinc-800">
          Enter your password to confirm
        </label>
        <input
          id="confirm-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1.5 h-10 w-full rounded-lg border border-zinc-300 px-3 text-sm outline-none focus:border-zinc-500"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "confirm-password-error" : undefined}
        />
        {error && (
          <p id="confirm-password-error" className="mt-1.5 text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={busy || !password}>
            {busy && <Spinner size={14} />}
            Delete everything
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ConversationItem({
  conversation,
  active,
}: {
  conversation: Conversation;
  active: boolean;
}) {
  const store = useStore();
  const streaming = useApp((s) => Boolean(s.pending[conversation.id]));
  return (
    <li className="group relative">
      <Link
        href={`/c/${conversation.id}`}
        aria-current={active ? "page" : undefined}
        className={`flex items-center gap-2 rounded-lg py-2 pr-8 pl-2.5 text-sm transition ${
          active ? "bg-zinc-200/70 text-zinc-900" : "text-zinc-700 hover:bg-zinc-100"
        }`}
      >
        {streaming ? <Spinner size={12} className="shrink-0 text-zinc-500" /> : null}
        <span className="min-w-0 flex-1 truncate">{conversation.title}</span>
        <span className="shrink-0 text-[11px] text-zinc-400 group-hover:hidden">
          {timeAgo(conversation.updatedAt).replace(" ago", "")}
        </span>
      </Link>
      <button
        type="button"
        onClick={() => void store.deleteConversation(conversation.id)}
        className="absolute top-1/2 right-1.5 hidden -translate-y-1/2 rounded-md p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 group-hover:block focus-visible:block"
        aria-label={`Delete conversation “${conversation.title}”`}
      >
        <TrashIcon size={14} />
      </button>
    </li>
  );
}

function AccountMenu() {
  const store = useStore();
  const user = useApp((s) => s.user);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <div ref={ref} className="relative border-t border-zinc-200 p-2">
      {open && (
        <div className="absolute right-2 bottom-full left-2 mb-1 rounded-xl border border-zinc-200 bg-white p-1 shadow-xl">
          <button
            type="button"
            onClick={() => void store.logout()}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-zinc-50"
          >
            <LogoutIcon size={15} /> Log out
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setDeleting(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-red-600 hover:bg-red-50"
          >
            <TrashIcon size={15} /> Delete account…
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-zinc-100"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700 uppercase">
          {user?.email[0] ?? "·"}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-zinc-700">{user?.email ?? ""}</span>
      </button>
      <DeleteAccountDialog open={deleting} onClose={() => setDeleting(false)} />
    </div>
  );
}

export function Sidebar() {
  const store = useStore();
  const conversations = useApp((s) => s.conversations);
  const activeId = useApp((s) => s.activeId);
  const open = useApp((s) => s.overlay === "sidebar");

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-30 bg-zinc-900/20 md:hidden"
          onClick={() => store.setOverlay(null)}
        />
      )}
      <nav
        aria-label="Conversations"
        className={`${open ? "fixed inset-y-0 left-0 z-40 flex shadow-2xl" : "hidden"} w-64 max-w-[85vw] shrink-0 flex-col border-r border-zinc-200 bg-zinc-50 md:static md:flex md:shadow-none`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between px-4">
          <Link
            href="/"
            className="flex items-center gap-2 font-semibold tracking-tight text-zinc-900"
          >
            <Logo />
            Sourced
          </Link>
          <button
            type="button"
            className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-200 md:hidden"
            onClick={() => store.setOverlay(null)}
            aria-label="Close conversations"
          >
            <XIcon size={16} />
          </button>
        </div>
        <div className="px-2">
          <Link
            href="/"
            className="flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-800 shadow-xs hover:bg-zinc-50"
          >
            <PlusIcon size={15} /> New chat
          </Link>
        </div>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          <h3 className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">
            Chats
          </h3>
          {conversations === null ? (
            <div className="flex justify-center p-4 text-zinc-400">
              <Spinner />
            </div>
          ) : conversations.length === 0 ? (
            <p className="flex items-center gap-2 px-2.5 py-2 text-sm text-zinc-400">
              <ChatIcon size={14} /> No chats yet
            </p>
          ) : (
            <ul className="space-y-0.5">
              {conversations.map((c) => (
                <ConversationItem key={c.id} conversation={c} active={c.id === activeId} />
              ))}
            </ul>
          )}
        </div>
        <AccountMenu />
      </nav>
    </>
  );
}
