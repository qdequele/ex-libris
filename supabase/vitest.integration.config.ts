import { defineConfig } from 'vitest/config';

// Integration tests against the running local stack (`pnpm test:functions`): Supabase
// (`supabase start`, functions served), Meilisearch (`pnpm meili:up`, `pnpm ingest setup`).
export default defineConfig({
  test: {
    include: ['tests/functions/integration/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
