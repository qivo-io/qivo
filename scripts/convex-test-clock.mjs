import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/* Applies convex/convex-test#209 to the installed convex-test as Vitest loads
   it, until a convex-test release fixes convex/convex-test#192.

   convex-test 0.0.63 and later pin the time of each query and mutation to the
   later of the test clock and the last commit's timestamp, rounded up to the
   millisecond. Two commits in one millisecond of a frozen fake clock make the
   second one a nanosecond later, so every later transaction reads the clock
   1 ms ahead of the test. It stores times 1 ms after the test's clock, and its
   runAfter(0) is due 1 ms later, so vi.advanceTimersByTime(0) does not run it.
   #209 pins the time to the test clock alone, as the backend pins it to the
   wall clock, which Convex keeps apart from the database's commit timestamps
   (docs.convex.dev/database/advanced/commit-timestamp). Commit timestamps
   still increase.

   The edit stays on its line, so line numbers in stack traces still match
   the installed file. The patch refuses any other convex-test version, and
   an edit that does not match exactly one place, so an upgrade fails here
   until someone checks it. Delete this file, its declarations, its test and
   its use in vitest.config.mts once the installed convex-test pins the time
   to the test clock. */

/** The convex-test version that the edit was checked against. */
export const CONVEX_TEST_VERSION = '0.0.76'

/** The edit to dist/index.js, as the text it replaces and its replacement. */
const EDIT = [
  'this._udfTime = Math.max(frameworkNow(), Number((this._lastCommitTs + 999999n) / 1000000n));',
  'this._udfTime = frameworkNow();',
]

/**
 * Returns convex-test's dist/index.js with each transaction's time pinned to
 * the test clock.
 *
 * Throws when `version` is not CONVEX_TEST_VERSION, or when the text the
 * edit replaces is missing from `code` or appears more than once.
 */
export function withTestClock(code, version) {
  if (version !== CONVEX_TEST_VERSION) {
    throw new Error(
      `convex-test is ${version}, but scripts/convex-test-clock.mjs patches ${CONVEX_TEST_VERSION}. ` +
        `If ${version} pins a transaction's time to the test clock, delete the patch as that file says. ` +
        `Otherwise check its edit against ${version} and update CONVEX_TEST_VERSION.`,
    )
  }
  const [from, to] = EDIT
  const count = code.split(from).length - 1
  if (count !== 1) {
    throw new Error(
      `convex-test ${version} has ${count} copies of \`${from}\`, so scripts/convex-test-clock.mjs ` +
        'cannot pin a transaction to the test clock. Check its edit against this file.',
    )
  }
  return code.replace(from, () => to)
}

/** A Vite plugin that applies withTestClock to convex-test's dist/index.js. */
export function convexTestClock() {
  return {
    name: 'qivo:convex-test-clock',
    transform(code, id) {
      const file = id.split('?')[0]
      if (!file.endsWith('/node_modules/convex-test/dist/index.js')) return null
      const manifest = JSON.parse(readFileSync(join(dirname(file), '..', 'package.json'), 'utf8'))
      // The edit moves no code to another line, so the source map stays valid.
      return { code: withTestClock(code, manifest.version), map: null }
    },
  }
}
