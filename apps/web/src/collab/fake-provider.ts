import { Awareness } from 'y-protocols/awareness';
import type { CollabReply } from '@organizer/shared';
import type { CollabConnector } from './context.tsx';
import {
  createCollabSession,
  type CollabSessionOptions,
  type ProviderConfig,
  type ProviderLike,
} from './session.ts';

/**
 * A scripted stand-in for `HocuspocusProvider` (unit tests, Storybook): it records what the session
 * sends and lets the test play the server (status, authentication, closes, stateless replies).
 */
export class FakeProvider implements ProviderLike {
  readonly awareness: Awareness;
  readonly sent: unknown[] = [];
  connects = 0;
  disconnects = 0;
  destroyed = false;
  /** Answers stateless requests automatically (null: the test answers with `reply`). */
  autoReply: ((request: { type: string; version?: number }) => CollabReply) | null = null;

  constructor(readonly config: ProviderConfig) {
    this.awareness = new Awareness(config.document);
  }

  sendStateless(payload: string): void {
    const request = JSON.parse(payload) as { type: string; version?: number };
    this.sent.push(request);
    const answer = this.autoReply?.(request);
    if (answer) queueMicrotask(() => this.reply(answer));
  }
  connect(): void {
    this.connects += 1;
  }
  disconnect(): void {
    this.disconnects += 1;
    if (!this.destroyed) this.config.onStatus({ status: 'disconnected' });
  }
  destroy(): void {
    this.destroyed = true;
  }

  /** Plays a successful connect: token asked, authenticated, synced. */
  async open(scope: 'read-write' | 'readonly' = 'read-write'): Promise<void> {
    this.config.onStatus({ status: 'connecting' });
    await this.config.token();
    this.config.onStatus({ status: 'connected' });
    this.config.onAuthenticated({ scope });
    this.config.onSynced({ state: true });
  }
  /** Plays the provider's count of local changes the server has not confirmed. */
  unsynced(number: number): void {
    this.config.onUnsyncedChanges({ number });
  }
  drop(): void {
    this.config.onStatus({ status: 'disconnected' });
  }
  close(code: number, reason: string): void {
    this.config.onClose({ event: { code, reason } });
    this.config.onStatus({ status: 'disconnected' });
  }
  reject(reason: string): void {
    this.config.onAuthenticationFailed({ reason });
  }
  reply(message: CollabReply): void {
    this.config.onStateless({ payload: JSON.stringify(message) });
  }
  /** Another person joins (awareness state of a foreign client). */
  addPeer(clientId: number, peer: { id: string; name: string; color?: string }): void {
    const states = this.awareness.getStates();
    states.set(clientId, {
      organizer: { avatarUrl: null, color: peer.color ?? 'red', ...peer },
      user: { name: peer.name, color: peer.color ?? 'red' },
    });
    this.awareness.emit('change', [{ added: [clientId], updated: [], removed: [] }, 'remote']);
  }
  removePeer(clientId: number): void {
    this.awareness.getStates().delete(clientId);
    this.awareness.emit('change', [{ added: [], updated: [], removed: [clientId] }, 'remote']);
  }
}

/**
 * A connector whose sessions use FakeProvider; `providers` collects them (newest last). `onCreate`
 * scripts the server for each new provider (e.g. `(p) => void p.open()`).
 */
export function fakeCollabConnector(
  opts: {
    onCreate?: (p: FakeProvider) => void;
    session?: Partial<CollabSessionOptions>;
  } = {},
): { connector: CollabConnector; providers: FakeProvider[] } {
  const providers: FakeProvider[] = [];
  const connector: CollabConnector = (docId) =>
    createCollabSession({
      docId,
      url: 'ws://collab.test',
      getToken: () => Promise.resolve('token'),
      refresh: () => Promise.resolve('token-2'),
      isOnline: () => true,
      ...opts.session,
      createProvider: (config) => {
        const p = new FakeProvider(config);
        providers.push(p);
        opts.onCreate?.(p);
        return p;
      },
    });
  return { connector, providers };
}
