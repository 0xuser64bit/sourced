import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import type { AppContext } from "./context.js";
import { assertRlsApplies, migrate } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { logger } from "./lib/logger.js";

async function main() {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);

  if (config.REQUIRE_RLS) await assertRlsApplies(pool);
  const applied = await migrate(pool);
  if (applied.length > 0) logger.info({ applied }, "migrations applied");

  const ctx: AppContext = { config, pool, logger };
  const app = createApp(ctx);
  const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, "api listening"));

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    server.close();
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, "failed to start");
  process.exit(1);
});
