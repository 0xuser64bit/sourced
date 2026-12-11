import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from "express";
import multer from "multer";
import { z } from "zod";
import type { ApiErrorBody, User } from "@sourced/shared";
import { resolveSession } from "../auth/repo.js";
import type { Config } from "../config.js";
import type { AppContext } from "../context.js";
import { AppError, badRequest, forbidden, unauthorized } from "../lib/errors.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export const SESSION_COOKIE = "sourced_session";

export function sessionCookieOptions(config: Config): CookieOptions {
  return { httpOnly: true, sameSite: "lax", secure: config.cookieSecure, path: "/" };
}

/** Attaches `req.user` when the request carries a valid session cookie. */
export function loadUser(ctx: AppContext): RequestHandler {
  return async (req, res, next) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== "string" || token.length === 0) return next();
    if (token.length < 200) {
      req.user = (await resolveSession(ctx.pool, token, ctx.config.SESSION_TTL_DAYS)) ?? undefined;
    }
    // An expired or unknown session: drop the cookie so the browser stops sending it.
    if (!req.user) res.clearCookie(SESSION_COOKIE, sessionCookieOptions(ctx.config));
    next();
  };
}

export const requireUser: RequestHandler = (req, _res, next) => {
  next(req.user ? undefined : unauthorized());
};

/** Narrows `req.user` after `requireUser` has run. */
export function currentUser(req: Request): User {
  if (!req.user) throw unauthorized();
  return req.user;
}

/**
 * CSRF defence in depth on top of SameSite=Lax cookies: a browser request that changes
 * state must come from one of our own origins.
 */
export function checkOrigin(allowedOrigins: string[]): RequestHandler {
  const safe = new Set(["GET", "HEAD", "OPTIONS"]);
  return (req, _res, next) => {
    if (safe.has(req.method)) return next();
    const origin = req.get("origin");
    if (origin)
      return next(
        allowedOrigins.includes(origin) ? undefined : forbidden("Cross-origin request blocked."),
      );
    // No Origin header: not a modern browser form/fetch (e.g. curl), unless the browser says cross-site.
    return next(
      req.get("sec-fetch-site") === "cross-site"
        ? forbidden("Cross-site request blocked.")
        : undefined,
    );
  };
}

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "_";
      fields[key] ??= issue.message;
    }
    throw badRequest(Object.values(fields)[0] ?? "Invalid request.", { fields });
  }
  return result.data;
}

export const uuidParam = z.uuid({ error: "Invalid id." });

/** Route params are validated so a malformed id is a 404, never a database error. */
export function idParam(req: Request, name = "id"): string {
  const parsed = uuidParam.safeParse(req.params[name]);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "That was not found.");
  return parsed.data;
}

const sendError = (
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
) => {
  const body: ApiErrorBody = {
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
  res.status(status).json(body);
};

export function errorHandler(ctx: AppContext) {
  // Express recognises error handlers by their four parameters.
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof AppError) {
      return sendError(res, err.status, err.code, err.message, err.details);
    }
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return sendError(
          res,
          413,
          "FILE_TOO_LARGE",
          `Files can be up to ${ctx.config.MAX_UPLOAD_MB} MB.`,
        );
      }
      return sendError(res, 400, "BAD_UPLOAD", "Upload one file in the “file” field.");
    }
    const e = err as { type?: string; status?: number };
    if (e.type === "entity.too.large")
      return sendError(res, 413, "TOO_LARGE", "Request body too large.");
    if (e.type === "entity.parse.failed") return sendError(res, 400, "BAD_JSON", "Malformed JSON.");

    req.log?.error({ err }, "unhandled error");
    return sendError(res, 500, "INTERNAL", "Something went wrong on our side. Please try again.");
  };
}
