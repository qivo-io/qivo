import { Fragment, type Node as PMNode, type ResolvedPos, Slice } from '@tiptap/pm/model'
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

export function clipboardText(text: string, context: ResolvedPos): Slice {
  const schema = context.doc.type.schema
  const inList = context.depth >= 2 && context.node(-2).type.isInGroup('list')
  const table = spreadsheet(text)
  const blocks = table ? [table] : parseMd(text)
  const paragraph = blocks.length === 1 && blocks[0].t === 'p' ? blocks[0] : null
  if (!blocks.length || paragraph?.children.every((node) => node.t === 'text')) {
    const lines = text.split(/[\r\n]+/)
    const plain = inList ? [lines.filter((line) => line.trim()).join(' ') || lines.join('')] : lines
    const paragraphs = plain.map((line) =>
      schema.nodes.paragraph.create(null, line ? schema.text(line, context.marks()) : null),
    )
    return new Slice(Fragment.fromArray(paragraphs), 1, 1)
  }
  const doc = schema.nodeFromJSON(astToDoc(blocks))
  // Keep the document wrapper until transformPasted. Otherwise ProseMirror
  // can fit a second paragraph into a list item by turning it into a bullet.
  if (doc.childCount > 1 && inList) return new Slice(Fragment.from(doc), 1, 1)
  return paragraph ? new Slice(doc.content, 1, 1) : new Slice(doc.content, 0, 0)
}

export function isSingleLineParagraph(node: PMNode) {
  return (
    node.type.name === 'paragraph' &&
    node.children.every((child) => child.type.name !== 'hardBreak' && !child.text?.includes('\n'))
  )
}

// ProseMirror reopens the edges after clipboardTextParser. In a list item,
// the nearest place for a block may be outside the item's paragraph.
export function keepMarkdownBlocks(slice: Slice, context: ResolvedPos): Slice {
  const { content, openStart, openEnd } = slice
  const first = content.firstChild
  if (first?.type === context.doc.type) return new Slice(first.content, 0, 0)
  if (!openStart && !openEnd) return slice
  const inList = context.depth >= 2 && context.node(-2).type.isInGroup('list')
  if (inList && first?.isBlock)
    return content.childCount === 1 && isSingleLineParagraph(first)
      ? slice
      : new Slice(content, 0, 0)
  if (content.childCount === 1 && first?.type.name === 'paragraph') return slice
  if (context.depth) {
    const index = context.index(-1)
    if (!context.node(-1).canReplace(index, index, content)) return slice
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
