import pg from 'pg';

export const LIVE_CHANNEL = 'organizer_changes';

export interface ListenerOptions {
  connectionString: string;
  onNotification: (payload: string) => void;
  /** Called after every successful connect that follows a lost connection or a failed attempt. */
  onReconnect: () => void | Promise<void>;
  /** First reconnect delay in ms (default 100), doubled per failed attempt up to `maxDelayMs` (default 10000). */
  initialDelayMs?: number;
  maxDelayMs?: number;
  log?: {
    warn: (obj: object, msg: string) => void;
    info: (obj: object, msg: string) => void;
  };
  /** Client factory (tests). */
  createClient?: (config: pg.ClientConfig) => pg.Client;
}

export interface Listener {
  /** Connects (on failure: keeps retrying in the background) and resolves after the first attempt. */
  start(): Promise<void>;
  close(): Promise<void>;
}

/**
 * One dedicated `pg.Client` (not from the pool) that runs `LISTEN organizer_changes` for the whole
 * process. On an error or end it reconnects with exponential backoff and then calls `onReconnect`.
 */
export function createListener(opts: ListenerOptions): Listener {
  const initial = opts.initialDelayMs ?? 100;
  const max = opts.maxDelayMs ?? 10_000;
  const create = opts.createClient ?? ((config) => new pg.Client(config));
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
    const c = create({
      connectionString: opts.connectionString,
      application_name: 'organizer-listen',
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
      opts.log?.warn({ err }, 'live: LISTEN connection lost; reconnecting');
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
      opts.log?.info({}, 'live: LISTEN connection restored');
      void opts.onReconnect();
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
