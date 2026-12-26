import type { FastifyInstance } from 'fastify';

/** Minimal process surface used by registerShutdown; injectable for tests. */
export interface ProcessLike {
  on(event: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  removeListener(event: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
}

export interface ShutdownOptions {
  signals?: NodeJS.Signals[];
  exit?: (code: number) => void;
  processLike?: ProcessLike;
  /**
   * If `app.close()` has not settled within this many ms, log at error and exit 1 (default 20 000;
   * `SHUTDOWN_TIMEOUT_MS`). Keep it below the container's stop grace period (30 s).
   */
  timeoutMs?: number;
}

/** Default shutdown budget in ms (`SHUTDOWN_TIMEOUT_MS`). */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 20_000;

/**
 * On the first of `signals` (default SIGINT, SIGTERM): log at info, `await app.close()`, then exit 0
 * (exit 1 if close throws). A further signal while closing is ignored (logged at warn) and never calls
 * close again. The listeners are removed once close has settled, just before exit. If close has not
 * settled within `timeoutMs`, it logs at error and exits 1 (a later settle exits nothing more).
 */
export function registerShutdown(
  app: Pick<FastifyInstance, 'close' | 'log'>,
  options: ShutdownOptions = {},
): void {
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const proc: ProcessLike = options.processLike ?? process;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let closing = false;
  let exited = false;
  const exitOnce = (code: number): void => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  const removeAll = (): void => {
    for (const signal of signals) proc.removeListener(signal, handler);
  };

  async function shutdown(signal: NodeJS.Signals): Promise<void> {
    app.log.info({ signal }, 'Shutting down');
    const timer = setTimeout(() => {
      app.log.error({ timeoutMs }, 'Shutdown timed out; exiting');
      removeAll();
      exitOnce(1);
    }, timeoutMs);
    let code = 0;
    try {
      await app.close();
      app.log.info('Shutdown complete');
    } catch (err) {
      app.log.error({ err }, 'Shutdown failed');
      code = 1;
    }
    clearTimeout(timer);
    removeAll();
    exitOnce(code);
  }

  function handler(signal: NodeJS.Signals): void {
    if (closing) {
      app.log.warn({ signal }, 'Shutdown already in progress; signal ignored');
      return;
    }
    closing = true;
    void shutdown(signal);
  }

  for (const signal of signals) proc.on(signal, handler);
}
