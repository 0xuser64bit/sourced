"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { setUnauthorizedHandler } from "@/lib/api";
import { AppStore, StoreContext, useApp, useStore } from "@/lib/store";
import { DocumentsPanel } from "./documents-panel";
import { AlertIcon, CheckIcon, XIcon } from "./icons";
import { Sidebar } from "./sidebar";
import { SourceDrawer } from "./source-drawer";
import { ConflictDialog, DropOverlay } from "./upload";

function Notices() {
  const store = useStore();
  const notices = useApp((s) => s.notices);
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          role={n.kind === "error" ? "alert" : "status"}
          className="pointer-events-auto flex max-w-lg items-start gap-2.5 rounded-xl bg-ink px-4 py-3 text-sm text-white shadow-2xl"
        >
          {n.kind === "error" ? (
            <AlertIcon size={16} className="mt-0.5 shrink-0 text-red-300" />
          ) : (
            <CheckIcon size={16} className="mt-0.5 shrink-0 text-emerald-300" />
          )}
          <span className="flex-1 leading-5">{n.text}</span>
          <button
            type="button"
            onClick={() => store.dismissNotice(n.id)}
            className="-m-1 rounded p-1 text-zinc-400 hover:text-white"
            aria-label="Dismiss"
          >
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Holds the client state shared by every page of the app: documents, chats, answers. */
export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [store] = useState(() => new AppStore());

  useEffect(() => {
    store.setNavigate((path) => router.push(path));
  }, [store, router]);

  useEffect(() => {
    setUnauthorizedHandler(() => window.location.assign("/login"));
    void store.init();
    return () => store.dispose();
  }, [store]);

  return (
    <StoreContext.Provider value={store}>
      <div className="flex h-dvh overflow-hidden">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col">{children}</main>
        <DocumentsPanel />
      </div>
      <SourceDrawer />
      <ConflictDialog />
      <DropOverlay />
      <Notices />
    </StoreContext.Provider>
  );
}
