import { defineConfig } from 'vitest/config';

// Unit tests of the Edge Functions: no network, no local stack (run by `pnpm test` and CI).
export default defineConfig({
  test: {
    include: ['tests/functions/*.test.ts'],
  },
});
