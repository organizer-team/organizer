import { createKeySet, discoverJwksUri } from '@organizer/auth';
import { createDb } from '@organizer/db';
import pino from 'pino';
import { createCollabServer } from './collab.js';
import { loadConfig } from './config.js';
import { registerShutdown } from './shutdown.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = pino({ name: 'collab' });
  const jwksUri = await discoverJwksUri(config.issuer);
  const keySet = createKeySet(jwksUri);
  // Startup fails if the signing keys cannot be fetched.
  await keySet.reload();
  const db = createDb(config.databaseUrl, {
    onPoolError: (err) => log.warn({ err }, 'database pool error (idle client)'),
  });
  const collab = createCollabServer({
    config,
    keySet,
    db,
    listenUrl: config.databaseUrl,
    logger: log,
    jwksReady: () => keySet.jwks() !== undefined,
  });
  try {
    await collab.listen();
  } catch (err) {
    await collab.shutdown().catch(() => undefined);
    throw err;
  }

  registerShutdown(() => collab.shutdown(), { log, timeoutMs: config.shutdownTimeoutMs });
}

main().catch((err: unknown) => {
  // One line, no stack: config and discovery errors carry a complete message.
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    `Startup failed: ${message.replace(/:\s*\n\s*/g, ': ').replace(/\s*\n\s*/g, '; ')}`,
  );
  process.exit(1);
});
