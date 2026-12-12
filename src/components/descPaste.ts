import {
  DOMParser,
  Fragment,
  type ParseOptions,
  type Node as PMNode,
  type ResolvedPos,
  type Schema,
  Slice,
} from '@tiptap/pm/model'
import type { Selection } from '@tiptap/pm/state'
import { MAX_PARSE, type MdBlock, type MdInline, parseMd } from '../lib/md'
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

// ProseMirror fits clipboard siblings to the destination before handlePaste.
// In a list it can turn a second paragraph into a bullet. Keep the document
// wrapper until transformPasted, except for copies with their own slice data.
class ClipboardParser extends DOMParser {
  override parseSlice(dom: Node, options: ParseOptions = {}) {
    if (
      !options.context ||
      !inList(options.context) ||
      (dom instanceof Element && dom.querySelector('[data-pm-slice]'))
    )
      return super.parseSlice(dom, options)
    return new Slice(Fragment.from(this.parse(dom, options)), 1, 1)
  }
}

export function clipboardParser(schema: Schema) {
  return new ClipboardParser(schema, DOMParser.fromSchema(schema).rules)
}

export function clipboardText(text: string, context: ResolvedPos): Slice {
  const schema = context.doc.type.schema
  const table = spreadsheet(text)
  const blocks = table ? [table] : parseMd(text)
  const paragraph = blocks.length === 1 && blocks[0].t === 'p' ? blocks[0] : null
  if (!blocks.length || paragraph?.children.every((node) => node.t === 'text')) {
    const lines = text.split(/[\r\n]+/)
    const plain = inList(context)
      ? [lines.filter((line) => line.trim()).join(' ') || lines.join('')]
      : lines
    const paragraphs = plain.map((line) =>
      schema.nodes.paragraph.create(null, line ? schema.text(line, context.marks()) : null),
    )
    return new Slice(Fragment.fromArray(paragraphs), 1, 1)
  }
  const doc = schema.nodeFromJSON(astToDoc(blocks))
  if (inList(context)) return new Slice(Fragment.from(doc), 1, 1)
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

export function pastedContent(slice: Slice, { $from, $to }: Selection, plain: boolean): Slice {
  if (inList($from) || inList($to)) {
    const blocks = copiedBlocks(slice, $from.doc.type.schema)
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
