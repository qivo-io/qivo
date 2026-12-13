import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node as PMNode, type ResolvedPos, Slice } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import type { EditorView } from '@tiptap/pm/view'
import {
  ClipboardSerializer,
  copiedListInfo,
  inList,
  isSingleLineParagraph,
  listAttrsAt,
  listBoundary,
} from './descPaste'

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

function canContinue(left: PMNode, right: PMNode) {
  return (
    right.hasMarkup(left.type, listAttrsAt(left, left.childCount), left.marks) &&
    left.canAppend(right)
  )
}

// Follow the last pasted item down to the cut. A ProseMirror open slice
// can join two different list types or renumber the siblings after the cut.
function keepListEnd(blocks: PMNode[], $to: ResolvedPos, depth: number, continueSteps = false) {
  const list = $to.node(depth)
  const last = blocks.at(-1)
  const nested = $to.depth > depth + 2
  const item = last?.lastChild
  if (!item?.firstChild?.isTextblock || (!nested && $to.pos !== $to.end())) {
    const start = $to.start(depth)
    blocks.push(...remainingList(list, start, { from: start, to: $to.pos, label: Fragment.empty }))
    return
  }

  const children = item.children.slice(1)
  if (nested) keepListEnd(children, $to, depth + 2)
  const parent = $to.node(depth + 1)
  children.push(...parent.children.slice($to.index(depth + 1) + 1))
  const kept = item.copy(Fragment.from([item.child(0), ...children]))
  let items = last.content.replaceChild(last.childCount - 1, kept)
  const index = blocks.length - 1
  const next = $to.index(depth) + 1
  if (next < list.childCount) {
    const offset = continueSteps ? next + last.childCount - 1 : next
    const rest = list.type.createChecked(listAttrsAt(list, offset), list.children.slice(next))
    if (canContinue(last, rest)) items = items.append(rest.content)
    else blocks.push(rest)
  }
  blocks[index] = last.copy(items)
}

function replaceListItems(tr: Transaction, blocks: Fragment) {
  const { selection, doc } = tr
  if (!inList(selection.$from) || !inList(selection.$to)) return false
  if (!blocks.content.every((node) => node.type.isInGroup('list'))) return false

  const label = selection.$from
  const intoChildren = label.parentOffset > 0 && label.sharedDepth(selection.to) === label.depth - 1
  const boundary = intoChildren ? label.after() : listBoundary(label, true)
  const $from = Selection.findFrom(doc.resolve(boundary), 1)?.$from
  const $to = intoChildren
    ? selection.$to
    : Selection.findFrom(doc.resolve(listBoundary(selection.$to, false)), -1)?.$to
  if (!$from || !$to || $from.pos > $to.pos || !inList($from) || !inList($to)) return false
  const shared = $from.sharedDepth($to.pos)
  const depth =
    shared < $from.depth && $from.node(shared + 1).type.isInGroup('list')
      ? shared + 1
      : $from.blockRange($to, (node) => node.type.isInGroup('list'))?.depth
  if (!depth || !$to.node(depth).type.isInGroup('list')) return false
  if (shared > depth && $from.parentOffset) return false

  const left = remainingList($from.node(depth), $from.start(depth), {
    from: $from.pos,
    to: $from.end(depth),
    label: Fragment.empty,
  })
  const copy = copiedListInfo(blocks.child(0))
  const children =
    copy &&
    copy.children < blocks.childCount &&
    label.parentOffset > 0 &&
    label.pos === label.end() &&
    label.depth >= depth + 2
      ? copy.children
      : 0
  const lists = blocks.content.slice(children)
  const continueSteps =
    copy?.steps &&
    blocks.childCount === 1 &&
    selection.empty &&
    !label.parent.content.size &&
    label.node(-2).attrs.start === 1 &&
    lists[0].type === label.node(-2).type
  if (continueSteps) {
    const steps = lists[0]
    lists[0] = steps.type.create(listAttrsAt(label.node(-2), label.index(-2)), steps.content)
  }
  keepListEnd(lists, $to, depth, continueSteps)
  const from = $from.before(depth)
  let caret = from + Fragment.from(left).size + blocks.size - Slice.maxOpen(blocks).openEnd
  const previous = left.at(-1)
  if (previous && !$from.parentOffset && canContinue(previous, lists[0])) {
    left.pop()
    lists[0] = previous.copy(previous.content.append(lists[0].content))
    caret -= 2
  }
  tr.replaceWith(from, $to.after(depth), [...left, ...lists])
  if (children) tr.insert(label.after(), blocks.content.slice(0, children))
  tr.setSelection(Selection.near(tr.doc.resolve(caret), -1))
  if (intoChildren) tr.delete(label.pos, label.end())
  return true
}

export function pasteBlocks(view: EditorView, event: ClipboardEvent, slice: Slice, line?: PMNode) {
  const { tr, schema } = view.state
  const serializer = view.someProp('clipboardSerializer')
  const pasteBack =
    serializer instanceof ClipboardSerializer && serializer.isListPasteBack(event, slice.content)
  const blocks = line ? Fragment.from(schema.nodes.paragraph.create(null, line)) : slice.content
  if (!pasteListBlocks(tr, blocks, pasteBack)) {
    if (!line) return false
    tr.replaceSelectionWith(line, false)
  }
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
  return true
}

function pasteListBlocks(tr: Transaction, content: Fragment, pasteBack: boolean) {
  const { $from, $to, empty } = tr.selection
  if (pasteBack) {
    // Replacing with the original open edges leaves a history step for Undo.
    const { from, to } = tr.selection
    closeHistory(tr)
    tr.step(new ReplaceStep(from, to, tr.doc.slice(from, to)))
    tr.setSelection(Selection.near(tr.doc.resolve(to), -1))
    return true
  }
  const first = content.firstChild
  if (!first?.isBlock || (!inList($from) && !inList($to))) return false
  const same = $from.sameParent($to)
  const inline = content.childCount === 1 && isSingleLineParagraph(first)
  if (inline && (same || !first.content.size)) return false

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
  const atEnd = $to.pos === $to.end()
  if (inline) {
    const edit = { from: $from.pos, to: $to.pos, label: first.content }
    const kept = start.isTextblock
      ? [start.copy(start.content.cut(0, $from.parentOffset).append(first.content))]
      : remainingList(start, $from.start(depth), edit)
    if (end.isTextblock) {
      if (!atEnd) kept.push(end.cut($to.parentOffset))
    } else if ($from.before(depth) !== $to.before(depth)) {
      kept.push(...remainingList(end, $to.start(depth), edit))
    }
    tr.replaceWith(range.start, range.end, kept)
    tr.setSelection(Selection.near(tr.doc.resolve($from.pos + first.content.size), -1))
    return true
  }
  const atStart = $from.parentOffset === 0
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
