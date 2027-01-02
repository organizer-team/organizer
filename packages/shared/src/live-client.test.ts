import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLiveClient,
  parseSseChunk,
  type ByteReader,
  type LiveClientOptions,
  type LiveStatus,
  type StreamResponseLike,
} from './live-client.js';

declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const SPACE = '00000000-0000-4000-8000-000000000001';
const ID = '00000000-0000-4000-8000-000000000002';

/** A connection the test writes SSE text into. */
class FakeStream implements ByteReader {
  private queue: { done: boolean; value?: Uint8Array }[] = [];
  private waiting: ((r: { done: boolean; value?: Uint8Array }) => void) | null = null;
  cancelled = false;
  push(text: string) {
    this.deliver({ done: false, value: new TextEncoder().encode(text) });
  }
  end() {
    this.deliver({ done: true });
  }
  private deliver(r: { done: boolean; value?: Uint8Array }) {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w(r);
    } else this.queue.push(r);
  }
  read() {
    const next = this.queue.shift();
    if (next) return Promise.resolve(next);
    return new Promise<{ done: boolean; value?: Uint8Array }>((r) => (this.waiting = r));
  }
  cancel() {
    this.cancelled = true;
    this.end();
    return Promise.resolve();
  }
}

interface Call {
  token: string | undefined;
  stream: FakeStream;
}

function setup(over: Partial<LiveClientOptions> = {}, statuses: number[] = []) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
    const stream = new FakeStream();
    calls.push({ token: init.headers.Authorization?.replace('Bearer ', ''), stream });
    const status = statuses.shift() ?? 200;
    const res: StreamResponseLike = { status, body: { getReader: () => stream } };
    return res;
  });
  let token = 't1';
  const events: LiveStatus[] = [];
  const opts: LiveClientOptions = {
    url: 'https://api.test/api/stream',
    getToken: () => token,
    refresh: vi.fn(async () => {
      token = `t${Number(token.slice(1)) + 1}`;
      return token;
    }),
    fetch,
    onMessage: vi.fn(),
    onReconnect: vi.fn(),
    onPoll: vi.fn(),
    onStatus: (s) => events.push(s),
    ...over,
  };
  const client = createLiveClient(opts);
  return { client, calls, fetch, opts, events };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const msg = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('parseSseChunk', () => {
  it('splits complete messages, keeps the rest, ignores comments, handles CRLF', () => {
    const r = parseSseChunk(': ping\n\ndata: {"a":1}\r\n\r\ndata: x\ndata: y\n\ndata: {"b"');
    expect(r.data).toEqual(['{"a":1}', 'x\ny']);
    expect(r.rest).toBe('data: {"b"');
  });
});

describe('createLiveClient', () => {
  it('sends the token in the header and delivers parsed messages', async () => {
    const { client, calls, fetch, opts, events } = setup();
    client.start();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.test/api/stream');
    expect(calls[0]!.token).toBe('t1');
    calls[0]!.stream.push(msg({ type: 'ready' }));
    calls[0]!.stream.push(': ping\n\n');
    calls[0]!.stream.push('data: {"type":"registry.upd');
    calls[0]!.stream.push(`ated","id":"${ID}","spaceId":"${SPACE}","version":3}\n\n`);
    calls[0]!.stream.push(msg({ type: 'unknown.thing' }));
    await flush();
    expect(opts.onMessage).toHaveBeenCalledWith({ type: 'ready' });
    expect(opts.onMessage).toHaveBeenCalledWith({
      type: 'registry.updated',
      id: ID,
      spaceId: SPACE,
      version: 3,
    });
    expect(opts.onMessage).toHaveBeenCalledTimes(2);
    expect(events).toEqual(['connecting', 'connected']);
    expect(opts.onReconnect).not.toHaveBeenCalled();
    client.stop();
  });

  it('reconnects with backoff after a drop and refetches after the new ready', async () => {
    const { client, calls, opts, events } = setup();
    client.start();
    await flush();
    calls[0]!.stream.push(msg({ type: 'ready' }));
    await flush();
    calls[0]!.stream.end();
    await flush();
    expect(events.at(-1)).toBe('reconnecting');
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    // refused again: the next wait doubles
    calls[1]!.stream.end();
    await flush();
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    calls[2]!.stream.push(msg({ type: 'ready' }));
    await flush();
    expect(opts.onReconnect).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toBe('connected');
    client.stop();
  });

  it('resync refetches', async () => {
    const { client, calls, opts } = setup();
    client.start();
    await flush();
    calls[0]!.stream.push(msg({ type: 'ready' }) + msg({ type: 'resync' }));
    await flush();
    expect(opts.onReconnect).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it('no data for the heartbeat timeout: drops and reconnects', async () => {
    const { client, calls } = setup({ heartbeatTimeoutMs: 45_000 });
    client.start();
    await flush();
    calls[0]!.stream.push(msg({ type: 'ready' }));
    await flush();
    await vi.advanceTimersByTimeAsync(25_000);
    calls[0]!.stream.push(': ping\n\n');
    await flush();
    await vi.advanceTimersByTimeAsync(44_000);
    expect(calls[0]!.stream.cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls[0]!.stream.cancelled).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('polls every 30 s while down and stops once connected; offline after repeated failures', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('offline');
    });
    const { client, opts, events } = setup({ fetch, maxBackoffMs: 60_000 });
    client.start();
    await flush();
    expect(events.at(-1)).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opts.onPoll).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toBe('offline');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opts.onPoll).toHaveBeenCalledTimes(2);
    client.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opts.onPoll).toHaveBeenCalledTimes(2);
  });

  it('stops polling after ready', async () => {
    const { client, calls, opts } = setup();
    client.start();
    await flush();
    calls[0]!.stream.end();
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    calls[1]!.stream.push(msg({ type: 'ready' }));
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opts.onPoll).not.toHaveBeenCalled();
    client.stop();
  });

  it('401: refreshes the token and reconnects at once with the new one', async () => {
    const { client, calls, opts } = setup({}, [401]);
    client.start();
    await flush();
    expect(opts.refresh).toHaveBeenCalledWith('t1');
    expect(calls.map((c) => c.token)).toEqual(['t1', 't2']);
    client.stop();
  });

  it('token_expired: refreshes and reconnects with the fresh token', async () => {
    const { client, calls, opts } = setup();
    client.start();
    await flush();
    calls[0]!.stream.push(msg({ type: 'ready' }) + msg({ type: 'token_expired' }));
    await flush();
    expect(opts.refresh).toHaveBeenCalledWith('t1');
    expect(calls[0]!.stream.cancelled).toBe(true);
    expect(calls.map((c) => c.token)).toEqual(['t1', 't2']);
    calls[1]!.stream.push(msg({ type: 'ready' }));
    await flush();
    expect(opts.onReconnect).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it('token_expired then the stream ends: not a failure, no "reconnecting", one reconnect', async () => {
    let current = 't1';
    let release!: (t: string) => void;
    const refresh = vi.fn(
      () =>
        new Promise<string | null>(
          (r) =>
            (release = (t) => {
              current = t;
              r(t);
            }),
        ),
    );
    const { client, calls, events } = setup({ refresh, getToken: () => current });
    client.start();
    await flush();
    calls[0]!.stream.push(msg({ type: 'ready' }) + msg({ type: 'token_expired' }));
    calls[0]!.stream.end();
    await flush();
    expect(events).toEqual(['connecting', 'connected']);
    release('t2');
    await flush();
    expect(calls.map((c) => c.token)).toEqual(['t1', 't2']);
    calls[1]!.stream.push(msg({ type: 'ready' }));
    await flush();
    expect(events).toEqual(['connecting', 'connected']);
    // no backoff retry was scheduled (below the 45 s heartbeat timeout)
    await vi.advanceTimersByTimeAsync(40_000);
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('401 again after a refresh: one immediate retry, then backoff until a ready', async () => {
    const { client, calls, opts } = setup({}, [401, 401, 401]);
    client.start();
    await flush();
    // first 401: refresh and retry at once; second 401: refresh, but wait for the backoff
    expect(calls).toHaveLength(2);
    expect(opts.refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    // third 401: still no immediate retry (no ready since)
    await flush();
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toHaveLength(4);
    calls[3]!.stream.push(msg({ type: 'ready' }));
    await flush();
    client.stop();
  });

  it('a failed refresh retries later with backoff', async () => {
    const refresh = vi.fn(async () => null);
    const { client, calls } = setup({ refresh }, [401]);
    client.start();
    await flush();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('a refresh that never settles times out after 15 s and retries with backoff', async () => {
    const refresh = vi.fn(() => new Promise<string | null>(() => undefined));
    const { client, calls, events } = setup({ refresh }, [401, 401]);
    client.start();
    await flush();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    // timed out: a failure, so the backoff (1 s) applies before the next attempt
    expect(events.at(-1)).toBe('reconnecting');
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    // the second refresh hangs too: it times out again and the retries go on
    await vi.advanceTimersByTimeAsync(15_000 + 2_000);
    expect(calls).toHaveLength(3);
    expect(refresh).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it('stop cancels the stream and no reconnect follows', async () => {
    const { client, calls, events } = setup();
    client.start();
    await flush();
    client.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls[0]!.stream.cancelled).toBe(true);
    expect(calls).toHaveLength(1);
    expect(events.at(-1)).toBe('offline');
  });
});
