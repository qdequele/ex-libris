import { defineConfig } from 'vitest/config';

// Unit tests cover the pure modules of src/lib (no React Native import).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
