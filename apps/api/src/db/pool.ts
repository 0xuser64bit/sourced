import pg from "pg";

export type Db = pg.PoolClient;

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString, max: 10 });
  pool.on("error", () => {
    // An idle client lost its connection; pg will replace it. Nothing to do here,
    // but without a listener the error would crash the process.
  });
  return pool;
}

/** Formats an embedding for a `$1::vector` parameter. */
export const toVector = (embedding: ArrayLike<number>): string =>
  `[${Array.from(embedding, (v) => (Number.isFinite(v) ? v : 0)).join(",")}]`;
