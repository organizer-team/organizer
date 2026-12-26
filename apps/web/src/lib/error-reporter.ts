import { redactInviteTokens, type ClientErrorReport } from '@organizer/shared';

/** At most this many reports per page session (a page load). */
export const MAX_REPORTS_PER_SESSION = 10;

const LIMITS = { route: 500, message: 2000, stack: 8192, version: 64, userAgent: 500 } as const;

export interface ErrorReporterOptions {
  /** Sends one report (fire-and-forget: a rejection is swallowed). */
  send: (report: ClientErrorReport) => Promise<unknown>;
  version: string;
  /** The current route: the URL pathname only (never the query, hash or any content). */
  route: () => string;
  userAgent: () => string;
  max?: number;
}

export interface ErrorReporter {
  /** Reports an error unless the same message and stack were reported before or the cap is reached. */
  report(error: unknown): void;
}

function describe(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: `${error.name}: ${error.message}`,
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  if (typeof error === 'string') return { message: error };
  try {
    return { message: `Non-error value: ${JSON.stringify(error) ?? String(error)}` };
  } catch {
    return { message: 'Non-error value' };
  }
}

const cut = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

/**
 * Client error reports (`POST /api/client-errors`): only the route's pathname, the error's message
 * and stack, the version and the user agent are sent (no document content, no other state);
 * deduplicated by message + stack, at most `max` (default 10) per page session.
 */
export function createErrorReporter(options: ErrorReporterOptions): ErrorReporter {
  const max = options.max ?? MAX_REPORTS_PER_SESSION;
  const seen = new Set<string>();
  let sent = 0;
  return {
    report(error) {
      if (sent >= max) return;
      const described = describe(error);
      // invite tokens never leave the page (the route `/invite/<token>`, URLs in messages and stacks)
      const message = redactInviteTokens(described.message);
      const stack = described.stack === undefined ? undefined : redactInviteTokens(described.stack);
      const key = `${message}\n${stack ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      sent += 1;
      const report: ClientErrorReport = {
        route: cut(redactInviteTokens(options.route()), LIMITS.route),
        message: cut(message, LIMITS.message),
        ...(stack ? { stack: cut(stack, LIMITS.stack) } : {}),
        version: cut(options.version, LIMITS.version),
        userAgent: cut(options.userAgent(), LIMITS.userAgent),
      };
      try {
        void options.send(report).catch(() => undefined);
      } catch {
        // reporting must never throw
      }
    },
  };
}

/**
 * Listens to `error` and `unhandledrejection` on `target` (the window) and reports them. Returns the
 * function that removes the listeners.
 */
export function installGlobalErrorHandlers(reporter: ErrorReporter, target: Window): () => void {
  const onError = (e: ErrorEvent) => reporter.report(e.error ?? e.message);
  const onRejection = (e: PromiseRejectionEvent) => reporter.report(e.reason);
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

let current: ErrorReporter | null = null;

/** Sets the reporter used by `reportError` (the route error boundary); null turns reporting off. */
export function setErrorReporter(reporter: ErrorReporter | null): void {
  current = reporter;
}

/** Reports through the reporter set by `setErrorReporter`; nothing when none is set (tests). */
export function reportClientError(error: unknown): void {
  current?.report(error);
}
