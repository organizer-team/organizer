import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://organizer_collab:x@localhost:5432/organizer',
  KEYCLOAK_ISSUER: 'https://auth.example.test/realms/myapps',
};

describe('loadConfig', () => {
  it('applies the defaults', () => {
    expect(loadConfig(base)).toEqual({
      port: 1234,
      databaseUrl: base.DATABASE_URL,
      issuer: base.KEYCLOAK_ISSUER,
      audience: 'organizer',
      clientId: 'organizer',
      jwtClockToleranceSec: 30,
      storeDebounceMs: 2000,
      storeMaxDebounceMs: 10000,
      checkpointIntervalMs: 600000,
      appVersion: 'dev',
      shutdownTimeoutMs: 20000,
    });
  });

  it('reads every variable', () => {
    const c = loadConfig({
      ...base,
      COLLAB_PORT: '4000',
      KEYCLOAK_AUDIENCE: 'aud',
      STORE_DEBOUNCE_MS: '50',
      STORE_MAX_DEBOUNCE_MS: '60',
      CHECKPOINT_INTERVAL_MS: '70',
      APP_VERSION: 'abc123',
      SHUTDOWN_TIMEOUT_MS: '5000',
    });
    expect([
      c.port,
      c.audience,
      c.storeDebounceMs,
      c.storeMaxDebounceMs,
      c.checkpointIntervalMs,
      c.appVersion,
      c.shutdownTimeoutMs,
    ]).toEqual([4000, 'aud', 50, 60, 70, 'abc123', 5000]);
  });

  it('fails fast naming every invalid variable', () => {
    expect(() => loadConfig({})).toThrow(
      /DATABASE_URL: is required[\s\S]*KEYCLOAK_ISSUER: is required/,
    );
    expect(() => loadConfig({ ...base, KEYCLOAK_ISSUER: 'https://x/realms/y/' })).toThrow(
      /KEYCLOAK_ISSUER/,
    );
    expect(() => loadConfig({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, COLLAB_PORT: 'abc' })).toThrow(/COLLAB_PORT/);
    expect(() => loadConfig({ ...base, STORE_DEBOUNCE_MS: '0' })).toThrow(/STORE_DEBOUNCE_MS/);
    expect(() =>
      loadConfig({ ...base, STORE_DEBOUNCE_MS: '500', STORE_MAX_DEBOUNCE_MS: '100' }),
    ).toThrow(/STORE_MAX_DEBOUNCE_MS/);
  });
});
