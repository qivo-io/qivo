// @vitest-environment jsdom
import type { TiptapEditorHTMLElement } from '@tiptap/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from './ui/tooltip'

vi.mock('../store/planner', async () => {
  const { createInlineImages } = await import('../lib/inlineImages')
  const inlineImages = createInlineImages({
    held: () => true,
    mint: async () => ({ state: 'dropped' as const }),
    fetch: async () => ({ ok: false, status: 404 }) as unknown as Response,
    createUrl: () => 'blob:https://app.test/none',
    revokeUrl: () => {},
    measure: async () => ({ width: 1, height: 1 }),
    observer: () => ({ observe: () => {}, unobserve: () => {}, disconnect: () => {} }),
    rootOf: () => null,
  })
  const task = { uuid: 'task-1', description: '', org_id: 'org-1' }
  const known: Record<string, unknown> = {
    inlineImages,
    homeOrg: 'org-1',
    taskShown: () => task,
    shownHandleOf: () => 'task-1',
    watchHandles: () => () => {},
    user: () => undefined,
  }
  // every other store call the editor makes is a no-op here
  const P = new Proxy(known, {
    get: (target, key: string) => (key in target ? target[key] : () => undefined),
  })
  return { P, textRefusal: () => null }
})
vi.mock('../lib/convex', () => ({ live: {}, convex: {} }))

const { default: DescEditor } = await import('./descEditor')

let container: HTMLDivElement
let root: Root
// where the editor's text and its caret stand, and how many characters went
// in ahead of the text; jsdom lays nothing out, so the test moves them
let textTop = 200
let caretTop = 260
let insertedAhead = 0

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  textTop = 200
  caretTop = 260
  insertedAhead = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

/** The editor in a pane beside another pane, holding `value`, with the
    text's box and each position's place set by the test. */
async function editorWith(value: string) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <div data-pane>
          <DescEditor
            issueKey="task-1"
            task="task-uuid-1"
            value={value}
            ariaLabel="Task description"
          />
        </div>
        <div data-other-pane />
      </TooltipProvider>,
    ),
  )
  const text = await vi.waitFor(() => {
    const found = document.querySelector<TiptapEditorHTMLElement>(
      '[role="textbox"][aria-label="Task description"]',
    )
    if (!found?.editor) throw new Error('the editor has not mounted')
    return found
  })
  text.getBoundingClientRect = () => new DOMRect(20, textTop, 400, 80)
  text.editor.view.coordsAtPos = (pos: number) => ({
    left: 30 + (pos - insertedAhead) * 8,
    right: 31 + (pos - insertedAhead) * 8,
    top: caretTop,
    bottom: caretTop + 18,
  })
  return text
}
const pop = () => document.querySelector('[data-mdpop]')
const scroll = (selector: string) =>
  act(async () => {
    document.querySelector(selector)?.dispatchEvent(new Event('scroll'))
  })

it('links a typed URL through its closing parenthesis but leaves surrounding punctuation outside', async () => {
  const text = await editorWith('')
  const url = 'http://example.com/Plan_(2026)'
  await act(async () => {
    const { view } = text.editor
    view.dispatch(view.state.tr.insertText(`See (${url}).`))
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(' ')
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, ' ', insert)))
      view.dispatch(insert())
  })
  const link = text.querySelector('a')
  expect(link?.textContent).toBe(url)
  expect(link?.getAttribute('href')).toBe(url)
  expect(text.textContent).toBe(`See (${url}). `)
})

it('keeps the link popover open through scrolls that leave its caret in place, also as the text moves around it, and closes once a scroll moved the caret', async () => {
  const text = await editorWith('Some words')
  await act(async () => {
    text.editor.commands.focus('end')
  })
  const link = document.querySelector<HTMLButtonElement>('button[aria-label^="Link ("]')
  if (!link) throw new Error('no Link button')
  await act(async () => link.click())
  expect(pop()).not.toBeNull()
  await scroll('[data-other-pane]')
  await scroll('[data-pane]')
  // an image above drawn shorter: the text moves, the caret stays
  textTop = 140
  await scroll('[data-pane]')
  expect(pop()).not.toBeNull()
  caretTop = 200
  await scroll('[data-pane]')
  expect(pop()).toBeNull()
})

it("judges a link's popover by the place it opened at, also after the caret moved on within the link and after an edit ahead of it", async () => {
  const text = await editorWith('[Some words](https://example.com)')
  await act(async () => {
    text.editor.commands.focus()
  })
  await vi.waitFor(() => expect(document.activeElement).toBe(text))
  await act(async () => {
    text.editor.commands.setTextSelection(3)
  })
  expect(pop()).not.toBeNull()
  await act(async () => {
    text.editor.commands.setTextSelection(4)
  })
  await scroll('[data-pane]')
  expect(pop()).not.toBeNull()
  // a character goes in ahead of the link, as an upload's placeholder
  // comes and goes: every later position grows by one and stays in place
  await act(async () => {
    const { view } = text.editor
    view.dispatch(view.state.tr.insertText('x', 1))
    insertedAhead = 1
  })
  await scroll('[data-pane]')
  expect(pop()).not.toBeNull()
  caretTop = 200
  await scroll('[data-pane]')
  expect(pop()).toBeNull()
})
