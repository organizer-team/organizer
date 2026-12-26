import { ClientVersion } from '@organizer/shared';
import { z } from 'zod';

/** A client version `x.y.z` (CE-07), default `0.0.0` (no minimum, no newer version known). */
const version = ClientVersion.default('0.0.0');

/** Compares two `x.y.z` versions numerically. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

const schema = z.object({
  OIDC_ISSUER: z
    .url({
      protocol: /^https?$/,
      error: (issue) => (issue.input === undefined ? 'is required' : 'must be an http(s) URL'),
    })
    .refine((v) => !v.endsWith('/'), {
      error: "must not end with '/' (use the token's exact iss, e.g. https://host/realms/name)",
    }),
  WEB_BASE_URL: z
    .url({
      protocol: /^https?$/,
      error: (issue) => (issue.input === undefined ? 'is required' : 'must be an http(s) URL'),
    })
    .refine((v) => !v.endsWith('/'), { error: "must not end with '/'" }),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: (issue) =>
      issue.input === undefined ? 'is required' : 'must be a postgres:// or postgresql:// URL',
  }),
  OIDC_AUDIENCE: z.string().min(1).default('organizer'),
  OIDC_CLIENT_ID: z.string().min(1).default('organizer'),
  JWT_CLOCK_TOLERANCE_SEC: z.coerce.number().int().min(0).default(30),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  MIN_CLIENT_VERSION_IOS: version,
  MIN_CLIENT_VERSION_ANDROID: version,
  LATEST_CLIENT_VERSION_IOS: version,
  LATEST_CLIENT_VERSION_ANDROID: version,
  APP_VERSION: z.string().min(1).max(64).default('dev'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).default(20_000),
});

export interface Config {
  oidcIssuer: string;
  /** PostgreSQL connection URL; the API connects as organizer_app (ADR-009). */
  databaseUrl: string;
  /** Base URL of the web client; invite links are `${webBaseUrl}/invite/<token>`. */
  webBaseUrl: string;
  oidcAudience: string;
  oidcClientId: string;
  jwtClockToleranceSec: number;
  port: number;
  host: string;
  /** The build's version (git SHA baked into the image as `APP_VERSION`; `dev` locally). */
  appVersion: string;
  /** SIGTERM/SIGINT: exit 1 if `app.close()` has not finished within this many ms (default 20 000). */
  shutdownTimeoutMs: number;
  /** `GET /api/client-config` (CE-07): minimum supported and latest mobile app versions. */
  clientVersions: {
    minVersion: { ios: string; android: string };
    latestVersion: { ios: string; android: string };
  };
}

/** Reads and validates the environment; throws an Error naming every invalid variable. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Empty strings count as unset so the defaults apply.
  const input = Object.fromEntries(
    Object.keys(schema.shape).map((k) => [k, env[k] === '' ? undefined : env[k]]),
  );
  const result = schema.safeParse(input);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const c = result.data;
  const wrongOrder = (['IOS', 'ANDROID'] as const).filter(
    (p) => compareVersions(c[`LATEST_CLIENT_VERSION_${p}`], c[`MIN_CLIENT_VERSION_${p}`]) < 0,
  );
  if (wrongOrder.length > 0) {
    const lines = wrongOrder.map(
      (p) => `  LATEST_CLIENT_VERSION_${p}: must not be below MIN_CLIENT_VERSION_${p}`,
    );
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return {
    oidcIssuer: c.OIDC_ISSUER,
    databaseUrl: c.DATABASE_URL,
    webBaseUrl: c.WEB_BASE_URL,
    oidcAudience: c.OIDC_AUDIENCE,
    oidcClientId: c.OIDC_CLIENT_ID,
    jwtClockToleranceSec: c.JWT_CLOCK_TOLERANCE_SEC,
    port: c.PORT,
    host: c.HOST,
    appVersion: c.APP_VERSION,
    shutdownTimeoutMs: c.SHUTDOWN_TIMEOUT_MS,
    clientVersions: {
      minVersion: { ios: c.MIN_CLIENT_VERSION_IOS, android: c.MIN_CLIENT_VERSION_ANDROID },
      latestVersion: { ios: c.LATEST_CLIENT_VERSION_IOS, android: c.LATEST_CLIENT_VERSION_ANDROID },
    },
  };
}
