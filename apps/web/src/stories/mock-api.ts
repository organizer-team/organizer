import { ApiError, type ApiClient } from '@organizer/shared';
import { fakeApi } from '../fixtures.ts';

/**
 * Storybook's API: the in-memory `fakeApi` plus `request` answered from a route table (the browser
 * stories need no service worker). Keys are `METHOD /path` with `:param` segments; a handler returns
 * the body, `'loading'` (never answers), `'error'` (400, no retry) or `'not_found'` (404).
 */
export type Handler = (ctx: { url: URL; body: unknown; params: Record<string, string> }) => unknown;

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.startsWith(':')) params[a[i]!.slice(1)] = b[i]!;
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export function storyApi(routes: Record<string, Handler | unknown>): ApiClient {
  return fakeApi({
    request: async <T>(
      method: string,
      path: string,
      opts: { body?: unknown; schema?: { parse: (v: unknown) => T } } = {},
    ) => {
      const url = new URL(path, 'http://story.test');
      for (const [key, handler] of Object.entries(routes)) {
        const [m, p] = key.split(' ');
        if (m !== method) continue;
        const params = match(p!, url.pathname);
        if (!params) continue;
        const value =
          typeof handler === 'function'
            ? (handler as Handler)({ url, body: opts.body, params })
            : handler;
        if (value === 'loading') return new Promise<T>(() => {});
        if (value === 'error') throw new ApiError(400, 'invalid_request', null, null);
        if (value === 'not_found') throw new ApiError(404, 'not_found', null, null);
        return opts.schema ? opts.schema.parse(value) : (value as T);
      }
      throw new ApiError(404, 'not_found', null, null);
    },
  });
}
