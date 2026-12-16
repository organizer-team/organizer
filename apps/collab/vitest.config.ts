import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the cluster-wide roles are created once (shared with the api), before the database tests run
    globalSetup: ['@organizer/db/test-roles'],
  },
});
