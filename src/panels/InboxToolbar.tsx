import { ArrowDownWideNarrow, ArrowUpNarrowWide, Check, CheckCheck, ListX } from 'lucide-react'
import type { RefObject } from 'react'
import { LIMITS } from '../../convex/lib/limits'
import { LimitedInput } from '../components/LimitedField'
import { MenuLabel } from '../components/MenuLabel'
import { Icon, MenuDivider, MenuItem, Popover } from '../components/qivo'
import { Button } from '../components/ui/button'
import { DropdownChevron } from '../components/ui/select'
import { WorkspaceBar } from '../components/WorkspaceShell'
import { KIND_LABELS } from '../lib/inboxPage'
import type { BulkAction } from '../store/inboxBulk'
import type { AppearancePreferences } from '../store/planner'

export type InboxChoices = NonNullable<AppearancePreferences['inbox_filters']>
const toggles = [
  ['unread', 'Unread'],
  ['mention', KIND_LABELS.mention],
  ['change', KIND_LABELS.change],
  ['comment', KIND_LABELS.comment],
] as const

export function InboxToolbar({
  choices,
  save,
  search,
  setSearch,
  searchRef,
  run,
  counts,
  enable,
  actionsRef,
}: {
  choices: InboxChoices
  save: ((next: InboxChoices) => void) | undefined
  search: string
  setSearch: (text: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  actionsRef: RefObject<HTMLButtonElement | null>
  run: (action: BulkAction) => void
  counts: Record<BulkAction, number> | null
  enable: (() => void) | undefined
}) {
  const SortIcon = choices.oldest ? ArrowUpNarrowWide : ArrowDownWideNarrow
  return (
    <WorkspaceBar kind="inbox">
      <div
        data-filter-search
        className="inbox-search-row flex items-center gap-2 rounded-md border border-border bg-surface-1 px-2"
      >
        <Icon name="search" size={16} color="var(--text-2)" />
        <LimitedInput
          limit={LIMITS.search}
          ref={searchRef}
          data-inbox-search
          aria-label="Search messages"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && search) {
              e.stopPropagation()
              setSearch('')
            }
          }}
          wrapperClassName="h-full min-w-0 flex-1"
          className="h-full min-w-0 rounded-none border-none bg-transparent p-0 font-sans text-base text-text-1 shadow-none focus-visible:outline-none focus-visible:ring-0"
        />
        {search && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            aria-label="Clear the search"
            onClick={() => {
              setSearch('')
              searchRef.current?.focus()
            }}
          >
            <Icon name="close" size={12} />
          </Button>
        )}
      </div>
      <Popover
        width={166}
        button={(toggle) => (
          <Button
            type="button"
            variant="quiet"
            className="menu-control"
            aria-label="Message order"
            disabled={!save}
            onClick={toggle}
          >
            <SortIcon size={16} aria-hidden />
            <MenuLabel reserve="Newest first">
              {choices.oldest ? 'Oldest first' : 'Newest first'}
            </MenuLabel>
            <DropdownChevron />
          </Button>
        )}
      >
        {(close) => (
          <>
            {[false, true].map((oldest) => (
              <MenuItem
                key={String(oldest)}
                active={choices.oldest === oldest}
                aria-pressed={choices.oldest === oldest}
                onClick={() => {
                  if (oldest !== choices.oldest) save?.({ ...choices, oldest })
                  close()
                }}
              >
                {oldest ? 'Oldest first' : 'Newest first'}
              </MenuItem>
            ))}
          </>
        )}
      </Popover>
      <span className="workspace-bar-divider" />
      {toggles.map(([key, label]) => (
        <Button
          key={key}
          type="button"
          variant="quiet"
          className="menu-control"
          data-inbox-toggle={key}
          data-on={choices[key] ? '' : undefined}
          disabled={!save}
          aria-pressed={choices[key]}
          onClick={() => save?.({ ...choices, [key]: !choices[key] })}
        >
          <span className="inbox-check" aria-hidden>
            {choices[key] && <Check size={12} strokeWidth={2.5} />}
          </span>
          <MenuLabel>{label}</MenuLabel>
        </Button>
      ))}
      <span className="workspace-bar-divider" />
      <Popover
        width={242}
        align="right"
        button={(toggle) => (
          <Button
            type="button"
            ref={actionsRef}
            data-inbox-actions
            variant="quiet"
            className="menu-control"
            onClick={toggle}
          >
            <MenuLabel>Actions</MenuLabel>
            <DropdownChevron />
          </Button>
        )}
      >
        {(close) => (
          <>
            <div className="px-2 pt-1.5 pb-1 text-sm font-medium text-text-2">
              Displayed notifications
            </div>
            {(['read', 'remove'] as const).map((action) => (
              <MenuItem
                key={action}
                data-displayed-action={action}
                disabled={!counts?.[action]}
                onClick={() => {
                  close()
                  run(action)
                }}
              >
                {action === 'read' ? <CheckCheck size={16} /> : <ListX size={16} />}
                {action === 'read' ? 'Mark as read' : 'Remove'}
                <span className="ml-auto text-sm text-text-2 tabular-nums">
                  {counts?.[action] ?? '…'}
                </span>
              </MenuItem>
            ))}
            {enable && (
              <>
                <MenuDivider />
                <MenuItem
                  data-inbox-enable-notify
                  onClick={() => {
                    close()
                    enable()
                  }}
                >
                  <Icon name="bell" size={16} />
                  Enable notifications
                </MenuItem>
              </>
            )}
          </>
        )}
      </Popover>
    </WorkspaceBar>
  )
}
