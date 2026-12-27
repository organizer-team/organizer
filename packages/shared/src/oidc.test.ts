import { describe, expect, it, vi } from 'vitest';
import {
  OIDC_SCOPE,
  accountApplicationsUrl,
  hasOfflineAccess,
  revocationEndpointOf,
  revokeRefreshToken,
} from './oidc.js';

describe('oidc helpers', () => {
  it('requests offline_access', () => {
    expect(OIDC_SCOPE.split(' ')).toEqual(['openid', 'profile', 'email', 'offline_access']);
  });

  it('hasOfflineAccess reads a granted scope', () => {
    expect(hasOfflineAccess('openid offline_access email')).toBe(true);
    expect(hasOfflineAccess('openid profile email')).toBe(false);
    expect(hasOfflineAccess('openid offline_accessx')).toBe(false);
    expect(hasOfflineAccess(undefined)).toBe(false);
    expect(hasOfflineAccess(null)).toBe(false);
  });

  it('builds the Keycloak URLs', () => {
    expect(revocationEndpointOf('https://kc/realms/r/')).toBe(
      'https://kc/realms/r/protocol/openid-connect/revoke',
    );
    expect(accountApplicationsUrl('https://kc/realms/r')).toBe(
      'https://kc/realms/r/account/applications',
    );
  });
});

describe('revokeRefreshToken', () => {
  const base = { revocationEndpoint: 'https://kc/revoke', clientId: 'organizer', token: 'r t+/' };

  it('posts the RFC 7009 form and answers ok on 2xx', async () => {
    const fetch = vi.fn(async () => ({ ok: true }));
    expect(await revokeRefreshToken({ ...base, fetch })).toBe('ok');
    expect(fetch).toHaveBeenCalledWith('https://kc/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'token=r+t%2B%2F&token_type_hint=refresh_token&client_id=organizer',
    });
  });

  it('answers failed on a non-2xx answer or a rejection (network, timeout)', async () => {
    expect(await revokeRefreshToken({ ...base, fetch: async () => ({ ok: false }) })).toBe(
      'failed',
    );
    expect(
      await revokeRefreshToken({
        ...base,
        fetch: async () => {
          throw new Error('Failed to fetch');
        },
      }),
    ).toBe('failed');
  });
});
