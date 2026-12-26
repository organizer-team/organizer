import { createKeySet, discoverJwksUri } from '@organizer/auth';
import { createDb } from '@organizer/db';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { registerShutdown } from './shutdown.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const jwksUri = await discoverJwksUri(config.oidcIssuer);
  // The db exists before the app; pool errors go to the app logger once it exists, to console.warn before.
  const logRef: { current?: { warn: (obj: object, msg: string) => void } } = {};
  const db = createDb(config.databaseUrl, {
    onPoolError: (err) =>
      logRef.current
        ? logRef.current.warn({ err }, 'database pool error (idle client)')
        : console.warn('database pool error (idle client):', err.message),
  });
  const app = await buildApp({
    config,
    keySet: createKeySet(jwksUri),
    db,
    logger: true,
    live: { listenUrl: config.databaseUrl },
  }).catch(async (err: unknown) => {
    await db.destroy();
    throw err;
  });
  logRef.current = app.log;
  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    await app.close(); // onClose destroys the db
    throw err;
  }
  registerShutdown(app, { timeoutMs: config.shutdownTimeoutMs });
}

main().catch((err: unknown) => {
  // One line, no stack: config and discovery errors carry a complete message.
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    `Startup failed: ${message.replace(/:\s*\n\s*/g, ': ').replace(/\s*\n\s*/g, '; ')}`,
  );
  process.exit(1);
});
