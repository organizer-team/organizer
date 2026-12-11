import type { StreamMessage } from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { LiveRegistry, Subscriber } from '../live/registry.js';
import { formatComment, formatMessage, SSE_HEADERS } from '../live/sse.js';
import { currentUser } from './me.js';

/** Largest delay setTimeout accepts (about 24.8 days); longer delays are capped. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export interface StreamTimers {
  heartbeat: NodeJS.Timeout;
  expiry: NodeJS.Timeout;
}

/** Lifetime of a stream whose token has no `exp` (1 h). */
export const DEFAULT_MAX_STREAM_MS = 60 * 60 * 1000;

/**
 * Starts the heartbeat (`ping()` every `heartbeatMs`) and a timer that calls `expire()` at the token's
 * `expSec` (immediately if past), or after `maxStreamMs` when the token has no `exp`; capped at
 * 2^31-1 ms. Returns the timers to clear.
 */
export function startStreamTimers(opts: {
  heartbeatMs: number;
  expSec: number | null;
  maxStreamMs?: number;
  now?: () => number;
  ping: () => void;
  expire: () => void;
}): StreamTimers {
  const heartbeat = setInterval(opts.ping, opts.heartbeatMs);
  const delay =
    opts.expSec === null
      ? (opts.maxStreamMs ?? DEFAULT_MAX_STREAM_MS)
      : Math.max(0, opts.expSec * 1000 - (opts.now ?? Date.now)());
  const expiry = setTimeout(opts.expire, Math.min(delay, MAX_TIMEOUT_MS));
  return { heartbeat, expiry };
}

export function clearStreamTimers(t: StreamTimers): void {
  clearInterval(t.heartbeat);
  clearTimeout(t.expiry);
}

/**
 * `GET /api/stream`: Server-Sent Events with change notifications of the caller's spaces (see
 * CLAUDE.md, Live updates). Auth only through the Authorization header (the auth plugin).
 */
export function registerStreamRoutes(
  app: FastifyInstance,
  registry: LiveRegistry,
  opts: { heartbeatMs?: number; maxStreamMs?: number } = {},
): void {
  const heartbeatMs = opts.heartbeatMs ?? 25_000;
  app.get('/api/stream', async (request, reply) => {
    const me = currentUser(request);
    const res = reply.raw;
    let open = false;
    let finished = false;
    const state: { timers?: StreamTimers } = {};
    const write = (chunk: string) => {
      if (open && !res.writableEnded && !res.destroyed) res.write(chunk);
    };
    // Throws 429 before anything else happens.
    const sub: Subscriber = registry.add(me.id, {
      send: (message: StreamMessage) => write(formatMessage(message)),
      end: () => finish(),
    });
    function finish(): void {
      if (finished) return;
      finished = true;
      registry.remove(sub);
      if (state.timers) clearStreamTimers(state.timers);
      if (open && !res.writableEnded) res.end();
    }
    // Before any await: a client that goes away during the load is cleaned up.
    res.on('close', finish);
    try {
      // Queued with the notifications, so no revocation can slip between the load and the routing.
      await registry.attach(sub);
    } catch (err) {
      finish();
      throw err;
    }
    if (finished || res.destroyed || registry.isClosed) {
      finish();
      reply.hijack();
      if (!res.destroyed) res.destroy();
      return;
    }
    reply.hijack();
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders();
    open = true;
    sub.send({ type: 'ready' });
    state.timers = startStreamTimers({
      heartbeatMs,
      expSec: request.tokenExp,
      maxStreamMs: opts.maxStreamMs,
      ping: () => write(formatComment('ping')),
      expire: () => {
        sub.send({ type: 'token_expired' });
        finish();
      },
    });
  });
}
