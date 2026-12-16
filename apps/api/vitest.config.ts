import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the cluster-wide roles are created once, before the database test files run in parallel
    globalSetup: ['@organizer/db/test-roles'],
  },
});
