import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  AccessTokenError,
  avatarUrlOf,
  createAccessTokenVerifier,
  discoverJwksUri,
  NO_ACCESS,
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
      resource_access: { organizer: { roles: ['user'] } },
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

  it('accepts an access token issued with an offline token (offline_access in scope) unchanged', async () => {
    const { verifier, sign } = await setup();
    const base = { email: 'a@b.c', name: 'A', email_verified: true };
    const online = await verifier.verify(await sign({ ...base, scope: 'openid profile email' }));
    const offline = await verifier.verify(
      await sign({
        ...base,
        scope: 'openid profile email offline_access',
        realm_access: { roles: ['offline_access', 'default-roles-myapps'] },
      }),
    );
    expect(offline.aud).toEqual(['organizer', 'account']);
    expect(offline.azp).toBe('organizer');
    expect(offline.resource_access).toEqual({ organizer: { roles: ['user'] } });
    expect(toAuthUser(offline)).toEqual(toAuthUser(online));
  });

  it('rejects a token without the client role user with reason no_access', async () => {
    const { verifier, sign } = await setup();
    for (const resource_access of [
      undefined,
      {},
      { organizer: { roles: [] } },
      { organizer: { roles: ['admin'] } },
      { account: { roles: ['user'] } },
      { organizer: { roles: 'user' } },
    ]) {
      const err = await verifier.verify(await sign({ resource_access })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AccessTokenError);
      expect((err as AccessTokenError).reason).toBe(NO_ACCESS);
    }
  });

  it('checks the role only after the other claims (a wrong azp stays claim_azp)', async () => {
    const { verifier, sign } = await setup();
    const err = await verifier
      .verify(await sign({ azp: 'other', resource_access: undefined }))
      .catch((e: unknown) => e);
    expect((err as AccessTokenError).reason).toBe('claim_azp');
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

describe('picture (avatar)', () => {
  it('keeps a valid https picture claim', () => {
    const picture = 'https://lh3.example.com/a/photo.jpg?sz=96';
    expect(toAuthUser({ sub: 's', azp: 'organizer', picture })).toEqual({ sub: 's', picture });
  });

  it('has no picture when the claim is missing', () => {
    expect(toAuthUser({ sub: 's', azp: 'organizer' })).toEqual({ sub: 's' });
  });

  it('ignores an invalid picture claim', () => {
    for (const bad of [
      'http://example.com/a.png',
      'HTTPS://example.com/a.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '/relative/a.png',
      'https://',
      'https://exa mple.com/a.png',
      'https://example.com/a.png\n',
      'https://user:pw@example.com/a.png',
      'https://example.com/a\u0085b',
      'https://example.com/caf\u00e9.png',
      `https://example.com/${'a'.repeat(2048)}`,
      42,
      null,
      { url: 'https://example.com' },
    ]) {
      expect(toAuthUser({ sub: 's', azp: 'organizer', picture: bad })).toEqual({ sub: 's' });
    }
  });

  it('keeps a URL of exactly 2048 characters', () => {
    const url = `https://example.com/${'a'.repeat(2048 - 'https://example.com/'.length)}`;
    expect(url).toHaveLength(2048);
    expect(avatarUrlOf(url)).toBe(url);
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
