/**
 * The API contract shared by @sourced/api and @sourced/web.
 * Request bodies are zod schemas (validated on the server); responses are plain types.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const PASSWORD_MIN_LENGTH = 10;

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ error: "Enter a valid email address." }));

export const signupSchema = z.object({
  email,
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
    .max(200, "That password is too long."),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password.").max(200),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1).max(200),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"] as const;

export type DocumentStatus = "queued" | "processing" | "ready" | "failed";

export type DocumentWarningCode =
  "HIDDEN_TEXT_REMOVED" | "PAGES_WITHOUT_TEXT" | "POSSIBLE_PROMPT_INJECTION";

export interface DocumentWarning {
  code: DocumentWarningCode;
  message: string;
  pages?: number[];
}

export interface DocumentProgress {
  stage: "parsing" | "embedding" | "summarizing";
  done: number;
  total: number;
}

export interface DocumentOverview {
  summary: string;
  suggestedQuestions: string[];
}

export interface DocumentInfo {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** Increments every time a new version replaces the file. */
  version: number;
  status: DocumentStatus;
  error: string | null;
  pageCount: number | null;
  chunkCount: number;
  progress: DocumentProgress | null;
  warnings: DocumentWarning[];
  overview: DocumentOverview | null;
  createdAt: string;
  /** When the current version was uploaded. */
  versionCreatedAt: string;
}

/** Returned with 409 when an upload looks like an existing document. */
export interface UploadConflict {
  code: "SAME_NAME" | "SAME_CONTENT";
  message: string;
  existing: Pick<DocumentInfo, "id" | "title" | "version">;
}

export interface DeleteImpact {
  /** Stored answers that cited this document and will be removed with it. */
  answersToRedact: number;
}

// ---------------------------------------------------------------------------
// Conversations and answers
// ---------------------------------------------------------------------------

export const askSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Ask a question.")
    .max(4000, "Keep questions under 4,000 characters."),
  /** Limit the search to these documents. Omitted: all of the user's documents. */
  documentIds: z.array(z.uuid()).max(50).optional(),
});

export type AskInput = z.infer<typeof askSchema>;

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  /** The number shown to the user, starting at 1 within one answer. */
  number: number;
  documentId: string | null;
  documentTitle: string;
  /** Version of the document the cited text came from. */
  version: number;
  /** The document's version now, or null when the document has been deleted. */
  currentVersion: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  /** The exact passage the answer relies on, as returned by the citations API. */
  citedText: string;
  /** True when the cited text came from text that looks like instructions to an AI. */
  flagged: boolean;
  mimeType: string | null;
}

/**
 * complete:  an answer backed by at least one citation
 * not_found: the documents did not contain the answer (no citations)
 * error:     the answer could not be produced
 * redacted:  the answer used a document that was later deleted
 */
export type MessageStatus = "complete" | "not_found" | "error" | "redacted";

export interface Message {
  id: string;
  role: "user" | "assistant";
  /** Markdown. Assistant messages contain citation markers, see CITATION_MARKER_RE. */
  content: string;
  status: MessageStatus;
  citations: Citation[];
  createdAt: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

/** Citation markers inside answer text: ⟦c1⟧ refers to citation number 1. */
export const CITATION_MARKER_RE = /⟦c(\d+)⟧/g;
export const citationMarker = (n: number) => `⟦c${n}⟧`;
export const stripCitationMarkers = (text: string) =>
  text.replace(CITATION_MARKER_RE, "").replace(/[ \t]+$/gm, "");

/** Server-sent events streamed while an answer is produced. */
export type ChatEvent =
  | { type: "user_message"; message: Message }
  | { type: "status"; stage: "searching" | "writing" }
  | { type: "text"; text: string }
  | { type: "citation"; citation: Citation }
  | { type: "done"; message: Message; conversation: Conversation }
  | { type: "error"; message: string };

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
