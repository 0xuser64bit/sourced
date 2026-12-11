import { createHash } from "node:crypto";
import path from "node:path";
import type { DocumentInfo, UploadConflict } from "@sourced/shared";
import type { AppContext } from "../context.js";
import { withUser } from "../db/tx.js";
import { MIME_TYPES, detectFileKind } from "../ingest/detect.js";
import { IngestError } from "../ingest/types.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import * as repo from "./repo.js";

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
}

/** Keeps the name a person recognises, minus paths and control characters. */
export function cleanFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/"));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);
  return cleaned || "Untitled";
}

const titleFrom = (filename: string) => filename.replace(/\.[a-z0-9]{1,5}$/i, "") || filename;

function prepareFile(file: UploadedFile): repo.NewFile {
  if (file.buffer.length === 0) throw badRequest("That file is empty.");
  const filename = cleanFilename(file.originalname);
  let kind;
  try {
    kind = detectFileKind(filename, file.buffer);
  } catch (err) {
    if (err instanceof IngestError) throw new AppError(415, "UNSUPPORTED_FILE", err.message);
    throw err;
  }
  return {
    title: titleFrom(filename),
    filename,
    mimeType: MIME_TYPES[kind],
    data: file.buffer,
    sha256: createHash("sha256").update(file.buffer).digest(),
  };
}

const conflictBody = (code: UploadConflict["code"], message: string, doc: DocumentInfo) =>
  conflict(code, message, { existing: { id: doc.id, title: doc.title, version: doc.version } });

/**
 * Adds a new document. If one with the same name already exists the caller gets a 409 and
 * decides: upload it as a new version of that document, or keep both.
 */
export async function uploadDocument(
  ctx: AppContext,
  userId: string,
  file: UploadedFile,
  opts: { keepBoth: boolean },
): Promise<DocumentInfo> {
  const prepared = prepareFile(file);
  const doc = await withUser(ctx.pool, userId, async (db) => {
    const dup = await repo.findDuplicate(db, userId, prepared.filename, prepared.sha256);
    if (dup.sameContent) {
      throw conflictBody(
        "SAME_CONTENT",
        `You've already uploaded this exact file as “${dup.sameContent.title}”.`,
        dup.sameContent,
      );
    }
    if (dup.sameName && !opts.keepBoth) {
      throw conflictBody(
        "SAME_NAME",
        `You already have a document named “${dup.sameName.filename}”. Is this a new version of it?`,
        dup.sameName,
      );
    }
    return repo.insertDocument(db, userId, prepared);
  });
  ctx.notifyIngest();
  return doc;
}

/** Replaces a document's file with a new version; the old version stops answering at once. */
export async function replaceDocument(
  ctx: AppContext,
  userId: string,
  documentId: string,
  file: UploadedFile,
): Promise<DocumentInfo> {
  const prepared = prepareFile(file);
  const doc = await withUser(ctx.pool, userId, async (db) => {
    const current = await repo.getDocument(db, userId, documentId, true);
    if (!current) throw notFound("That document");
    const dup = await repo.findDuplicate(db, userId, prepared.filename, prepared.sha256);
    if (dup.sameContent) {
      const message =
        dup.sameContent.id === documentId
          ? "This file is identical to the current version."
          : `This exact file is already uploaded as “${dup.sameContent.title}”.`;
      throw conflictBody("SAME_CONTENT", message, dup.sameContent);
    }
    return repo.replaceDocumentFile(db, userId, documentId, prepared);
  });
  ctx.notifyIngest();
  return doc;
}

export async function deleteDocument(ctx: AppContext, userId: string, documentId: string) {
  return withUser(ctx.pool, userId, async (db) => {
    if (!(await repo.getDocument(db, userId, documentId, true))) throw notFound("That document");
    return repo.deleteDocument(db, userId, documentId);
  });
}
