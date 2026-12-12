import type { MdAlign, MdBlock, MdInline, MdList } from '../lib/md'

export type PMMark = { type: string; attrs?: Record<string, unknown> }
export type PMNode = {
  type: string
  attrs?: Record<string, unknown>
  content?: PMNode[]
  marks?: PMMark[]
  text?: string
}

/* ---- AST → doc ----------------------------------------------------------- */

function inlineToNodes(nodes: MdInline[], marks: PMMark[]): PMNode[] {
  const out: PMNode[] = []
  const push = (n: PMNode, extra?: PMMark) => {
    const all = extra ? [...marks, extra] : marks
    out.push(all.length ? { ...n, marks: all } : n)
  }
  for (const n of nodes) {
    switch (n.t) {
      case 'text':
        if (n.text) push({ type: 'text', text: n.text }) // PM rejects empty text leaves
        break
      case 'br':
        push({ type: 'hardBreak' })
        break
      case 'code':
        if (n.text) push({ type: 'text', text: n.text }, { type: 'code' })
        break
      case 'image':
        push({ type: 'image', attrs: { src: n.src, alt: n.alt } })
        break
      case 'mention':
        push({ type: 'mention', attrs: { id: n.id, label: n.name } })
        break
      case 'link':
        // replace, don't stack: PM allows one link mark, and the serializer
        // resolves nested links to the innermost
        out.push(
          ...inlineToNodes(n.children, [
            ...marks.filter((m) => m.type !== 'link'),
            { type: 'link', attrs: { href: n.href } },
          ]),
        )
        break
      default:
        out.push(
          ...inlineToNodes(
            n.children,
            marks.some((m) => m.type === n.t) ? marks : [...marks, { type: n.t }],
          ),
        )
    }
  }
  return out
}

const para = (children: MdInline[]): PMNode => {
  const content = inlineToNodes(children, [])
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
}

function listNode(list: MdList): PMNode {
  const task = list.t === 'checklist'
  return {
    type: task ? 'taskList' : list.t === 'ol' ? 'orderedList' : 'bulletList',
    ...(list.t === 'ol' && {
      attrs: { start: Math.min(999, Math.max(1, Math.floor(list.start) || 1)) },
    }),
    content: list.items.map((item) => ({
      type: task ? 'taskItem' : 'listItem',
      ...(task && { attrs: { checked: item.checked ?? false } }),
      content: [para(item.children), ...item.nested.map(listNode)],
    })),
  }
}

function blockNodes(blocks: MdBlock[]): PMNode[] {
  const content: PMNode[] = []
  for (const b of blocks) {
    switch (b.t) {
      case 'p':
        content.push(para(b.children))
        break
      case 'h': {
        const inline = inlineToNodes(b.children, [])
        content.push({
          type: 'heading',
          attrs: { level: Math.min(3, Math.max(1, b.level | 0)) },
          ...(inline.length ? { content: inline } : {}),
        })
        break
      }
      case 'quote':
        content.push({ type: 'blockquote', content: [para(b.children)] })
        break
      case 'ul':
      case 'ol':
      case 'checklist':
        if (b.items.length) content.push(listNode(b))
        break
      case 'hr':
        content.push({ type: 'horizontalRule' })
        break
      case 'table':
        content.push({
          type: 'table',
          content: b.rows.map((row, i) => ({
            type: 'tableRow',
            content: row.map((cell, j) => ({
              type: i === 0 ? 'tableHeader' : 'tableCell',
              attrs: { align: b.align[j] },
              content: [para(cell)],
            })),
          })),
        })
        break
      case 'details':
        content.push({
          type: 'details',
          content: [
            { type: 'detailsSummary', content: inlineToNodes(b.summary, []) },
            { type: 'detailsContent', content: blockNodes(b.blocks) },
          ],
        })
        break
      case 'codeblock':
        content.push({
          type: 'codeBlock',
          ...(b.language && { attrs: { language: b.language } }),
          ...(b.text && { content: [{ type: 'text', text: b.text }] }),
        })
        break
    }
  }
  return content.length ? content : [{ type: 'paragraph' }]
}

export function astToDoc(blocks: MdBlock[]): PMNode {
  return { type: 'doc', content: blockNodes(blocks) }
}

/* ---- doc → AST ----------------------------------------------------------- */

const MARK_WRAP: Array<[string, 'bold' | 'italic' | 'underline' | 'strike']> = [
  // inner → outer; matches the serializer's canonical nesting (link outermost)
  ['strike', 'strike'],
  ['underline', 'underline'],
  ['italic', 'italic'],
  ['bold', 'bold'],
]

function leafToInline(n: PMNode): MdInline | null {
  const marks = n.marks || []
  const has = (t: string) => marks.some((m) => m.type === t)
  let leaf: MdInline
  if (n.type === 'text') {
    if (!n.text) return null
    leaf = has('code') ? { t: 'code', text: n.text } : { t: 'text', text: n.text }
  } else if (n.type === 'hardBreak') {
    leaf = { t: 'br' }
  } else if (n.type === 'image') {
    leaf = { t: 'image', alt: String(n.attrs?.alt ?? ''), src: String(n.attrs?.src ?? '') }
  } else if (n.type === 'mention') {
    const id = String(n.attrs?.id ?? '')
    const name = String(n.attrs?.label ?? '')
    // an id that isn't a uuid can't round-trip as a mention — keep the text
    leaf = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? { t: 'mention', id: id.toLowerCase(), name }
      : { t: 'text', text: `@${name}` }
  } else {
    return null // unknown inline node — nothing in the dialect to hold it
  }
  for (const [pm, md] of MARK_WRAP) if (has(pm)) leaf = { t: md, children: [leaf] }
  const link = marks.find((m) => m.type === 'link')
  if (link) leaf = { t: 'link', href: String(link.attrs?.href ?? ''), children: [leaf] }
  return leaf
}

function inlineContent(nodes: PMNode[] | undefined): MdInline[] {
  const out: MdInline[] = []
  for (const n of nodes || []) {
    const leaf = leafToInline(n)
    if (leaf) out.push(leaf)
  }
  return out
}

/** All inline content of a block-level subtree, paragraphs joined by hard
    breaks — the defensive path for shapes the schema forbids (multi-block
    list items or quotes); astToMd then degrades the breaks per context. */
function flattenBlocks(nodes: PMNode[] | undefined): MdInline[] {
  const out: MdInline[] = []
  for (const n of nodes || []) {
    const leaf = leafToInline(n)
    if (leaf) {
      out.push(leaf)
      continue
    } // inline sibling — append in place
    const part = flattenBlocks(n.content) // block — recurse and join on breaks
    if (!part.length) continue
    if (out.length) out.push({ t: 'br' })
    out.push(...part)
  }
  return out
}

function codeText(nodes: PMNode[] | undefined): string {
  return (nodes || []).map((n) => n.text || '').join('')
}

function isList(node: PMNode) {
  return node.type === 'bulletList' || node.type === 'orderedList' || node.type === 'taskList'
}

function readList(list: PMNode): MdList {
  const task = list.type === 'taskList'
  const items = (list.content ?? []).map((item) => {
    const content = item.content ?? []
    return {
      children: flattenBlocks(content.filter((n) => !isList(n))),
      nested: content.filter(isList).map(readList),
      ...(task && { checked: item.attrs?.checked === true }),
    }
  })
  if (list.type === 'orderedList') {
    const start = Math.min(999, Math.max(1, Math.floor(Number(list.attrs?.start)) || 1))
    return { t: 'ol', start, items }
  }
  return { t: task ? 'checklist' : 'ul', items }
}

function cellAlign(cell: PMNode): MdAlign {
  const align = cell.attrs?.align
  return align === 'left' || align === 'right' || align === 'center' ? align : null
}

export function docToAst(doc: PMNode): MdBlock[] {
  const out: MdBlock[] = []
  for (const b of doc.content || []) {
    switch (b.type) {
      case 'paragraph':
        out.push({ t: 'p', children: inlineContent(b.content) })
        break
      case 'heading': {
        const raw = Number(b.attrs?.level) || 1
        out.push({
          t: 'h',
          level: Math.min(3, Math.max(1, raw)) as 1 | 2 | 3,
          children: inlineContent(b.content),
        })
        break
      }
      case 'blockquote': {
        // one paragraph by schema; several degrade to a blank quote line
        const children: MdInline[] = []
        for (const p of b.content || []) {
          if (children.length) children.push({ t: 'br' }, { t: 'br' })
          children.push(...(p.type === 'paragraph' ? inlineContent(p.content) : flattenBlocks([p])))
        }
        out.push({ t: 'quote', children })
        break
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        if (b.content?.length) out.push(readList(b))
        break
      case 'horizontalRule':
        out.push({ t: 'hr' })
        break
      case 'table': {
        const rows = b.content ?? []
        const align = rows[0]?.content?.map(cellAlign) ?? []
        if (align.length)
          out.push({
            t: 'table',
            align,
            rows: rows.map((row) => (row.content ?? []).map((cell) => flattenBlocks(cell.content))),
          })
        break
      }
      case 'details': {
        const summary = b.content?.find((n) => n.type === 'detailsSummary')
        const body = b.content?.find((n) => n.type === 'detailsContent')
        out.push({
          t: 'details',
          summary: inlineContent(summary?.content),
          blocks: body ? docToAst(body) : [],
        })
        break
      }
      case 'codeBlock': {
        const language = b.attrs?.language
        out.push({
          t: 'codeblock',
          text: codeText(b.content),
          ...(typeof language === 'string' && language && { language }),
        })
        break
      }
    }
  }
  return out
}
