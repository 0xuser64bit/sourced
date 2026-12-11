import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import type { AppContext } from "./context.js";
import { assertRlsApplies, migrate } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { LocalEmbedder } from "./embeddings/local.js";
import { IngestWorker } from "./ingest/worker.js";
import { createLlm } from "./llm/create.js";
import { documentDescriber } from "./llm/describe.js";
import { logger } from "./lib/logger.js";

async function main() {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);

  if (config.REQUIRE_RLS) await assertRlsApplies(pool);
  const applied = await migrate(pool);
  if (applied.length > 0) logger.info({ applied }, "migrations applied");

  const embedder = new LocalEmbedder(config.EMBEDDING_MODEL, config.MODEL_CACHE_DIR);
  const llm = createLlm(config);
  if (config.llm) {
    logger.info({ provider: config.llm.provider, model: config.llm.model }, "answering enabled");
  } else {
    logger.warn(
      { provider: config.LLM_PROVIDER },
      "no API key for the model provider: uploads work, answering is disabled",
    );
  }

  const worker = new IngestWorker({
    pool,
    embedder,
    logger,
    maxPages: config.MAX_PAGES,
    pollMs: config.WORKER_POLL_MS,
    ...(llm ? { describe: documentDescriber(llm) } : {}),
  });

  const ctx: AppContext = {
    config,
    pool,
    logger,
    embedder,
    llm,
    notifyIngest: () => worker.wake(),
  };
  const app = createApp(ctx);
  const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, "api listening"));

  // Load the embedding model now (downloaded on first run) rather than on the first upload.
  const t0 = Date.now();
  embedder
    .ready()
    .then(() =>
      logger.info({ model: config.EMBEDDING_MODEL, ms: Date.now() - t0 }, "embedding model ready"),
    )
    .catch((err: unknown) => logger.error({ err }, "embedding model failed to load"));
  if (config.WORKER_ENABLED) worker.start();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    worker.stop();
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
