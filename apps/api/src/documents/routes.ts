import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import type { DeleteImpact } from "@sourced/shared";
import type { AppContext } from "../context.js";
import { withUser } from "../db/tx.js";
import { currentUser, idParam, requireUser } from "../http/middleware.js";
import { badRequest, notFound } from "../lib/errors.js";
import * as repo from "./repo.js";
import { deleteDocument, replaceDocument, uploadDocument } from "./service.js";

export function documentRoutes(ctx: AppContext): Router {
  const router = Router();
  const { pool, config } = ctx;
  router.use(requireUser);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 },
    defParamCharset: "utf8", // non-ASCII filenames
  }).single("file");

  const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: config.NODE_ENV === "test" ? 10_000 : 100,
    keyGenerator: (req) => req.user?.id ?? "anonymous",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Upload limit reached. Try again later." } },
  });

  const requireFile = (file: Express.Multer.File | undefined) => {
    if (!file) throw badRequest("Choose a file to upload.");
    return file;
  };

  router.get("/", async (req, res) => {
    const user = currentUser(req);
    const documents = await withUser(pool, user.id, (db) => repo.listDocuments(db, user.id));
    res.json({ documents });
  });

  router.post("/", uploadLimiter, upload, async (req, res) => {
    const user = currentUser(req);
    const keepBoth = req.query.onDuplicateName === "keep-both";
    const document = await uploadDocument(ctx, user.id, requireFile(req.file), { keepBoth });
    res.status(202).json({ document });
  });

  router.get("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const document = await withUser(pool, user.id, (db) => repo.getDocument(db, user.id, id));
    if (!document) throw notFound("That document");
    res.json({ document });
  });

  router.post("/:id/versions", uploadLimiter, upload, async (req, res) => {
    const user = currentUser(req);
    const document = await replaceDocument(ctx, user.id, idParam(req), requireFile(req.file));
    res.status(202).json({ document });
  });

  /** The original file, so a citation can open the source at the cited page. */
  router.get("/:id/file", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const file = await withUser(pool, user.id, (db) => repo.getDocumentFile(db, user.id, id));
    if (!file) throw notFound("That document");
    const inline = file.mimeType === "application/pdf" || file.mimeType.startsWith("text/");
    const contentType = file.mimeType.startsWith("text/")
      ? "text/plain; charset=utf-8"
      : file.mimeType;
    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Content-Disposition",
      `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    // Only our own pages may frame it. (A stricter CSP here breaks browsers' PDF viewers;
    // text is served as text/plain with nosniff, so it can't run as a page.)
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
    res.send(file.data);
  });

  router.get("/:id/delete-impact", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const impact = await withUser(pool, user.id, async (db) => {
      if (!(await repo.getDocument(db, user.id, id))) throw notFound("That document");
      return {
        answersToRedact: await repo.countCitingAnswers(db, user.id, id),
      } satisfies DeleteImpact;
    });
    res.json(impact);
  });

  router.delete("/:id", async (req, res) => {
    const user = currentUser(req);
    const result = await deleteDocument(ctx, user.id, idParam(req));
    res.json(result);
  });

  return router;
}
