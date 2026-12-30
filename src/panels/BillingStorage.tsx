/* Billing's Storage by project: the organization's projects with counted
   task files, largest first, a batch of 25 at a time with Load more and a
   search of project names over the whole list (billing.storageProjects,
   from the server's stored-byte totals). It reads each batch once through
   the shared paged list's `once` source (lib/pagedList.ts) and never
   subscribes, holds only the rows it shows and drops them when Billing is
   left. Projects in Deleted items and removed projects are listed with
   their label, since their files still count until they are deleted for
   good. Bytes change while an admin browses and nothing freezes a
   snapshot, so a project can be missed until Refresh, and one the server
   answers again shows once. `refresh` is the page's Refresh count, which
   starts the list over from its first batch and keeps its search. */

import { useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { api } from '../../convex/_generated/api'
import type { StorageProjectRow, StorageProjects } from '../../convex/lib/billingTypes'
import { LIMITS } from '../../convex/lib/limits'
import { FilterSearch } from '../components/FilterSearch'
import { SettingsGroup } from '../components/settingsPage'
import { useText } from '../i18n/text'
import { billingBytes, STORAGE_LIST, storageRowId } from '../lib/billingDisplay'
import { convex } from '../lib/convex'
import { limitSentence } from '../lib/fieldLimits'
import { useFocusWhenGone } from '../lib/focusWhenGone'
import { type ListEnd, listEnd, usePagedList, useSettledSearch } from '../lib/pagedList'

/** The label beside a project that is not active. */
const STATUS_LABEL = {
  active: null,
  archived: 'archived',
  deleted: 'inDeletedItems',
  removed: 'removed',
} as const satisfies Record<StorageProjectRow['status'], string | null>

/* One batch read once, or null for a read that failed. Empty fields are
   left out. */
async function readStorage(
  orgId: string,
  search: string,
  cursor: string | null,
): Promise<StorageProjects | null> {
  try {
    return await convex.query(api.billing.storageProjects, {
      org_id: orgId,
      ...(search === '' ? {} : { search }),
      ...(cursor === null ? {} : { cursor }),
    })
  } catch {
    return null
  }
}

const noteClass = 'px-0.5 py-1 text-sm text-text-2'

/** Storage by project for organization `orgId`, started over whenever
    `refresh` changes. */
export function BillingStorage({ orgId, refresh }: { orgId: string; refresh: number }) {
  const t = useText('billing')
  const [text, setText] = useState('')
  const search = useSettledSearch(text, LIMITS.search)
  const key = JSON.stringify([orgId, refresh, search.settled])
  const list = usePagedList({
    key,
    source: { kind: 'once', read: (at) => readStorage(orgId, search.settled, at.after) },
    batch: (answer: StorageProjects) => (answer.state === 'ready' ? answer : null),
    id: storageRowId,
    most: STORAGE_LIST.most,
  })
  const end: ListEnd | 'too_long' = search.tooLong
    ? 'too_long'
    : listEnd(list, search.settled !== '')

  // Load more keeps focus while it reads (aria-disabled), and the Retry
  // that takes its place after a failed Load more is the same button. When
  // Load more goes, focus moves to the first new row, else to the search
  // box. The Retry of a failed first batch goes while it reads that batch
  // again, and focus moves to the search box. When a Refresh or a new
  // search starts the list over, focus stays where it is.
  const searchBox = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const moreFrom = useRef<number | null>(null)
  useFocusWhenGone(end === 'more', () => {
    if (end === 'loading') return null
    const row = moreFrom.current === null ? undefined : list.rows[moreFrom.current]
    const id = row === undefined ? null : storageRowId(row)
    const element = [
      ...(listRef.current?.querySelectorAll<HTMLElement>('[data-billing-storage-row]') ?? []),
    ].find((li) => li.dataset.billingStorageRow === id)
    return element ?? searchBox.current
  })
  const more = () => {
    if (list.phase === 'more') return
    moreFrom.current = list.rows.length
    list.more()
  }
  // the list whose failed first batch a Retry read again
  const retried = useRef<string | null>(null)
  useFocusWhenGone(end === 'failed' && list.batches.length === 0, () =>
    retried.current === key ? searchBox.current : null,
  )
  const retry = () => {
    retried.current = list.batches.length === 0 ? key : null
    list.retry()
  }

  return (
    <SettingsGroup
      legend={t('storageByProject')}
      description={t('storageOrder')}
      data-billing-storage=""
    >
      <FilterSearch
        limited
        ref={searchBox}
        aria-label={t('searchProjects')}
        data-billing-storage-search=""
        placeholder={t('searchProjects')}
        value={text}
        onValue={setText}
        className="mb-2"
      />
      <div
        data-billing-storage-list=""
        data-billing-storage-end={end}
        aria-busy={end === 'loading' || list.phase === 'more' || undefined}
      >
        {list.rows.length > 0 && (
          <ul ref={listRef} className="flex flex-col gap-2">
            {list.rows.map((row) => (
              <StorageRow key={storageRowId(row)} row={row} t={t} />
            ))}
          </ul>
        )}
        <EndLine
          end={end}
          stopped={list.stopped}
          none={list.rows.length === 0}
          first={list.batches.length === 0}
          counting={list.failure?.state === 'counting'}
          loading={list.phase === 'more'}
          searching={search.settled !== ''}
          onMore={more}
          onRetry={retry}
        />
      </div>
    </SettingsGroup>
  )
}

/* One project: its key and name, or "Removed project" for a row with no
   name left, its label when it is not active, and its bytes and files. It
   takes focus from the code after Load more, never from Tab. */
function StorageRow({
  row,
  t,
}: {
  row: StorageProjectRow
  t: ReturnType<typeof useText<'billing'>>
}) {
  const label = STATUS_LABEL[row.status]
  return (
    <li
      data-billing-storage-row={storageRowId(row)}
      data-billing-storage-status={row.status}
      tabIndex={-1}
      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
        {row.key !== null && <span className="font-mono text-xs text-text-2">{row.key}</span>}
        <span className="min-w-0 break-words">{row.name ?? t('removedProject')}</span>
        {label !== null && (
          <Badge variant="outline" data-billing-storage-label="" className="font-normal">
            {t(label)}
          </Badge>
        )}
      </span>
      <span data-billing-storage-size="" className="text-sm whitespace-nowrap text-text-2">
        {billingBytes(row.bytes)} · {t('files', { count: row.files })}
      </span>
    </li>
  )
}

/* The line that ends the list (lib/pagedList.ts listEnd), with its Load
   more and Retry. The failure's Retry is the same button as Load more, in
   the same place, so focus stays on it when a Load more fails. */
function EndLine({
  end,
  stopped,
  none,
  first,
  counting,
  loading,
  searching,
  onMore,
  onRetry,
}: {
  end: ListEnd | 'too_long'
  stopped: boolean
  /** whether no loaded batch holds a row */
  none: boolean
  /** whether no batch answered yet, so a failure is the list's, not a
      Load more's */
  first: boolean
  /** whether a later batch answered that the totals are being counted */
  counting: boolean
  /** whether a Load more is on its way */
  loading: boolean
  searching: boolean
  onMore: () => void
  onRetry: () => void
}) {
  const t = useText('billing')
  const line = (text: string, status = false) => (
    <p data-billing-storage-note={end} role={status ? 'status' : undefined} className={noteClass}>
      {text}
    </p>
  )
  const button = (label: string, onClick: () => void, more = false) => (
    <Button
      type="button"
      variant="ghost"
      data-billing-storage-more={more ? '' : undefined}
      data-billing-storage-retry={more ? undefined : ''}
      aria-disabled={loading || undefined}
      onClick={() => !loading && onClick()}
      className="h-control-sm text-sm"
    >
      {label}
    </Button>
  )
  switch (end) {
    case 'too_long':
      return line(limitSentence(LIMITS.search))
    case 'loading':
      return line(t('loadingStorage'), true)
    case 'held':
      return line(t('countingStorage'))
    case 'failed':
      if (counting) return line(t('recountingStorage'))
      return (
        <div
          role="alert"
          data-billing-storage-note={end}
          className="flex flex-wrap items-center gap-2 px-0.5 py-1 text-sm text-danger"
        >
          {first ? t('storageFailed') : t('projectsFailed')}
          {button(t('retry'), onRetry)}
        </div>
      )
    case 'full':
      return line(t('moreProjects'))
    case 'more':
      return (
        <div data-billing-storage-note={end} className="mt-1 flex flex-col items-start gap-1">
          {stopped && (
            <p className={noteClass}>{none ? t('noPartialMatches') : t('partialMatches')}</p>
          )}
          {button(loading ? t('loading') : t('loadMore'), onMore, true)}
        </div>
      )
    case 'partial':
      return null
    case 'none':
      return line(t('noProjects'))
    case 'end':
      return none && !searching ? line(t('noFiles')) : null
  }
}
