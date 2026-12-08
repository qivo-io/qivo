import type { Plugin } from 'vite'

/** The convex-test version that the edit was checked against. */
export const CONVEX_TEST_VERSION: string

/** convex-test's dist/index.js with each transaction's time pinned to the
 * test clock. Throws on another version, or when the edit does not match
 * exactly one place. */
export function withTestClock(code: string, version: string): string

/** A Vite plugin that applies withTestClock to convex-test's dist/index.js. */
export function convexTestClock(): Plugin
