import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createApiClient,
  NetworkError,
  parseRetryAfter,
  SESSION_EXPIRED,
  type ApiClientOptions,
  type FetchLike,
  type ResponseLike,
} from './client.js';

const ID = '11111111-1111-4111-8111-111111111111';
const me = {
  id: ID,
  name: 'Ann',
  displayName: 'Ann',
  customName: null,
  email: 'ann@example.com',
  emailVerified: true,
  avatarUrl: null,
  preferences: {
    theme: 'system',
    weekStart: 'monday',
    style: 'calm',
    dateFormat: 'dmy',
    timeFormat: '24h',
  },
  personalSpaceId: ID,
};

function res(status: number, body?: unknown, headers: Record<string, string> = {}): ResponseLike {
  return {
    status,
    headers: { get: (n) => headers[n] ?? headers[n.toLowerCase()] ?? null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

function setup(
  answers: (ResponseLike | Error)[],
  refresh = vi.fn<ApiClientOptions['refresh']>(async () => 'fresh'),
) {
  const calls: { url: string; auth: string | undefined; body?: string }[] = [];
  const fetch: FetchLike = vi.fn(async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: init.body });
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    if (next instanceof Error) throw next;
    return next;
  });
  const events = {
    onSessionExpired: vi.fn(),
    onNoAccess: vi.fn(),
    onAuthUnavailable: vi.fn(),
    onNetworkError: vi.fn(),
    onReachable: vi.fn(),
  };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'old',
    refresh,
    fetch,
    ...events,
  });
  return { client, calls, refresh, events };
}

describe('createApiClient', () => {
  it('sends the bearer token and parses the answer', async () => {
    const { client, calls } = setup([res(200, me)]);
    expect(await client.getMe()).toEqual(me);
    expect(calls).toEqual([{ url: 'https://api.test/api/me', auth: 'Bearer old' }]);
  });

  it('sends JSON bodies', async () => {
    const { client, calls } = setup([res(200, me)]);
    await client.updateMe({ preferences: { theme: 'dark' } });
    expect(calls[0]?.body).toBe('{"preferences":{"theme":"dark"}}');
  });

  it('401 -> one refresh -> the request is retried once with the new token', async () => {
    const { client, calls, refresh, events } = setup([
      res(401, { error: 'unauthorized' }),
      res(200, me),
    ]);
    expect(await client.getMe()).toEqual(me);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith('old');
    expect(calls.map((c) => c.auth)).toEqual(['Bearer old', 'Bearer fresh']);
    expect(events.onSessionExpired).not.toHaveBeenCalled();
  });

  it('401 -> refresh gets the token that request used, not the current one', async () => {
    let current = 'T0';
    const seen: (string | undefined)[] = [];
    // the platform's refresher: a token already replaced is returned without a grant
    const grant = vi.fn();
    const client = createApiClient({
      baseUrl: '',
      getToken: () => current,
      refresh: async (stale) => {
        if (stale === current) grant();
        return current;
      },
      fetch: async (_url, init) => {
        seen.push(init.headers.Authorization);
        if (seen.length > 1) return res(200, me);
        current = 'T1'; // another tab refreshed while the request was on its way
        return res(401, { error: 'unauthorized' });
      },
    });
    expect(await client.getMe()).toEqual(me);
    expect(grant).not.toHaveBeenCalled();
    expect(seen).toEqual(['Bearer T0', 'Bearer T1']);
  });

  it('401 twice -> session expired, no third request', async () => {
    const { client, calls, refresh, events } = setup([
      res(401, { error: 'unauthorized' }),
      res(401, { error: 'unauthorized' }),
    ]);
    const err = await client.getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(SESSION_EXPIRED);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(events.onSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('401 and a failed refresh -> session expired without a retry', async () => {
    const refresh = vi.fn<ApiClientOptions['refresh']>(async () => {
      throw new Error('invalid_grant');
    });
    const { client, calls, events } = setup([res(401, { error: 'unauthorized' })], refresh);
    const err = await client.getMe().catch((e: unknown) => e);
    expect((err as ApiError).code).toBe(SESSION_EXPIRED);
    expect(calls).toHaveLength(1);
    expect(events.onSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('403 no_access -> onNoAccess and a typed error', async () => {
    const { client, events } = setup([res(403, { error: 'no_access' })]);
    const err = (await client.getSpaces().catch((e: unknown) => e)) as ApiError;
    expect([err.status, err.code]).toEqual([403, 'no_access']);
    expect(events.onNoAccess).toHaveBeenCalledTimes(1);
  });

  it('other 403 codes do not mean no access', async () => {
    const { client, events } = setup([res(403, { error: 'forbidden' })]);
    const err = (await client.getSpaces().catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('forbidden');
    expect(events.onNoAccess).not.toHaveBeenCalled();
  });

  it('503 auth_unavailable -> onAuthUnavailable with Retry-After', async () => {
    const { client, events } = setup([
      res(503, { error: 'auth_unavailable' }, { 'Retry-After': '10' }),
    ]);
    const err = (await client.getMe().catch((e: unknown) => e)) as ApiError;
    expect([err.status, err.code, err.retryAfter]).toEqual([503, 'auth_unavailable', 10]);
    expect(events.onAuthUnavailable).toHaveBeenCalledWith(10);
  });

  it('keeps extra fields of an error body', async () => {
    const body = { error: 'conflict', conflictingFields: ['name'] };
    const { client } = setup([res(409, body)]);
    const err = (await client
      .request('PATCH', '/api/spaces/x')
      .catch((e: unknown) => e)) as ApiError;
    expect(err.body).toEqual(body);
  });

  it('a network error -> onNetworkError and NetworkError', async () => {
    const { client, events } = setup([new TypeError('Failed to fetch')]);
    const err = await client.getMe().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(events.onNetworkError).toHaveBeenCalledTimes(1);
    expect(events.onReachable).not.toHaveBeenCalled();
  });

  it('createSpace posts the name and parses the SpaceSummary', async () => {
    const space = { id: ID, name: 'Home', role: 'owner', isPersonal: false, version: 1 };
    const { client, calls } = setup([res(201, space)]);
    expect(await client.createSpace('Home')).toEqual(space);
    expect(calls[0]?.body).toBe('{"name":"Home"}');
  });

  it('exposes typed Stage 2 entity, calendar, task, link, and search methods', async () => {
    const { client, calls } = setup([
      res(200, { items: [], nextCursor: null }),
      res(200, { calendars: [] }),
      res(200, { statuses: [] }),
      res(200, { items: [], nextCursor: null }),
      res(204, null),
    ]);
    expect((await client.listEntities(ID, { paraRole: 'project' })).items).toEqual([]);
    expect((await client.listCalendars(ID)).calendars).toEqual([]);
    expect((await client.listTaskStatuses(ID)).statuses).toEqual([]);
    expect((await client.search({ q: 'test', spaceId: ID })).items).toEqual([]);
    await client.deleteLink(ID);
    expect(calls.map((c) => c.url)).toEqual([
      `https://api.test/api/spaces/${ID}/entities?paraRole=project`,
      `https://api.test/api/spaces/${ID}/calendars`,
      `https://api.test/api/spaces/${ID}/task-statuses`,
      `https://api.test/api/search?q=test&spaceId=${ID}`,
      `https://api.test/api/links/${ID}`,
    ]);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and dates', () => {
    expect(parseRetryAfter('10')).toBe(10);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('soon')).toBeNull();
    expect(parseRetryAfter(new Date(61_000).toUTCString(), 1_000)).toBe(60);
  });
});
