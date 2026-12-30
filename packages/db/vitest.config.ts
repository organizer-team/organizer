import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // the cluster-wide roles are created once, before the migration test files run the baseline in
    // parallel (each baseline's guarded CREATE ROLE raced: 23505 on pg_authid_rolname_index)
    globalSetup: ['./src/test-roles.ts'],
  },
});
