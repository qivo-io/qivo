/* Standalone Vitest config keeps most src/ suites on plain Vite transforms
 * in the Node environment. Component tests opt into jsdom per file and use
 * the same source alias as the application.
 *
 * convex/ tests run in edge-runtime, the environment closest to the Convex
 * isolate (no node globals leaking into code that will not have them).
 * convex-test must be inlined so its import.meta.glob default and the
 * `global.Convex` syscall proxy are processed by vite inside that VM.
 * Inlining also lets convexTestClock apply convex/convex-test#209 to it, so
 * that each query and mutation reads the test clock. Both projects get the
 * plugin, because some node tests build convex-test backends too. */
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import { catalogKeys, testEnglish } from './scripts/catalog-keys.mts'
import { convexTestClock } from './scripts/convex-test-clock.mjs'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [
    convexTestClock(),
    {
      name: 'qivo-test-messages',
      enforce: 'post',
      transform(code, id) {
        if (id.endsWith('/src/i18n/text.ts'))
          return `const __QIVO_TEST_ENGLISH__ = ${testEnglish}\n${code}`
        if (id.endsWith('/src/i18n/index.ts'))
          return `const __QIVO_CATALOG_KEYS__ = ${catalogKeys}\n${code}`
      },
    },
  ],
  test: {
    /* Runs inside the test environment before the test file is imported,
     * the only hook early enough to plant the deployment settings (SITE_URL
     * and the others) before any module of convex/ loads. See
     * convex/tests/env.setup.ts. The editor teardown waits out Tiptap's
     * deferred destroys before jsdom closes; see
     * src/lib/editorTeardown.setup.ts. */
    setupFiles: ['convex/tests/env.setup.ts', 'src/lib/editorTeardown.setup.ts'],
    server: { deps: { inline: ['convex-test'] } },
    /* Vitest's cache of compiled modules on disk does not take the tsconfig
     * files into its key. After a change to a compiler option, a run would
     * test the old output of every file that did not change itself. */
    fsModuleCache: false,
    /* A test's or hook's limit only has to catch a hang. A test shares the CPU
     * with the other workers, and a busy machine or CI runner makes it several
     * times slower than usual, so every test and hook gets 60 s unless it sets
     * its own. */
    testTimeout: 60_000,
    hookTimeout: 60_000,
    /* tests/contract/** is the LIVE contract pass (vitest.contract.config.mts,
     * `npm run test:contract`): it reseeds and drives the shared dev
     * deployment. `*.test.mts` matches vitest's default include, so without
     * this exclude a plain `vitest run` would pick the live suite up and stop
     * being hermetic. `.claude/**` holds other sessions' git worktrees — whole
     * checkouts, contract suite included — that must not be tested from here.
     * Both temporary directories can hold copies of this checkout and its tests. */
    exclude: [
      ...configDefaults.exclude,
      'tests/contract/**',
      '.local/**',
      '**/.claude/**',
      'temp/**',
      'dev-temp/**',
      'desktop/electron-builder.test.ts',
      'scripts/electron-download.test.mjs',
    ],
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          exclude: ['convex/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'convex',
          environment: 'edge-runtime',
          include: ['convex/**/*.test.ts'],
        },
      },
    ],
  },
})
