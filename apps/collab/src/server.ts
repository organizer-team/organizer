import { createRemoteJWKSet, discoverJwksUri } from '@organizer/auth';
import { createDb } from '@organizer/db';
import pino from 'pino';
import { createCollabServer } from './collab.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = pino({ name: 'collab' });
  const jwksUri = await discoverJwksUri(config.issuer);
  const keySet = createRemoteJWKSet(jwksUri);
  // Load the signing keys now: startup fails if they cannot be fetched.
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

  let closing = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (closing) {
      log.warn({ signal }, 'Shutdown already in progress; signal ignored');
      return;
    }
    closing = true;
    log.info({ signal }, 'Shutting down');
    collab.shutdown().then(
      () => process.exit(0),
      (err: unknown) => {
        log.error({ err }, 'Shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

main().catch((err: unknown) => {
  // One line, no stack: config and discovery errors carry a complete message.
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    `Startup failed: ${message.replace(/:\s*\n\s*/g, ': ').replace(/\s*\n\s*/g, '; ')}`,
  );
  process.exit(1);
});
