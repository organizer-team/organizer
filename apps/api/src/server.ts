import { createRemoteJWKSet, discoverJwksUri } from '@organizer/auth';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { registerShutdown } from './shutdown.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const jwksUri = await discoverJwksUri(config.oidcIssuer);
  const app = await buildApp({ config, keySet: createRemoteJWKSet(jwksUri), logger: true });
  await app.listen({ port: config.port, host: config.host });
  registerShutdown(app);
}

main().catch((err: unknown) => {
  // One line, no stack: config and discovery errors carry a complete message.
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    `Startup failed: ${message.replace(/:\s*\n\s*/g, ': ').replace(/\s*\n\s*/g, '; ')}`,
  );
  process.exit(1);
});
