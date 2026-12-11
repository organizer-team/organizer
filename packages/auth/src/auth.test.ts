import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  AccessTokenError,
  createAccessTokenVerifier,
  discoverJwksUri,
  toAuthUser,
} from './index.js';

const ISS = 'https://auth.example.test/realms/test';
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const verifier = createAccessTokenVerifier({
    issuer: ISS,
    audience: 'organizer',
    clientId: 'organizer',
    clockToleranceSec: 30,
    keySet: createLocalJWKSet({ keys: [jwk] }),
  });
  const now = Math.floor(Date.now() / 1000);
  const sign = (claims: Record<string, unknown>) =>
    new SignJWT({
      iss: ISS,
      aud: ['organizer', 'account'],
      azp: 'organizer',
      typ: 'Bearer',
      sub: 'user-1',
      iat: now,
      exp: now + 300,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(privateKey);
  return { verifier, sign };
}

describe('createAccessTokenVerifier', () => {
  it('accepts a valid token', async () => {
    const { verifier, sign } = await setup();
    const claims = await verifier.verify(await sign({ email: 'a@b.c' }));
    expect(claims.sub).toBe('user-1');
  });

  it('rejects a wrong azp with reason claim_azp', async () => {
    const { verifier, sign } = await setup();
    const err = await verifier.verify(await sign({ azp: 'other' })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccessTokenError);
    expect((err as AccessTokenError).reason).toBe('claim_azp');
  });

  it('rejects an expired token with reason expired', async () => {
    const { verifier, sign } = await setup();
    const now = Math.floor(Date.now() / 1000);
    const err = await verifier
      .verify(await sign({ exp: now - 120, iat: now - 600 }))
      .catch((e: unknown) => e);
    expect((err as AccessTokenError).reason).toBe('expired');
  });

  it('rejects garbage with reason malformed', async () => {
    const { verifier } = await setup();
    const err = await verifier.verify('not-a-jwt').catch((e: unknown) => e);
    expect((err as AccessTokenError).reason).toBe('malformed');
  });
});

describe('toAuthUser', () => {
  it('maps claims and drops wrongly typed ones', () => {
    expect(
      toAuthUser({
        sub: 's',
        azp: 'organizer',
        email: 'a@b.c',
        email_verified: 'yes',
        name: 'Ann',
        preferred_username: 'ann',
      }),
    ).toEqual({ sub: 's', email: 'a@b.c', name: 'Ann', username: 'ann' });
  });
});

describe('discoverJwksUri', () => {
  const fakeFetch = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('returns jwks_uri when the issuer matches exactly', async () => {
    const url = await discoverJwksUri(
      ISS,
      fakeFetch({ issuer: ISS, jwks_uri: `${ISS}/protocol/openid-connect/certs` }),
    );
    expect(url.href).toBe(`${ISS}/protocol/openid-connect/certs`);
  });

  it('fails on issuer mismatch', async () => {
    await expect(
      discoverJwksUri(ISS, fakeFetch({ issuer: 'https://evil', jwks_uri: 'https://x/certs' })),
    ).rejects.toThrow(`OIDC discovery failed for ${ISS}`);
  });

  it('fails when the document issuer differs only by a trailing slash', async () => {
    await expect(
      discoverJwksUri(ISS, fakeFetch({ issuer: `${ISS}/`, jwks_uri: 'https://x/certs' })),
    ).rejects.toThrow(/does not match/);
  });

  it('fails with a clear error on timeout', async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    await expect(discoverJwksUri(ISS, hang, 20)).rejects.toThrow(
      new RegExp(`OIDC discovery failed for ${escapeRegExp(ISS)}: .*timed out after 20 ms`),
    );
  });

  it('fails on HTTP error and missing jwks_uri', async () => {
    await expect(discoverJwksUri(ISS, fakeFetch({}, 500))).rejects.toThrow(/HTTP 500/);
    await expect(discoverJwksUri(ISS, fakeFetch({ issuer: ISS }))).rejects.toThrow(/jwks_uri/);
  });
});
