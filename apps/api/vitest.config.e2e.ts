import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // The files share one Anvil chain and some of them rewind it (evm_revert), so they run one at a time.
    fileParallelism: false,
  },
});
