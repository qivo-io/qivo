import type { ChainedCommands, Editor } from '@tiptap/core'
import { isInTable, selectedRect } from '@tiptap/pm/tables'
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Columns2PlusLeft,
  Columns2PlusRight,
  FoldVertical,
  type LucideIcon,
  Minus,
  Plus,
  Rows2PlusBottom,
  Rows2PlusTop,
  Table2,
  Trash2,
  UnfoldVertical,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownChevron } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { useText } from '../i18n/text'
import { insertSection, textBeside, unwrapSection } from './descBlocks'
import { menuControl } from './ground'

export function DescBlockMenu({
  editor,
  disabled,
  onOpen,
}: {
  editor: Editor
  disabled: boolean
  onOpen: () => void
}) {
  const t = useText('editor')
  const [open, setOpen] = useState(false)
  const editing = useRef(false)
  const table = isInTable(editor.state)
  const rect = open && table ? selectedRect(editor.state) : null
  const label = table ? t('table') : t('insert')
  const action = (
    name: string,
    Icon: LucideIcon,
    apply: (chain: ChainedCommands) => ChainedCommands,
    unavailable = false,
  ) => (
    <Button
      type="button"
      noTooltip
      size="sm"
      variant="ghost"
      className="w-full justify-start"
      aria-label={name}
      disabled={disabled || unavailable}
      onClick={() => {
        editing.current = true
        setOpen(false)
        apply(editor.chain()).run()
        editor.view.focus()
      }}
    >
      <Icon />
      {name}
    </Button>
  )

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (next) onOpen()
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn(menuControl('well'), 'w-auto gap-1 px-1.5')}
          title={label}
          aria-label={label}
          disabled={disabled}
        >
          {table ? <Table2 /> : <Plus />}
          <DropdownChevron />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-mdpop
        aria-label={label}
        align="end"
        collisionPadding={8}
        className="z-[120] flex max-h-[var(--popover-available-height)] w-max flex-col overflow-y-auto p-1"
        onCloseAutoFocus={(event) => {
          if (editing.current) event.preventDefault()
          editing.current = false
        }}
      >
        {table ? (
          <>
            {action(t('addRowAbove'), Rows2PlusTop, (c) => c.addRowBefore())}
            {action(t('addRowBelow'), Rows2PlusBottom, (c) => c.addRowAfter())}
            {action(t('addColumnLeft'), Columns2PlusLeft, (c) => c.addColumnBefore())}
            {action(t('addColumnRight'), Columns2PlusRight, (c) => c.addColumnAfter())}
            <div className="my-1 flex flex-col border-y py-1">
              {action(t('textBeforeTable'), ArrowUpToLine, (c) =>
                c.command(textBeside('table', 'before')),
              )}
              {action(t('textAfterTable'), ArrowDownToLine, (c) =>
                c.command(textBeside('table', 'after')),
              )}
            </div>
            {action(
              t('deleteRow'),
              Trash2,
              (c) => c.deleteRow(),
              rect && rect.bottom - rect.top === rect.map.height,
            )}
            {action(
              t('deleteColumn'),
              Trash2,
              (c) => c.deleteColumn(),
              rect && rect.right - rect.left === rect.map.width,
            )}
            {action(t('deleteTable'), Trash2, (c) => c.deleteTable())}
          </>
        ) : (
          <>
            {!editor.isActive('detailsSummary') && (
              <>
                {action(t('insertTable'), Table2, (c) => c.insertTable())}
                {action(t('divider'), Minus, (c) => c.setHorizontalRule())}
                {action(
                  t('collapsibleSection'),
                  FoldVertical,
                  (c) => c.command(insertSection),
                  open && !editor.can().command(insertSection),
                )}
              </>
            )}
            {editor.isActive('details') && (
              <>
                {action(t('textBeforeSection'), ArrowUpToLine, (c) =>
                  c.command(textBeside('details', 'before')),
                )}
                {action(t('textAfterSection'), ArrowDownToLine, (c) =>
                  c.command(textBeside('details', 'after')),
                )}
                {action(t('unwrapSection'), UnfoldVertical, (c) => c.command(unwrapSection))}
              </>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
