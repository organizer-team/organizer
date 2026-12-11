import pg from 'pg';

/** The channel the API's SSE stream listens on too (ADR-017); payloads are JSON. */
export const LIVE_CHANNEL = 'organizer_changes';

export interface ListenerOptions {
  connectionString: string;
  onNotification: (payload: string) => void;
  /** Called after a lost connection was re-established (notifications may have been missed). */
  onReconnect: () => void;
  initialDelayMs?: number;
  maxDelayMs?: number;
  log: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
}

export interface Listener {
  start(): Promise<void>;
  close(): Promise<void>;
}

/**
 * One dedicated `pg.Client` per process running `LISTEN organizer_changes`; on an error or end it
 * reconnects with exponential backoff (100 ms doubling to 10 s) and then calls `onReconnect`.
 */
export function createListener(opts: ListenerOptions): Listener {
  const initial = opts.initialDelayMs ?? 100;
  const max = opts.maxDelayMs ?? 10_000;
  let client: pg.Client | null = null;
  let closed = false;
  let attempt = 0;
  let everConnected = false;
  let timer: NodeJS.Timeout | undefined;

  function scheduleReconnect(): void {
    if (closed || timer) return;
    const delay = Math.min(max, initial * 2 ** attempt);
    attempt += 1;
    timer = setTimeout(() => {
      timer = undefined;
      void connect();
    }, delay);
  }

  async function connect(): Promise<void> {
    if (closed) return;
    const c = new pg.Client({
      connectionString: opts.connectionString,
      application_name: 'organizer-collab-listen',
      connectionTimeoutMillis: 5000,
      keepAlive: true,
    });
    client = c;
    let lost = false;
    const onLost = (err?: Error) => {
      if (lost) return;
      lost = true;
      if (client === c) client = null;
      c.removeAllListeners('notification');
      c.end().catch(() => undefined);
      if (closed) return;
      opts.log.warn({ err }, 'collab: LISTEN connection lost; reconnecting');
      scheduleReconnect();
    };
    c.on('error', onLost);
    c.on('end', () => onLost());
    c.on('notification', (msg) => {
      if (msg.channel === LIVE_CHANNEL && msg.payload !== undefined)
        opts.onNotification(msg.payload);
    });
    try {
      await c.connect();
      await c.query(`listen ${LIVE_CHANNEL}`);
    } catch (err) {
      onLost(err as Error);
      return;
    }
    if (closed) {
      await c.end().catch(() => undefined);
      return;
    }
    const retried = attempt > 0;
    attempt = 0;
    if (everConnected || retried) {
      opts.log.info({}, 'collab: LISTEN connection restored');
      opts.onReconnect();
    }
    everConnected = true;
  }

  return {
    start: () => connect(),
    async close() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      const c = client;
      client = null;
      if (c) {
        c.removeAllListeners('notification');
        await c.end().catch(() => undefined);
      }
    },
  };
}
