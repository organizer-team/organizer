import { LiveNotification, type SpaceRole, type StreamMessage } from '@organizer/shared';
import { ApiError } from '../errors.js';

/** A live space the user is a member of, with the user's role in it. */
export interface LiveSpace {
  id: string;
  role: SpaceRole;
}

/** One open stream. */
export interface Subscriber {
  readonly userId: string;
  /** Space id → role: the spaces whose changes this stream receives. Replaced on every (re)load. */
  spaces: Map<string, SpaceRole>;
  send(message: StreamMessage): void;
  /** Ends the stream (the route clears its timers in its close handler). */
  end(): void;
}

export interface RegistryOptions {
  /** Live spaces of the user with their role (as in `GET /api/spaces`), loaded through `withUserTx`. */
  loadSpaces: (userId: string) => Promise<LiveSpace[]>;
  /** Concurrent streams per user (default 5). */
  maxPerUser?: number;
  log?: { warn: (obj: object, msg: string) => void };
}

export const tooManyStreams = () => new ApiError(429, 'too_many_streams');

/**
 * The open streams of this API process and the routing of change notifications to them.
 * Every set load, reload and notification runs as one task of a single serial queue, in arrival
 * order, so a load can never race a revocation: a load replaces the set with what the database
 * says at that point of the queue, and later notifications apply on top of it.
 */
export class LiveRegistry {
  private readonly byUser = new Map<string, Set<Subscriber>>();
  private readonly maxPerUser: number;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly opts: RegistryOptions) {
    this.maxPerUser = opts.maxPerUser ?? 5;
  }

  /** Registers a stream with an empty set; throws 429 `too_many_streams` at the user's maximum. */
  add(userId: string, io: Pick<Subscriber, 'send' | 'end'>): Subscriber {
    const subs = this.byUser.get(userId) ?? new Set<Subscriber>();
    if (subs.size >= this.maxPerUser) throw tooManyStreams();
    const sub: Subscriber = { userId, spaces: new Map(), send: io.send, end: io.end };
    subs.add(sub);
    this.byUser.set(userId, subs);
    return sub;
  }

  /** Loads the stream's set as a task of the queue (replacing it). Rejects if the load fails. */
  attach(sub: Subscriber): Promise<void> {
    const task = this.queue.then(async () => {
      if (this.closed || !this.has(sub)) return;
      sub.spaces = toMap(await this.opts.loadSpaces(sub.userId));
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  remove(sub: Subscriber): void {
    const subs = this.byUser.get(sub.userId);
    if (!subs) return;
    subs.delete(sub);
    if (subs.size === 0) this.byUser.delete(sub.userId);
  }

  private has(sub: Subscriber): boolean {
    return this.byUser.get(sub.userId)?.has(sub) ?? false;
  }

  count(userId?: string): number {
    if (userId !== undefined) return this.byUser.get(userId)?.size ?? 0;
    let n = 0;
    for (const subs of this.byUser.values()) n += subs.size;
    return n;
  }

  private all(): Subscriber[] {
    return [...this.byUser.values()].flatMap((s) => [...s]);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue
      .then(() => (this.closed ? undefined : task()))
      .catch((err: unknown) => this.opts.log?.warn({ err }, 'live: a queued task failed'));
    return this.queue;
  }

  /**
   * Raw NOTIFY payload (a change, or `document.content` from the co-editing server): parsed and
   * queued; an invalid payload is logged and dropped.
   */
  notify(payload: string): Promise<void> {
    let message: LiveNotification;
    try {
      message = LiveNotification.parse(JSON.parse(payload));
    } catch (err) {
      this.opts.log?.warn({ err }, 'live: invalid notification payload dropped');
      return this.queue;
    }
    return this.dispatch(message);
  }

  /** Routes a notification (queued, in order). */
  dispatch(message: LiveNotification): Promise<void> {
    return this.enqueue(() => this.route(message));
  }

  /**
   * Replaces the sets of the user's streams with the database's; spaces that disappeared get
   * `access_revoked`. If the load fails, the user's streams get `resync` and are ended (the client
   * reconnects and loads again).
   */
  private async reload(userId: string): Promise<void> {
    const subs = this.byUser.get(userId);
    if (!subs || this.closed) return;
    let spaces: Map<string, SpaceRole>;
    try {
      spaces = toMap(await this.opts.loadSpaces(userId));
    } catch (err) {
      this.opts.log?.warn({ err }, "live: reloading a user's spaces failed; ending their streams");
      for (const sub of [...(this.byUser.get(userId) ?? [])]) {
        sub.send({ type: 'resync' });
        this.remove(sub);
        sub.end();
      }
      return;
    }
    for (const sub of this.byUser.get(userId) ?? []) {
      for (const id of sub.spaces.keys()) {
        if (!spaces.has(id)) sub.send({ type: 'access_revoked', spaceId: id });
      }
      sub.spaces = new Map(spaces);
    }
  }

  private revoke(subs: Iterable<Subscriber>, spaceId: string): void {
    for (const sub of subs) {
      if (sub.spaces.delete(spaceId)) sub.send({ type: 'access_revoked', spaceId });
    }
  }

  /** `document.content` only takes the per-space filter at the end (every member, viewers too). */
  private async route(message: LiveNotification): Promise<void> {
    const { type, spaceId } = message;
    let skipUser: string | undefined;
    if (type === 'space.deleted') {
      this.revoke(this.all(), spaceId);
      return;
    }
    if (type === 'member.deleted') {
      this.revoke(this.byUser.get(message.id) ?? [], spaceId);
      skipUser = message.id;
    } else if (type === 'member.created' || type === 'member.updated') {
      await this.reload(message.id);
    } else if (type === 'space.restored') {
      for (const userId of [...this.byUser.keys()]) await this.reload(userId);
    }
    const ownersOnly = type.startsWith('invite.');
    for (const sub of this.all()) {
      if (sub.userId === skipUser) continue;
      const role = sub.spaces.get(spaceId);
      if (role && (!ownersOnly || role === 'owner')) sub.send(message);
    }
  }

  /**
   * After the listener reconnected (notifications may have been lost): re-loads every connected
   * user's set (queued), then sends `resync` to every stream.
   */
  resync(): Promise<void> {
    return this.enqueue(async () => {
      for (const userId of [...this.byUser.keys()]) await this.reload(userId);
      for (const sub of this.all()) sub.send({ type: 'resync' });
    });
  }

  /** Ends every stream; later notifications are ignored. */
  closeAll(): void {
    this.closed = true;
    for (const sub of this.all()) sub.end();
    this.byUser.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

function toMap(spaces: LiveSpace[]): Map<string, SpaceRole> {
  return new Map(spaces.map((s) => [s.id, s.role]));
}
