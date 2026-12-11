// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'flat.css'), 'utf8')

function styleRules(rules: CSSRuleList): CSSStyleRule[] {
  return [...rules].flatMap((rule) => {
    if (rule instanceof CSSStyleRule) return [rule]
    if (rule instanceof CSSMediaRule) return styleRules(rule.cssRules)
    return []
  })
}

/** The rules of flat.css for a rail row's "…", at every width and pointer. */
function rowMenuRules() {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  const found = style.sheet
    ? styleRules(style.sheet.cssRules).filter((rule) => rule.selectorText.includes('data-row-menu'))
    : []
  style.remove()
  return found
}

function rail() {
  document.documentElement.dataset.layout = 'flat'
  document.body.innerHTML = `
    <aside class="planner-sidebar">
      <div data-project-row="rest"><button>Rest</button><button data-row-menu aria-expanded="false">…</button></div>
      <div data-project-row="current" data-on><button>Current</button><button data-row-menu>…</button></div>
      <div data-subproject-row="open"><button>Open</button><button data-row-menu aria-expanded="true">…</button></div>
      <div data-subproject-row="focused"><button>Focused</button><button data-row-menu>…</button></div>
    </aside>`
}

function menu(row: string) {
  const found = document.querySelector(
    `:is([data-project-row="${row}"], [data-subproject-row="${row}"]) [data-row-menu]`,
  )
  if (!found) throw new Error(`no menu on ${row}`)
  return found
}

afterEach(() => {
  delete document.documentElement.dataset.layout
  document.body.innerHTML = ''
})

describe("the flat layout's rail row menu", () => {
  const rules = rowMenuRules()
  const hidden = (element: Element) =>
    rules.some((rule) => rule.style.opacity === '0' && element.matches(rule.selectorText))

  it('waits on a row at rest and shows on the current row and while its menu is open', () => {
    rail()
    expect(hidden(menu('rest'))).toBe(true)
    expect(hidden(menu('current'))).toBe(false)
    expect(hidden(menu('open'))).toBe(false)
  })

  it('shows while the keyboard focus is in its row', () => {
    rail()
    document.querySelector<HTMLElement>('[data-subproject-row="focused"] button')?.focus()
    expect(hidden(menu('focused'))).toBe(false)
  })

  it('stays in reach of Tab and screen readers while it waits', () => {
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) {
      expect(rule.style.display).toBe('')
      expect(rule.style.visibility).toBe('')
    }
  })
})
