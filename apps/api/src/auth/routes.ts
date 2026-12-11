import { Router, type CookieOptions, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { deleteAccountSchema, loginSchema, signupSchema, type User } from "@sourced/shared";
import type { AppContext } from "../context.js";
import { conflict, unauthorized } from "../lib/errors.js";
import { SESSION_COOKIE, currentUser, parse, requireUser } from "../http/middleware.js";
import { burnPasswordCheck, hashPassword, verifyPassword } from "./password.js";
import {
  createSession,
  deleteSession,
  deleteUser,
  findUserByEmail,
  findUserById,
  insertUser,
  toUser,
} from "./repo.js";

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  const { config, pool } = ctx;

  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    path: "/",
  };

  const startSession = async (res: Response, user: User) => {
    const token = await createSession(pool, user.id, config.SESSION_TTL_DAYS);
    res.cookie(SESSION_COOKIE, token, {
      ...cookieOptions,
      maxAge: config.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  };

  // Brute-force protection for credential endpoints, per client IP.
  const credentialLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.NODE_ENV === "test" ? 10_000 : 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: { code: "RATE_LIMITED", message: "Too many attempts. Try again in a few minutes." },
    },
  });

  router.post("/signup", credentialLimiter, async (req, res) => {
    const { email, password } = parse(signupSchema, req.body);
    const row = await insertUser(pool, email, await hashPassword(password));
    if (!row)
      throw conflict("EMAIL_TAKEN", "An account with this email already exists. Try signing in.");
    const user = toUser(row);
    await startSession(res, user);
    res.status(201).json({ user });
  });

  router.post("/login", credentialLimiter, async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    const row = await findUserByEmail(pool, email);
    const ok = row
      ? await verifyPassword(password, row.password_hash)
      : (await burnPasswordCheck(password), false);
    if (!row || !ok) throw unauthorized("Email or password is incorrect.");
    const user = toUser(row);
    await startSession(res, user);
    res.json({ user });
  });

  router.post("/logout", async (req, res) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === "string") await deleteSession(pool, token);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get("/me", requireUser, (req, res) => {
    res.json({ user: currentUser(req) });
  });

  /** Deletes the account and, through cascading foreign keys, every piece of its data. */
  router.delete("/account", credentialLimiter, requireUser, async (req, res) => {
    const { password } = parse(deleteAccountSchema, req.body);
    const row = await findUserById(pool, currentUser(req).id);
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      throw unauthorized("Password is incorrect.");
    }
    await deleteUser(pool, row.id);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  return router;
}
