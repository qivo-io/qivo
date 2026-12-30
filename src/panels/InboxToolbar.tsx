import { ArrowDownWideNarrow, ArrowUpNarrowWide, CheckCheck, ListX } from 'lucide-react'
import type { RefObject } from 'react'
import { FilterSearch } from '../components/FilterSearch'
import { menuControl } from '../components/ground'
import { MenuLabel } from '../components/MenuLabel'
import { Icon, MenuDivider, MenuItem, Popover } from '../components/qivo'
import { Button } from '../components/ui/button'
import { DropdownChevron } from '../components/ui/select'
import { Toggle } from '../components/ui/toggle'
import { WorkspaceBar } from '../components/WorkspaceShell'
import { useText } from '../i18n/text'
import { KIND_LABELS } from '../lib/inboxPage'
import type { BulkAction } from '../store/inboxBulk'
import type { AppearancePreferences } from '../store/planner'

export type InboxChoices = NonNullable<AppearancePreferences['inbox_filters']>
const toggles = ['unread', 'mention', 'change', 'comment'] as const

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
  const t = useText('inbox')
  const SortIcon = choices.oldest ? ArrowUpNarrowWide : ArrowDownWideNarrow
  return (
    <WorkspaceBar kind="inbox">
      <FilterSearch
        limited
        ref={searchRef}
        data-inbox-search
        aria-label={t('searchMessages')}
        value={search}
        placeholder={t('search')}
        onValue={setSearch}
        ground="well"
        className="inbox-search-row"
      />
      <Popover
        width={166}
        button={(toggle) => (
          <Button
            type="button"
            variant="quiet"
            className="menu-control"
            data-inbox-order={choices.oldest ? 'oldest' : 'newest'}
            aria-label={t('messageOrder')}
            disabled={!save}
            onClick={toggle}
          >
            <SortIcon size={16} aria-hidden />
            <MenuLabel reserve={t('newest')}>
              {choices.oldest ? t('oldest') : t('newest')}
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
                data-inbox-sort={oldest ? 'oldest' : 'newest'}
                active={choices.oldest === oldest}
                aria-pressed={choices.oldest === oldest}
                onClick={() => {
                  if (oldest !== choices.oldest) save?.({ ...choices, oldest })
                  close()
                }}
              >
                <span className="whitespace-normal">{oldest ? t('oldest') : t('newest')}</span>
              </MenuItem>
            ))}
          </>
        )}
      </Popover>
      {toggles.map((key) => (
        <Toggle
          key={key}
          type="button"
          variant="quiet"
          className={menuControl('well')}
          data-inbox-toggle={key}
          disabled={!save}
          pressed={choices[key]}
          onPressedChange={(pressed) => save?.({ ...choices, [key]: pressed })}
        >
          <MenuLabel>{key === 'unread' ? t('unread') : KIND_LABELS[key]}</MenuLabel>
        </Toggle>
      ))}
      <span aria-hidden="true" className="workspace-bar-divider" />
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
            <MenuLabel>{t('actions')}</MenuLabel>
            <DropdownChevron />
          </Button>
        )}
      >
        {(close) => (
          <>
            <div className="px-2 pt-1.5 pb-1 text-sm font-medium text-text-2">{t('displayed')}</div>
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
                <span className="whitespace-normal">
                  {action === 'read' ? t('markRead') : t('remove')}
                </span>
                <span className="ml-auto shrink-0 text-sm text-text-2 tabular-nums">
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
                  <span className="whitespace-normal">{t('enable')}</span>
                </MenuItem>
              </>
            )}
          </>
        )}
      </Popover>
    </WorkspaceBar>
  )
}
