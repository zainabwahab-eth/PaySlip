import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    env: { NODE_ENV: 'test' },
    // e2e tests share one real database; run files one at a time.
    fileParallelism: false,
    // Calls go to real sandboxes and a remote database; slow links need room.
    testTimeout: 120_000,
    hookTimeout: 30_000,
  },
});
