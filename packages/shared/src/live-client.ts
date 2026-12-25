import { StreamMessage } from './live.js';

/**
 * Client of `GET /api/stream` (Server-Sent Events, ADR-017) over `fetch`, because `EventSource` cannot
 * send the `Authorization` header. No DOM or React types: `fetch`, the token source and the timers are
 * injected or global, so the web and the Expo app share it and it runs in tests without a browser.
 *
 * - Each connect asks `getToken()`; a 401 or a `token_expired` message calls `refresh(token)` and
 *   reconnects at once with the new token (no backoff, no failure, the status unchanged); at most one
 *   such immediate retry until the next `ready`, then the normal backoff. The end of the stream after
 *   `token_expired` is not a failure. A refresh that does not settle within `refreshTimeoutMs`
 *   (default 15 s) counts as failed: the normal backoff and retries go on.
 * - `data:` lines are parsed into `StreamMessage` (unknown messages are ignored) and given to
 *   `onMessage`; comment lines (`: ping`) only count as a sign of life.
 * - `ready` → status `connected`; every `ready` after the first one and every `resync` call
 *   `onReconnect` (refetch the visible screens).
 * - No byte for `heartbeatTimeoutMs` (the server pings every 25 s) → the connection is dropped and
 *   opened again.
 * - A dropped or refused connection is retried with backoff (`backoffMs` doubling to `maxBackoffMs`);
 *   while the stream is down `onPoll` is called every `pollIntervalMs` (the client's polling fallback).
 * - Status: `connecting` (first attempt), `connected`, `reconnecting` (down, retrying), `offline`
 *   (down for `offlineAfterFailures` attempts in a row, or no token).
 */

export type LiveStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

/** The parts of a stream reader the client uses (WHATWG `ReadableStreamDefaultReader<Uint8Array>`). */
export interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

export interface StreamResponseLike {
  status: number;
  body: { getReader(): ByteReader } | null;
}

export type StreamFetch = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string> },
) => Promise<StreamResponseLike>;

export interface LiveClientOptions {
  /** Full URL of the stream, e.g. `https://api.example.com/api/stream`. */
  url: string;
  getToken: () => Promise<string | null> | string | null;
  /** The platform's single refresher (as in `createApiClient`): the new token or null. */
  refresh: (staleToken: string | null) => Promise<string | null>;
  fetch: StreamFetch;
  onMessage?: (message: StreamMessage) => void;
  /** Refetch the visible screens (after a reconnect, on `resync`). */
  onReconnect?: () => void;
  /** Poll the visible screens (every `pollIntervalMs` while the stream is down). */
  onPoll?: () => void;
  onStatus?: (status: LiveStatus) => void;
  heartbeatTimeoutMs?: number;
  /** A token refresh that has not settled after this long counts as failed (default 15 s). */
  refreshTimeoutMs?: number;
  pollIntervalMs?: number;
  backoffMs?: number;
  maxBackoffMs?: number;
  offlineAfterFailures?: number;
}

export interface LiveClient {
  start(): void;
  stop(): void;
  readonly status: LiveStatus;
}

// Timers are global in browsers, Node and React Native; the package has no DOM or Node types.
type Timer = unknown;
declare function setTimeout(callback: () => void, ms: number): Timer;
declare function clearTimeout(timer: Timer): void;
declare function setInterval(callback: () => void, ms: number): Timer;
declare function clearInterval(timer: Timer): void;

interface Decoder {
  decode(input?: Uint8Array, options?: { stream: boolean }): string;
}

function newDecoder(): Decoder {
  const Ctor = (globalThis as unknown as { TextDecoder: new () => Decoder }).TextDecoder;
  return new Ctor();
}

/** Splits SSE text into messages; returns the `data` of each complete message and the remainder. */
export function parseSseChunk(buffer: string): { data: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const data: string[] = [];
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''));
    if (lines.length > 0) data.push(lines.join('\n'));
  }
  return { data, rest };
}

export function createLiveClient(opts: LiveClientOptions): LiveClient {
  const heartbeatTimeout = opts.heartbeatTimeoutMs ?? 45_000;
  const pollInterval = opts.pollIntervalMs ?? 30_000;
  const refreshTimeout = opts.refreshTimeoutMs ?? 15_000;
  const baseBackoff = opts.backoffMs ?? 1_000;
  const maxBackoff = opts.maxBackoffMs ?? 30_000;
  const offlineAfter = opts.offlineAfterFailures ?? 3;

  let running = false;
  let status: LiveStatus = 'offline';
  /** Increments per connection; callbacks of an older one are ignored. */
  let generation = 0;
  let reader: ByteReader | null = null;
  let failures = 0;
  let readyCount = 0;
  let heartbeatTimer: Timer | null = null;
  let retryTimer: Timer | null = null;
  let pollTimer: Timer | null = null;

  function setStatus(next: LiveStatus) {
    if (next === status) return;
    status = next;
    opts.onStatus?.(next);
  }

  function startPolling() {
    if (pollTimer === null && opts.onPoll)
      pollTimer = setInterval(() => opts.onPoll?.(), pollInterval);
  }
  function stopPolling() {
    if (pollTimer !== null) clearInterval(pollTimer);
    pollTimer = null;
  }
  function clearHeartbeat() {
    if (heartbeatTimer !== null) clearTimeout(heartbeatTimer);
    heartbeatTimer = null;
  }

  function closeReader() {
    clearHeartbeat();
    const r = reader;
    reader = null;
    if (r) r.cancel().catch(() => undefined);
  }

  /** The connection is down: retry later (`immediate`: at once, e.g. with a fresh token). */
  function down(gen: number, immediate = false) {
    if (gen !== generation || !running) return;
    generation += 1;
    closeReader();
    startPolling();
    if (immediate) {
      // a fresh token: no failure, the status stays (no "reconnecting" flash)
      void connect(null);
      return;
    }
    failures += 1;
    setStatus(failures >= offlineAfter ? 'offline' : 'reconnecting');
    const delay = Math.min(baseBackoff * 2 ** (failures - 1), maxBackoff);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect(null);
    }, delay);
  }

  function armHeartbeat(gen: number) {
    clearHeartbeat();
    heartbeatTimer = setTimeout(() => down(gen), heartbeatTimeout);
  }

  /** The token is being refreshed for this connection: its end is not a failure. */
  let refreshingGen = -1;
  /** An immediate retry with a fresh token was used since the last `ready` (at most one). */
  let immediateUsed = false;

  async function refreshAndReconnect(gen: number, token: string | null) {
    refreshingGen = gen;
    let fresh: string | null = null;
    let timer: Timer | null = null;
    try {
      // a refresh that never settles must not leave the stream down forever
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), refreshTimeout);
      });
      fresh = await Promise.race([opts.refresh(token), timeout]);
    } catch {
      fresh = null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    if (gen !== generation || !running) return;
    if (fresh && !immediateUsed) {
      immediateUsed = true;
      down(gen, true);
    } else down(gen);
  }

  function handle(gen: number, token: string | null, message: StreamMessage) {
    if (message.type === 'ready') {
      failures = 0;
      immediateUsed = false;
      readyCount += 1;
      stopPolling();
      setStatus('connected');
      if (readyCount > 1) opts.onReconnect?.();
    } else if (message.type === 'resync') {
      opts.onReconnect?.();
    } else if (message.type === 'token_expired') {
      void refreshAndReconnect(gen, token);
      return;
    }
    opts.onMessage?.(message);
  }

  async function connect(given: string | null) {
    if (!running) return;
    const gen = ++generation;
    let token: string | null;
    try {
      token = given ?? (await opts.getToken());
    } catch {
      token = null;
    }
    if (gen !== generation || !running) return;
    if (!token) {
      failures = Math.max(failures, offlineAfter - 1);
      down(gen);
      return;
    }
    let res: StreamResponseLike;
    try {
      res = await opts.fetch(opts.url, {
        method: 'GET',
        headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      });
    } catch {
      down(gen);
      return;
    }
    if (gen !== generation || !running) {
      res.body
        ?.getReader()
        .cancel()
        .catch(() => undefined);
      return;
    }
    if (res.status === 401) {
      void refreshAndReconnect(gen, token);
      return;
    }
    if (res.status !== 200 || !res.body) {
      down(gen);
      return;
    }
    reader = res.body.getReader();
    const own = reader;
    const decoder = newDecoder();
    let buffer = '';
    armHeartbeat(gen);
    try {
      for (;;) {
        const { done, value } = await own.read();
        if (gen !== generation) return;
        // the server ends the stream after `token_expired`: the refresh reconnects
        if (done && refreshingGen === gen) {
          clearHeartbeat();
          return;
        }
        if (done) break;
        armHeartbeat(gen);
        buffer += decoder.decode(value, { stream: true });
        const { data, rest } = parseSseChunk(buffer);
        buffer = rest;
        for (const d of data) {
          let json: unknown;
          try {
            json = JSON.parse(d);
          } catch {
            continue;
          }
          const parsed = StreamMessage.safeParse(json);
          if (parsed.success) handle(gen, token, parsed.data);
          if (gen !== generation) return;
        }
      }
    } catch {
      // read failed: the connection is down
    }
    down(gen);
  }

  return {
    get status() {
      return status;
    },
    start() {
      if (running) return;
      running = true;
      failures = 0;
      readyCount = 0;
      setStatus('connecting');
      void connect(null);
    },
    stop() {
      running = false;
      generation += 1;
      closeReader();
      stopPolling();
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      setStatus('offline');
    },
  };
}
