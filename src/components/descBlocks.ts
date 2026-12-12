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
import { Fragment } from '@tiptap/pm/model'
import { Plugin, Selection, TextSelection } from '@tiptap/pm/state'
import { canJoin } from '@tiptap/pm/transform'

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

export const insertSection: Command = ({ tr, state: { schema } }) => {
  const { $from, $to, empty } = tr.selection
  const range = $from.blockRange(
    $to,
    (node) => node.type === schema.topNodeType || node.type === schema.nodes.detailsContent,
  )
  if (!range) return false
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

const toggleList: RawCommands['toggleList'] =
  (...args) =>
  (props) => {
    const { tr, state } = props
    const [targetList, targetItem, , attributes] = args
    const { $from, from, to } = tr.selection
    const selected = $from.nodeAfter
    const list =
      selected?.type.isInGroup('list') && selected.nodeSize === to - from
        ? { node: selected, pos: from }
        : findParentNodeClosestToPos($from, (node) => node.type.isInGroup('list'))
    const listType = getNodeType(targetList, state.schema)
    const itemType = getNodeType(targetItem, state.schema)
    if (list && list.node.type !== listType) closeHistory(tr)
    if (!list || list.node.firstChild?.type === itemType)
      return coreCommands.toggleList(...args)(props)

    // Tiptap converts nested lists recursively when the item type changes.
    // Both item types here accept the same paragraph and nested lists.
    const { node, pos } = list
    const items = node.children.map((child) => itemType.createChecked(null, child.content))
    const bookmark = tr.selection.getBookmark()
    const end = pos + node.nodeSize
    tr.replaceWith(pos, end, listType.createChecked(attributes, items))
    tr.setSelection(bookmark.resolve(tr.doc))
    for (const edge of [end, pos]) {
      const { nodeBefore, nodeAfter } = tr.doc.resolve(edge)
      if (
        nodeBefore?.type === listType &&
        nodeAfter?.type === listType &&
        nodeBefore.attrs.type === nodeAfter.attrs.type &&
        canJoin(tr.doc, edge)
      )
        tr.join(edge)
    }
    return true
  }

export const outdent: Command = ({ tr, commands }) => {
  const { $from, $to } = tr.selection
  const range = $from.blockRange($to, (node) => node.type.isInGroup('list'))
  if (!range) return false
  const { depth, parent: list, startIndex, endIndex } = range
  const outer = depth >= 3 ? $from.node(depth - 2) : null
  if (!outer?.type.isInGroup('list') || outer.child(0).type === list.child(0).type)
    return commands.liftListItem(list.child(0).type)

  // A checklist and an ordinary list cannot share an item type. Lift
  // the selection as its own list so a checked item stays checked.
  const parent = $from.node(depth - 1)
  const remaining = parent.children.slice($from.index(depth - 1) + 1)
  if (endIndex < list.childCount)
    remaining.unshift(list.copy(Fragment.from(list.children.slice(endIndex))))
  const items = list.children.slice(startIndex, endIndex)
  const last = items[items.length - 1]
  items[items.length - 1] = last.copy(last.content.append(Fragment.from(remaining)))
  const earlier = startIndex ? [list.copy(Fragment.from(list.children.slice(0, startIndex)))] : []
  tr.replaceWith($from.before(depth), $from.end(depth - 1), earlier)
  let pos = tr.mapping.map($from.after(depth - 1))
  const next = $from.index(depth - 2) + 1
  if (next < outer.childCount) {
    const attrs =
      outer.type.name === 'orderedList'
        ? { ...outer.attrs, start: outer.attrs.start + next }
        : outer.attrs
    tr.split(pos, 1, [{ type: outer.type, attrs }])
    pos++
  }
  tr.insert(pos, list.copy(Fragment.from(items)))
  const shift = pos + 1 - range.start
  tr.setSelection(
    TextSelection.between(tr.doc.resolve($from.pos + shift), tr.doc.resolve($to.pos + shift)),
  ).scrollIntoView()
  return true
}

const item = {
  content: 'paragraph list*',
  addKeyboardShortcuts(this: { editor: Editor; name: string }) {
    return { Enter: () => this.editor.commands.splitListItem(this.name) }
  },
}

export const descBlocks = [
  Extension.create({ name: 'listConversion', addCommands: () => ({ toggleList }) }),
  BulletList,
  OrderedList,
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
