import { defineConfig } from 'vitest/config';

/**
 * Config for `npm run test:live` only: the opt-in test against a running REW
 * (`REW_LIVE_TEST=1`; see CONTRIBUTING.md). `vitest.config.ts` excludes these
 * files, so `npm test` and CI never load them.
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.live.test.ts'],
    reporters: ['verbose'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 60_000
  }
});
