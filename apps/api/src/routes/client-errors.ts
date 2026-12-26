import { ClientErrorReport, redactInviteTokens } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { parse } from '../content/store.js';
import { ApiError } from '../errors.js';
import type { AuthPluginOptions } from '../plugins/auth.js';

/** Whole request body limit of `POST /api/client-errors` (413 `payload_too_large` above). */
export const CLIENT_ERROR_BODY_LIMIT = 16 * 1024;
/** Reports allowed per IP and per user in one window. */
export const CLIENT_ERROR_RATE_LIMIT = 20;
/** Rate limit window in ms. */
export const CLIENT_ERROR_WINDOW_MS = 60_000;
/** Reports allowed per process in one window, whoever sends them. */
export const CLIENT_ERROR_GLOBAL_LIMIT = 200;

const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i;

/** A fixed-window counter per key, in memory (one process; resets on restart). */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private lastSweep = 0;
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one hit for `key` at `now`; false when the key is over its limit in this window. */
  hit(key: string, now: number): boolean {
    // expired keys are dropped at most once per window
    if (now - this.lastSweep >= this.windowMs) {
      this.lastSweep = now;
      this.sweep(now);
    }
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= this.limit;
  }

  /** Keys currently tracked (tests). */
  get size(): number {
    return this.windows.size;
  }

  private sweep(now: number): void {
    for (const [key, w] of this.windows)
      if (now - w.start >= this.windowMs) this.windows.delete(key);
  }
}

export interface ClientErrorRouteOptions extends AuthPluginOptions {
  now: () => number;
  /** Reports per minute per process (default 200). */
  globalLimit?: number;
}

/**
 * `POST /api/client-errors` (public): a client error report (`ClientErrorReport`), logged at warn as
 * `{ clientError, userId?, ip }` and answered 204. A valid bearer token records the user's id; a
 * missing or invalid one is ignored (the report is still taken). At most 20 reports per minute per IP
 * and per user and 200 per process (429 `rate_limited`); invite tokens in route, message and stack
 * are redacted before logging; body at most 16 KB (413); unknown keys 400.
 */
export function registerClientErrorRoutes(
  app: FastifyInstance,
  opts: ClientErrorRouteOptions,
): void {
  const byIp = new FixedWindowLimiter(CLIENT_ERROR_RATE_LIMIT, CLIENT_ERROR_WINDOW_MS);
  const byUser = new FixedWindowLimiter(CLIENT_ERROR_RATE_LIMIT, CLIENT_ERROR_WINDOW_MS);
  const global = new FixedWindowLimiter(
    opts.globalLimit ?? CLIENT_ERROR_GLOBAL_LIMIT,
    CLIENT_ERROR_WINDOW_MS,
  );

  app.post(
    '/api/client-errors',
    { config: { public: true }, bodyLimit: CLIENT_ERROR_BODY_LIMIT },
    async (request, reply) => {
      const now = opts.now();
      if (!global.hit('all', now)) throw new ApiError(429, 'rate_limited');
      if (!byIp.hit(request.ip, now)) throw new ApiError(429, 'rate_limited');
      const report = parse(ClientErrorReport, request.body);
      let userId: string | undefined;
      const header = request.headers.authorization;
      const match = typeof header === 'string' ? BEARER.exec(header) : null;
      if (match?.[1]) {
        try {
          userId = (await opts.resolve(await opts.verify(match[1]))).id;
        } catch {
          // Reporting never fails on auth: the report is taken anonymously.
        }
      }
      if (userId !== undefined && !byUser.hit(userId, now)) throw new ApiError(429, 'rate_limited');
      const clientError: ClientErrorReport = {
        route: redactInviteTokens(report.route),
        message: redactInviteTokens(report.message),
        ...(report.stack === undefined ? {} : { stack: redactInviteTokens(report.stack) }),
        version: report.version,
        userAgent: report.userAgent,
      };
      request.log.warn(
        { clientError, ...(userId === undefined ? {} : { userId }), ip: request.ip },
        'client error',
      );
      return reply.code(204).send();
    },
  );
}
