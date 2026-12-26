import { z } from 'zod';

const ms = (def: number) => z.coerce.number().int().min(1).default(def);

const schema = z.object({
  COLLAB_PORT: z.coerce.number().int().min(0).max(65535).default(1234),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: (issue) =>
      issue.input === undefined ? 'is required' : 'must be a postgres:// or postgresql:// URL',
  }),
  KEYCLOAK_ISSUER: z
    .url({
      protocol: /^https?$/,
      error: (issue) => (issue.input === undefined ? 'is required' : 'must be an http(s) URL'),
    })
    .refine((v) => !v.endsWith('/'), {
      error: "must not end with '/' (use the token's exact iss, e.g. https://host/realms/name)",
    }),
  KEYCLOAK_AUDIENCE: z.string().min(1).default('organizer'),
  KEYCLOAK_CLIENT_ID: z.string().min(1).default('organizer'),
  JWT_CLOCK_TOLERANCE_SEC: z.coerce.number().int().min(0).default(30),
  STORE_DEBOUNCE_MS: ms(2000),
  STORE_MAX_DEBOUNCE_MS: ms(10_000),
  CHECKPOINT_INTERVAL_MS: ms(600_000),
  APP_VERSION: z.string().min(1).max(64).default('dev'),
  SHUTDOWN_TIMEOUT_MS: ms(20_000),
});

export interface CollabConfig {
  port: number;
  /** PostgreSQL URL of a login role granted organizer_collab (ADR-018). */
  databaseUrl: string;
  /** Exact `iss` of the Keycloak realm (no trailing slash). */
  issuer: string;
  /** Required member of the token's `aud`. */
  audience: string;
  /** Required `azp`. */
  clientId: string;
  jwtClockToleranceSec: number;
  /** onStoreDocument debounce and its maximum, in ms. */
  storeDebounceMs: number;
  storeMaxDebounceMs: number;
  /** Automatic checkpoint interval per loaded document, in ms. */
  checkpointIntervalMs: number;
  /** The build's version (git SHA baked into the image as `APP_VERSION`; `dev` locally). */
  appVersion: string;
  /** SIGTERM/SIGINT: exit 1 if the shutdown has not finished within this many ms (default 20 000). */
  shutdownTimeoutMs: number;
}

/** Reads and validates the environment; throws an Error naming every invalid variable. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): CollabConfig {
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
  if (c.STORE_MAX_DEBOUNCE_MS < c.STORE_DEBOUNCE_MS) {
    throw new Error(
      'Invalid configuration:\n  STORE_MAX_DEBOUNCE_MS: must not be less than STORE_DEBOUNCE_MS',
    );
  }
  return {
    port: c.COLLAB_PORT,
    databaseUrl: c.DATABASE_URL,
    issuer: c.KEYCLOAK_ISSUER,
    audience: c.KEYCLOAK_AUDIENCE,
    clientId: c.KEYCLOAK_CLIENT_ID,
    jwtClockToleranceSec: c.JWT_CLOCK_TOLERANCE_SEC,
    storeDebounceMs: c.STORE_DEBOUNCE_MS,
    storeMaxDebounceMs: c.STORE_MAX_DEBOUNCE_MS,
    checkpointIntervalMs: c.CHECKPOINT_INTERVAL_MS,
    appVersion: c.APP_VERSION,
    shutdownTimeoutMs: c.SHUTDOWN_TIMEOUT_MS,
  };
}
