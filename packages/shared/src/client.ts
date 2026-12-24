import type { z } from 'zod';
import {
  MeResponse,
  SpaceSummary,
  SpacesResponse,
  type PatchMeBody,
  type SpaceListEntry,
} from './api.js';

/**
 * A small API client shared by the web app and (later) the Expo app: no DOM or React types, `fetch`
 * and the token source are injected, so it runs in tests without a browser.
 *
 * - `Authorization: Bearer <getToken()>` on every request, JSON in and out.
 * - An `{"error": code}` answer becomes an `ApiError` (status, code, body, retryAfter).
 * - 401: one `refresh(token of that request)` (the single refresher of the platform), then the
 *   request is sent once more; a refresh that fails or a second 401 calls `onSessionExpired` (ON-06).
 * - 403 `no_access` (the token lacks the client role): `onNoAccess`.
 * - 503 `auth_unavailable`: `onAuthUnavailable(retryAfterSeconds)` (the caller retries later).
 * - `fetch` throws (offline, DNS, CORS): `onNetworkError`, then a `NetworkError` is thrown.
 * - Any answer received: `onReachable` (the connection is back).
 */

/** The parts of the Fetch API's Response the client reads. */
export interface ResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<ResponseLike>;

export interface ApiClientEvents {
  onSessionExpired?: () => void;
  onNoAccess?: () => void;
  onAuthUnavailable?: (retryAfterSeconds: number) => void;
  onNetworkError?: (error: unknown) => void;
  onReachable?: () => void;
}

export interface ApiClientOptions extends ApiClientEvents {
  /** API origin without a trailing slash, e.g. `https://api.example.com`. */
  baseUrl: string;
  /** The current access token, or null when signed out. */
  getToken: () => Promise<string | null> | string | null;
  /**
   * Gets a fresh access token through the single refresher; resolves to the new token, or null /
   * rejects when the session cannot be renewed. `staleToken` is the token of the request that got 401
   * (null: it had none), so a token already replaced meanwhile is returned without another refresh.
   */
  refresh: (staleToken: string | null) => Promise<string | null>;
  fetch: FetchLike;
}

/** An HTTP error answer of the API. */
export class ApiError extends Error {
  readonly status: number;
  /** The `error` code of the body (`unauthorized`, `no_access`, …), `http_<status>` without one. */
  readonly code: string;
  /** The parsed body (any extra fields, e.g. `current` of a conflict), or null. */
  readonly body: unknown;
  /** `Retry-After` in seconds, when the answer had one. */
  readonly retryAfter: number | null;
  constructor(status: number, code: string, body: unknown, retryAfter: number | null) {
    super(`API error ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

/** The request never got an answer (offline, DNS, refused, CORS). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('network error', { cause });
    this.name = 'NetworkError';
  }
}

/** Code of the ApiError thrown when the session cannot be renewed. */
export const SESSION_EXPIRED = 'session_expired';

/** `Retry-After` as seconds (delta-seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (value === null || value.trim() === '') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

export interface RequestOptions<T> {
  body?: unknown;
  /** Zod schema the answer is parsed with. */
  schema?: z.ZodType<T>;
}

export interface ApiClient {
  request<T = unknown>(method: string, path: string, opts?: RequestOptions<T>): Promise<T>;
  getMe(): Promise<MeResponse>;
  updateMe(body: PatchMeBody): Promise<MeResponse>;
  getSpaces(): Promise<SpaceListEntry[]>;
  createSpace(name: string): Promise<SpaceSummary>;
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  async function send(
    method: string,
    path: string,
    token: string | null,
    body: unknown,
  ): Promise<ResponseLike> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const init: { method: string; headers: Record<string, string>; body?: string } = {
      method,
      headers,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res: ResponseLike;
    try {
      res = await opts.fetch(`${opts.baseUrl}${path}`, init);
    } catch (err) {
      opts.onNetworkError?.(err);
      throw new NetworkError(err);
    }
    opts.onReachable?.();
    return res;
  }

  async function readBody(res: ResponseLike): Promise<unknown> {
    const text = await res.text();
    if (text === '') return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }

  function toError(res: ResponseLike, body: unknown): ApiError {
    const code =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `http_${res.status}`;
    return new ApiError(res.status, code, body, parseRetryAfter(res.headers.get('Retry-After')));
  }

  function expired(): ApiError {
    opts.onSessionExpired?.();
    return new ApiError(401, SESSION_EXPIRED, null, null);
  }

  async function request<T>(method: string, path: string, ro: RequestOptions<T> = {}): Promise<T> {
    const token = await opts.getToken();
    let res = await send(method, path, token, ro.body);
    if (res.status === 401) {
      let fresh: string | null;
      try {
        fresh = await opts.refresh(token);
      } catch {
        fresh = null;
      }
      if (!fresh) throw expired();
      res = await send(method, path, fresh, ro.body);
      if (res.status === 401) throw expired();
    }
    const body = await readBody(res);
    if (res.status < 200 || res.status >= 300) {
      const err = toError(res, body);
      if (err.status === 403 && err.code === 'no_access') opts.onNoAccess?.();
      if (err.status === 503 && err.code === 'auth_unavailable')
        opts.onAuthUnavailable?.(err.retryAfter ?? 10);
      throw err;
    }
    return ro.schema ? ro.schema.parse(body) : (body as T);
  }

  return {
    request,
    getMe: () => request('GET', '/api/me', { schema: MeResponse }),
    updateMe: (body) => request('PATCH', '/api/me', { body, schema: MeResponse }),
    getSpaces: async () => (await request('GET', '/api/spaces', { schema: SpacesResponse })).spaces,
    createSpace: (name) => request('POST', '/api/spaces', { body: { name }, schema: SpaceSummary }),
  };
}
