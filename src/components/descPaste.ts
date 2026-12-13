import type { Editor } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import {
  DOMParser,
  Fragment,
  type ParseOptions,
  type Node as PMNode,
  type ResolvedPos,
  type Schema,
  Slice,
} from '@tiptap/pm/model'
import { type EditorState, PluginKey, type Selection, type StateField } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { ReplaceStep } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import { MAX_DEPTH, MAX_PARSE, type MdBlock, type MdInline, parseMd } from '../lib/md'
import { astToDoc } from './descDoc'

function spreadsheet(text: string): MdBlock | null {
  if (!text.includes('\t') || text.length > MAX_PARSE) return null
  const rows: MdInline[][][] = []
  const input = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const field = /"((?:[^"]|"")*)"(?=[\t\n]|$)|[^\t\n]*/y
  let row: MdInline[][] = []
  for (let i = 0; i <= input.length; ) {
    field.lastIndex = i
    const match = field.exec(input)
    if (!match) return null
    const value = match[1] === undefined ? match[0] : match[1].replaceAll('""', '"')
    row.push(value ? [{ t: 'text', text: value.replaceAll('\n', ' ') }] : [])
    i = field.lastIndex + 1
    if (input[i - 1] === '\t') continue
    if (row.length < 2 || (rows.length && row.length !== rows[0].length)) return null
    rows.push(row)
    row = []
  }
  return { t: 'table', rows, align: rows[0].map(() => null) }
}

export function inList(context: ResolvedPos) {
  return context.depth >= 3 && context.node(-2).type.isInGroup('list')
}

function listDestination(context: ResolvedPos, { $from, $to }: Selection) {
  return inList(context) || (context === $from && inList($to))
}

// Closing the parsed slice and filtering images can copy its nodes.
// Their attributes survive both operations without saving clipboard hints in the document.
const copiedLists = new WeakMap<PMNode['attrs'], { steps: boolean; children: number }>()

export function copiedListInfo(list: PMNode) {
  return copiedLists.get(list.attrs)
}

type ListCopy = {
  id: string
  html: string
  from: number
  to: number
  slice: Slice
  boundary: number
  boundaryOffset: number
  beforeDelete?: number
}

function sameListRange(doc: PMNode, from: number, to: number, slice: Slice) {
  if (from < 0 || to > doc.content.size || to - from !== slice.size) return false
  // An open slice includes unselected ancestors, such as a list that now
  // starts at a different number. Compare only what replacing it would change.
  return new ReplaceStep(from, to, slice).apply(doc).doc?.eq(doc)
}

export const listCopyKey = new PluginKey<ListCopy | null>('listCopy')
export const listCopyState: StateField<ListCopy | null> = {
  init: () => null,
  apply(tr, previous) {
    const copy: ListCopy | null = tr.getMeta(listCopyKey) ?? previous
    if (!copy || !tr.docChanged) return copy
    const savedFrom = isHistoryTransaction(tr) ? copy.beforeDelete : undefined
    const left = tr.mapping.mapResult(copy.from, savedFrom === undefined ? 1 : -1)
    const right = tr.mapping.mapResult(copy.to, savedFrom === undefined ? -1 : 1)
    const from = Math.min(left.pos, right.pos)
    const to = Math.max(left.pos, right.pos)
    const boundary = tr.mapping.map(copy.boundary)
    if (savedFrom !== undefined) {
      // Undo may restore either edge first, or group deletes across both.
      // The boundary between copied blocks can survive even when neither edge does.
      const starts = new Set([
        savedFrom,
        boundary - copy.boundaryOffset,
        from,
        to - copy.slice.size,
      ])
      for (const start of starts) {
        const end = start + copy.slice.size
        if (start < to && end > from && sameListRange(tr.doc, start, end, copy.slice))
          return {
            ...copy,
            from: start,
            to: end,
            boundary: start + copy.boundaryOffset,
            beforeDelete: undefined,
          }
      }
    }
    // Pasting back over the same range replaces its interior for Undo without changing it.
    if (
      from === copy.from &&
      to === copy.to &&
      (boundary === copy.boundary || tr.doc.eq(tr.before))
    )
      return copy
    let { beforeDelete } = copy
    if (left.deleted || right.deleted) beforeDelete ??= copy.from
    if (beforeDelete !== undefined && tr.getMeta('addToHistory') === false)
      beforeDelete += from - copy.from
    return { ...copy, from, to, boundary, beforeDelete }
  },
}

export function copyListRange(view: EditorView, event: ClipboardEvent) {
  const cut = event.type === 'cut'
  const data = event.clipboardData
  if (!data || (cut && !view.editable)) return false
  const { state } = view
  const { $from, $to, from, to } = state.selection
  if ($from.sameParent($to) || (!inList($from) && !inList($to))) return false
  const { dom, text } = view.serializeForClipboard(state.selection.content())
  if (!dom.firstElementChild) return false
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
  dom.firstElementChild.setAttribute('data-qivo-list-edge', id)
  const html = dom.innerHTML
  event.preventDefault()
  data.clearData()
  data.setData('text/html', html)
  data.setData('text/plain', text)
  const boundary = $from.after($from.sharedDepth(to) + 1)
  const copy: ListCopy = {
    id,
    html,
    from,
    to,
    slice: state.doc.slice(from, to),
    boundary,
    boundaryOffset: boundary - from,
  }
  const tr = state.tr.setMeta(listCopyKey, copy)
  if (cut) tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut')
  view.dispatch(tr)
  return true
}

// Only the DOM event has the original HTML. ProseMirror tells us whether
// this is a plain-text paste later, in transformPasted on the same event.
const pasteBack = new WeakMap<EditorState, Slice>()

export function checkListPaste(view: EditorView, event: ClipboardEvent) {
  const { state } = view
  pasteBack.delete(state)
  const { selection, doc } = state
  const copy = listCopyKey.getState(state)
  if (copy?.from !== selection.from || copy.to !== selection.to) return false
  const html = event.clipboardData?.getData('text/html')
  if (!html?.includes(copy.id) || !sameListRange(doc, copy.from, copy.to, copy.slice)) return false
  const { body } = new window.DOMParser().parseFromString(html, 'text/html')
  if (body.innerHTML.replace(/<!--(?:Start|End)Fragment-->/g, '').trim() === copy.html) {
    pasteBack.set(state, copy.slice)
    queueMicrotask(() => pasteBack.delete(state))
  }
  return false
}

export function originalListSlice(state: EditorState, plain: boolean) {
  const slice = pasteBack.get(state)
  pasteBack.delete(state)
  return !plain || state.selection.$from.parent.type.spec.code ? slice : undefined
}

// ProseMirror fits clipboard siblings to the destination before handlePaste.
// In a list it can turn a second paragraph into a bullet. Keep the document
// wrapper until transformPasted, except for copies with their own slice data.
export class ClipboardParser extends DOMParser {
  readonly editor: Editor

  constructor(editor: Editor) {
    super(editor.schema, DOMParser.fromSchema(editor.schema).rules)
    this.editor = editor
  }

  override parseSlice(dom: Node, options: ParseOptions = {}) {
    const { context } = options
    const { selection } = this.editor.state
    if (!context || !listDestination(context, selection)) return super.parseSlice(dom, options)
    if (dom instanceof Element && dom.querySelector('[data-pm-slice]')) {
      // Only the open path at the start of a copy carries hints. Track the
      // actual lists before ProseMirror restores their enclosing nodes.
      const lists = dom.querySelectorAll('ol[data-qivo-steps], :is(ol,ul)[data-qivo-children]')
      if (!lists.length || lists.length > MAX_DEPTH) return super.parseSlice(dom, options)
      const positions: NonNullable<ParseOptions['findPositions']> = Array.from(lists, (node) => ({
        node,
        offset: 0,
      }))
      const slice = super.parseSlice(dom, {
        ...options,
        findPositions: [...(options.findPositions ?? []), ...positions],
      })
      const parsed = this.schema.topNodeType.create(null, slice.content)
      for (const [index, { pos }] of positions.entries()) {
        if (pos === undefined) continue
        const copy = parsed.resolve(pos).parent
        if (!copy.type.isInGroup('list')) continue
        const children = Number(lists[index].getAttribute('data-qivo-children'))
        copiedLists.set(copy.attrs, {
          steps: lists[index].getAttribute('data-qivo-steps') === 'true',
          children: Number.isInteger(children) && children > 0 ? children : 0,
        })
      }
      return slice
    }
    return new Slice(Fragment.from(this.parse(dom, options)), 1, 1)
  }
}

function clipboardBlocks(text: string) {
  const table = spreadsheet(text)
  return table ? [table] : parseMd(text)
}

function clipboardLine(text: string) {
  const line = text.replace(/(?:\r\n?|\n)$/, '')
  return line && !/[\r\n]/.test(line) ? line : null
}

export function inlineCodeMarks(state: EditorState) {
  if (state.selection instanceof CellSelection) return null
  const { $from, $to, empty } = state.selection
  let marks = state.storedMarks ?? $from.marks()
  if (!empty) {
    let shared: PMNode['marks'] | undefined
    state.doc.nodesBetween($from.pos, $to.pos, (node) => {
      if (node.isInline && node.type !== state.schema.nodes.hardBreak)
        shared = shared ? shared.filter((mark) => mark.isInSet(node.marks)) : node.marks
    })
    marks = shared ?? []
  }
  return state.schema.marks.code.isInSet(marks) ? marks : null
}

export function inlineCodeLine(state: EditorState, text: string) {
  const line = clipboardLine(text)
  if (!line) return null
  const marks = inlineCodeMarks(state)
  return marks ? state.schema.text(line, marks) : null
}

export function clipboardText(
  text: string,
  context: ResolvedPos,
  _plain: boolean,
  view: EditorView,
): Slice {
  const schema = context.doc.type.schema
  const { selection, storedMarks } = view.state
  const list = listDestination(context, selection)
  const line = clipboardLine(text)
  const atSelection = context === selection.$from
  const shared = atSelection && line && inlineCodeMarks(view.state)
  if (line && shared) {
    const literalCode = schema.text(line, shared)
    return new Slice(Fragment.from(schema.nodes.paragraph.create(null, literalCode)), 1, 1)
  }
  let marks = (atSelection ? storedMarks : null) ?? context.marks()
  const { code } = schema.marks
  if (line && atSelection && !selection.empty) marks = code.removeFromSet(marks)
  const inCode = code.isInSet(marks)
  const blocks = line && inCode ? [] : clipboardBlocks(text)
  const paragraph = blocks.length === 1 && blocks[0].t === 'p' ? blocks[0] : null
  if (!blocks.length || paragraph?.children.every((node) => node.t === 'text')) {
    const literal =
      text.length > MAX_PARSE || inCode
        ? text
        : text.replace(/\\\\|(?:\\?\+){2,}/g, (run) => run.replaceAll('\\+', '+'))
    const lines = literal.split(/[\r\n]+/)
    const plain = list ? [lines.filter((line) => line.trim()).join(' ') || lines.join('')] : lines
    const paragraphs = plain.map((line) =>
      schema.nodes.paragraph.create(null, line ? schema.text(line, marks) : null),
    )
    return new Slice(Fragment.fromArray(paragraphs), 1, 1)
  }
  const doc = schema.nodeFromJSON(astToDoc(blocks))
  if (list) return new Slice(Fragment.from(doc), 1, 1)
  return paragraph ? new Slice(doc.content, 1, 1) : new Slice(doc.content, 0, 0)
}

export function isSingleLineParagraph(node: PMNode) {
  return (
    node.type.name === 'paragraph' &&
    node.children.every((child) => child.type.name !== 'hardBreak' && !child.text?.includes('\n'))
  )
}

export function listAttrsAt(list: PMNode, index: number) {
  return list.type.name === 'orderedList'
    ? { ...list.attrs, start: list.attrs.start + index }
    : list.attrs
}

export function listBoundary(pos: ResolvedPos, start: boolean) {
  if (!inList(pos) || !pos.parent.content.size || pos.pos !== (start ? pos.end() : pos.start()))
    return pos.pos
  let depth = pos.depth
  while (depth > 1) {
    const parent = pos.node(depth - 1)
    if (!parent.type.isInGroup('list') && !pos.node(depth - 2).type.isInGroup('list')) break
    if (pos.index(depth - 1) !== (start ? parent.childCount - 1 : 0)) break
    depth--
  }
  return start ? pos.after(depth) : pos.before(depth)
}

// ProseMirror also serializes a drag for the clipboard. An internal drop
// needs the original open edges to join text at the drop position.
const dragSources = new WeakMap<Slice, Slice>()

function listCopy(source: Slice, { $from, $to }: Selection) {
  if (source.openStart !== $from.depth || source.openEnd !== $to.depth) return source
  const from = listBoundary($from, true)
  const to = listBoundary($to, false)
  if (from >= to) return source
  const trimmed = from !== $from.pos || to !== $to.pos
  const slice = trimmed ? $from.doc.slice(from, to, true) : source
  const start = $from.doc.resolve(from)
  function numberLists(content: Fragment, depth: number): Fragment {
    const index = content.content.findIndex((child) => !blankParagraph(child))
    if (index < 0) return content
    const node = content.child(index)
    const open = index === 0 && depth <= slice.openStart
    const inner = open ? numberLists(node.content, depth + 1) : node.content
    if (node.type.name !== 'orderedList') return content.replaceChild(index, node.copy(inner))
    // An excerpt starting at 1 can also come from a list that started at 0.
    const singleLabel = open && content.childCount === 1 && node.childCount === 1
    const attrs = {
      ...listAttrsAt(node, open ? start.index(depth) : 0),
      'data-qivo-steps': node.attrs.start === 1 && !singleLabel ? 'true' : null,
    }
    return content.replaceChild(index, node.type.create(attrs, inner))
  }
  const content = numberLists(slice.content, 1)
  if (!trimmed && content === source.content) return source
  const numbered = new Slice(content, slice.openStart, slice.openEnd)
  if (!trimmed) return numbered
  let blocks = copiedBlocks(numbered, $from.doc.type.schema)
  const first = blocks.firstChild
  if (inList($from) && from !== $from.pos && first?.type.isInGroup('list')) {
    const children = $from.node(-1).childCount - 1
    if (children && children < blocks.childCount) {
      const attrs = { ...first.attrs, 'data-qivo-children': children }
      blocks = blocks.replaceChild(0, first.type.create(attrs, first.content))
    }
  }
  return new Slice(blocks, 0, 0)
}

export function copiedContent(source: Slice, view: EditorView) {
  const copy = listCopy(source, view.state.selection)
  if (copy !== source) dragSources.set(copy, source)
  return copy
}

// A selection can start below a parent or end in a section title. Keep
// the selected blocks without creating a blank label or an empty section.
function completeBlocks(content: Fragment, schema: Schema): PMNode[] {
  const result: PMNode[] = []
  content.forEach((block) => {
    if (block.type === schema.nodes.details) {
      const last = block.lastChild
      if (!last) return
      if (last.type === schema.nodes.detailsSummary) {
        result.push(schema.nodes.paragraph.create(null, last.content))
        return
      }
      const body = completeBlocks(last.content, schema)
      if (block.childCount === 1) {
        result.push(...body)
        return
      }
      block = block.copy(block.content.replaceChild(1, last.copy(Fragment.from(body))))
    } else if (
      block.type.isInGroup('list') &&
      block.firstChild?.firstChild?.type.isInGroup('list')
    ) {
      result.push(...completeBlocks(block.firstChild.content, schema))
      if (block.childCount === 1) return
      block = block.type.create(listAttrsAt(block, 1), block.children.slice(1))
    }
    result.push(block)
  })
  return result
}

function copiedBlocks(slice: Slice, schema: Schema) {
  const wrapper = slice.content.firstChild
  if (wrapper?.type === schema.topNodeType) return wrapper.content

  // Open ancestors shared by both ends describe where the copy came from.
  // Stop at a branch so a list item's label stays with its children.
  let blocks = slice.content
  let inner = blocks
  for (
    let depth = Math.min(slice.openStart, slice.openEnd);
    depth > 1 && inner.childCount === 1;
    depth--
  ) {
    const node = inner.firstChild!
    if (node.childCount !== 1 && node.type !== schema.nodes.detailsContent) break
    inner = node.content
    if (schema.topNodeType.validContent(inner)) blocks = inner
  }
  return Fragment.from(completeBlocks(blocks, schema))
}

function blankParagraph(node: PMNode) {
  return (
    node.type.name === 'paragraph' &&
    node.children.every((child) => child.isText && !child.text?.trim())
  )
}

function trimBlankParagraphs(blocks: Fragment) {
  let start = 0
  let end = blocks.childCount
  while (start < end && blankParagraph(blocks.child(start))) start++
  while (end > start && blankParagraph(blocks.child(end - 1))) end--
  if (start === end || (start === 0 && end === blocks.childCount)) return blocks
  return Fragment.from(blocks.content.slice(start, end))
}

export function pastedContent(slice: Slice, view: EditorView, plain: boolean): Slice {
  if (view.dragging?.slice === slice) return dragSources.get(slice) ?? slice
  const { $from, $to } = view.state.selection
  if (inList($from) || inList($to)) {
    const blocks = trimBlankParagraphs(copiedBlocks(slice, $from.doc.type.schema))
    const first = blocks.firstChild
    if (first?.isInline) return slice
    return blocks.childCount === 1 && first && isSingleLineParagraph(first)
      ? new Slice(blocks, 1, 1)
      : new Slice(blocks, 0, 0)
  }
  const { content, openStart, openEnd } = slice
  if (!plain || (!openStart && !openEnd)) return slice
  const first = content.firstChild
  if (content.childCount === 1 && first?.type.name === 'paragraph') return slice
  if ($from.depth) {
    const index = $from.index(-1)
    if (!$from.node(-1).canReplace(index, index, content)) return slice
  }
  return new Slice(content, 0, 0)
}

function expandCells(table: HTMLTableElement) {
  const rows = [...table.rows]
  const occupiedUntil: number[] = []
  const blank = () => table.ownerDocument.createElement('td')
  for (const [index, row] of rows.entries()) {
    const cells: HTMLTableCellElement[] = []
    for (const cell of row.cells) {
      while (occupiedUntil[cells.length] > index) cells.push(blank())
      if ((cells.length + cell.colSpan) * rows.length > MAX_PARSE) {
        table.replaceWith(
          ...rows.map((source) => {
            const p = table.ownerDocument.createElement('p')
            for (const original of source.cells) p.append(...original.childNodes, ' ')
            return p
          }),
        )
        return
      }
      for (let i = 0; i < cell.colSpan; i++) {
        occupiedUntil[cells.length] = index + (cell.rowSpan || rows.length)
        cells.push(i === 0 ? cell : blank())
      }
      cell.removeAttribute('colspan')
      cell.removeAttribute('rowspan')
    }
    while (occupiedUntil[cells.length] > index) cells.push(blank())
    row.replaceChildren(...cells)
  }
}

export function clipboardHTML(html: string): string {
  if (!/<(?:table|details)\b|\bdata-qivo-task-ref\b/i.test(html)) return html
  const body = document.implementation.createHTMLDocument().body
  body.innerHTML = html
  for (const link of body.querySelectorAll('a[data-qivo-task-ref]'))
    link.replaceWith(link.textContent)
  for (const code of body.querySelectorAll('details.md-code')) {
    const block = code.querySelector('pre')
    if (block) code.replaceWith(block)
  }
  for (const table of body.querySelectorAll('table')) expandCells(table)
  for (const cell of body.querySelectorAll('th,td')) {
    cell.removeAttribute('colwidth')
    for (const block of cell.querySelectorAll('p, div')) {
      block.replaceWith(...block.childNodes, block.nextSibling ? ' ' : '')
    }
  }
  return body.innerHTML
}
