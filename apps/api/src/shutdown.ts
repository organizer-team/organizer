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
}

/**
 * On the first of `signals` (default SIGINT, SIGTERM): log at info, `await app.close()`, then exit 0
 * (exit 1 if close throws). A further signal while closing is ignored (logged at warn) and never calls
 * close again. The listeners are removed once close has settled, just before exit.
 */
export function registerShutdown(
  app: Pick<FastifyInstance, 'close' | 'log'>,
  options: ShutdownOptions = {},
): void {
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const proc: ProcessLike = options.processLike ?? process;
  let closing = false;

  const removeAll = (): void => {
    for (const signal of signals) proc.removeListener(signal, handler);
  };

  async function shutdown(signal: NodeJS.Signals): Promise<void> {
    app.log.info({ signal }, 'Shutting down');
    let code = 0;
    try {
      await app.close();
      app.log.info('Shutdown complete');
    } catch (err) {
      app.log.error({ err }, 'Shutdown failed');
      code = 1;
    }
    removeAll();
    exit(code);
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
