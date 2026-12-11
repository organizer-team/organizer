/** Fastify REST API. */
export const serviceName = 'api';
export { buildApp, type BuildAppOptions } from './app.js';
export { loadConfig, type Config } from './config.js';
export { withUserTx } from './db/with-user-tx.js';
export { resolveUser, displayNameOf } from './users.js';
export { UserForbiddenError, type CurrentUser } from './plugins/auth.js';
