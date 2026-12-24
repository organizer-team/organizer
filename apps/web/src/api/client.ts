import { createApiClient } from '@organizer/shared';
import { getAccessToken, refreshAccessToken } from '../auth/oidc.tsx';
import { config } from '../config.ts';
import { setAppStatus } from '../lib/status.ts';

/** The browser's API client: tokens from oidc-client-ts, states into the app status store. */
export const apiClient = createApiClient({
  baseUrl: config.apiUrl,
  getToken: getAccessToken,
  refresh: refreshAccessToken,
  fetch: (url, init) => window.fetch(url, init),
  onSessionExpired: () => setAppStatus({ sessionExpired: true }),
  onNoAccess: () => setAppStatus({ noAccess: true }),
  onAuthUnavailable: () => setAppStatus({ connection: 'unavailable' }),
  onNetworkError: () => setAppStatus({ connection: 'offline' }),
  onReachable: () => setAppStatus({ connection: 'online' }),
});
