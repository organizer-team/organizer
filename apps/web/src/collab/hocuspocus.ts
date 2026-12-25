import { HocuspocusProvider } from '@hocuspocus/provider';
import { getAccessToken, refreshAccessToken } from '../auth/oidc.tsx';
import { config } from '../config.ts';
import type { CollabConnector } from './context.tsx';
import { createCollabSession, type ProviderFactory } from './session.ts';

/** The real provider: one WebSocket per open document to the co-editing server. */
export const hocuspocusProvider: ProviderFactory = (c) =>
  new HocuspocusProvider({
    url: c.url,
    name: c.name,
    document: c.document,
    token: c.token,
    onAuthenticated: c.onAuthenticated,
    onAuthenticationFailed: c.onAuthenticationFailed,
    onStatus: ({ status }) => c.onStatus({ status }),
    onClose: ({ event }) => c.onClose({ event: { code: event.code, reason: event.reason } }),
    onStateless: c.onStateless,
    onSynced: c.onSynced,
    onUnsyncedChanges: c.onUnsyncedChanges,
  });

/** The browser's co-editing sessions: tokens from oidc-client-ts, `config.collabUrl`. */
export const browserCollabConnector: CollabConnector = (docId) =>
  createCollabSession({
    docId,
    url: config.collabUrl,
    getToken: getAccessToken,
    refresh: refreshAccessToken,
    createProvider: hocuspocusProvider,
  });
