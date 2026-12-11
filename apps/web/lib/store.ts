"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import {
  ACCEPTED_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  type Citation,
  type Conversation,
  type ConversationDetail,
  type DocumentInfo,
  type Message,
  type UploadConflict,
  type User,
} from "@sourced/shared";
import { ApiError, api } from "./api";
import { streamAnswer } from "./stream";

export interface PendingAnswer {
  question: string;
  /** Set once the server has saved the question. */
  saved: boolean;
  stage: "starting" | "searching" | "writing";
  text: string;
  citations: Citation[];
  abort: AbortController;
}

export interface Notice {
  id: number;
  kind: "error" | "info";
  text: string;
}

export interface PendingConflict {
  file: File;
  conflict: UploadConflict;
}

export interface AppState {
  user: User | null;
  /** null while loading. */
  documents: DocumentInfo[] | null;
  uploading: { key: string; name: string }[];
  conversations: Conversation[] | null;
  details: Record<string, ConversationDetail | undefined>;
  pending: Record<string, PendingAnswer | undefined>;
  activeId: string | null;
  /** Documents the next question is limited to; empty means all of them. */
  scope: string[];
  /** The citation open in the source panel. */
  source: Citation | null;
  conflicts: PendingConflict[];
  notices: Notice[];
  /** Panels shown as overlays on small screens. */
  overlay: "sidebar" | "documents" | null;
}

const initialState: AppState = {
  user: null,
  documents: null,
  uploading: [],
  conversations: null,
  details: {},
  pending: {},
  activeId: null,
  scope: [],
  source: null,
  conflicts: [],
  notices: [],
  overlay: null,
};

const POLL_MS = 1500;
const isWorking = (d: DocumentInfo) => d.status === "queued" || d.status === "processing";

function localMessage(role: Message["role"], content: string, status: Message["status"]): Message {
  return {
    id: `local-${crypto.randomUUID()}`,
    role,
    content,
    status,
    citations: [],
    createdAt: new Date().toISOString(),
  };
}

export class AppStore {
  private state: AppState = initialState;
  private readonly listeners = new Set<() => void>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeId = 0;
  private navigate: (path: string) => void = () => {};
  private disposed = false;

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
    const next = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  private setPending(id: string, update: (p: PendingAnswer) => Partial<PendingAnswer>) {
    this.set((s) => {
      const current = s.pending[id];
      return current ? { pending: { ...s.pending, [id]: { ...current, ...update(current) } } } : {};
    });
  }

  private setDetail(id: string, update: (d: ConversationDetail) => Partial<ConversationDetail>) {
    this.set((s) => {
      const current = s.details[id];
      return current ? { details: { ...s.details, [id]: { ...current, ...update(current) } } } : {};
    });
  }

  setNavigate(navigate: (path: string) => void) {
    this.navigate = navigate;
  }

  dispose() {
    this.disposed = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    for (const p of Object.values(this.state.pending)) p?.abort.abort();
  }

  // ---------------------------------------------------------------------------
  // Notices
  // ---------------------------------------------------------------------------

  notify(kind: Notice["kind"], text: string) {
    const id = ++this.noticeId;
    this.set((s) => ({ notices: [...s.notices.slice(-3), { id, kind, text }] }));
    setTimeout(() => this.dismissNotice(id), kind === "error" ? 8000 : 5000);
  }

  dismissNotice(id: number) {
    this.set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
  }

  private fail(err: unknown) {
    if ((err as Error).name === "AbortError") return;
    this.notify("error", err instanceof ApiError ? err.message : "Something went wrong.");
  }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  async init() {
    // React (in development) mounts, cleans up and mounts again: start fresh each time.
    this.disposed = false;
    await Promise.all([
      api
        .get<{ user: User }>("/api/auth/me")
        .then(({ user }) => this.set({ user }))
        .catch(() => {}),
      this.loadDocuments(),
      this.loadConversations(),
    ]);
  }

  async loadDocuments() {
    try {
      const { documents } = await api.get<{ documents: DocumentInfo[] }>("/api/documents");
      const before = new Map((this.state.documents ?? []).map((d) => [d.id, d]));
      this.set((s) => ({
        documents,
        // Forget documents that no longer exist in the search scope.
        scope: s.scope.filter((id) => documents.some((d) => d.id === id)),
      }));
      for (const doc of documents) {
        const prev = before.get(doc.id);
        if (prev && isWorking(prev) && doc.status === "failed") {
          this.notify("error", `Couldn't process “${doc.title}”: ${doc.error ?? "unknown error"}`);
        }
      }
    } catch (err) {
      this.fail(err);
    } finally {
      this.schedulePoll();
    }
  }

  /** Polls while any document is still being processed. */
  private schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    if (this.disposed || !this.state.documents?.some(isWorking)) return;
    this.pollTimer = setTimeout(() => void this.loadDocuments(), POLL_MS);
  }

  async loadConversations() {
    try {
      const { conversations } = await api.get<{ conversations: Conversation[] }>(
        "/api/conversations",
      );
      this.set({ conversations });
    } catch (err) {
      this.fail(err);
    }
  }

  async loadConversation(id: string, force = false) {
    if (!force && this.state.details[id]) return;
    try {
      const { conversation } = await api.get<{ conversation: ConversationDetail }>(
        `/api/conversations/${id}`,
      );
      if (this.state.pending[id]) return; // a running answer owns this conversation's state
      this.set((s) => ({ details: { ...s.details, [id]: conversation } }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        this.notify("info", "That conversation doesn't exist anymore.");
        this.navigate("/");
        return;
      }
      this.fail(err);
    }
  }

  setActive(id: string | null) {
    this.set({ activeId: id, overlay: null });
  }

  /** Cached answers may show stale sources after a delete or a new version: reload them. */
  private invalidateAnswers() {
    this.set((s) => ({
      details: Object.fromEntries(Object.entries(s.details).filter(([id]) => s.pending[id])),
    }));
    if (this.state.activeId) void this.loadConversation(this.state.activeId);
  }

  // ---------------------------------------------------------------------------
  // Asking
  // ---------------------------------------------------------------------------

  async ask(conversationId: string | null, question: string) {
    const content = question.trim();
    if (!content) return;
    let id = conversationId;
    if (id && this.state.pending[id]) return;

    if (!id) {
      try {
        const { conversation } = await api.post<{ conversation: Conversation }>(
          "/api/conversations",
        );
        id = conversation.id;
        this.set((s) => ({
          details: { ...s.details, [conversation.id]: { ...conversation, messages: [] } },
        }));
        this.navigate(`/c/${conversation.id}`);
      } catch (err) {
        this.fail(err);
        return;
      }
    }
    const conversationKey = id;
    const abort = new AbortController();
    this.set((s) => ({
      pending: {
        ...s.pending,
        [conversationKey]: {
          question: content,
          saved: false,
          stage: "starting",
          text: "",
          citations: [],
          abort,
        },
      },
    }));

    const { scope } = this.state;
    try {
      for await (const event of streamAnswer(
        conversationKey,
        { content, ...(scope.length ? { documentIds: scope } : {}) },
        abort.signal,
      )) {
        switch (event.type) {
          case "user_message":
            this.setDetail(conversationKey, (d) => ({ messages: [...d.messages, event.message] }));
            this.setPending(conversationKey, () => ({ saved: true }));
            break;
          case "status":
            this.setPending(conversationKey, () => ({ stage: event.stage }));
            break;
          case "text":
            this.setPending(conversationKey, (p) => ({ text: p.text + event.text }));
            break;
          case "citation":
            this.setPending(conversationKey, (p) => ({
              citations: [
                ...p.citations.filter((c) => c.number !== event.citation.number),
                event.citation,
              ],
            }));
            break;
          case "done":
            this.setDetail(conversationKey, (d) => ({
              ...event.conversation,
              messages: [...d.messages, event.message],
            }));
            this.set((s) => ({
              conversations: [
                event.conversation,
                ...(s.conversations ?? []).filter((c) => c.id !== event.conversation.id),
              ],
            }));
            break;
          case "error":
            this.notify("error", event.message);
            break;
        }
      }
    } catch (err) {
      const pending = this.state.pending[conversationKey];
      const messages: Message[] = [];
      if (!pending?.saved) messages.push(localMessage("user", content, "complete"));
      if (abort.signal.aborted) {
        messages.push(
          localMessage("assistant", "The answer was stopped before it finished.", "error"),
        );
      } else {
        const text =
          err instanceof ApiError ? err.message : "The answer couldn't be completed. Try again.";
        messages.push(localMessage("assistant", text, "error"));
      }
      this.setDetail(conversationKey, (d) => ({ messages: [...d.messages, ...messages] }));
    } finally {
      this.set((s) => ({ pending: { ...s.pending, [conversationKey]: undefined } }));
    }
  }

  stop(conversationId: string) {
    this.state.pending[conversationId]?.abort.abort();
  }

  async deleteConversation(id: string) {
    try {
      await api.delete(`/api/conversations/${id}`);
      this.set((s) => ({
        conversations: (s.conversations ?? []).filter((c) => c.id !== id),
        details: { ...s.details, [id]: undefined },
      }));
      if (this.state.activeId === id) this.navigate("/");
    } catch (err) {
      this.fail(err);
    }
  }

  setScope(scope: string[]) {
    this.set({ scope });
  }

  openSource(citation: Citation | null) {
    this.set({ source: citation });
  }

  setOverlay(overlay: AppState["overlay"]) {
    this.set({ overlay });
  }

  // ---------------------------------------------------------------------------
  // Documents
  // ---------------------------------------------------------------------------

  /** Checks type and size in the browser so obvious mistakes don't wait for an upload. */
  private precheck(file: File): string | null {
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
      return `“${file.name}” isn't supported. Upload PDF, Word (.docx), Markdown or text files.`;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return `“${file.name}” is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`;
    }
    if (file.size === 0) return `“${file.name}” is empty.`;
    return null;
  }

  private async send(path: string, file: File): Promise<DocumentInfo> {
    const key = crypto.randomUUID();
    this.set((s) => ({ uploading: [...s.uploading, { key, name: file.name }] }));
    try {
      const form = new FormData();
      form.append("file", file);
      const { document } = await api.post<{ document: DocumentInfo }>(path, form);
      this.set((s) => ({
        documents: [document, ...(s.documents ?? []).filter((d) => d.id !== document.id)],
      }));
      this.schedulePoll();
      return document;
    } finally {
      this.set((s) => ({ uploading: s.uploading.filter((u) => u.key !== key) }));
    }
  }

  async upload(files: File[]) {
    await Promise.all(
      files.map(async (file) => {
        const problem = this.precheck(file);
        if (problem) return this.notify("error", problem);
        try {
          await this.send("/api/documents", file);
        } catch (err) {
          if (err instanceof ApiError && err.code === "SAME_NAME") {
            const conflict = err.details as UploadConflict;
            this.set((s) => ({ conflicts: [...s.conflicts, { file, conflict }] }));
          } else if (err instanceof ApiError && err.code === "SAME_CONTENT") {
            this.notify("info", err.message);
          } else {
            this.fail(err);
          }
        }
      }),
    );
  }

  async resolveConflict(choice: "version" | "both" | "cancel") {
    const [first, ...rest] = this.state.conflicts;
    this.set({ conflicts: rest });
    if (!first || choice === "cancel") return;
    try {
      if (choice === "version") {
        await this.send(`/api/documents/${first.conflict.existing.id}/versions`, first.file);
        this.invalidateAnswers();
      } else {
        await this.send("/api/documents?onDuplicateName=keep-both", first.file);
      }
    } catch (err) {
      this.fail(err);
    }
  }

  async uploadVersion(doc: DocumentInfo, file: File) {
    const problem = this.precheck(file);
    if (problem) return this.notify("error", problem);
    try {
      await this.send(`/api/documents/${doc.id}/versions`, file);
      this.invalidateAnswers();
      this.notify(
        "info",
        `Uploaded a new version of “${doc.title}”. Answers will use it once it's ready.`,
      );
    } catch (err) {
      this.fail(err);
    }
  }

  async deleteDocument(doc: DocumentInfo): Promise<boolean> {
    try {
      const { redactedAnswers } = await api.delete<{ redactedAnswers: number }>(
        `/api/documents/${doc.id}`,
      );
      this.set((s) => ({
        documents: (s.documents ?? []).filter((d) => d.id !== doc.id),
        scope: s.scope.filter((id) => id !== doc.id),
        source: s.source?.documentId === doc.id ? null : s.source,
      }));
      if (redactedAnswers > 0) this.invalidateAnswers();
      this.notify(
        "info",
        `Deleted “${doc.title}”${redactedAnswers ? ` and ${redactedAnswers} answer${redactedAnswers === 1 ? "" : "s"} that cited it` : ""}.`,
      );
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Account
  // ---------------------------------------------------------------------------

  async logout() {
    await api.post("/api/auth/logout").catch(() => {});
    window.location.assign("/login");
  }

  /** Throws ApiError so the dialog can show "wrong password" next to the field. */
  async deleteAccount(password: string) {
    await api.delete("/api/auth/account", { password });
    window.location.assign("/signup?deleted=1");
  }
}

export const StoreContext = createContext<AppStore | null>(null);

export function useStore(): AppStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used inside <AppShell>");
  return store;
}

/** Subscribes to part of the state. The selector must return existing objects, not new ones. */
export function useApp<T>(selector: (s: AppState) => T): T {
  const store = useStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
