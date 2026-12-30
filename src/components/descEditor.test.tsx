// @vitest-environment jsdom
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { createInstance } from 'i18next'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { currentQuestion, discardAndClose } from '@/lib/discardQuestion'
import { setAppI18n } from '../i18n/active'
import german from '../i18n/locales/de/editor.json'
import english from '../i18n/locales/en/editor.json'
import { confirmCandidate, pressEnter } from '../lib/composition.setup'
import DescEditor, { type DescEditorHandle, type DescriptionHistory } from './descEditor'
import { Markdown, type MarkdownCaret } from './markdown'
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

async function open(
  value = '',
  initialCaret?: MarkdownCaret,
  descriptionHistory?: DescriptionHistory,
) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DescEditor
          key={value}
          ref={editorRef}
          issueKey={null}
          value={value}
          initialCaret={initialCaret}
          descriptionHistory={descriptionHistory}
        />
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

function paragraphStart(editor: Editor, text: string) {
  const paragraph = [...container.querySelectorAll('p')].find((p) => p.textContent === text)!
  return editor.view.posAtDOM(paragraph, 0)
}

async function select(editor: Editor, first: string, last = first, start = 0, end = last.length) {
  await act(async () => {
    editor.commands.setTextSelection({
      from: paragraphStart(editor, first) + start,
      to: paragraphStart(editor, last) + end,
    })
  })
}

function paste(text: string, html = '', files: File[] = []) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files,
      getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
    },
  })
  container.querySelector('[role="textbox"]')!.dispatchEvent(event)
}

function copy({ view }: Editor, type: 'copy' | 'cut' = 'copy') {
  const data = new Map<string, string>()
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      clearData: () => data.clear(),
      setData: (format: string, value: string) => data.set(format, value),
    },
  })
  view.dom.dispatchEvent(event)
  const html = data.get('text/html')
  const text = data.get('text/plain')
  if (!html || text === undefined) throw new Error('Editor did not copy the selection')
  return (edit?: (html: string) => string) => paste(text, edit ? edit(html) : html)
}

async function copyAll(value: string) {
  const editor = await open(value)
  await act(async () => {
    editor.commands.selectAll()
  })
  return copy(editor)
}

async function pasteBack(editor: Editor, from: number, to: number) {
  await act(async () => {
    editor.commands.setTextSelection({ from, to })
    const pasteCopy = copy(editor)
    pasteCopy()
  })
}

function typeText({ view }: Editor, text: string) {
  for (const char of text) {
    const { from, to } = view.state.selection
    const insert = () => view.state.tr.insertText(char)
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, char, insert)))
      view.dispatch(insert())
  }
}

async function editAt(
  text: string,
  selector: string,
  point: (target: HTMLElement) => [Node, number],
  history?: DescriptionHistory,
) {
  const edit = vi.fn<(caret: MarkdownCaret) => void>()
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Markdown text={text} onEdit={edit} />
      </TooltipProvider>,
    ),
  )
  const target = container.querySelector<HTMLElement>(selector)!
  const range = document.createRange()
  range.setStart(...point(target))
  const original = document.caretRangeFromPoint
  document.caretRangeFromPoint = () => range
  try {
    await act(async () => target.click())
  } finally {
    document.caretRangeFromPoint = original
  }
  return open(text, edit.mock.calls[0][0], history)
}

async function chooseStyle(label: string) {
  await click('Text style')
  const option = [...document.querySelectorAll<HTMLButtonElement>('[data-mdpop] button')].find(
    (row) => row.textContent?.endsWith(label),
  )
  if (!option) throw new Error(`Missing style ${label}`)
  await act(async () => option.click())
}

it('updates translated editor labels while preserving the draft, selection and undo history', async () => {
  const render = (ariaLabel: string, placeholder: string) =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <DescEditor
            ref={editorRef}
            issueKey={null}
            value=""
            ariaLabel={ariaLabel}
            placeholder={placeholder}
          />
        </TooltipProvider>,
      ),
    )
  await render('Task description', 'Add a description')
  const editor = container.querySelector<TiptapEditorHTMLElement>('[role="textbox"]')!.editor
  await act(async () => {
    typeText(editor, 'Review 日本語')
    editor.commands.setTextSelection({ from: 1, to: 7 })
  })
  await render('Aufgabenbeschreibung', 'Beschreibung hinzufügen')
  expect(editorRef.current!.getText()).toBe('Review 日本語')
  const field = container.querySelector<TiptapEditorHTMLElement>('[role="textbox"]')!
  expect(field.editor.state.selection).toMatchObject({ from: 1, to: 7 })
  expect(field.getAttribute('aria-label')).toBe('Aufgabenbeschreibung')
  await act(async () => field.editor.commands.undo())
  expect(editorRef.current!.getText()).toBe('')
  expect(field.querySelector('p')?.dataset.placeholder).toBe('Beschreibung hinzufügen')
})

it('translates an empty checklist label without replacing identical authored text', async () => {
  const instance = createInstance()
  await instance.init({
    lng: 'en',
    resources: { en: { editor: english }, de: { editor: german } },
  })
  setAppI18n(instance)
  try {
    await open('- [ ]\n- [x] Checklist item')
    const labels = () =>
      [...container.querySelectorAll('input[type="checkbox"]')].map((box) =>
        box.getAttribute('aria-label'),
      )
    expect(labels()).toEqual(['Checklist item', 'Checklist item'])
    const before = editorRef.current!.getText()
    await act(async () => {
      await instance.changeLanguage('de')
    })
    expect(labels()).toEqual(['Checklistenpunkt', 'Checklist item'])
    expect(editorRef.current!.getText()).toBe(before)
  } finally {
    setAppI18n(undefined)
  }
})

it('converts a paragraph and heading together to Text', async () => {
  const editor = await open('Review\n\n## Next steps')
  await act(async () => editor.commands.selectAll())
  await chooseStyle('Text')
  expect(editorRef.current!.getText()).toBe('Review\n\nNext steps')
})

it.each([
  ['Heading 2', '## Review'],
  ['Code block', '```\nReview\n```'],
])('keeps %s when chosen again until Text is selected', async (style, formatted) => {
  const editor = await open('Review')
  await select(editor, 'Review')
  await chooseStyle(style)
  expect(editorRef.current!.getText()).toBe(formatted)
  await chooseStyle(style)
  expect(editorRef.current!.getText()).toBe(formatted)
  await chooseStyle('Text')
  expect(editorRef.current!.getText()).toBe('Review')
})

it('types in the clicked empty cell even when more text follows the table', async () => {
  const text = '|Task|Owner|\n|-|-|\n|Review||\n\nNext steps'
  const editor = await editAt(text, 'td:last-child', (cell) => [cell, 0])
  await act(async () => typeText(editor, 'Mira'))
  expect(editorRef.current!.getText()).toBe('|Task|Owner|\n|-|-|\n|Review|Mira|\n\nNext steps')
})

it('types beside a clicked mention and keeps the mention intact', async () => {
  const text = `Ask @[Mira](user:${person}) about the deadline`
  const editor = await editAt(text, '.mention', (mention) => [mention.lastChild!, 4])
  await act(async () => typeText(editor, ','))
  expect(editorRef.current!.getText()).toBe(`Ask @[Mira](user:${person}), about the deadline`)
})

it('continues the line when clicking past a final mention', async () => {
  const text = `Thanks @[Mira](user:${person})\n\nSee notes below.`
  const editor = await editAt(text, 'p', (p) => [p.querySelector('.mention')!.lastChild!, 4])
  await act(async () => typeText(editor, '!'))
  expect(editorRef.current!.getText()).toBe(`Thanks @[Mira](user:${person})!\n\nSee notes below.`)
})

it('continues the line when clicking past an image placeholder', async () => {
  const text = 'Notes ![Diagram](image.png)\n\nLater'
  const editor = await editAt(text, 'p', (p) => [p.querySelector('.mdimgph')!.lastChild!, 0])
  await act(async () => typeText(editor, ' here'))
  expect(editorRef.current!.getText()).toBe('Notes ![Diagram](image.png) here\n\nLater')
})

it('starts at the nested checklist item when clicking beside its checkbox', async () => {
  const text = '- Parent\n  - [ ] Child\n  - [ ] Next'
  const editor = await editAt(text, 'ul ul', (list) => [list.querySelector('input')!, 0])
  await act(async () => typeText(editor, 'First '))
  expect(editorRef.current!.getText()).toBe('- Parent\n  - [ ] First Child\n  - [ ] Next')
})

it('types in the checklist label when the gap beside the checkbox hits the row', async () => {
  const text = '- [ ] Review\n\nLater'
  const editor = await editAt(text, 'li', (row) => [row, 0])
  await act(async () => typeText(editor, 'First '))
  expect(editorRef.current!.getText()).toBe('- [ ] First Review\n\nLater')
})

it('keeps the clicked paragraph after a space formatted as inline code', async () => {
  const editor = await editAt('` `\n\nAlpha\n\nBeta', 'p:nth-child(2)', (p) => [p.firstChild!, 2])
  await act(async () => typeText(editor, '-'))
  expect(editorRef.current!.getText()).toBe('` `\n\nAl-pha\n\nBeta')
})

it('waits for Enter after IME confirmation to insert a link', async () => {
  await open()
  await click('Link (Ctrl+K)')
  const url = document.querySelector<HTMLInputElement>('input[placeholder="https://…"]')
  const label = document.querySelector<HTMLInputElement>('input[placeholder="Text"]')
  if (!url || !label) throw new Error('missing link fields')
  url.value = 'https://example.com'
  await confirmCandidate(url)
  label.value = 'しりょう'
  await confirmCandidate(label)
  expect(editorRef.current!.getText()).toBe('')
  label.value = '資料'
  await pressEnter(label)
  expect(editorRef.current!.getText()).toBe('[資料](https://example.com)')
})

it('counts an empty link in Markdown separately from an empty section', async () => {
  const text =
    '<details><summary>More</summary></details>\n\n[](https://example.com)\n\nAlpha\n\nBeta'
  const editor = await editAt(text, 'p:nth-of-type(2)', (p) => [p.firstChild!, 2])
  await act(async () => typeText(editor, '-'))
  expect(container.querySelectorAll('p')[2].textContent).toBe('Al-pha')
})

it('keeps the click in the same paragraph after deleting an empty link and saving', async () => {
  const text = '[](https://example.com)\n\nAlpha\n\nBeta'
  const previous = await open(text)
  await act(async () => previous.commands.deleteRange({ from: 0, to: 2 }))
  const editor = await editAt(text, 'p:nth-child(2)', (p) => [p.firstChild!, 2], {
    text,
    state: previous.state.apply(closeHistory(previous.state.tr)),
    images: new Map(),
  })
  await act(async () => typeText(editor, '-'))
  expect(editorRef.current!.getText()).toBe('Al-pha\n\nBeta')
  await act(async () => editor.commands.undo())
  await act(async () => editor.commands.undo())
  const paragraphs = [...container.querySelectorAll('p')].map((p) => p.textContent)
  expect(paragraphs).toEqual(['', 'Alpha', 'Beta'])
})

it('keeps the clicked letter after removing a blank line within a saved paragraph', async () => {
  const text = '[](https://example.com)\nAlpha\n\nBeta'
  const previous = await open(text)
  await act(async () => previous.commands.deleteRange({ from: 1, to: 2 }))
  const editor = await editAt(text, 'p', (p) => [p.lastChild!, 2], {
    text,
    state: previous.state,
    images: new Map(),
  })
  await act(async () => typeText(editor, '-'))
  expect(editorRef.current!.getText()).toBe('Al-pha\n\nBeta')
})

it('types on a blank line that is still present when reopening a description', async () => {
  const text = '[](https://example.com)\n[](https://example.org)\n\nAlpha'
  const previous = await open(text)
  await act(async () => previous.chain().focus('end').splitBlock().run())
  const editor = await editAt(text, 'p', (p) => [p, 0], {
    text,
    state: previous.state,
    images: new Map(),
  })
  await act(async () => typeText(editor, 'First'))
  expect(editorRef.current!.getText()).toBe('First\n\nAlpha')
})

it('types on the second line of pasted inline code after saving', async () => {
  const previous = await open()
  await act(async () => paste('`Alpha\nBeta`\n\nGamma'))
  const text = editorRef.current!.getText()
  const editor = await editAt(text, 'code:last-child', (code) => [code.firstChild!, 2], {
    text,
    state: previous.state,
    images: new Map(),
  })
  await act(async () => typeText(editor, '-'))
  expect(editorRef.current!.getText()).toBe('`Alpha`\n`Be-ta`\n\nGamma')
})

it('types on the clicked blank line between two lines of a quote', async () => {
  const editor = await editAt('> First\n>\n> Last', 'blockquote', (quote) => [quote, 2])
  await act(async () => typeText(editor, 'Middle'))
  expect(editorRef.current!.getText()).toBe('> First\n> Middle\n> Last')
})

it('types in the clicked paragraph when Undo retains a space omitted from the heading', async () => {
  const previous = await open('# Title\n\nBody')
  await act(async () => previous.commands.insertContentAt(1, ' '))
  const text = editorRef.current!.getText()
  const state = previous.state.apply(closeHistory(previous.state.tr))
  const editor = await editAt(text, 'p', (body) => [body.firstChild!, 0], {
    text,
    state,
    images: new Map(),
  })
  await act(async () => typeText(editor, 'New '))
  expect(editorRef.current!.getText()).toBe('# Title\n\nNew Body')
  await act(async () => editor.commands.undo())
  expect(container.querySelector('h1')?.textContent).toBe(' Title')
  await act(async () => editor.commands.undo())
  expect(container.querySelector('h1')?.textContent).toBe('Title')
})

it('types inside a list item where clicked when Undo retains leading spaces', async () => {
  const previous = await open('- Alpha\n- Beta')
  await act(async () => previous.commands.insertContentAt(paragraphStart(previous, 'Alpha'), '  '))
  const text = editorRef.current!.getText()
  const editor = await editAt(text, 'li', (item) => [item.firstChild!, 2], {
    text,
    state: previous.state,
    images: new Map(),
  })
  await act(async () => typeText(editor, '-'))
  expect(editorRef.current!.getText()).toBe('- Al-pha\n- Beta')
})

it('types on the clicked line when Undo retains an extra break in a paragraph', async () => {
  const previous = await open('First\nLast')
  await act(async () => previous.chain().setTextSelection(6).setHardBreak().run())
  const text = editorRef.current!.getText()
  const editor = await editAt(text, 'p', (p) => [p.lastChild!, 0], {
    text,
    state: previous.state,
    images: new Map(),
  })
  await act(async () => typeText(editor, 'At '))
  expect(editorRef.current!.getText()).toBe('First\nAt Last')
})

it('keeps inline formatting in pasted numbered items', async () => {
  await open()
  const sequence = '1. **Success**\n2. *Failure*'
  await act(async () => paste(sequence))
  expect(container.querySelector('li strong')?.textContent).toBe('Success')
  expect(editorRef.current!.getText()).toBe(sequence)
})

it('keeps typed plus pairs visible and saves them literally', async () => {
  const editor = await open()
  await act(async () => typeText(editor, '++note++'))
  expect(editor.view.dom.textContent).toBe('++note++')
  expect(editorRef.current!.getText()).toBe('++note++')
})

it('keeps bold text and links without underlining when pasting HTML', async () => {
  const editor = await open()
  await act(async () =>
    paste(
      'Read notes',
      '<u><strong>Read</strong></u> <a style="text-decoration: underline" href="https://a.io">notes</a>',
    ),
  )
  expect(editorRef.current!.getText()).toBe('**Read** [notes](https://a.io)')
  expect(editor.view.dom.querySelector('u')).toBeNull()
})

it('blocks native underlining while allowing text input', async () => {
  const editor = await open()
  const input = (inputType: string) =>
    editor.view.dom.dispatchEvent(new InputEvent('beforeinput', { inputType, cancelable: true }))
  expect(input('formatUnderline')).toBe(false)
  expect(input('insertText')).toBe(true)
})

it('pastes escaped pluses as literal text in a plain paragraph', async () => {
  const editor = await open()
  await act(async () => paste(String.raw`Use C\+\+17 and C\+\+20`))
  expect(editor.view.dom.textContent).toBe('Use C++17 and C++20')
})

it('keeps spaces, bold text and paths when pasting Markdown with escaped plus pairs', async () => {
  const editor = await open('**()**')
  const paths = String.raw`C:\+Tools\_drafts\*.txt and \\++files`
  await select(editor, '()', '()', 1, 1)
  await act(async () => paste(String.raw` Use C\++17 and C\++20 in ${paths} `))
  expect(container.querySelector('strong')?.textContent).toBe(`( Use C++17 and C++20 in ${paths} )`)
})

it('accepts a second escaped plus and repeated pairs when pasting plain text', async () => {
  const editor = await open()
  await act(async () => paste(String.raw`C+\+17 and \+\+\++`))
  expect(editor.view.dom.textContent).toBe('C++17 and ++++')
})

it('keeps backslashes when pasting into the middle of inline code', async () => {
  const editor = await open('`sed  file`')
  await select(editor, 'sed  file', 'sed  file', 4, 4)
  await act(async () => paste(String.raw`s/a\+\+/b/`))
  expect(container.querySelector('code')?.textContent).toBe(String.raw`sed s/a\+\+/b/ file`)
})

it('pastes literally when inline code has just been turned on', async () => {
  const editor = await open()
  await act(async () => {
    editor.commands.toggleCode()
    paste(String.raw`s/a\+\+/b/`)
  })
  expect(container.querySelector('code')?.textContent).toBe(String.raw`s/a\+\+/b/`)
})

it('reads escaped plus pairs as prose after turning inline code off', async () => {
  const editor = await open('`Use`')
  await act(async () => {
    editor.commands.setTextSelection('Use'.length + 1)
    editor.commands.toggleCode()
    paste(String.raw` C\++17`)
  })
  expect(editor.view.dom.textContent).toBe('Use C++17')
  expect(container.querySelector('code')?.textContent).toBe('Use')
})

it('keeps a pasted regular expression intact inside inline code', async () => {
  const editor = await open('`/^$/`')
  await select(editor, '/^$/', '/^$/', 2, 2)
  await act(async () => paste(String.raw`.*C\+\+.*`))
  expect(container.querySelector('code')?.textContent).toBe(String.raw`/^.*C\+\+.*$/`)
})

it.each(['# name', 'name\tvalue'])('pastes %j literally in new inline code', async (line) => {
  const editor = await open()
  await act(async () => {
    editor.commands.toggleCode()
    paste(line)
  })
  expect(container.querySelector('code')?.textContent).toBe(line)
})

it('replaces a selected code span with a pasted URL as literal code', async () => {
  const editor = await open('Use `old`')
  await select(editor, 'Use old', 'Use old', 4)
  await act(async () => paste('https://a.io/C++'))
  expect(container.querySelector('code')?.textContent).toBe('https://a.io/C++')
})

it('keeps the formatting shared by selected inline code when pasting part of a version', async () => {
  const editor = await open('**`C++17`**')
  await select(editor, 'C++17', 'C++17', 3)
  await act(async () => paste('20'))
  expect(editorRef.current!.getText()).toBe('**`C++20`**')
})

it('keeps a link on inline code when pasting over the entire label', async () => {
  const editor = await open('See [`read`](https://a.io)')
  await select(editor, 'See read', 'See read', 4)
  await act(async () => paste('write'))
  expect(editorRef.current!.getText()).toBe('See [`write`](https://a.io)')
})

it('uses the text of a rich clipboard line when pasting into new inline code', async () => {
  const editor = await open()
  await act(async () => {
    editor.commands.toggleCode()
    paste('**x**', '<strong>**x**</strong>')
  })
  expect(editorRef.current!.getText()).toBe('`**x**`')
})

it('keeps a line copied with its final newline literal in inline code', async () => {
  const editor = await open('`run`')
  await select(editor, 'run', 'run', 1, 1)
  await act(async () => paste('**x**\n'))
  expect(editorRef.current!.getText()).toBe('`r**x**un`')
})

it('replaces selected inline code with a URL copied with a final CRLF', async () => {
  const editor = await open('Use `old`')
  await select(editor, 'Use old', 'Use old', 4)
  await act(async () => paste('https://a.io/C++\r\n'))
  expect(editorRef.current!.getText()).toBe('Use `https://a.io/C++`')
})

it('inserts a URL copied between blank lines instead of trying to link selected code', async () => {
  const editor = await open('Use `old`')
  await select(editor, 'Use old', 'Use old', 4)
  await act(async () => paste('\nhttps://a.io/C++\n'))
  expect(editor.view.dom.textContent).toBe('Use https://a.io/C++')
})

it('keeps inline code when replacing a code-only paragraph with Select All', async () => {
  const editor = await open('`old`')
  await act(async () => {
    editor.commands.selectAll()
    paste('**x**')
  })
  expect(editorRef.current!.getText()).toBe('`**x**`')
})

it('replaces code across two paragraphs with a URL and keeps only shared formatting', async () => {
  const editor = await open('**`first`**\n\n`second`')
  await select(editor, 'first', 'second')
  await act(async () => paste('https://a.io/C++'))
  expect(editorRef.current!.getText()).toBe('`https://a.io/C++`')
})

it('keeps pasted Markdown literal across a line break between code spans', async () => {
  const editor = await open('`first`\n`second`')
  await act(async () => {
    editor.commands.selectAll()
    paste('**x**')
  })
  expect(editorRef.current!.getText()).toBe('`**x**`')
})

it('pastes a plain URL into every selected cell even when the cells contain code', async () => {
  const editor = await open('|A|B|\n|-|-|\n|`first`|`second`|')
  const [anchorCell, headCell] = Array.from(
    container.querySelectorAll('td'),
    (cell) => editor.view.posAtDOM(cell, 0) - 1,
  )
  await act(async () => {
    editor.commands.setCellSelection({ anchorCell, headCell })
    paste('https://a.io/c++20')
  })
  expect(Array.from(container.querySelectorAll('td'), (cell) => cell.textContent)).toEqual([
    'https://a.io/c++20',
    'https://a.io/c++20',
  ])
})

async function pasteOverHeadings(text: string, html = '') {
  const editor = await open('|Item|Cost|\n|-|-:|\n|Tea|5|')
  const [anchorCell, headCell] = Array.from(
    container.querySelectorAll('th'),
    (cell) => editor.view.posAtDOM(cell, 0) - 1,
  )
  await act(async () => {
    editor.commands.setCellSelection({ anchorCell, headCell })
    paste(text, html)
  })
  expect(container.querySelectorAll('th.selectedCell')).toHaveLength(2)
}

it.each(['', '<a href="https://a.io/c++20">https://a.io/c++20</a>'])(
  'keeps column alignment when filling selected headings with a web address and HTML %j',
  async (html) => {
    await pasteOverHeadings('https://a.io/c++20', html)
    expect(Array.from(container.querySelectorAll('th'), (cell) => cell.textContent)).toEqual([
      'https://a.io/c++20',
      'https://a.io/c++20',
    ])
    expect(container.querySelectorAll('th a[href="https://a.io/c++20"]')).toHaveLength(2)
    expect(editorRef.current!.getText()).toContain('|-|-:|\n|Tea|5|')
  },
)

it('keeps column alignment when pasting a spreadsheet row over selected headings', async () => {
  await pasteOverHeadings('Name\tPrice')
  expect(editorRef.current!.getText()).toBe('|Name|Price|\n|-|-:|\n|Tea|5|')
})

it('keeps existing column alignment when a paste at a heading expands the table', async () => {
  const editor = await open('|Item|Cost|\n|-|-:|\n|Tea|5|')
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Item'))
    paste('|Name|Price|Owner|\n|:-:|:-|-:|\n|Tea|5|Mira|\n|Coffee|6|Lee|')
  })
  expect(editorRef.current!.getText()).toBe(
    '|Name|Price|Owner|\n|-|-:|-:|\n|Tea|5|Mira|\n|Coffee|6|Lee|',
  )
})

it('pastes a spreadsheet row as literal tab-separated text inside code', async () => {
  const editor = await open('Test `()`')
  await select(editor, 'Test ()', 'Test ()', 6, 6)
  await act(async () => paste('name\tvalue', '<table><tr><td>name</td><td>value</td></tr></table>'))
  expect(editorRef.current!.getText()).toBe('Test `(name\tvalue)`')
})

it('formats a pasted line as Markdown when the selected code also spans an image', async () => {
  const editor = await open(
    '`npm run a`\n\n![shot](att:4ae550bd-f6e3-48a5-b44f-98b72c7c5554)\n\n`npm run b`',
  )
  await select(editor, 'npm run a', 'npm run b')
  await act(async () => paste('**Note** see logs'))
  expect(container.querySelector('strong')?.textContent).toBe('Note')
  expect(editorRef.current!.getText()).toBe('**Note** see logs')
})

it.each(['', '<table><tr><td>name</td><td>value</td></tr></table>'])(
  'uses a spreadsheet row in inline code even with an image preview and HTML %j',
  async (html) => {
    const editor = await open('Test `()`')
    await select(editor, 'Test ()', 'Test ()', 6, 6)
    const preview = new File(['preview'], 'cells.png', { type: 'image/png' })
    await act(async () => paste('name\tvalue', html, [preview]))
    expect(editorRef.current!.getText()).toBe('Test `(name\tvalue)`')
  },
)

it('fills all selected cells when the last cell contains only inline code', async () => {
  const editor = await open('|A|B|\n|-|-|\n|first|`second`|')
  const [anchorCell, headCell] = Array.from(
    container.querySelectorAll('td'),
    (cell) => editor.view.posAtDOM(cell, 0) - 1,
  )
  await act(async () => {
    editor.commands.setCellSelection({ anchorCell, headCell })
    paste('name\tvalue', '<table><tr><td>name</td><td>value</td></tr></table>')
  })
  expect(editorRef.current!.getText()).toBe('|A|B|\n|-|-|\n|name|value|')
})

it('keeps both list items when a rich line replaces parts of two code spans', async () => {
  const editor = await open('1. `abc`\n2. `def`')
  await select(editor, 'abc', 'def', 1, 2)
  await act(async () => paste('++', '<b>++</b>'))
  expect(editorRef.current!.getText()).toBe('1. `a++`\n2. `f`')
})

it('reads a line with a final newline as prose when replacing text just after code', async () => {
  const editor = await open('`old` text')
  await select(editor, 'old text', 'old text', 3)
  await act(async () => paste(' C\\+\\+17\n'))
  expect(editor.view.dom.textContent).toBe('old C++17')
  expect(container.querySelector('code')?.textContent).toBe('old')
})

it('unescapes pasted pluses when replacing prose just after inline code', async () => {
  const editor = await open('`old` text')
  await select(editor, 'old text', 'old text', 3)
  await act(async () => paste(String.raw` C\+\+`))
  expect(editor.view.dom.textContent).toBe('old C++')
  expect(container.querySelector('code')?.textContent).toBe('old')
})

it('formats pasted Markdown when the selection includes both code and prose', async () => {
  const editor = await open('`old` text')
  await select(editor, 'old text', 'old text', 2)
  await act(async () => paste(' **new**'))
  expect(container.querySelector('strong')?.textContent).toBe('new')
  expect(container.querySelector('code')?.textContent).toBe('ol')
})

it.each([
  'https://a.io/C++',
  "https://en.wikipedia.org/wiki/Occam's_razor",
  'https://[2001:db8::1]/docs',
  'https://a.io/docs.',
])('links selected prose to the entire pasted URL %s', async (url) => {
  const editor = await open('Use this')
  await select(editor, 'Use this', 'Use this', 4)
  await act(async () => paste(url))
  expect(editorRef.current!.getText()).toBe(`Use [this](${url})`)
})

it('decodes escaped pluses in a URL pasted over selected words', async () => {
  const editor = await open('Read our guide')
  await select(editor, 'Read our guide', 'Read our guide', 5)
  await act(async () => paste('https://a.io/c\\+\\+20'))
  expect(editorRef.current!.getText()).toBe('Read [our guide](https://a.io/c++20)')
})

it('replaces selected words with a pasted URL and the formatting that follows it', async () => {
  const editor = await open('Read our guide')
  await select(editor, 'Read our guide', 'Read our guide', 5)
  await act(async () => paste('https://a.io/c++20**C++**'))
  expect(editorRef.current!.getText()).toBe('Read [https://a.io/c++20](https://a.io/c++20)**C++**')
})

it('keeps a path and ignores blank lines around escaped pluses in a list item', async () => {
  const editor = await open('7. Check')
  const path = String.raw`\\share\+Tools\_drafts\*.txt`
  await act(async () => {
    editor.commands.focus('end')
    paste(`\r\n C\\+\\+ in ${path}?\r\n`)
  })
  expect(container.querySelector('li p')?.textContent).toBe(`Check C++ in ${path}?`)
})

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

it.each([
  ['- [x] Review', '- Plan\n  - [x] Review'],
  ['# Review', '- Plan\n\n# Review'],
  ['```js\nrun()\n```', '- Plan\n\n```js\nrun()\n```'],
])('keeps %s as a block when pasted after the text of a bullet', async (block, expected) => {
  const editor = await open('- Plan')
  await act(async () => {
    editor.commands.focus('end')
    paste(block)
  })
  expect(editorRef.current!.getText()).toBe(expected)
})

it.each([
  '# Notes',
  'Intro\n\n# Notes',
  'Intro\n\n```sh\nnpm i\n```',
  'Intro\n\nOther',
  '401. Unauthorized\n\n403. Forbidden',
])('keeps children and numbering when pasting %s after a list item', async (block) => {
  const before = '7. Plan\n  - [x] Review\n8. Ship'
  const editor = await open(before)
  await act(async () => {
    editor.commands.setTextSelection(editor.view.posAtDOM(container.querySelector('li p')!, 1))
    paste(block)
  })
  expect(editorRef.current!.getText()).toBe(`7. Plan\n  - [x] Review\n\n${block}\n\n8. Ship`)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it.each([' Deploy\r\n', '\r\n Deploy', '\n \n Deploy\n  \n'])(
  'keeps one copied line %j in the current item with its children',
  async (line) => {
    const editor = await open('7. Plan\n  - [x] Review\n8. Ship')
    await act(async () => {
      editor.commands.setTextSelection(editor.view.posAtDOM(container.querySelector('li p')!, 1))
      paste(line)
    })
    expect(editorRef.current!.getText()).toBe('7. Plan Deploy\n  - [x] Review\n8. Ship')
  },
)

it('preserves the next numbered link when a pasted heading splits the list', async () => {
  const link = '[example.com](https://example.com/docs)'
  const editor = await open(`401. Payment\n402. ${link}`)
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Payment') + 3)
    paste('# Notes')
  })
  expect(editorRef.current!.getText()).toBe(`401. Pay\n\n# Notes\n\nment\n\n402. ${link}`)
})

it('keeps a copied line break and formatting outside a numbered item after reopening', async () => {
  const editor = await open('7. Plan\n8. Ship')
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Plan') + 4)
    paste('Intro\nNext', '<p data-pm-slice="1 1 []"><strong>Intro</strong><br>Next</p>')
  })
  const saved = editorRef.current!.getText()
  expect(saved).toBe('7. Plan\n\n**Intro**\nNext\n\n8. Ship')
  await open(saved)
  expect(container.querySelector('p > br')?.previousElementSibling?.textContent).toBe('Intro')
})

it('nests just the copied checklist without an empty copy of its parent', async () => {
  const editor = await open('7. Plan\n  - [x] **Review**\n  - [ ] Test\n8. Ship')
  await select(editor, 'Review', 'Test')
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Ship') + 4)
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(
    '7. Plan\n  - [x] **Review**\n  - [ ] Test\n8. Ship\n  - [x] **Review**\n  - [ ] Test',
  )
})

it('keeps reference numbers when copying items back over themselves', async () => {
  const before = '401. Alpha\n402. Beta\n  - [x] Check\n403. Gamma\n  - Child\n404. Delta'
  const editor = await open(before)
  await select(editor, 'Beta', 'Gamma')
  const pasteCopy = copy(editor)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps unselected children under their step when copying from the previous label’s end', async () => {
  const before = '1. Alpha\n2. Beta\n  - [x] Check\n3. Gamma\n  - Child\n4. Delta'
  const editor = await open(before)
  await pasteBack(editor, paragraphStart(editor, 'Alpha') + 5, paragraphStart(editor, 'Gamma') + 5)
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps nested references in place when selecting back from the next label’s start', async () => {
  const before = '- Codes\n  401. Alpha\n  402. Beta\n  403. Gamma\n    - [x] Check\n  404. Delta'
  const editor = await open(before)
  const anchor = paragraphStart(editor, 'Delta')
  const head = paragraphStart(editor, 'Beta')
  await pasteBack(editor, anchor, head)
  expect(editorRef.current!.getText()).toBe(before)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editor.state.selection).toMatchObject({ anchor, head })
})

it('keeps both partial labels and their checks when copying across checklist items', async () => {
  const before = '- [x] **Start**\n- [ ] Finish\n  401. Keep'
  const editor = await open(before)
  await pasteBack(editor, paragraphStart(editor, 'Start') + 2, paragraphStart(editor, 'Finish') + 3)
  expect(editorRef.current!.getText()).toBe(before)
})

it.each([
  ['Intro', 5, 'Beta', 4, 'Intro\n\n401. Beta\n  - [x] Check\n402. Keep'],
  ['Intro', 2, 'Beta', 2, sections(2, 'Intro\n\n- [x] **Beta**\n  - Child')],
  ['Outro', 3, 'Alpha', 2, '- [x] Alpha\n\nOutro'],
  ['Beta', 2, 'Outro', 0, '1. Alpha\n2. Beta\n\nOutro'],
  ['Alpha', 5, 'Outro', 3, '- [x] Alpha\n\nOutro'],
  ['Alpha', 5, 'Outro', 0, '- [x] Alpha\n\nOutro'],
  ['Intro', 2, 'Beta', 4, `Intro\n\n${sections(2, '401. Beta\n  - [x] Check\n402. Keep')}`],
  ['Error', 5, ': UnknownNext', 10, '401. Error\n\n: Unknown\nNext'],
  ['Error', 5, 'ABC', 3, '401. Error\n\n**`ABC`**'],
  ['Error', 5, 'XYZ', 3, '401. Error\n\n*`XYZ`*'],
] as const)(
  'keeps the paragraph and list intact when pasting back from %s at %i to %s at %i',
  async (first, start, last, end, before) => {
    const editor = await open(before)
    const anchor = paragraphStart(editor, first) + start
    const head = paragraphStart(editor, last) + end
    await pasteBack(editor, anchor, head)
    expect(editorRef.current!.getText()).toBe(before)
    expect(editor.state.selection.empty).toBe(true)
    await act(async () => {
      editor.commands.undo()
    })
    expect(editor.state.selection).toMatchObject({ anchor, head })
    await act(async () => {
      editor.commands.redo()
    })
    expect(editorRef.current!.getText()).toBe(before)
    expect(editor.state.selection.empty).toBe(true)
  },
)

it.each(['before', 'after'])(
  'joins matching text copied from a different range %s a list edge',
  async (side) => {
    const tail = side === 'before' ? '- Item' : '- Item\n\n: Unknown?'
    const editor = await open(`401. Error\n\n: Unknown\n\n${tail}`)
    if (side === 'before') await select(editor, ': Unknown', 'Item', 0, 0)
    else await select(editor, 'Item', ': Unknown?', 4, 9)
    const pasteCopy = copy(editor)
    await select(editor, 'Error', ': Unknown', 5)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(`401. Error: Unknown\n\n${tail}`)
  },
)

it('keeps a copied list boundary in place after an edit earlier in the document', async () => {
  const editor = await open('A note\n\n401. Error\n\n: Unknown')
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await select(editor, 'A note', 'A note', 1, 1)
  await act(async () => {
    editor.commands.insertContent('n earlier')
  })
  await select(editor, 'Error', ': Unknown', 5)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe('An earlier note\n\n401. Error\n\n: Unknown')
})

it('keeps both copied words intact after inserting an earlier numbered item', async () => {
  const editor = await open('1. Intro\n2. Alpha\n3. Beta')
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Intro') + 5)
    editor.commands.splitListItem('listItem')
    editor.commands.insertContent('New')
  })
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe('1. Intro\n2. New\n3. Alpha\n4. Beta')
})

it('keeps the copied paragraph break after removing an earlier item’s number', async () => {
  const editor = await open('400. Intro\n401. Error\n\n: Unknown')
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await select(editor, 'Intro')
  await click('Numbered list')
  const renumbered = 'Intro\n\n401. Error\n\n: Unknown'
  expect(editorRef.current!.getText()).toBe(renumbered)
  await select(editor, 'Error', ': Unknown', 5)
  const { anchor, head } = editor.state.selection
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(renumbered)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(renumbered)
  expect(editor.state.selection).toMatchObject({ anchor, head })
})

async function deleteTwiceAfterA(editor: Editor) {
  await act(async () => {
    const from = paragraphStart(editor, 'Alpha') + 1
    editor.commands.setTextSelection(from)
    for (let i = 0; i < 2; i++)
      editor.view.dispatch(editor.state.tr.delete(from, from + 1).setTime(1000 + i))
  })
}

it('keeps both copied words intact after undoing two forward deletes together', async () => {
  const before = '- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await deleteTwiceAfterA(editor)
  expect(editorRef.current!.getText()).toBe('- Aha\n- Beta')
  await act(async () => {
    editor.commands.undo()
  })
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('preserves both words after a grouped delete starting in a previous item', async () => {
  const before = '- Intro\n- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await select(editor, 'Intro', 'Alpha', 1, 1)
  await act(async () => {
    editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1000))
    const { from } = editor.state.selection
    for (let i = 1; i <= 2; i++)
      editor.view.dispatch(editor.state.tr.delete(from, from + 1).setTime(1000 + i))
  })
  expect(editorRef.current!.getText()).toBe('- Iha\n- Beta')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it.each([
  { length: 1, remaining: 'Bta' },
  { length: 3, remaining: 'B' },
])(
  'recovers the copy after undoing a join with the previous item and deleting $length letters',
  async ({ length, remaining }) => {
    const before = '- Intro\n- Alpha\n- Beta'
    const editor = await open(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    const pasteCopy = copy(editor)
    await select(editor, 'Intro', 'Alpha', 1, 2)
    await act(async () => {
      editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1000))
      const { from } = editor.state.selection
      editor.view.dispatch(editor.state.tr.delete(from, from + 1).setTime(1001))
      const start = paragraphStart(editor, 'Beta') + 1
      editor.commands.setTextSelection({ from: start, to: start + length })
      editor.view.dispatch(editor.state.tr.deleteSelection().setTime(2000))
    })
    expect(editorRef.current!.getText()).toBe(`- Iha\n- ${remaining}`)
    await act(async () => {
      editor.commands.undo()
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it.each([
  { last: 'Best', end: 2, remaining: '- Alst' },
  { last: 'Project Alpha', end: 13, remaining: '- Al\n- Best' },
])(
  'keeps the original copy when Undo restores matching words through $last',
  async ({ last, end, remaining }) => {
    const before = '- Alpha\n- Beta\n- Project Alpha\n- Best'
    const editor = await open(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    const pasteCopy = copy(editor)
    await select(editor, 'Alpha', 'Alpha', 2, 3)
    await act(async () => {
      editor.commands.deleteSelection()
    })
    await select(editor, 'Alha', last, 2, end)
    await act(async () => {
      editor.view.dispatch(closeHistory(editor.state.tr.deleteSelection()))
    })
    expect(editorRef.current!.getText()).toBe(remaining)
    await act(async () => {
      editor.commands.undo()
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it('follows intact copied words through Undo of edits immediately before them', async () => {
  const before = 'Intro\n\nAlpha\n\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 0, 2)
  const pasteCopy = copy(editor)
  await select(editor, 'Intro', 'Intro', 4, 5)
  await act(async () => {
    editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1000))
  })
  await select(editor, 'Intr', 'Alpha', 4, 0)
  await act(async () => {
    editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1001))
  })
  expect(editorRef.current!.getText()).toBe('IntrAlpha\n\n- Beta')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  await select(editor, 'Alpha', 'Beta', 0, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps the copied words after undoing two list joins together', async () => {
  const before = '- Intro\n- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await select(editor, 'Intro', 'Alpha', 1, 2)
  await act(async () => {
    editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1000))
  })
  await select(editor, 'Ipha', 'Beta', 1, 1)
  await act(async () => {
    editor.view.dispatch(editor.state.tr.deleteSelection().setTime(1001))
  })
  expect(editorRef.current!.getText()).toBe('- Ieta')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps both words after undoing a list join and two forward deletes', async () => {
  const before = '- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await deleteTwiceAfterA(editor)
  expect(editorRef.current!.getText()).toBe('- Aha\n- Beta')
  await select(editor, 'Aha', 'Beta', 1, 3)
  await act(async () => {
    editor.view.dispatch(closeHistory(editor.state.tr.deleteSelection()))
  })
  expect(editorRef.current!.getText()).toBe('- Aa')
  await act(async () => {
    editor.commands.undo()
    editor.commands.undo()
  })
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('distinguishes matching words in earlier items restored by the same undo', async () => {
  const editor = await open('- Project Alpha\n- Best\n- Alpha\n- Beta')
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await deleteTwiceAfterA(editor)
  await select(editor, 'Project Alpha', 'Beta', 1, 3)
  await act(async () => {
    editor.view.dispatch(closeHistory(editor.state.tr.deleteSelection()))
    editor.commands.undo()
    editor.commands.undo()
  })
  await select(editor, 'Project Alpha', 'Best', 10, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe('- Project Al\n\n- pha\n- Be\n\n- st\n- Alpha\n- Beta')
})

it.each([
  ['Alpha', '- AZha\n- Beta'],
  ['Beta', '- Alpha\n- BZa'],
])(
  'keeps both words after undoing a replacement across the copied edge in %s',
  async (word, edited) => {
    const before = '- Alpha\n- Beta'
    const editor = await open(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    const pasteCopy = copy(editor)
    await select(editor, word, word, 1, 3)
    await act(async () => typeText(editor, 'Z'))
    expect(editorRef.current!.getText()).toBe(edited)
    await act(async () => {
      editor.commands.undo()
    })
    await select(editor, 'Alpha', 'Beta', 2, 2)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it.each([
  { start: 2, count: 2, undos: 2, remaining: 'ta' },
  { start: 4, count: 3, undos: 1, remaining: 'B' },
])(
  'keeps both copied words intact after undoing $count backspaces from offset $start in Beta',
  async ({ start, count, undos, remaining }) => {
    const before = '- Alpha\n- Beta'
    const editor = await open(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    const pasteCopy = copy(editor)
    await act(async () => {
      editor.commands.setTextSelection(paragraphStart(editor, 'Beta') + start)
      for (let i = 0; i < count; i++) {
        const { from } = editor.state.selection
        const tr = editor.state.tr.delete(from - 1, from).setTime(1000 + i)
        editor.view.dispatch(undos > 1 ? closeHistory(tr) : tr)
      }
    })
    expect(editorRef.current!.getText()).toBe(`- Alpha\n- ${remaining}`)
    await act(async () => {
      for (let i = 0; i < undos; i++) editor.commands.undo()
    })
    await select(editor, 'Alpha', 'Beta', 2, 2)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it.each([
  { deletes: 2, backspaces: 1, edited: '- Aha\n- Bta' },
  { deletes: 3, backspaces: 2, edited: '- ha\n- Ba' },
])(
  'keeps both copied words after undoing edits to both items in $edited',
  async ({ deletes, backspaces, edited }) => {
    const before = '- Alpha\n- Beta'
    const editor = await open(before)
    await select(editor, 'Alpha', 'Beta', 2, 2)
    const pasteCopy = copy(editor)
    await act(async () => {
      const start = paragraphStart(editor, 'Alpha') + 3 - deletes
      editor.commands.setTextSelection(start)
      for (let i = 0; i < deletes; i++)
        editor.view.dispatch(editor.state.tr.delete(start, start + 1).setTime(1000 + i))
      editor.commands.setTextSelection(paragraphStart(editor, 'Beta') + 1 + backspaces)
      for (let i = 0; i < backspaces; i++) {
        const { from } = editor.state.selection
        editor.view.dispatch(editor.state.tr.delete(from - 1, from).setTime(2000 + i))
      }
    })
    expect(editorRef.current!.getText()).toBe(edited)
    await act(async () => {
      editor.commands.undo()
      editor.commands.undo()
    })
    await select(editor, 'Alpha', 'Beta', 2, 2)
    await act(async () => pasteCopy())
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it('keeps two list items when pasting back after undoing deletion of the copied range', async () => {
  const before = '- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.deleteSelection()
  })
  expect(editorRef.current!.getText()).toBe('- Alta')
  await act(async () => {
    editor.commands.undo()
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it('allows deleting the original text after discarding a draft with a copied list', async () => {
  const editor = await open('Original')
  await select(editor, 'Original')
  await act(async () => paste('- Alpha\n- Beta'))
  await select(editor, 'Alpha', 'Beta', 2, 2)
  copy(editor)
  await act(async () => {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  const question = await vi.waitFor(() => {
    const ask = currentQuestion()
    if (!ask) throw new Error('Missing discard question')
    return ask
  })
  await act(async () => discardAndClose(question))
  await select(editor, 'Original')
  await act(async () => {
    editor.commands.deleteSelection()
  })
  expect(editorRef.current!.getText()).toBe('')
})

it('keeps both words intact after undoing a backspace and a list cut separately', async () => {
  const before = '- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = await act(async () => copy(editor, 'cut'))
  await act(async () => {
    const { from } = editor.state.selection
    editor.view.dispatch(closeHistory(editor.state.tr.delete(from - 1, from)))
  })
  expect(editorRef.current!.getText()).toBe('- Ata')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe('- Alta')
  await act(async () => {
    editor.commands.undo()
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it('recognizes the copied words after undoing a wider deletion across list items', async () => {
  const before = '- Alpha\n- Beta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await select(editor, 'Alpha', 'Beta', 1, 3)
  await act(async () => {
    editor.commands.deleteSelection()
  })
  expect(editorRef.current!.getText()).toBe('- Aa')
  await act(async () => {
    editor.commands.undo()
  })
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps the copied words on a second paste after moving and restoring the range', async () => {
  const editor = await open('- Intro\n- Alpha\n- Beta')
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await act(async () => pasteCopy())
  await select(editor, 'Intro', 'Intro', 5)
  await act(async () => typeText(editor, '!'))
  await select(editor, 'Alpha', 'Beta', 1, 3)
  await act(async () => {
    editor.commands.deleteSelection()
  })
  expect(editorRef.current!.getText()).toBe('- Intro!\n- Aa')
  await act(async () => {
    editor.commands.undo()
  })
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe('- Intro!\n- Alpha\n- Beta')
})

it('keeps an uploading image only when pasting the unchanged list boundary back', async () => {
  const before = '401. Error\n\n: Unknown'
  const editor = await open(before)
  const from = paragraphStart(editor, 'Error') + 5
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, ': Unknown') + 9)
    editor.commands.setImage({ src: 'uploading:12345678', alt: 'Uploading image…' })
    editor.commands.setTextSelection({ from, to: editor.state.selection.to })
  })
  const pasteCopy = copy(editor)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(`${before}![Uploading image…](uploading:12345678)`)
  await act(async () => {
    editor.commands.undo()
    pasteCopy((html) => html.replace('Unknown', 'Denied'))
  })
  expect(editorRef.current!.getText()).toBe('401. Error: Denied ')
})

it('preserves the list when a copied selection starts inside a code block', async () => {
  const before = '```js\ndisplay\n```\n\n401. Error\n402. Next'
  const editor = await open(before)
  const start = editor.view.posAtDOM(container.querySelector('pre code')!, 0) + 2
  await pasteBack(editor, start, paragraphStart(editor, 'Error') + 2)
  expect(editorRef.current!.getText()).toBe(before)
})

it('recognizes the restored list after an unrelated image changes outside undo history', async () => {
  const before = '![shot](att:4ae550bd-f6e3-48a5-b44f-98b72c7c5554)\n\n401. Error\n\n: Unknown'
  const editor = await open(before)
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.deleteSelection()
    const image = editor.state.doc.nodeAt(1)!
    const tr = editor.state.tr.setNodeMarkup(1, undefined, { ...image.attrs, alt: 'Photo' })
    editor.view.dispatch(tr.setMeta('addToHistory', false))
    editor.commands.undo()
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(
    '![Photo](att:4ae550bd-f6e3-48a5-b44f-98b72c7c5554)\n\n401. Error\n\n: Unknown',
  )
})

it('tracks a cut list selection when a failed upload removes an earlier image', async () => {
  const editor = await open(
    '![shot](att:4ae550bd-f6e3-48a5-b44f-98b72c7c5554)Intro\n\n401. Error\n\n: Unknown',
  )
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.deleteSelection()
    editor.view.dispatch(editor.state.tr.delete(1, 2).setMeta('addToHistory', false))
    editor.commands.undo()
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe('Intro\n\n401. Error\n\n: Unknown')
})

it('preserves the copied list boundary when pasting again after undo', async () => {
  const before = '401. Error\n\n: Unknown'
  const editor = await open(before)
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await act(async () => pasteCopy())
  await act(async () => {
    editor.commands.undo()
  })
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('uses edited clipboard HTML when pasting over the same list edge', async () => {
  const editor = await open('401. Error\n\n: Unknown')
  await select(editor, 'Error', ': Unknown', 5)
  const pasteCopy = copy(editor)
  await act(async () => pasteCopy((html) => html.replace('Unknown', '<strong>Denied</strong>')))
  expect(editorRef.current!.getText()).toBe('401. Error: **Denied**')
})

it.each(['plain text', 'HTML', 'a Qivo paragraph'])(
  'joins matching text from %s to the item when replacing the paragraph boundary',
  async (source) => {
    const text = ': Unknown'
    const pasteLine =
      source === 'a Qivo paragraph'
        ? await copyAll(text)
        : () => paste(text, source === 'HTML' ? `<p>${text}</p>` : '')
    const before = `401. Error\n\n${text}`
    const editor = await open(before)
    await select(editor, 'Error', text, 5)
    const { anchor, head } = editor.state.selection
    await act(async () => pasteLine())
    expect(editorRef.current!.getText()).toBe('401. Error: Unknown')
    await act(async () => {
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
    expect(editor.state.selection).toMatchObject({ anchor, head })
  },
)

it('keeps new Markdown numbering when only the number differs from a mixed selection', async () => {
  const editor = await open('Intro\n\n401. Beta\n402. Keep')
  await select(editor, 'Intro', 'Beta', 5)
  await act(async () => paste('7. Beta'))
  expect(editorRef.current!.getText()).toBe('Intro\n\n7. Beta\n\n402. Keep')
})

it.each(['1. Alpha', '- [x] Alpha'])(
  'keeps children on the next list when pasting back from the end of %s',
  async (first) => {
    const editor = await open(`${first}\n401. Beta\n  - Child`)
    const anchor = paragraphStart(editor, 'Alpha') + 5
    const head = paragraphStart(editor, 'Beta') + 4
    await pasteBack(editor, anchor, head)
    expect(editorRef.current!.getText()).toBe(`${first}\n\n401. Beta\n  - Child`)
    await act(async () => {
      editor.commands.undo()
    })
    expect(editor.state.selection).toMatchObject({ anchor, head })
  },
)

it('keeps the original child number after replacing a parent and its first child', async () => {
  const before = '1. A\n2. B\n  401. Foo\n  402. Keep'
  const editor = await open(before)
  await select(editor, 'B', 'Foo')
  await act(async () => paste('2. X\n  5. Y'))
  expect(editorRef.current!.getText()).toBe('1. A\n2. X\n  5. Y\n  402. Keep')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it.each([
  ['Foo', 3, '\n  402. Keep'],
  ['Next', 0, ''],
] as const)('pastes below a parent when the selection ends at %s', async (last, offset, tail) => {
  const editor = await open('- Parent\n  401. Foo\n  402. Keep\n- Next')
  await select(editor, 'Parent', last, 6, offset)
  await act(async () => paste('5. Y'))
  expect(editorRef.current!.getText()).toBe(`- Parent\n  5. Y${tail}\n- Next`)
})

it.each([
  ['401.', '402.'],
  ['-', '-'],
  ['- [ ]', '- [x]'],
])('keeps %s siblings nested when a copied step has different children', async (first, next) => {
  const source = await open('1. Alpha\n2. Beta\n  1. B1\n  2. B2\n3. Gamma')
  await select(source, 'Alpha', 'B1', 5)
  const pasteCopy = copy(source)
  const editor = await open(`1. One\n2. Two\n  ${first} C1\n  ${next} C2\n3. Three`)
  await select(editor, 'One', 'C1', 3)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(`1. One\n2. Beta\n  1. B1\n  ${next} C2\n3. Three`)
})

it('preserves checks, children and numbers after a partial label several levels deep', async () => {
  const editor = await open(
    '1. Parent\n  9. Mid\n    - [x] Finish\n      - Detail\n  10. Keep\n2. End',
  )
  await select(editor, 'Parent', 'Finish', 0, 3)
  await act(async () => paste('1. New\n  3. A\n  4. B\n    - [ ] X'))
  expect(editorRef.current!.getText()).toBe(
    '1. New\n  3. A\n  4. B\n    - [ ] X\n    - [x] ish\n      - Detail\n  10. Keep\n2. End',
  )
})

it.each(['', '<ul><li>X</li><li>Y</li><li>Z</li></ul>'])(
  'keeps a pasted list separate from partial labels with matching item counts and HTML %j',
  async (html) => {
    const editor = await open('- Alpha\n- Beta\n- Gamma')
    await select(editor, 'Alpha', 'Gamma', 2, 3)
    await act(async () => paste('- X\n- Y\n- Z', html))
    expect(editorRef.current!.getText()).toBe('- Al\n\n- X\n- Y\n- Z\n\n- ma')
  },
)

it('keeps the original checks and children around a different partial checklist copy', async () => {
  const source = await open('- [x] Alpha\n- [ ] Beta')
  await select(source, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(source)
  const editor = await open('- [ ] One\n- [x] Two\n  - [x] T1')
  await select(editor, 'One', 'Two', 1, 1)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(
    '- [ ] O\n\n- [x] pha\n- [ ] Be\n\n- [x] wo\n  - [x] T1',
  )
})

it('keeps copied children under the preceding label when the copy also contains its next sibling', async () => {
  const source = await open('1. Source\n  - [ ] Added\n2. New')
  await select(source, 'Source', 'New', 6)
  const pasteCopy = copy(source)
  const before = '1. Parent\n  - [x] Old\n2. Next\n  - Detail\n3. Keep'
  const editor = await open(before)
  await select(editor, 'Parent', 'Next', 6)
  await act(async () => pasteCopy())
  const saved = editorRef.current!.getText()
  expect(saved).toBe('1. Parent\n  - [ ] Added\n2. New\n  - Detail\n3. Keep')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  await act(async () => paste('- [ ] Added\n\n2. New'))
  expect(editorRef.current!.getText()).toBe(
    '1. Parent\n\n- [ ] Added\n\n2. New\n  - Detail\n3. Keep',
  )
  await open(saved)
  expect(container.querySelector('ol > li > ul > li p')?.textContent).toBe('Added')
})

it('keeps copied children under a nested parent when the selection ends in the outer list', async () => {
  const source = await open('- Task\n  1. Source\n    - [ ] Added\n- New')
  await select(source, 'Source', 'New', 6)
  const pasteCopy = copy(source)
  const editor = await open('- Task\n  1. Parent\n    - [x] Old\n- Next\n  - Detail\n- Keep')
  await select(editor, 'Parent', 'Next', 6)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(
    '- Task\n  1. Parent\n    - [ ] Added\n- New\n  - Detail\n- Keep',
  )
})

it.each([
  ['**X**', ''],
  ['X', '<strong>X</strong>'],
])('keeps both checks and a child when pasting one line %s across labels', async (text, html) => {
  const tail = '\n  - Detail\n- [x] Keep'
  const before = `- [x] Alpha\n- [ ] Beta${tail}`
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => paste(text, html))
  const saved = editorRef.current!.getText()
  expect(saved).toBe(`- [x] Al**X**\n- [ ] ta${tail}`)
  expect(editor.state.selection.$from.nodeBefore?.text).toBe('X')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  await open(saved)
  expect(container.querySelector('li strong')?.textContent).toBe('X')
})

it.each([
  [2, 2, '401. AlX\n402. ta\n403. Keep'],
  [0, 4, '401. X\n\n403. Keep'],
])(
  'keeps reference numbers when pasting one line from offset %i through %i',
  async (from, to, result) => {
    const editor = await open('401. Alpha\n402. Beta\n403. Keep')
    await select(editor, 'Alpha', 'Beta', from, to)
    await act(async () => paste('X'))
    expect(editorRef.current!.getText()).toBe(result)
  },
)

it('keeps a partial child checked when pasting one line from its parent', async () => {
  const editor = await open('1. Alpha\n  - [x] **Child**\n    - Detail\n2. Next')
  await select(editor, 'Alpha', 'Child', 2, 2)
  await act(async () => paste('X'))
  expect(editorRef.current!.getText()).toBe('1. AlX\n  - [x] **ild**\n    - Detail\n2. Next')
})

it.each([
  ['X', '401.', '\n402. Keep'],
  ['**X**', '- [x]', '\n  - Detail\n- [ ] Keep'],
])('keeps the item when pasting %s from a paragraph into %s Beta', async (line, marker, tail) => {
  const before = `Intro\n\n${marker} Beta${tail}`
  const editor = await open(before)
  const anchor = paragraphStart(editor, 'Beta') + 2
  const head = paragraphStart(editor, 'Intro') + 2
  await act(async () => {
    editor.commands.setTextSelection({ from: anchor, to: head })
    paste(line)
  })
  expect(editorRef.current!.getText()).toBe(`In${line}\n\n${marker} ta${tail}`)
  expect(editor.state.selection).toMatchObject({ anchor: head + 1, head: head + 1 })
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  expect(editor.state.selection).toMatchObject({ anchor, head })
})

it('keeps the trailing paragraph separate when pasting one line from a checked item', async () => {
  const editor = await open('- [x] Alpha\n\nOutro')
  await select(editor, 'Alpha', 'Outro', 2, 3)
  await act(async () => paste('**X**'))
  expect(editorRef.current!.getText()).toBe('- [x] Al**X**\n\nro')
  expect(editor.state.selection.$from.nodeBefore?.text).toBe('X')
})

it.each([
  ['- Child', 2, '- ild'],
  ['- Child', 0, '- Child'],
  ['1. Other\n  - [x] Child\n    - Detail', 2, '- [x] ild\n    - Detail'],
] as const)(
  'places a pasted bullet before the surviving children in %s through offset %i',
  async (children, end, rest) => {
    const before = `- Alpha\n  ${children}\n- Next`
    const editor = await open(before)
    await select(editor, 'Alpha', 'Child', 2, end)
    await act(async () => paste('- X'))
    expect(editorRef.current!.getText()).toBe(`- Al\n  - X\n  ${rest}\n- Next`)
    expect(editor.state.selection.$from.nodeBefore?.text).toBe('X')
    await act(async () => {
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it.each([0, 4])(
  'keeps selected checks under their parent when pasting through offset %i of the next step',
  async (offset) => {
    const before = '1. Alpha\n  - [x] Review\n  - [x] Test\n2. Beta\n  - Child\n3. Gamma'
    const editor = await open(before)
    const from = paragraphStart(editor, 'Alpha') + 5
    await pasteBack(editor, from, paragraphStart(editor, 'Beta') + offset)
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it('copies the selected numbers from a nested list starting at zero', async () => {
  const before = '- Codes\n  0. Zero\n  1. One\n  2. Two\n\n1. Target'
  const editor = await open(before)
  await select(editor, 'One', 'Two')
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.focus('end')
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(`${before}\n\n1. One\n2. Two`)
})

it('continues steps copied with Select All into an empty fourth step', async () => {
  const source = await open('1. Alpha\n2. Beta')
  await act(async () => {
    source.commands.selectAll()
  })
  const pasteCopy = copy(source)
  const steps = '1. Plan\n2. Review\n3. Ship'
  const target = await open(steps)
  await act(async () => {
    target.commands.focus('end')
    target.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    pasteCopy()
  })
  const saved = editorRef.current!.getText()
  expect(saved).toBe(`${steps}\n4. Alpha\n5. Beta`)
  await open(saved)
  expect(container.querySelector('ol')?.children).toHaveLength(5)
})

it('continues a single step copied with Select All in an empty fourth step', async () => {
  const pasteCopy = await copyAll('1. Deploy')
  const steps = '1. Plan\n2. Review\n3. Ship'
  const target = await open(steps)
  await act(async () => {
    target.commands.focus('end')
    target.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(`${steps}\n4. Deploy`)
})

it.each([
  ['A', 'After', 0, 0],
  ['Before', 'B', 6, 1],
  ['Before', 'After', 6, 0],
] as const)(
  'continues steps after trimming blank boundaries from %s through %s',
  async (first, last, start, end) => {
    const source = await open('Before\n\n1. A\n2. B\n\nAfter')
    await select(source, first, last, start, end)
    const pasteCopy = copy(source)
    const steps = '1. Plan\n2. Review\n3. Ship'
    const editor = await open(steps)
    await act(async () => {
      editor.commands.focus('end')
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      pasteCopy()
    })
    expect(editorRef.current!.getText()).toBe(`${steps}\n4. A\n5. B`)
  },
)

it.each([
  ['1. A\n2. B\n\nAfter', 'A', 'After', 0, 0, '4. A\n5. B'],
  ['Before\n\n1. A\n2. B', 'Before', 'B', 6, 1, '4. A\n5. B'],
  ['- Parent\n  1. A\n  2. B\n\nAfter', 'A', 'After', 0, 0, '4. A\n5. B'],
  ['1. Parent\n  401. A\n  402. B\n\nAfter', 'A', 'After', 0, 0, '\n401. A\n402. B'],
] as const)(
  'uses the selected list’s numbering when copying to a blank edge in a section containing %s',
  async (body, first, last, start, end, result) => {
    const source = await open(sections(1, body))
    await select(source, first, last, start, end)
    const pasteCopy = copy(source)
    const steps = '1. Plan\n2. Review\n3. Ship'
    const editor = await open(steps)
    await act(async () => {
      editor.commands.focus('end')
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      pasteCopy()
    })
    expect(editorRef.current!.getText()).toBe(`${steps}\n${result}`)
  },
)

it('continues copied steps in the middle of a list without renumbering a separate list', async () => {
  const pasteCopy = await copyAll('1. A\n2. B')
  const editor = await open('1. First\n2. Last\n\n401. Keep')
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'First') + 5)
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe('1. First\n2. A\n3. B\n4. Last\n\n401. Keep')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe('1. First\n2. \n3. Last\n\n401. Keep')
})

it('continues ordinary steps in an empty step without absorbing later references', async () => {
  const steps = '1. Alpha\n2. Beta\n  - [x] Check\n3. Gamma'
  const editor = await open(`${steps}\n\n401. Keep`)
  await select(editor, 'Beta', 'Gamma')
  const pasteCopy = copy(editor)
  await act(async () => {
    editor.commands.setTextSelection(paragraphStart(editor, 'Gamma') + 5)
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(
    `${steps}\n4. Beta\n  - [x] Check\n5. Gamma\n\n401. Keep`,
  )
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(`${steps}\n4. \n\n401. Keep`)
})

it('ignores a blank leading paragraph when replacing a checked label with copied text', async () => {
  const source = 'Start\n\n**Intro**\n\nOther'
  const editor = await open(`${source}\n\n- [x] Plan\n  - Review`)
  await act(async () => {
    editor.commands.setTextSelection({
      from: paragraphStart(editor, 'Start') + 5,
      to: paragraphStart(editor, 'Other') + 5,
    })
  })
  const pasteCopy = copy(editor)
  await select(editor, 'Plan')
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(`${source}\n\n- [x] **Intro**\n  - Review\n\nOther`)
})

it.each([
  ['- [x] Review', ''],
  ['> Review', ''],
  ['> Review', '<blockquote><p>Review</p></blockquote>'],
])('keeps %s from %j when replacing a paragraph and a bullet', async (block, html) => {
  const editor = await open('Details\n\n- Plan\n- Keep')
  await act(async () => {
    const start = paragraphStart(editor, 'Details')
    const end = paragraphStart(editor, 'Plan') + 4
    editor.commands.setTextSelection(html ? { from: end, to: start } : { from: start, to: end })
    paste(block, html)
  })
  expect(editorRef.current!.getText()).toBe(`${block}\n\n- Keep`)
})

it.each([
  ['- Before\n- Alpha\n- \n- **Beta**\n- Gamma', '- Alpha\n- \n- **Beta**'],
  ['- [x] Before\n  - Alpha\n  - Beta\n- [ ] Gamma', '- Alpha\n- Beta'],
])('keeps only the selected bullets between the edges of %s', async (before, bullets) => {
  const editor = await open(`${before}\n\n- Target`)
  await act(async () => {
    editor.commands.setTextSelection({
      from: paragraphStart(editor, 'Before') + 6,
      to: paragraphStart(editor, 'Gamma'),
    })
    const pasteCopy = copy(editor)
    editor.commands.setTextSelection(paragraphStart(editor, 'Target') + 3)
    pasteCopy()
  })
  expect(editorRef.current!.getText()).toBe(`${before}\n\n- Tar\n\n${bullets}\n\nget`)
})

function dragSelection({ view }: Editor, target?: number) {
  const dataTransfer = { files: [], clearData() {}, setData() {} }
  const drag = (type: string, pos: number) => {
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos, inside: -1 })
    const event = new MouseEvent(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    view.dom.dispatchEvent(event)
  }
  const start = view.state.selection.from
  drag('dragstart', start)
  if (target !== undefined) drag('drop', target)
  drag('dragend', target ?? start)
}

it('keeps the original clipboard after cancelling a drag of other list items', async () => {
  const before = '- Alpha\n- Beta\n- Gamma\n- Delta'
  const editor = await open(before)
  await select(editor, 'Alpha', 'Beta', 2, 2)
  const pasteCopy = copy(editor)
  await select(editor, 'Gamma', 'Delta', 1, 3)
  await act(async () => dragSelection(editor))
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => pasteCopy())
  expect(editorRef.current!.getText()).toBe(before)
})

it('drops dragged text from two bullets at the chosen point in a paragraph', async () => {
  const editor = await open('- Alpha\n- Beta\n\nTarget')
  const { view } = editor
  await select(editor, 'Alpha', 'Beta', 2, 2)
  await act(async () => {
    dragSelection(editor, paragraphStart(editor, 'Target') + 3)
  })
  expect(Array.from(view.dom.querySelectorAll('p'), (p) => p.textContent)).toEqual([
    'Alta',
    'Tarpha',
    'Beget',
  ])
})

it('keeps a pasted link destination even when its label is a domain', async () => {
  const editor = await open('See')
  await act(async () => {
    editor.commands.focus('end')
    paste(' [example.com](https://example.com/docs) today')
  })
  expect(editorRef.current!.getText()).toBe('See [example.com](https://example.com/docs) today')
})

it.each([
  ['Intro\n\nOther', 'PayIntro\n\nOtherment'],
  ['Intro\nNext', 'Pay\n\nIntro\nNextment'],
  ['Intro\n\n# Notes', 'PayIntro\n\n# Notes\n\nment'],
  ['- [x] Review', 'Pay\n\n- [x] Review\n\nment'],
])(
  'keeps both sides of the caret and later numbers when pasting %s inside an item',
  async (block, result) => {
    const before = '401. Unauthorized\n402. Payment\n403. Forbidden'
    const editor = await open(before)
    await act(async () => {
      editor.commands.setTextSelection(
        editor.view.posAtDOM(container.querySelectorAll('li p')[1], 0) + 3,
      )
      paste(block)
    })
    expect(editorRef.current!.getText()).toBe(`401. Unauthorized\n402. ${result}\n\n403. Forbidden`)
    await act(async () => {
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
  },
)

it('replaces selected item text with pasted paragraphs without leaving an empty number', async () => {
  const editor = await open('401. First\n402. Second\n403. Third')
  await select(editor, 'Second')
  await act(async () => paste('Replacement\n\nMore'))
  expect(editorRef.current!.getText()).toBe('401. First\n402. Replacement\n\nMore\n\n403. Third')
})

it('keeps a multiline paragraph outside the list when replacing an item', async () => {
  const editor = await open('401. First\n402. Second\n403. Third')
  await select(editor, 'Second')
  await act(async () => paste('Intro\nNext\n\nOther'))
  expect(editorRef.current!.getText()).toBe('401. First\n\nIntro\nNext\n\nOther\n\n403. Third')
})

it('replaces a selected line with a heading while keeping the next number', async () => {
  const editor = await open('401. First\n402. Second\n403. Third')
  await select(editor, 'Second')
  await act(async () => paste('# Title'))
  expect(editorRef.current!.getText()).toBe('401. First\n\n# Title\n\n403. Third')
})

it('keeps unselected children when a heading replaces their parent', async () => {
  const editor = await open('7. Plan\n  - [x] Review\n8. Ship')
  await select(editor, 'Plan')
  await act(async () => paste('# Title'))
  expect(editorRef.current!.getText()).toBe('# Title\n\n- [x] Review\n\n8. Ship')
})

it('keeps both numbered fragments and the last item’s children across a block paste', async () => {
  const editor = await open('7. **Start**\n8. Plan\n9. Finish\n  - [x] Review\n10. Ship')
  await act(async () => {
    editor.commands.setTextSelection({
      from: paragraphStart(editor, 'Start') + 2,
      to: paragraphStart(editor, 'Finish') + 3,
    })
    paste('Notes', '<h2>Notes</h2>')
  })
  expect(editorRef.current!.getText()).toBe(
    '7. **St**\n\n## Notes\n\n9. ish\n  - [x] Review\n10. Ship',
  )
})

it('keeps the end of a nested item before its siblings on a block paste', async () => {
  const editor = await open('7. Plan\n  - [x] Review\n  - [ ] Test\n8. Ship')
  await act(async () => {
    editor.commands.setTextSelection(
      editor.view.posAtDOM(container.querySelector('li li p')!, 0) + 3,
    )
    paste('# Notes')
  })
  expect(editorRef.current!.getText()).toBe(
    '7. Plan\n  - [x] Review\n  - [ ] Test\n\n# Notes\n\n8. Ship',
  )
})

it('keeps both ends and later numbers when pasting across nested items', async () => {
  const before = '7. Start\n8. Plan\n  - Review\n  - Test\n9. Ship'
  const editor = await open(before)
  const from = paragraphStart(editor, 'Review') + 3
  const to = paragraphStart(editor, 'Test') + 2
  await act(async () => {
    editor.commands.setTextSelection({ from: to, to: from })
    paste('Intro\nNext')
  })
  expect(editorRef.current!.getText()).toBe(
    '7. Start\n8. Plan\n  - Rev\n  - st\n\nIntro\nNext\n\n9. Ship',
  )
  expect(editor.state.selection.$from.nodeBefore?.text).toBe('Next')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
  expect(editor.state.selection).toMatchObject({ anchor: to, head: from })
})

it.each([
  ['Plan', '', 'Intro', 'Review'],
  ['Review', '<p><strong>Intro</strong></p><p>Other</p>', 'Plan', '**Intro**'],
])(
  'uses the first paragraph to replace the entire %s label and keeps checks and children',
  async (item, html, parent, child) => {
    const editor = await open('7. Plan\n  - [x] Review\n  - [ ] Test\n8. Ship')
    await select(editor, item)
    await act(async () => paste('Intro\n\nOther', html))
    expect(editorRef.current!.getText()).toBe(
      `7. ${parent}\n  - [x] ${child}\n  - [ ] Test\n\nOther\n\n8. Ship`,
    )
  },
)

it.each([
  ['Review', 0, 0, 'Plan', 'Review'],
  ['Plan', 0, 2, 'an', 'Review'],
  ['Plan', 1, 3, 'Pn', 'Review'],
  ['Review', 3, 6, 'Plan', 'Rev'],
])(
  'keeps pasted paragraphs together after the children when replacing %s from %i to %i',
  async (item, from, to, parent, child) => {
    const before = '7. Plan\n  - [x] Review\n  - [ ] Test\n8. Ship'
    const editor = await open(before)
    const start = paragraphStart(editor, item)
    await act(async () => {
      editor.commands.setTextSelection({ from: start + from, to: start + to })
      paste('Intro\n\nOther')
    })
    expect(editorRef.current!.getText()).toBe(
      `7. ${parent}\n  - [x] ${child}\n  - [ ] Test\n\nIntro\n\nOther\n\n8. Ship`,
    )
    await act(async () => {
      editor.commands.undo()
    })
    expect(editorRef.current!.getText()).toBe(before)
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

it('converts only the selected items and following paragraph, keeping nested lists and undo', async () => {
  const nested = '\n  - [x] Check\n  7. Approve'
  const before = `- [x] Publish\n- [ ] Ship${nested}\n\nNotify`
  const editor = await open(before)
  await select(editor, 'Ship', 'Notify')
  await click('Bulleted list')
  expect(editorRef.current!.getText()).toBe(`- [x] Publish\n\n- Ship${nested}\n- Notify`)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it('keeps the numbering of items after a selection that starts outside the list', async () => {
  const editor = await open('Plan\n\n7. Review\n8. Publish')
  await select(editor, 'Plan', 'Review')
  await click('Checklist')
  expect(editorRef.current!.getText()).toBe('- [ ] Plan\n- [ ] Review\n\n8. Publish')
})

it.each([
  ['First', 'First\n\n402. Second\n403. Third'],
  ['Second', '401. First\n\nSecond\n\n403. Third'],
])('keeps the other numbers when removing the number from %s', async (item, expected) => {
  const before = '401. First\n402. Second\n403. Third'
  const editor = await open(before)
  await select(editor, item)
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(expected)
  const { from, to } = editor.state.selection
  expect(editor.state.doc.textBetween(from, to)).toBe(item)
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it('removes selected numbers across a jump, keeping child lists and Undo', async () => {
  const before = '400. First\n401. **Unauthorized**\n  - [x] Review\n\n403. Forbidden\n404. Last'
  const editor = await open(before)
  await select(editor, 'Unauthorized', 'Forbidden')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(
    '400. First\n\n**Unauthorized**\n\n- [x] Review\n\nForbidden\n\n404. Last',
  )
  const { from, to } = editor.state.selection
  expect(editor.state.doc.textBetween(from, to, '\n')).toBe('Unauthorized\nReview\nForbidden')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it('removes checklist formatting when selecting all of two separate checklists', async () => {
  const editor = await open('- [x] Plan\n\n- [ ] Ship')
  await act(async () => {
    editor.commands.selectAll()
  })
  await click('Checklist')
  expect(editorRef.current!.getText()).toBe('Plan\n\nShip')
})

it('lifts selected child numbers across a jump without removing their parent', async () => {
  const editor = await open('- Errors\n  400. First\n  401. Unauthorized\n  403. Forbidden\n- Last')
  await select(editor, 'Unauthorized', 'Forbidden')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(
    '- Errors\n  400. First\n- Unauthorized\n- Forbidden\n- Last',
  )
})

it('keeps the outer numbers when a checklist cannot accept the selected child lists', async () => {
  const before =
    '1. Top\n  - [x] Errors\n    401. Unauthorized\n    403. Forbidden\n  - [x] Last\n2. End'
  const editor = await open(before)
  await select(editor, 'Unauthorized', 'Forbidden')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(before)
  const { from, to } = editor.state.selection
  expect(editor.state.doc.textBetween(from, to, '\n')).toBe('Unauthorized\nForbidden')
})

it.each([
  ['Numbered list', '-', '- Payment'],
  ['Outdent', '-', '- Payment'],
  ['Outdent', '- [x]', '\n402. Payment'],
])('keeps later child reference numbers after %s under %s', async (command, parent, lifted) => {
  const before = `${parent} Errors\n  401. Unauthorized\n  402. Payment\n  403. Forbidden`
  const editor = await open(before)
  await select(editor, 'Payment')
  await click(command)
  expect(editorRef.current!.getText()).toBe(
    `${parent} Errors\n  401. Unauthorized\n${lifted}\n  403. Forbidden`,
  )
  const { from, to } = editor.state.selection
  expect(editor.state.doc.textBetween(from, to)).toBe('Payment')
  await act(async () => {
    editor.commands.undo()
  })
  expect(editorRef.current!.getText()).toBe(before)
})

it.each([
  ['- Plan', 'Plan', '1. Plan\n2. Ship'],
  ['Plan\n\nReview', 'Review', '1. Plan\n2. Review\n3. Ship'],
])('numbers %s together with the following ordinary list', async (first, last, expected) => {
  const editor = await open(`${first}\n\n1. Ship`)
  await select(editor, 'Plan', last)
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(expected)
})

it('keeps an ordinary list separate when adding a number after a reference', async () => {
  const editor = await open('401. Unauthorized\n\nPayment required\n\n1. Ship')
  await select(editor, 'Payment required')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe('401. Unauthorized\n402. Payment required\n\n1. Ship')
})

it('keeps the second list separate when extending the first with selected paragraphs', async () => {
  const editor = await open('1. Install\n2. Run\n\nTroubleshooting\n\nRetry\n\n1. Check')
  await select(editor, 'Troubleshooting', 'Retry')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe(
    '1. Install\n2. Run\n3. Troubleshooting\n4. Retry\n\n1. Check',
  )
})

it.each(['- Ship', 'Ship'])(
  'numbers %s at the cursor without renumbering later references',
  async (first) => {
    const editor = await open(`${first}\n\n401. Unauthorized`)
    await act(async () => {
      editor.commands.focus('start')
    })
    await click('Numbered list')
    expect(editorRef.current!.getText()).toBe('1. Ship\n\n401. Unauthorized')
  },
)

it('continues a numbered list across selected blocks without absorbing a new sequence', async () => {
  const editor = await open('7. Draft\n\n- Review\n\nShip\n\n2. Reference')
  await select(editor, 'Review', 'Ship')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe('7. Draft\n8. Review\n9. Ship\n\n2. Reference')
})

it('changes just the selected nested item, keeping sibling checks', async () => {
  const editor = await open('- Plan\n  - [x] Review\n  - [ ] Approve\n  - [x] Publish')
  await select(editor, 'Approve')
  await click('Numbered list')
  expect(editorRef.current!.getText()).toBe('- Plan\n  - [x] Review\n  1. Approve\n  - [x] Publish')
})

function sections(depth: number, body: string) {
  return (
    '<details>\n<summary>Title</summary>\n\n'.repeat(depth) + body + '\n\n</details>'.repeat(depth)
  )
}

it('lets a section reach twelve levels but disables wrapping it another time', async () => {
  const editor = await open(sections(11, 'Plan'))
  await act(async () => {
    editor.commands.selectAll()
  })
  await click('Insert')
  await click('Collapsible section')
  expect(container.querySelectorAll('[data-type="details"]')).toHaveLength(12)
  await act(async () => {
    editor.commands.selectAll()
  })
  await click('Insert')
  expect(
    document.querySelector<HTMLButtonElement>('button[aria-label="Collapsible section"]')?.disabled,
  ).toBe(true)
})

it('counts nested children when indenting lists independently of section depth', async () => {
  const children = Array.from({ length: 10 }, (_, i) => `${'  '.repeat(i + 1)}- Step`).join('\n')
  const editor = await open(sections(12, `- Start\n- Plan\n- Review\n${children}`))
  await select(editor, 'Plan', 'Review')
  await click('Indent')
  expect(container.querySelectorAll('ul')).toHaveLength(12)
  await select(editor, 'Review')
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Indent"]')?.disabled).toBe(
    true,
  )
})

it('refuses a paste that would nest sections too deeply and retains the selection', async () => {
  const before = sections(11, 'Plan')
  const editor = await open(before)
  const toast = vi.fn()
  vi.stubGlobal('showToast', toast)
  await select(editor, 'Plan')
  await act(async () => paste(sections(2, 'Review')))
  expect(editorRef.current!.getText()).toBe(before)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('12'), 'error')
  await act(async () => paste(sections(1, 'Review')))
  expect(editorRef.current!.getText()).toBe(sections(12, 'Review'))
})

it('rejects pasted HTML with more list levels than Markdown can save', async () => {
  const editor = await open('Plan')
  const toast = vi.fn()
  vi.stubGlobal('showToast', toast)
  await select(editor, 'Plan')
  await act(async () => paste('Step', '<ul><li>Step'.repeat(13) + '</li></ul>'.repeat(13)))
  expect(editorRef.current!.getText()).toBe('Plan')
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('12'), 'error')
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
