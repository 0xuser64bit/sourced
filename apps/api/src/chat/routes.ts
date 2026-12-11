import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { askSchema, type ChatEvent } from "@sourced/shared";
import type { AppContext } from "../context.js";
import { withUser } from "../db/tx.js";
import { currentUser, idParam, parse, requireUser } from "../http/middleware.js";
import { notFound } from "../lib/errors.js";
import * as repo from "./repo.js";
import type { ChatService } from "./service.js";

const askBody = askSchema.extend({
  documentIds: z.array(z.uuid()).max(50).optional(),
});

export function conversationRoutes(ctx: AppContext, chat: ChatService): Router {
  const router = Router();
  const { pool, config } = ctx;
  router.use(requireUser);

  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.NODE_ENV === "test" ? 10_000 : 20,
    keyGenerator: (req) => req.user?.id ?? "anonymous",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: {
        code: "RATE_LIMITED",
        message: "You're asking very quickly. Wait a moment and try again.",
      },
    },
  });

  router.get("/", async (req, res) => {
    const user = currentUser(req);
    const conversations = await withUser(pool, user.id, (db) =>
      repo.listConversations(db, user.id),
    );
    res.json({ conversations });
  });

  router.post("/", async (req, res) => {
    const user = currentUser(req);
    const conversation = await withUser(pool, user.id, (db) =>
      repo.createConversation(db, user.id),
    );
    res.status(201).json({ conversation });
  });

  router.get("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const conversation = await withUser(pool, user.id, (db) =>
      repo.getConversationDetail(db, user.id, id),
    );
    if (!conversation) throw notFound("That conversation");
    res.json({ conversation });
  });

  router.delete("/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const deleted = await withUser(pool, user.id, (db) => repo.deleteConversation(db, user.id, id));
    if (!deleted) throw notFound("That conversation");
    res.status(204).end();
  });

  /** Asks a question; the answer streams back as server-sent events (see ChatEvent). */
  router.post("/:id/messages", askLimiter, async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req);
    const { content, documentIds } = parse(askBody, req.body);
    await chat.assertCanAsk(user.id, id); // errors here are still normal JSON responses

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    const send = (event: ChatEvent) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const heartbeat = setInterval(
      () => !res.writableEnded && res.write(": keep-alive\n\n"),
      15_000,
    );

    try {
      await chat.ask({
        userId: user.id,
        conversationId: id,
        question: content,
        documentIds,
        signal: abort.signal,
        emit: send,
      });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  return router;
}
