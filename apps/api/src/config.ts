import { z } from 'zod';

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
  return {
    oidcIssuer: c.OIDC_ISSUER,
    databaseUrl: c.DATABASE_URL,
    webBaseUrl: c.WEB_BASE_URL,
    oidcAudience: c.OIDC_AUDIENCE,
    oidcClientId: c.OIDC_CLIENT_ID,
    jwtClockToleranceSec: c.JWT_CLOCK_TOLERANCE_SEC,
    port: c.PORT,
    host: c.HOST,
  };
}
