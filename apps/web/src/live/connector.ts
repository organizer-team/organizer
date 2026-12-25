import { createLiveClient, type StreamFetch } from '@organizer/shared';
import { getAccessToken, refreshAccessToken } from '../auth/oidc.tsx';
import { config } from '../config.ts';
import type { LiveConnector } from './live.ts';

/** The browser's stream: `fetch` with the Bearer header (EventSource cannot send it). */
export const browserLiveConnector: LiveConnector = (handlers) => {
  const client = createLiveClient({
    url: `${config.apiUrl}/api/stream`,
    getToken: getAccessToken,
    refresh: refreshAccessToken,
    fetch: ((url, init) => window.fetch(url, init)) as StreamFetch,
    ...handlers,
  });
  client.start();
  return () => client.stop();
};
