import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createListener } from './listener.js';

/** A fake pg.Client: `connect` resolves or rejects per the plan; `end` emits 'end'. */
class FakeClient extends EventEmitter {
  ended = false;
  queries: string[] = [];
  constructor(
    readonly config: pg.ClientConfig,
    private readonly connectResult: () => Promise<void>,
  ) {
    super();
  }
  connect() {
    return this.connectResult();
  }
  async query(text: string) {
    this.queries.push(text);
  }
  async end() {
    if (this.ended) return;
    this.ended = true;
    this.emit('end');
  }
}

function setup(plan: Array<'ok' | 'fail' | 'hang'>) {
  const clients: FakeClient[] = [];
  const onReconnect = vi.fn();
  const onNotification = vi.fn();
  const listener = createListener({
    connectionString: 'postgres://u:p@h/db',
    onNotification,
    onReconnect,
    initialDelayMs: 100,
    maxDelayMs: 400,
    createClient: (config) => {
      const step = plan.shift() ?? 'ok';
      const c = new FakeClient(config, () =>
        step === 'ok'
          ? Promise.resolve()
          : step === 'fail'
            ? Promise.reject(new Error('refused'))
            : new Promise<void>(() => undefined),
      );
      clients.push(c);
      return c as unknown as pg.Client;
    },
  });
  return { listener, clients, onReconnect, onNotification };
}

describe('createListener', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects with application_name, a 5 s connect timeout and keepAlive, and LISTENs', async () => {
    const { listener, clients, onReconnect, onNotification } = setup(['ok']);
    await listener.start();
    expect(clients[0]!.config).toEqual({
      connectionString: 'postgres://u:p@h/db',
      application_name: 'organizer-listen',
      connectionTimeoutMillis: 5000,
      keepAlive: true,
    });
    expect(clients[0]!.queries).toEqual(['listen organizer_changes']);
    expect(onReconnect).not.toHaveBeenCalled();
    clients[0]!.emit('notification', { channel: 'organizer_changes', payload: '{}' });
    clients[0]!.emit('notification', { channel: 'other', payload: 'x' });
    expect(onNotification).toHaveBeenCalledExactlyOnceWith('{}');
    await listener.close();
  });

  it('backoff doubles and caps; onReconnect after a failed first connect', async () => {
    const { listener, clients, onReconnect } = setup(['fail', 'fail', 'fail', 'fail', 'ok']);
    await listener.start();
    expect(clients).toHaveLength(1);
    for (const [delay, count] of [
      [100, 2],
      [200, 3],
      [400, 4],
      [400, 5], // capped at maxDelayMs
    ] as const) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(clients).toHaveLength(count - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(clients).toHaveLength(count);
    }
    expect(onReconnect).toHaveBeenCalledTimes(1);
    await listener.close();
  });

  it('onReconnect after a lost connection; the backoff restarts at the first delay', async () => {
    const { listener, clients, onReconnect } = setup(['ok', 'ok']);
    await listener.start();
    clients[0]!.emit('error', new Error('terminated'));
    expect(clients[0]!.ended).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(clients).toHaveLength(2);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(clients[1]!.queries).toEqual(['listen organizer_changes']);
    await listener.close();
  });

  it('close() cancels a pending reconnect timer', async () => {
    const { listener, clients, onReconnect } = setup(['ok']);
    await listener.start();
    clients[0]!.emit('end');
    await listener.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(clients).toHaveLength(1);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('close() during a pending connect stops everything', async () => {
    const { listener, clients, onReconnect } = setup(['hang']);
    void listener.start();
    await vi.advanceTimersByTimeAsync(0);
    await listener.close();
    expect(clients[0]!.ended).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(clients).toHaveLength(1);
    expect(onReconnect).not.toHaveBeenCalled();
  });
});
