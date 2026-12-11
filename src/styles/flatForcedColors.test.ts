// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/** Every declaration of `css`, also those inside media queries. */
function declarations(css: string) {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  const found: { selector: string; property: string; value: string }[] = []
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) walk(rule.cssRules)
      else if (rule instanceof CSSStyleRule)
        for (const property of rule.style)
          found.push({
            selector: rule.selectorText,
            property,
            value: rule.style.getPropertyValue(property),
          })
    }
  }
  if (style.sheet) walk(style.sheet.cssRules)
  style.remove()
  return found
}

it("hides the flat layout's lines in a color that a forced-colors theme keeps hidden", () => {
  const lines = declarations(readFileSync(join(__dirname, 'flat.css'), 'utf8')).filter(
    ({ property }) => /^(border|outline)|-frame$/.test(property),
  )
  expect(lines.filter(({ value }) => /\btransparent\b/.test(value))).toEqual([])
  expect(
    lines
      .filter(({ value }) => value.includes('var(--border-hidden)'))
      .map(({ property }) => property),
  ).toEqual(expect.arrayContaining(['--board-body-frame', '--board-heading-frame', 'border-color']))
})
