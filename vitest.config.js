import { configDefaults, defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Unit tests run under plain Node. better-sqlite3 ships N-API prebuilds, so the
// same binary loads in Node (tests) and Electron (app) with no rebuild step.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/renderer'),
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  test: {
    environment: 'node',
    // The defaults (5 s per test, 10 s per hook) are too tight for pipeline tests on
    // a loaded Windows CI runner: railsRoutes.pipeline timed out there with no bug.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // Two lanes. Wall-clock budget tests (*.perf.test.js) go in `perf`, which
    // has a higher groupOrder, so it starts only after every `unit` file has
    // finished, and runs its files one at a time. Parallel test files then
    // cannot slow a timing check past its budget (MODST-009).
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/**/*.test.js'],
          exclude: [...configDefaults.exclude, 'tests/**/*.perf.test.js'],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'perf',
          include: ['tests/**/*.perf.test.js'],
          sequence: { groupOrder: 1 },
          fileParallelism: false,
        },
      },
    ],
  },
});
