// Concept: graceful shutdown. `docker stop` sends SIGTERM, then kills the process after a grace period.
// Each service finishes its current work and closes connections before that happens.
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';

export function onShutdown(logger: Logger, close: () => Promise<void>): void {
  let closing = false;
  const handle = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 8_000).unref();
    close().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', handle);
  process.on('SIGINT', handle);
}

/** Waits, but returns early when the signal aborts. */
export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  await delay(ms, undefined, { signal }).catch(() => {});
}

/**
 * Runs a task until aborted. The task returns how long to wait before the next run.
 * A failure is logged once per outage and retried, so a dependency restart needs no process restart.
 */
export async function runLoop(
  name: string,
  signal: AbortSignal,
  logger: Logger,
  task: () => Promise<number>,
  retryMs = 1_000,
): Promise<void> {
  let failing = false;
  while (!signal.aborted) {
    let wait = retryMs;
    try {
      wait = await task();
      if (failing) logger.info({ loop: name }, 'loop recovered');
      failing = false;
    } catch (error) {
      if (!failing && !signal.aborted) logger.error({ loop: name, err: error }, 'loop failed, retrying');
      failing = true;
    }
    if (wait > 0) await sleep(wait, signal);
  }
}
