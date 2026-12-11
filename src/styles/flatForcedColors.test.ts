import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const stylesheet = (name: string) =>
  readFileSync(join(__dirname, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every `property: value` of `css`, also those inside media queries. */
function declarations(css: string) {
  return [...css.matchAll(/([-\w]+)\s*:\s*([^;{}]+)[;}]/g)].map(([, property, value]) => ({
    property,
    value: value.trim(),
  }))
}

/** `value` without its `color-mix()` calls, whatever they nest. */
function withoutColorMix(value: string) {
  let rest = ''
  let depth = 0
  for (let at = 0; at < value.length; at++) {
    if (depth === 0 && value.startsWith('color-mix(', at)) {
      depth = 1
      at += 'color-mix('.length - 1
    } else if (depth === 0) rest += value[at]
    else if (value[at] === '(') depth++
    else if (value[at] === ')') depth--
  }
  return rest
}

/** The border and outline declarations of `css` that hide a line with the
    plain color `transparent`, which a forced-colors theme draws. A line in
    a color mixed with `transparent` is a visible line and is left alone. */
function linesHiddenWithTransparent(css: string) {
  return declarations(css).filter(
    ({ property, value }) =>
      /^(border|outline)|-frame$/.test(property) && /\btransparent\b/.test(withoutColorMix(value)),
  )
}

describe("the flat layout's hidden lines", () => {
  it('are hidden through --border-hidden, never with the plain color transparent', () => {
    const flat = stylesheet('flat.css')
    expect(linesHiddenWithTransparent(flat)).toEqual([])
    expect(
      declarations(flat)
        .filter(({ value }) => value.includes('var(--border-hidden)'))
        .map(({ property }) => property),
    ).toEqual(
      expect.arrayContaining(['--board-body-frame', '--board-heading-frame', 'border-color']),
    )
  })

  it('leave a line in a color mixed with transparent alone', () => {
    const divider =
      '.row { border-top: 1px solid color-mix(in srgb, var(--border) 55%, transparent); }'
    expect(linesHiddenWithTransparent(divider)).toEqual([])
    expect(
      linesHiddenWithTransparent(divider.replace('var(--border)', 'var(--edge, var(--border))')),
    ).toEqual([])
    expect(linesHiddenWithTransparent(divider.replace(/color-mix\(.*\)/, 'transparent'))).toEqual([
      { property: 'border-top', value: '1px solid transparent' },
    ])
  })

  it('take --border-hidden, which is transparent, and Canvas under forced colors', () => {
    const tokens = stylesheet('tokens.css')
    const forced = /@media\s*\(forced-colors:\s*active\)\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g
    const hidden = (css: string) =>
      declarations(css)
        .filter(({ property }) => property === '--border-hidden')
        .map(({ value }) => value)
    expect(hidden(tokens.replace(forced, ''))).toEqual(['transparent'])
    expect([...tokens.matchAll(forced)].flatMap(([, rules]) => hidden(rules))).toEqual(['Canvas'])
  })
})
