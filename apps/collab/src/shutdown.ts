/** Minimal process surface used by registerShutdown; injectable for tests. */
export interface ProcessLike {
  on(event: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
}

export interface ShutdownLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ShutdownOptions {
  log: ShutdownLogger;
  /** Default 20 000 ms (`SHUTDOWN_TIMEOUT_MS`); keep it below the container's stop grace period (30 s). */
  timeoutMs: number;
  signals?: NodeJS.Signals[];
  exit?: (code: number) => void;
  processLike?: ProcessLike;
}

/**
 * On the first of `signals` (default SIGINT, SIGTERM): `shutdown()`, then exit 0 (exit 1 if it
 * rejects). A further signal while shutting down is ignored (logged at warn). If the shutdown has not
 * settled within `timeoutMs`, it logs at error and exits 1; a later settle exits nothing more.
 */
export function registerShutdown(shutdown: () => Promise<void>, options: ShutdownOptions): void {
  const { log, timeoutMs } = options;
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const proc: ProcessLike = options.processLike ?? process;
  let closing = false;
  let exited = false;
  const exitOnce = (code: number): void => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  const onSignal = (signal: NodeJS.Signals): void => {
    if (closing) {
      log.warn({ signal }, 'Shutdown already in progress; signal ignored');
      return;
    }
    closing = true;
    log.info({ signal }, 'Shutting down');
    const timer = setTimeout(() => {
      log.error({ timeoutMs }, 'Shutdown timed out; exiting');
      exitOnce(1);
    }, timeoutMs);
    shutdown().then(
      () => {
        clearTimeout(timer);
        exitOnce(0);
      },
      (err: unknown) => {
        clearTimeout(timer);
        log.error({ err }, 'Shutdown failed');
        exitOnce(1);
      },
    );
  };
  for (const signal of signals) proc.on(signal, onSignal);
}
