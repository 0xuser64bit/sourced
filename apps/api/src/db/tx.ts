import type pg from "pg";
import type { Db } from "./pool.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs `fn` in a transaction. */
export async function withTx<T>(pool: pg.Pool, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn` in a transaction scoped to one user. Row-level security policies on every
 * user-data table compare `user_id` with `app.user_id`, so inside `fn` the database
 * itself refuses to read or write another user's rows, even if a query forgets its
 * `WHERE user_id = ...`. `set_config(..., true)` scopes the setting to this transaction,
 * so it never leaks to the next request that reuses the pooled connection.
 */
export async function withUser<T>(
  pool: pg.Pool,
  userId: string,
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(userId)) throw new Error("withUser: invalid user id");
  return withTx(pool, async (db) => {
    await db.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return fn(db);
  });
}
