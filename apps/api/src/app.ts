import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { authRoutes } from "./auth/routes.js";
import { conversationRoutes } from "./chat/routes.js";
import { ChatService } from "./chat/service.js";
import { documentRoutes } from "./documents/routes.js";
import type { AppContext } from "./context.js";
import { checkOrigin, errorHandler, loadUser } from "./http/middleware.js";
import { notFound } from "./lib/errors.js";

export function createApp(ctx: AppContext): express.Express {
  const app = express();

  // The web app proxies /api to us, so the client IP arrives in X-Forwarded-For from a
  // private address. Trust only that hop, which keeps per-IP rate limits per client.
  app.set("trust proxy", "loopback, uniquelocal");
  app.disable("x-powered-by");

  app.use(helmet());
  app.use(
    pinoHttp({
      logger: ctx.logger,
      // Method, path, status and timing only: no bodies, no query strings, no headers.
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: req.url.split("?")[0],
        }),
        res: (res: { statusCode: number }) => ({ status: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === "/api/health" },
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(checkOrigin(ctx.config.allowedOrigins));
  app.use(loadUser(ctx));

  app.get("/api/health", async (_req, res) => {
    await ctx.pool.query("SELECT 1");
    res.json({ ok: true, answering: ctx.llm !== null });
  });

  app.use("/api/auth", authRoutes(ctx));
  app.use("/api/documents", documentRoutes(ctx));
  app.use("/api/conversations", conversationRoutes(ctx, new ChatService(ctx, ctx.llm)));

  app.use("/api", () => {
    throw notFound("That endpoint");
  });
  app.use(errorHandler(ctx));
  return app;
}
