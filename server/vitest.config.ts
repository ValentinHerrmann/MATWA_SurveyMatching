import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: process.env.MATWS_LIVE ? [] : ['test/matws.live.test.ts'],
    testTimeout: 30_000,
    pool: 'forks',
  },
});
