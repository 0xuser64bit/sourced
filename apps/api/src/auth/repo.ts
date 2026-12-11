import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { User } from "@sourced/shared";

/** The users and sessions tables are not tenant data, so they are queried with the pool. */

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: Date;
}

export const toUser = (row: Pick<UserRow, "id" | "email" | "created_at">): User => ({
  id: row.id,
  email: row.email,
  createdAt: row.created_at.toISOString(),
});

export async function findUserByEmail(pool: pg.Pool, email: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    "SELECT id, email, password_hash, created_at FROM users WHERE lower(email) = lower($1)",
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(pool: pg.Pool, id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    "SELECT id, email, password_hash, created_at FROM users WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

/** Returns null when the email is already registered. */
export async function insertUser(
  pool: pg.Pool,
  email: string,
  passwordHash: string,
): Promise<UserRow | null> {
  try {
    const { rows } = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       RETURNING id, email, password_hash, created_at`,
      [email, passwordHash],
    );
    return rows[0] ?? null;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return null; // unique_violation
    throw err;
  }
}

/** Deletes the user; foreign keys cascade to every document, chunk, file and chat. */
export async function deleteUser(pool: pg.Pool, id: string): Promise<void> {
  await pool.query("DELETE FROM users WHERE id = $1", [id]);
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const hashToken = (token: string) => createHash("sha256").update(token).digest();

export async function createSession(
  pool: pg.Pool,
  userId: string,
  ttlDays: number,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, ttlDays],
  );
  return token;
}

/**
 * Resolves a session token to its user. Sliding expiry: an active session is extended,
 * but at most once an hour so that every request doesn't write to the database.
 */
export async function resolveSession(
  pool: pg.Pool,
  token: string,
  ttlDays: number,
): Promise<User | null> {
  const { rows } = await pool.query<UserRow & { last_seen_at: Date }>(
    `SELECT u.id, u.email, u.created_at, s.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return null;
  if (Date.now() - row.last_seen_at.getTime() > 60 * 60 * 1000) {
    await pool.query(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2)
        WHERE token_hash = $1`,
      [hashToken(token), ttlDays],
    );
  }
  return toUser(row);
}

export async function deleteSession(pool: pg.Pool, token: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}

export async function deleteExpiredSessions(pool: pg.Pool): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE expires_at <= now()");
}
