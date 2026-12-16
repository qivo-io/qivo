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
  const [open, setOpen] = useState(false)
  const editing = useRef(false)
  const table = isInTable(editor.state)
  const rect = open && table ? selectedRect(editor.state) : null
  const label = table ? 'Table' : 'Insert'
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
            {action('Add row above', Rows2PlusTop, (c) => c.addRowBefore())}
            {action('Add row below', Rows2PlusBottom, (c) => c.addRowAfter())}
            {action('Add column left', Columns2PlusLeft, (c) => c.addColumnBefore())}
            {action('Add column right', Columns2PlusRight, (c) => c.addColumnAfter())}
            <div className="my-1 flex flex-col border-y py-1">
              {action('Text before table', ArrowUpToLine, (c) =>
                c.command(textBeside('table', 'before')),
              )}
              {action('Text after table', ArrowDownToLine, (c) =>
                c.command(textBeside('table', 'after')),
              )}
            </div>
            {action(
              'Delete row',
              Trash2,
              (c) => c.deleteRow(),
              rect && rect.bottom - rect.top === rect.map.height,
            )}
            {action(
              'Delete column',
              Trash2,
              (c) => c.deleteColumn(),
              rect && rect.right - rect.left === rect.map.width,
            )}
            {action('Delete table', Trash2, (c) => c.deleteTable())}
          </>
        ) : (
          <>
            {!editor.isActive('detailsSummary') && (
              <>
                {action('Insert table', Table2, (c) => c.insertTable())}
                {action('Divider', Minus, (c) => c.setHorizontalRule())}
                {action(
                  'Collapsible section',
                  FoldVertical,
                  (c) => c.command(insertSection),
                  open && !editor.can().command(insertSection),
                )}
              </>
            )}
            {editor.isActive('details') && (
              <>
                {action('Text before section', ArrowUpToLine, (c) =>
                  c.command(textBeside('details', 'before')),
                )}
                {action('Text after section', ArrowDownToLine, (c) =>
                  c.command(textBeside('details', 'after')),
                )}
                {action('Unwrap section', UnfoldVertical, (c) => c.command(unwrapSection))}
              </>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
