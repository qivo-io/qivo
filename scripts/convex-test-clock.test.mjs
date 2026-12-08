import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONVEX_TEST_VERSION, withTestClock } from './convex-test-clock.mjs'

const installed = readFileSync(
  new URL('../node_modules/convex-test/dist/index.js', import.meta.url),
  'utf8',
)

describe('withTestClock', () => {
  it('refuses another convex-test version', () => {
    expect(() => withTestClock(installed, '0.0.77')).toThrow(
      `convex-test is 0.0.77, but scripts/convex-test-clock.mjs patches ${CONVEX_TEST_VERSION}`,
    )
  })

  it('refuses code where the edited line is missing or appears twice', () => {
    const line =
      'this._udfTime = Math.max(frameworkNow(), Number((this._lastCommitTs + 999999n) / 1000000n));'
    expect(() =>
      withTestClock(
        installed.replace(line, 'this._udfTime = frameworkNow();'),
        CONVEX_TEST_VERSION,
      ),
    ).toThrow(`has 0 copies of \`${line}\``)
    expect(() => withTestClock(`${installed}\n${line}\n`, CONVEX_TEST_VERSION)).toThrow(
      `has 2 copies of \`${line}\``,
    )
  })
})
