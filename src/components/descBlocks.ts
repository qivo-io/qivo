import {
  type Command,
  commands as coreCommands,
  type Editor,
  Extension,
  findParentNodeClosestToPos,
  getNodeType,
  InputRule,
  Node,
  type RawCommands,
} from '@tiptap/core'
import HorizontalRule from '@tiptap/extension-horizontal-rule'
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from '@tiptap/extension-list'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { closeHistory } from '@tiptap/pm/history'
import {
  Fragment,
  NodeRange,
  type NodeType,
  type Node as PMNode,
  type Slice,
} from '@tiptap/pm/model'
import { Plugin, Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { canJoin, ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform'
import { MAX_DEPTH } from '../lib/md'
import { isSingleLineParagraph } from './descPaste'
import { toast } from './imgActions'

const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary detailsContent',
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'details' }, { tag: 'div[data-type="details"]' }],
  renderHTML: () => ['div', { 'data-type': 'details' }, 0],
})

const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  parseHTML: () => [{ tag: 'summary' }, { tag: 'div[data-type="detailsSummary"]' }],
  renderHTML: () => ['div', { 'data-type': 'detailsSummary' }, 0],
  addKeyboardShortcuts() {
    return {
      Enter: () =>
        this.editor.commands.command(({ tr }) => {
          const { $from } = tr.selection
          if ($from.parent.type !== this.type) return false
          tr.setSelection(Selection.near(tr.doc.resolve($from.after() + 1))).scrollIntoView()
          return true
        }),
    }
  },
})

const DetailsContent = Node.create({
  name: 'detailsContent',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-type="detailsContent"]' }],
  renderHTML: () => ['div', { 'data-type': 'detailsContent' }, 0],
})

type Depth = { lists: number; sections: number }
const depths = new WeakMap<PMNode, Depth>()

function nesting(node: PMNode): Depth {
  const cached = depths.get(node)
  if (cached) return cached
  let lists = 0
  let sections = 0
  if (!node.isTextblock && node.type.name !== 'table') {
    for (const child of node.children) {
      const depth = nesting(child)
      lists = Math.max(lists, depth.lists)
      sections = Math.max(sections, depth.sections)
    }
  }
  if (node.type.isInGroup('list')) lists++
  if (node.type.name === 'details') sections++
  const depth = { lists, sections }
  depths.set(node, depth)
  return depth
}

function canNest(range: NodeRange, kind: keyof Depth, includeChildren = true) {
  let depth = 1
  for (let i = 1; i <= range.depth; i++) {
    const { type } = range.$from.node(i)
    if (kind === 'lists' ? type.isInGroup('list') : type.name === 'details') depth++
  }
  if (depth > MAX_DEPTH) return false
  if (includeChildren)
    for (let i = range.startIndex; i < range.endIndex; i++)
      if (depth + nesting(range.parent.child(i))[kind] > MAX_DEPTH) return false
  return true
}

const sinkListItem: RawCommands['sinkListItem'] = (item) => (props) => {
  const { $from, $to } = props.tr.selection
  const type = getNodeType(item, props.state.schema)
  const range = $from.blockRange($to, (node) => node.firstChild?.type === type)
  if (!range?.startIndex || !canNest(range, 'lists')) return false
  return coreCommands.sinkListItem(type)(props)
}

export const insertSection: Command = ({ tr, state: { schema }, dispatch }) => {
  const { $from, $to, empty } = tr.selection
  const range = $from.blockRange(
    $to,
    (node) => node.type === schema.topNodeType || node.type === schema.nodes.detailsContent,
  )
  if (!range || !canNest(range, 'sections', !empty)) return false
  if (!dispatch) return true
  const { details, detailsContent, detailsSummary, paragraph } = schema.nodes
  const replace =
    !empty ||
    ($from.parent.type === paragraph &&
      !$from.parent.content.size &&
      $from.depth === range.depth + 1)
  const start = replace ? range.start : range.end
  const title = detailsSummary.create(null, schema.text('Section title'))
  const body = empty ? paragraph.create() : tr.doc.slice(start, range.end).content
  const section = details.createChecked(null, [title, detailsContent.createChecked(null, body)])
  tr.replaceWith(start, range.end, section)
  tr.setSelection(TextSelection.create(tr.doc, start + 2, start + title.nodeSize)).scrollIntoView()
  return true
}

export function textBeside(block: 'table' | 'details', side: 'before' | 'after'): Command {
  return ({ tr, state: { schema } }) => {
    const parent = findParentNodeClosestToPos(
      tr.selection.$from,
      (node) => node.type.name === block,
    )
    if (!parent) return false
    const pos = side === 'before' ? parent.pos : parent.pos + parent.node.nodeSize
    tr.insert(pos, schema.nodes.paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView()
    return true
  }
}

export const unwrapSection: Command = ({ tr, state: { schema } }) => {
  const section = findParentNodeClosestToPos(
    tr.selection.$from,
    (node) => node.type === schema.nodes.details,
  )
  if (!section) return false
  const { pos, node } = section
  const title = schema.nodes.paragraph.create(null, node.child(0).content)
  tr.replaceWith(pos, pos + node.nodeSize, [title, ...node.child(1).children])
  tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView()
  return true
}

const EditorTable = Table.extend({
  addKeyboardShortcuts() {
    const shortcuts = { ...this.parent?.() }
    delete shortcuts.Tab
    delete shortcuts['Shift-Tab']
    return shortcuts
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        // A spreadsheet can give us only td cells. Inserting or removing
        // the first row also moves the one header Markdown can store.
        appendTransaction(transactions, before, state) {
          if (!transactions.some((tr) => tr.docChanged)) return
          const from = before.doc.content.findDiffStart(state.doc.content)
          if (from === null) return
          const to = before.doc.content.findDiffEnd(state.doc.content)?.b ?? from
          const {
            tr,
            schema: { nodes },
          } = state
          state.doc.nodesBetween(
            from,
            Math.min(state.doc.content.size, to + 1),
            (row, pos, parent, index) => {
              if (row.type !== nodes.tableRow) return !row.isTextblock
              const type = index === 0 ? nodes.tableHeader : nodes.tableCell
              const first = parent?.firstChild
              const second = parent?.maybeChild(1)
              const header =
                first?.firstChild?.type === nodes.tableCell &&
                second?.firstChild?.type === nodes.tableHeader
                  ? second
                  : first
              row.forEach((cell, offset, col) => {
                const align = header?.maybeChild(col)?.attrs.align ?? null
                if (cell.type !== type || cell.attrs.align !== align)
                  tr.setNodeMarkup(pos + offset + 1, type, { ...cell.attrs, align })
              })
              return false
            },
          )
          return tr.docChanged ? tr : undefined
        },
      }),
    ]
  },
})

function selectedBlocks({ doc, selection: { from, to } }: Transaction, listType: NodeType) {
  const blocks: { start: number; end: number }[] = []
  const matching: typeof blocks = []
  let hasList = false
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (node.type.name === 'table' || node.type.name === 'detailsSummary') return false
    let target = blocks
    if (parent?.type.isInGroup('list')) {
      // When the selection starts in a child list, leave its parent alone.
      if (from >= pos + 1 + node.child(0).nodeSize) return true
      hasList = true
      if (parent.type === listType) target = matching
      const previous = target.at(-1)
      if (previous?.end === pos) {
        previous.end += node.nodeSize
        return false
      }
    } else if (!node.isTextblock && node.type.name !== 'blockquote') return true
    target.push({ start: pos, end: pos + node.nodeSize })
    return false
  })
  const last = blocks.at(-1)
  const beforeNumbers =
    listType.name === 'orderedList' && last && doc.resolve(last.end).nodeAfter?.type === listType
  return hasList || beforeNumbers ? { blocks, matching } : null
}

function listAttrsAt(list: PMNode, index: number) {
  return list.type.name === 'orderedList'
    ? { ...list.attrs, start: list.attrs.start + index }
    : list.attrs
}

function splitListAt(tr: Transaction, pos: number) {
  const $pos = tr.doc.resolve(pos)
  const { parent } = $pos
  const next = $pos.index()
  if (next < parent.childCount)
    tr.split(pos, 1, [{ type: parent.type, attrs: listAttrsAt(parent, next) }])
}

function unwrapItems(tr: Transaction, range: NodeRange) {
  splitListAt(tr, range.end)
  let end = range.end
  for (let i = range.endIndex - 1; i >= range.startIndex; i--) {
    const start = end - range.parent.child(i).nodeSize
    const item = tr.doc.resolve(start + 1).blockRange(tr.doc.resolve(end - 1))!
    tr.lift(item, range.depth - 1)
    end = start
  }
}

function joinLists(tr: Transaction, pos: number, listType: NodeType, created: PMNode | undefined) {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(pos)
  let newList = true
  if (
    nodeBefore?.type === listType &&
    nodeBefore.attrs.type === nodeAfter?.attrs.type &&
    canJoin(tr.doc, pos)
  ) {
    newList = nodeBefore === created
    tr.join(pos)
    pos -= nodeBefore.nodeSize
  }
  const list = tr.doc.nodeAt(pos)!
  const end = pos + list.nodeSize
  const next = tr.doc.resolve(end).nodeAfter
  if (next?.type === listType && list.attrs.type === next.attrs.type) {
    const prepend = newList && list.attrs.start === 1 && next.attrs.start === 1
    const sequential = next.attrs.start === list.attrs.start + list.childCount
    if ((listType.name !== 'orderedList' || prepend || sequential) && canJoin(tr.doc, end))
      tr.join(end)
  }
  return newList ? list : undefined
}

const toggleList: RawCommands['toggleList'] =
  (...args) =>
  (props) => {
    const { tr, state } = props
    const [targetList, targetItem, , attributes] = args
    const listType = getNodeType(targetList, state.schema)
    const itemType = getNodeType(targetItem, state.schema)
    const selected = selectedBlocks(tr, listType)
    if (!selected) return coreCommands.toggleList(...args)(props)
    const { blocks, matching } = selected
    if (!blocks.length) {
      const first = tr.doc.resolve(matching[0].start)
      const nested = first.depth >= 3 && first.node(-2).type.isInGroup('list')
      if (nested && (tr.selection.to > first.end(-1) || first.node(-1).type !== itemType))
        return false
      if (!props.dispatch) return true
      closeHistory(tr)
      for (const { start, end } of matching.reverse()) {
        const range = tr.doc.resolve(start).blockRange(tr.doc.resolve(end))!
        liftItems(tr, range)
      }
      tr.scrollIntoView()
      return true
    }

    if (!props.dispatch) return true
    closeHistory(tr)
    const originalSize = tr.doc.content.size
    let created: PMNode | undefined
    for (const block of blocks) {
      const shift = tr.doc.content.size - originalSize
      const start = block.start + shift
      const end = block.end + shift
      const $start = tr.doc.resolve(start)
      const range = new NodeRange($start, tr.doc.resolve(end), $start.depth)
      let pos = start
      if (range.parent.type.isInGroup('list')) {
        splitListAt(tr, end)
        if (range.startIndex) tr.split(start)
        pos = range.startIndex ? start + 1 : start - 1
        // Only the item wrappers change. Nested lists and text positions stay intact.
        const items = range.parent.children
          .slice(range.startIndex, range.endIndex)
          .map((child) => itemType.createChecked(null, child.content))
        const bookmark = tr.selection.getBookmark()
        tr.replaceWith(pos, pos + end - start + 2, listType.createChecked(attributes, items))
        tr.setSelection(bookmark.resolve(tr.doc))
      } else {
        const type = $start.nodeAfter!.type
        if (type.name === 'blockquote') {
          tr.lift(tr.doc.resolve(start + 1).blockRange(tr.doc.resolve(end - 1))!, range.depth)
        } else if (type.name !== 'paragraph') {
          tr.setBlockType(start, end, state.schema.nodes.paragraph)
        }
        const paragraph = tr.doc.resolve(start + 1).blockRange()!
        tr.wrap(paragraph, [{ type: listType, attrs: attributes }, { type: itemType }])
      }
      created = joinLists(tr, pos, listType, created)
    }
    return true
  }

function liftItems(tr: Transaction, range: NodeRange) {
  const { $from, depth, parent: list, startIndex, endIndex } = range
  const outer = depth >= 3 ? $from.node(depth - 2) : null
  if (!outer?.type.isInGroup('list')) return unwrapItems(tr, range)

  // Later siblings follow the lifted item as children. A copy of the
  // original list would restart them at its first number.
  const parent = $from.node(depth - 1)
  const remaining = parent.children.slice($from.index(depth - 1) + 1)
  if (endIndex < list.childCount)
    remaining.unshift(list.type.create(listAttrsAt(list, endIndex), list.children.slice(endIndex)))
  if (outer.child(0).type === list.child(0).type) {
    const { start, end } = range
    if (remaining.length) {
      const tail = Fragment.from(remaining)
      tr.delete($from.after(depth), $from.end(depth - 1))
      tr.delete(end, $from.end(depth))
      tr.insert(end - 1, tail)
      range = new NodeRange(tr.doc.resolve(start), tr.doc.resolve(end + tail.size), depth)
    }
    tr.lift(range, depth - 2)
    return
  }

  // A checklist and an ordinary list cannot share an item type. Lift
  // the selection as its own list so a checked item stays checked.
  const selection = tr.selection
  const items = list.children.slice(startIndex, endIndex)
  const last = items[items.length - 1]
  items[items.length - 1] = last.copy(last.content.append(Fragment.from(remaining)))
  const earlier = startIndex ? [list.copy(Fragment.from(list.children.slice(0, startIndex)))] : []
  tr.replaceWith($from.before(depth), $from.end(depth - 1), earlier)
  const edge = tr.mapping.map($from.after(depth - 1))
  splitListAt(tr, edge)
  const pos = edge + 1
  tr.insert(pos, list.type.create(listAttrsAt(list, startIndex), items))
  const shift = pos + 1 - range.start
  tr.setSelection(
    TextSelection.between(
      tr.doc.resolve(selection.anchor + shift),
      tr.doc.resolve(selection.head + shift),
    ),
  )
}

export const outdent: Command = ({ tr }) => {
  const { $from, $to } = tr.selection
  const range = $from.blockRange($to, (node) => node.type.isInGroup('list'))
  if (!range) return false
  closeHistory(tr)
  liftItems(tr, range)
  tr.scrollIntoView()
  return true
}

function pasteListBlocks(tr: Transaction, content: Fragment) {
  const { $from, $to, empty } = tr.selection
  let depth = $from.depth - 2
  if (depth < 1 || !$from.node(depth).type.isInGroup('list') || !$from.sameParent($to)) return false
  const first = content.firstChild
  const paragraph = $from.parent.type
  const atEnd = $to.pos === $to.end()
  if (!first?.isBlock) return false
  if (content.childCount === 1 && first.type.isInGroup('list') && atEnd && $from.parentOffset)
    return false
  while (depth > 2 && $from.node(depth - 2).type.isInGroup('list')) depth -= 2
  const nested = depth < $from.depth - 2
  const standalone = !nested && $from.node(-1).childCount === 1
  const canMerge = standalone && isSingleLineParagraph(first)
  closeHistory(tr)
  if (standalone && !$from.parentOffset && atEnd && !canMerge) {
    const range = $from.blockRange($to, (node) => node.type.isInGroup('list'))!
    unwrapItems(tr, range)
    const pos = tr.selection.$from.before()
    tr.replaceWith(pos, tr.selection.$from.after(), content)
    tr.setSelection(Selection.near(tr.doc.resolve(pos + content.size), -1))
    return true
  }

  // An item holds one paragraph. A continuation can follow the pasted
  // blocks only if it won't move past children or nested siblings.
  const before = !nested && !$from.parentOffset && !atEnd && (empty || standalone)
  const edge = before ? $from.before(depth + 1) : $from.after(depth + 1)
  const merge = canMerge && !before && (!empty || !$from.parentOffset || !atEnd)
  const split = standalone && !before && !atEnd
  tr.replaceWith($from.pos, split ? $to.end() : $to.pos, merge ? first.content : Fragment.empty)
  let blocks = merge ? content.cut(first.nodeSize) : content
  let caret = blocks.size
  if (split) {
    const tail = $to.parent.content.cut($to.parentOffset)
    const last = blocks.lastChild!
    if (last.type === paragraph) {
      caret = blocks.size - 1
      blocks = blocks.replaceChild(blocks.childCount - 1, last.copy(last.content.append(tail)))
    } else {
      caret = blocks.size + 1
      blocks = blocks.append(Fragment.from(paragraph.create(null, tail)))
    }
  }

  const pos = tr.mapping.map(edge)
  const atStart = before && !$from.index(depth)
  if (!atStart) splitListAt(tr, pos)
  const insert = atStart ? pos - 1 : pos + 1
  tr.insert(insert, blocks)
  tr.setSelection(Selection.near(tr.doc.resolve(insert + caret), -1))
  return true
}

const item = {
  content: 'paragraph list*',
  addKeyboardShortcuts(this: { editor: Editor; name: string }) {
    return { Enter: () => this.editor.commands.splitListItem(this.name) }
  },
}

export const descBlocks = [
  Extension.create({
    name: 'listConversion',
    addCommands: () => ({ toggleList, sinkListItem }),
    addProseMirrorPlugins() {
      const plainPastes = new WeakSet<Slice>()
      return [
        new Plugin({
          props: {
            transformPasted(slice, _view, plain) {
              // Paste as plain text can still have HTML on the clipboard.
              if (plain && !slice.openStart && !slice.openEnd) plainPastes.add(slice)
              return slice
            },
            handlePaste(view, _event, slice) {
              if (!plainPastes.has(slice)) return false
              const tr = view.state.tr
              if (!pasteListBlocks(tr, slice.content)) return false
              view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
              return true
            },
          },
          filterTransaction(tr) {
            if (
              !tr.steps.some(
                (step) =>
                  step instanceof ReplaceAroundStep ||
                  (step instanceof ReplaceStep && step.slice.content.firstChild?.isBlock),
              )
            )
              return true
            const { lists, sections } = nesting(tr.doc)
            if (lists <= MAX_DEPTH && sections <= MAX_DEPTH) return true
            const kind = lists > MAX_DEPTH ? 'Lists' : 'Collapsible sections'
            toast(`${kind} can have up to ${MAX_DEPTH} levels. Try a shallower level.`)
            return false
          },
        }),
      ]
    },
  }),
  BulletList,
  // Tiptap's plain-text paste plugin reparses numbered lines without their inline marks.
  OrderedList.extend({ addProseMirrorPlugins: () => [] }),
  ListItem.extend(item),
  TaskList,
  TaskItem.extend(item).configure({
    nested: true,
    HTMLAttributes: { 'data-type': 'taskItem' },
    a11y: { checkboxLabel: (node) => node.firstChild?.textContent || 'Checklist item' },
  }),
  HorizontalRule.extend({
    addInputRules() {
      return (this.parent?.() ?? []).map(
        (rule) =>
          new InputRule({
            ...rule,
            handler: (props) => {
              const { state, range } = props
              const start = state.doc.resolve(range.from)
              const index = start.index(-1)
              if (!start.node(-1).canReplaceWith(index, index, this.type)) return null
              return rule.handler(props)
            },
          }),
      )
    },
  }),
  EditorTable,
  TableRow,
  TableHeader.extend({ content: 'paragraph' }),
  TableCell.extend({ content: 'paragraph' }),
  Details,
  DetailsSummary,
  DetailsContent,
]
