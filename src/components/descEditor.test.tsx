// @vitest-environment jsdom
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/core'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import DescEditor, { type DescEditorHandle } from './descEditor'
import { TooltipProvider } from './ui/tooltip'

vi.hoisted(() => {
  vi.stubEnv('VITE_CONVEX_SITE_URL', 'https://qivo.test')
})
vi.mock('../lib/convex', () => ({ live: {}, convex: {} }))

const editorRef = createRef<DescEditorHandle>()
const person = '60d7e8f3-6415-4588-aed9-cc21cfb8f981'
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function open(value = '') {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DescEditor key={value} ref={editorRef} issueKey={null} value={value} />
      </TooltipProvider>,
    ),
  )
  return vi.waitFor(() => {
    const editor = container.querySelector<TiptapEditorHTMLElement>('[role="textbox"]')?.editor
    if (!editor) throw new Error('Editor did not mount')
    return editor
  })
}

async function click(label: string) {
  const control = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!control) throw new Error(`Missing ${label} button`)
  await act(async () => control.click())
}

function paste(text: string, html = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files: [],
      getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
    },
  })
  container.querySelector('[role="textbox"]')!.dispatchEvent(event)
}

function typeText({ view }: Editor, text: string) {
  for (const char of text) {
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(char)
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert)))
      view.dispatch(insert())
  }
}

it.each(['- [x] Review', '```js\nrun()\n```'])(
  'pastes %s as a separate block after existing text',
  async (block) => {
    const editor = await open('Plan')
    await act(async () => {
      editor.commands.focus('end')
      paste(' ')
      paste(block)
    })
    expect(editorRef.current!.getText()).toBe(`Plan \n\n${block}`)
  },
)

it('keeps divider markers in a table cell and inserts a divider below the table', async () => {
  const editor = await open('| Item | Cost |\n| --- | --- |\n|  | 5 |')
  await act(async () => {
    editor.commands.setTextSelection(editor.view.posAtDOM(container.querySelector('td p')!, 0))
    typeText(editor, '---')
  })
  const table = '|Item|Cost|\n|-|-|\n|---|5|'
  expect(editorRef.current!.getText()).toBe(table)
  await click('Table')
  await click('Text after table')
  await act(async () => typeText(editor, '---'))
  expect(editorRef.current!.getText()).toBe(`${table}\n\n---`)
})

it('keeps the first spreadsheet row as headings, including after deleting a row and reopening the draft', async () => {
  const editor = await open()
  await act(async () => {
    paste(
      'Topic\tOwner',
      `<table><tr><td>Topic</td><td>Owner</td></tr>
       <tr><td><strong>Draft</strong></td><td><span data-type="mention" data-id="${person}" data-label="Sam">@Sam</span></td></tr>
       <tr><td>Final</td><td>Lee</td></tr></table>`,
    )
  })
  expect(container.querySelector('th')?.textContent).toBe('Topic')
  await act(async () => {
    editor.commands.setTextSelection(4)
  })
  await click('Table')
  await click('Delete row')
  expect(container.querySelector('th strong')?.textContent).toBe('Draft')
  const saved = editorRef.current!.getText()
  expect(saved).toContain(`@[Sam](user:${person})`)
  await open(saved)
  expect(container.querySelector('th strong')?.textContent).toBe('Draft')
  expect(container.querySelector('td')?.textContent).toBe('Final')
})

it('keeps Markdown column alignment when adding a row above the headings', async () => {
  const editor = await open()
  await act(async () => {
    paste('| Item | Cost |\n| --- | ---: |\n| Tea | 5 |')
    editor.commands.setTextSelection(4)
  })
  await click('Table')
  await click('Add row above')
  expect(container.querySelectorAll('th')).toHaveLength(2)
  expect(editorRef.current!.getText()).toContain('|-|-:|\n|Item|Cost|\n|Tea|5|')
})

it('pastes quoted tab-separated cells into the current table without splitting fields or replacing unaffected cells', async () => {
  const editor = await open()
  await act(async () => {
    paste('Item\tCost\tOwner\r\nTea\t5\tMira\r\n')
  })
  const firstCell = container.querySelector('td')
  expect(firstCell?.textContent).toBe('Tea')
  await act(async () => {
    editor.commands.setTextSelection(editor.view.posAtDOM(firstCell!, 0) + 1)
    paste('"Iced\ttea"\t10\r\nCoffee\t15')
  })
  expect(Array.from(container.querySelectorAll('td'), (cell) => cell.textContent)).toEqual([
    'Iced\ttea',
    '10',
    'Mira',
    'Coffee',
    '15',
    '',
  ])
})

it('keeps code editable and literal inside a named section, with a way to continue outside it', async () => {
  const editor = await open('```ts\nlet i = 0\n```')
  await act(async () => {
    editor.commands.selectAll()
  })
  await click('Insert')
  await click('Collapsible section')
  await act(async () => {
    editor.commands.insertContent('Example')
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    paste('**literal**\n')
  })
  await click('Insert')
  await click('Text after section')
  await act(async () => {
    editor.commands.insertContent('Outside')
  })
  const saved = editorRef.current!.getText()
  expect(saved).toContain('<summary>Example</summary>')
  expect(saved).toContain('```ts\n**literal**\nlet i = 0\n```')
  expect(saved).toMatch(/<\/details>\s+Outside$/)
  await open(saved)
  expect(container.querySelector('pre code')?.textContent).toBe('**literal**\nlet i = 0')
  expect(container.querySelector('details:not([open])')).toBeNull()
})

it('keeps pasted nested checklists and mentions while removing images from another task', async () => {
  await open()
  await act(async () => {
    paste(
      `- Release\n  - [x] Ask @[Sam](user:${person}) ![Photo](att:4ae550bd-f6e3-48a5-b44f-98b72c7c5554)`,
    )
  })
  const box = container.querySelector<HTMLInputElement>('ul ul input[type="checkbox"]')
  expect(box?.checked).toBe(true)
  await act(async () => box!.click())
  const saved = editorRef.current!.getText()
  expect(saved).toContain(`- [ ] Ask @[Sam](user:${person})`)
  expect(saved).not.toContain('att:')
})

it.each([
  ['Checklist', '- Release', '- [ ] Release'],
  ['Numbered list', '- [x] Release', '1. Release'],
  ['Bulleted list', '- [x] Release', '- Release'],
])('changes the parent to %s without changing nested lists', async (label, before, after) => {
  const nested = '\n  - [x] Review\n  7. Publish'
  const editor = await open()
  await act(async () => {
    paste(before + nested)
    editor.commands.focus('start')
  })
  await click(label)
  expect(editorRef.current!.getText()).toBe(after + nested)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before + nested)
})

it('outdents a checked item from a bulleted list without losing its check or moving its siblings', async () => {
  const editor = await open('- Prepare\n  - [ ] Review\n  - [x] Publish\n- Celebrate')
  const checked = container.querySelector('li[data-checked="true"] p')!
  await act(async () => {
    editor.commands.setTextSelection(editor.view.posAtDOM(checked, 0))
  })
  await click('Outdent')
  expect(editorRef.current!.getText()).toBe(
    '- Prepare\n  - [ ] Review\n\n- [x] Publish\n\n- Celebrate',
  )
})

it('keeps spreadsheet values in their columns when cells span rows and columns', async () => {
  await open()
  await act(async () => {
    paste(
      'Project\tYear\t\tTotal',
      `<table>
      <tr><td rowspan="2">Project</td><td colspan="2">Year</td><td>Total</td></tr>
      <tr><td>June</td><td>July</td><td>Both</td></tr>
    </table>`,
    )
  })
  expect(Array.from(container.querySelectorAll('th,td'), (cell) => cell.textContent)).toEqual([
    'Project',
    'Year',
    '',
    'Total',
    '',
    'June',
    'July',
    'Both',
  ])
})
