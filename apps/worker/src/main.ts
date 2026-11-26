import { loadWorkerConfig } from '@shiplog/config';
import { isAppError } from '@shiplog/core';
import { assertGitVersion } from '@shiplog/git';
import { Redis } from 'ioredis';
import { createWorkerApp } from './app';
import { closeWorkerDeps, createWorkerDeps } from './deps';
import { createLogger } from './logger';

/** SIGTERM must end the process within 35 s (ARCHITECTURE §13, ROADMAP Task 7). */
const FORCE_EXIT_MS = 35_000;

async function main(): Promise<void> {
  let config: ReturnType<typeof loadWorkerConfig>;
  try {
    config = loadWorkerConfig(process.env);
  } catch (error) {
    // The logger needs the config; report every problem on stderr and exit.
    process.stderr.write(`${isAppError(error) ? error.message : String(error)}\n`);
    process.exit(1);
  }
  const logger = createLogger(config);
  const deps = createWorkerDeps(config, logger, process.env);
  const controller = new AbortController();
  await assertGitVersion(deps.git, { signal: controller.signal });

  // BullMQ blocks on Redis, which requires unlimited retries per request.
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  redis.on('error', (error) => logger.error({ err: error }, 'redis error'));
  const app = createWorkerApp(deps, { redis });

  // Signal handlers are registered before the app starts and before 'worker started' is logged.
  // Callers send a signal as soon as they see that line, so registering later leaves a window
  // where the default action kills the process instead of shutting it down cleanly.
  // `app.stop()` is idempotent, so a repeated signal does not stop things twice.
  let isStopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (isStopping) return;
    isStopping = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), FORCE_EXIT_MS).unref();
    try {
      await app.stop();
      await redis.quit();
      await closeWorkerDeps(deps);
      logger.info('worker stopped');
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  app.start();
  logger.info({ concurrency: config.workerConcurrency }, 'worker started');
}

main().catch((error: unknown) => {
  process.stderr.write(
    `worker failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
