import { createApiClient, type ApiClient } from '@organizer/shared';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { clearToasts } from '../lib/toast.ts';

/**
 * MSW for unit tests: the real API client (`createApiClient`) against handlers on `API`. Importing
 * this module starts the server for the test file; unhandled requests fail the test.
 */
export const API = 'http://api.test';
export const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearToasts();
});
afterAll(() => server.close());

export function testApi(overrides: Partial<ApiClient> = {}): ApiClient {
  const client = createApiClient({
    baseUrl: API,
    getToken: () => 'test-token',
    refresh: async () => null,
    fetch: (url, init) => fetch(url, init),
  });
  return { ...client, ...overrides };
}
