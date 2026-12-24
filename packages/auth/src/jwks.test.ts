import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  AccessTokenError,
  createAccessTokenVerifier,
  createKeySet,
  isKeyFetchFailure,
  KeyFetchError,
} from './index.js';

const ISS = 'https://auth.example.test/realms/test';
const JWKS_URI = new URL(`${ISS}/protocol/openid-connect/certs`);

type Mode = 'ok' | 'down' | 'http500' | 'not_json' | 'hang';

/** A JWKS endpoint (injected fetch, no network) whose behaviour the test switches. */
async function setup(cacheMaxAgeMs = 600_000) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const state = { mode: 'ok' as Mode, calls: 0 };
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    state.calls += 1;
    switch (state.mode) {
      case 'ok':
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      case 'down':
        throw new TypeError('fetch failed');
      case 'http500':
        return new Response('oops', { status: 500 });
      case 'not_json':
        return new Response('<html>', { status: 200 });
      case 'hang':
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
    }
  }) as unknown as typeof fetch;
  const keySet = createKeySet(JWKS_URI, { fetch: fakeFetch, timeoutMs: 20, cacheMaxAgeMs });
  const verifier = createAccessTokenVerifier({
    issuer: ISS,
    audience: 'organizer',
    clientId: 'organizer',
    clockToleranceSec: 30,
    keySet,
  });
  const now = Math.floor(Date.now() / 1000);
  const sign = (kid = 'k1', claims: Record<string, unknown> = {}) =>
    new SignJWT({
      iss: ISS,
      aud: 'organizer',
      azp: 'organizer',
      resource_access: { organizer: { roles: ['user'] } },
      sub: 'u',
      iat: now,
      exp: now + 300,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid })
      .sign(privateKey);
  const reasonOf = (token: string) =>
    verifier.verify(token).then(
      () => 'ok',
      (e: unknown) => (e as AccessTokenError).reason,
    );
  return { state, sign, reasonOf, keySet };
}

describe('createKeySet: JWKS fetch failures', () => {
  it.each(['down', 'http500', 'not_json', 'hang'] as const)(
    'no keys fetched yet, endpoint %s -> reason unavailable',
    async (mode) => {
      const { state, sign, reasonOf } = await setup();
      state.mode = mode;
      expect(await reasonOf(await sign())).toBe('unavailable');
    },
  );

  it('a cached key is served without a refetch while the endpoint is down', async () => {
    const { state, sign, reasonOf } = await setup();
    expect(await reasonOf(await sign())).toBe('ok');
    state.mode = 'down';
    const calls = state.calls;
    expect(await reasonOf(await sign())).toBe('ok');
    expect(state.calls).toBe(calls);
  });

  it('a stale cached key still works when the refetch fails', async () => {
    const { state, sign, reasonOf } = await setup(0); // every verify refetches
    expect(await reasonOf(await sign())).toBe('ok');
    state.mode = 'down';
    expect(await reasonOf(await sign())).toBe('ok');
    expect(state.calls).toBeGreaterThan(1);
  });

  it('an unknown kid during an outage -> unavailable', async () => {
    const { state, sign, reasonOf } = await setup(0);
    expect(await reasonOf(await sign())).toBe('ok');
    state.mode = 'http500';
    expect(await reasonOf(await sign('k2'))).toBe('unavailable');
  });

  it('token faults stay token faults', async () => {
    const { sign, reasonOf } = await setup();
    const now = Math.floor(Date.now() / 1000);
    expect(await reasonOf(await sign('k1', { exp: now - 120 }))).toBe('expired');
    expect(await reasonOf(await sign('k1', { aud: 'other' }))).toBe('claim_aud');
    expect(await reasonOf(await sign('k1', { iss: 'https://evil' }))).toBe('claim_iss');
    const token = await sign();
    const [h, p] = token.split('.');
    expect(await reasonOf(`${h}.${p}.${'A'.repeat(342)}`)).toBe('invalid_signature');
  });

  it('reload() fetches now, rejects on failure and keeps the previous set as the fallback', async () => {
    const { state, sign, reasonOf, keySet } = await setup(0);
    expect(keySet.jwks()).toBeUndefined();
    state.mode = 'down';
    await expect(keySet.reload()).rejects.toThrow();
    expect(keySet.jwks()).toBeUndefined();
    state.mode = 'ok';
    await keySet.reload();
    expect(keySet.jwks()?.keys).toHaveLength(1);
    state.mode = 'http500';
    await expect(keySet.reload()).rejects.toThrow();
    expect(keySet.jwks()?.keys).toHaveLength(1);
    expect(await reasonOf(await sign())).toBe('ok'); // served by the fallback
  });

  it('an unexpected error that is not a key fetch stays invalid_token (401), not unavailable', async () => {
    const verifier = createAccessTokenVerifier({
      issuer: ISS,
      audience: 'organizer',
      clientId: 'organizer',
      clockToleranceSec: 30,
      keySet: async () => {
        throw new TypeError('bug in the key resolver');
      },
    });
    const { sign } = await setup();
    const err = await verifier.verify(await sign()).catch((e: unknown) => e);
    expect((err as AccessTokenError).reason).toBe('invalid_token');
    expect(isKeyFetchFailure(new Error('x'))).toBe(false);
    expect(isKeyFetchFailure(new KeyFetchError(new Error('x')))).toBe(true);
  });
});
