// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

beforeAll(() => {
  const style = document.createElement('style')
  style.textContent = ['tokens.css', 'workspace.css']
    .map((file) => readFileSync(join(__dirname, file), 'utf8'))
    .join('\n')
  document.head.append(style)
  return () => {
    style.remove()
    document.body.replaceChildren()
  }
})

function workspace(view: string, body: string) {
  document.body.innerHTML = `<div class="workspace-shell planner-shell">
    <main><div data-workspace-view="${view}"><div data-kept-content>${body}</div></div></main>
  </div>`
  const shell = getComputedStyle(document.querySelector('.workspace-shell')!)
  return { maxWidth: shell.maxWidth, contentMax: shell.getPropertyValue('--workspace-content-max') }
}

const note = '<div class="qivo-empty-state"></div>'

describe('the full-view empty card', () => {
  it.each([
    ['a view body', 'overview', note],
    ['the Board', 'kanban', `<div data-board-root>${note}</div>`],
    ['Overview', 'overview', `<div data-overview-root>${note}</div>`],
    ['Roadmap', 'roadmap', `<div data-roadmap-root><div class="roadmap-view">${note}</div></div>`],
  ])('keeps the workspace width and spans the top of %s', (_, view, body) => {
    const populated = workspace(view, '<div>Tasks</div>')
    expect(workspace(view, body)).toEqual(populated)
    const card = getComputedStyle(document.querySelector('.qivo-empty-state')!)
    expect(card.maxWidth).toBe('none')
    expect(card.width).toBe('calc(100% - 40px)')
    expect(card.marginLeft).toBe('20px')
    expect(card.marginRight).toBe('20px')
    expect(card.alignSelf).toBe('flex-start')
  })

  it('lets a note inside the Roadmap timeline fit its own panel', () => {
    workspace(
      'roadmap',
      `<div data-roadmap-root><div class="roadmap-view">
        <div data-roadmap-panel><div data-roadmap-empty>${note}</div></div>
      </div></div>`,
    )
    const card = getComputedStyle(document.querySelector('.qivo-empty-state')!)
    expect(card.width).toBe('auto')
    expect(card.alignSelf).toBe('auto')
  })
})
