import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node as PMNode, Slice } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import { inList, isSingleLineParagraph, listAttrsAt, listBoundary } from './descPaste'

type Edit = { from: number; to: number; label: Fragment }

function remainingList(
  list: PMNode,
  start: number,
  edit: Edit,
  first = 0,
  end = list.childCount,
): PMNode[] {
  const result: PMNode[] = []
  let items: PMNode[] = []
  let runStart = first
  function flush() {
    if (items.length) result.push(list.type.createChecked(listAttrsAt(list, runStart), items))
    items = []
  }
  list.forEach((item, offset, index) => {
    if (index < first || index >= end) return
    const pos = start + offset
    if (pos >= edit.from && pos + item.nodeSize <= edit.to) return
    if (pos < edit.to && pos + item.nodeSize > edit.from) {
      const paragraph = item.child(0)
      const textStart = pos + 2
      const textEnd = textStart + paragraph.content.size
      const before = paragraph.content.cut(
        0,
        Math.min(paragraph.content.size, Math.max(0, edit.from - textStart)),
      )
      const after = paragraph.content.cut(Math.max(0, edit.to - textStart))
      const label = edit.from >= textStart && edit.from <= textEnd ? edit.label : Fragment.empty
      const children: PMNode[] = []
      item.forEach((child, childOffset, childIndex) => {
        if (!childIndex) return
        const childPos = pos + 1 + childOffset
        if (childPos >= edit.to || childPos + child.nodeSize <= edit.from) children.push(child)
        else children.push(...remainingList(child, childPos + 1, edit))
      })
      if (edit.from <= textStart && edit.to >= textEnd && !label.size) {
        if (children.length) {
          flush()
          result.push(...children)
        }
        return
      }
      item = item.copy(
        Fragment.from([paragraph.copy(before.append(label).append(after)), ...children]),
      )
    }
    if (list.type.name === 'orderedList' && index !== runStart + items.length) flush()
    if (!items.length) runStart = index
    items.push(item)
  })
  flush()
  return result
}

function replaceListItems(tr: Transaction, blocks: Fragment) {
  const { $from, $to, empty } = tr.selection
  if (!inList($from) || !inList($to) || !blocks.firstChild?.type.isInGroup('list')) return false

  // Include the first item's marker but stop after the last label so
  // its unselected child lists remain inside the item.
  const from = $from.parentOffset ? listBoundary($from, true) : $from.before(-1)
  const to = $to.pos === $to.end() ? $to.after() : listBoundary($to, false)
  if (from >= to) return false
  const start = tr.doc.resolve(from)
  const end = tr.doc.resolve(to)
  const range = start.blockRange(end, (node) => node.type.isInGroup('list'))
  if (!range) return false
  const { parent, depth } = range
  const base = start.start(depth)
  let nextBlock = 0
  function matchingItems(list: PMNode, level: number): Fragment | null {
    const offset = nextBlock === 0 && level <= start.depth ? start.index(level) : 0
    let prefix = Fragment.empty
    const first = list.firstChild
    // A copy beginning below a label puts the selected child lists
    // before the following items as separate clipboard blocks.
    if (first?.firstChild?.type.isInGroup('list')) {
      const children: PMNode[] = []
      for (const child of first.children) {
        const items = matchingItems(child, level + 2)
        if (!items) return null
        children.push(child.copy(items))
      }
      prefix = Fragment.from(first.copy(Fragment.from(children)))
      if (list.childCount === 1) return prefix
    }
    const block = blocks.maybeChild(nextBlock++)
    if (block?.type !== list.type) return null
    if (block.attrs.start !== listAttrsAt(list, offset + prefix.childCount).start) return null
    const continuing = empty && list.attrs.start === 1
    if (!continuing && block.childCount !== list.childCount - prefix.childCount) return null
    return prefix.append(block.content)
  }

  const items = matchingItems(parent.cut(from - base, to - base), depth)
  if (!items || nextBlock !== blocks.childCount) return false
  const slice = new Slice(items, start.depth - depth, end.depth - depth)
  if (slice.openEnd > Slice.maxOpen(items).openEnd) return false
  if (tr.maybeStep(new ReplaceStep(from, to, slice)).failed) return false
  tr.setSelection(Selection.near(tr.doc.resolve(from + slice.size), -1))
  return true
}

export function pasteListBlocks(tr: Transaction, content: Fragment) {
  const { $from, $to, empty } = tr.selection
  const first = content.firstChild
  if (!first?.isBlock || (!inList($from) && !inList($to))) return false
  if (content.childCount === 1 && isSingleLineParagraph(first)) return false

  const range = $from.blockRange(
    $to,
    (node) => node === tr.doc || node.type.name === 'detailsContent',
  )
  if (!range) return false
  const depth = range.depth + 1
  const start = $from.node(depth)
  const end = $to.node(depth)
  if (
    (!start.type.isInGroup('list') && !start.isTextblock) ||
    (!end.type.isInGroup('list') && !end.isTextblock)
  )
    return false

  closeHistory(tr)
  const same = $from.sameParent($to)
  const atStart = $from.parentOffset === 0
  const atEnd = $to.pos === $to.end()
  if ((!same || (atStart && atEnd)) && replaceListItems(tr, content)) return true
  if (same && !atStart && atEnd && content.childCount === 1 && first.type.isInGroup('list')) {
    tr.delete($from.pos, $to.pos)
    const pos = tr.selection.$from.after()
    tr.insert(pos, first)
    tr.setSelection(Selection.near(tr.doc.resolve(pos + first.nodeSize), -1))
    return true
  }

  const nested = $from.depth > depth + 2
  const standalone = same && !nested && $from.node(-1).childCount === 1
  const whole = atStart && $to.pos >= $from.end()
  const merge =
    inList($from) &&
    isSingleLineParagraph(first) &&
    (whole || (standalone && !atStart && (!empty || !atEnd)))
  const before = !nested && atStart && !merge && (empty || standalone || whole)
  const split = standalone && !atStart && !atEnd
  const edit = {
    from: $from.pos,
    to: split ? $to.end() : $to.pos,
    label: merge ? first.content : Fragment.empty,
  }
  let blocks = merge ? content.cut(first.nodeSize) : content
  let caret = blocks.size
  if (split) {
    const tail = $to.parent.content.cut($to.parentOffset)
    const last = blocks.lastChild!
    if (last.type === $to.parent.type) {
      caret = blocks.size - 1
      blocks = blocks.replaceChild(blocks.childCount - 1, last.copy(last.content.append(tail)))
    } else {
      caret = blocks.size + 1
      blocks = blocks.addToEnd($to.parent.copy(tail))
    }
  }

  const boundary = $from.index(depth) + (before ? 0 : 1)
  const left = start.isTextblock
    ? $from.parentOffset
      ? [start.cut(0, $from.parentOffset)]
      : []
    : remainingList(start, $from.start(depth), edit, 0, boundary)
  const right = end.isTextblock
    ? atEnd
      ? []
      : [end.cut($to.parentOffset)]
    : remainingList(
        end,
        $to.start(depth),
        edit,
        $from.before(depth) === $to.before(depth) ? boundary : 0,
      )
  const prefix = Fragment.from(left)
  tr.replaceWith(range.start, range.end, prefix.append(blocks).append(Fragment.from(right)))
  tr.setSelection(Selection.near(tr.doc.resolve(range.start + prefix.size + caret), -1))
  return true
}
