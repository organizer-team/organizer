import { getAccessToken } from '../auth/oidc.tsx';
import { config } from '../config.ts';
import {
  createErrorReporter,
  installGlobalErrorHandlers,
  setErrorReporter,
} from './error-reporter.ts';

/**
 * The browser's error reporting: route error boundary (`reportClientError`), `error` and
 * `unhandledrejection` → `POST /api/client-errors` (with the access token when signed in, so the
 * report carries the user; without one it is still taken).
 */
export function installBrowserErrorReporter(): void {
  const reporter = createErrorReporter({
    version: config.appVersion,
    route: () => window.location.pathname,
    userAgent: () => navigator.userAgent,
    send: async (report) => {
      const token = await getAccessToken().catch(() => null);
      await window.fetch(`${config.apiUrl}/api/client-errors`, {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(report),
      });
    },
  });
  setErrorReporter(reporter);
  installGlobalErrorHandlers(reporter, window);
}
