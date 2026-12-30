import type { FunctionReturnType } from 'convex/server'
import { type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { api } from '../../convex/_generated/api'
import { LIMITS } from '../../convex/lib/limits'
import { nameKey } from '../../convex/lib/nameKey'
import { allWordsMatcher } from '../../convex/lib/search'
import { FieldTrigger } from '../components/FieldTrigger'
import { FilterSearch } from '../components/FilterSearch'
import { ChoiceEnd, PickerList } from '../components/pickerParts'
import { escapeClearsFirst, LABEL_WORDS } from '../components/pickerWords'
import { Icon, MenuDivider, MenuItem, Popover } from '../components/qivo'
import { useText } from '../i18n/text'
import { limitSentence } from '../lib/fieldLimits'
import { restoreFocus } from '../lib/focusVisibility'
import { useFocusAfterRender, useFocusWhenGone } from '../lib/focusWhenGone'
import { useLoadMore } from '../lib/loadMore'
import { listEnd, usePagedList, useSettledSearch } from '../lib/pagedList'
import { PICKER_CAPS } from '../lib/pickerCaps'
import { useMobile } from '../lib/useMobile'
import { type LabelChoice, P } from '../store/planner'

type LabelBatch = FunctionReturnType<typeof api.labels.picker>

export type SearchLabel = LabelChoice & {
  org_id: string
  unavailable?: 'deleted' | 'access'
  stale?: boolean
}

type Selection = {
  selected: SearchLabel[]
  onChange: (labels: SearchLabel[]) => void
}

type LabelMenuProps = Selection & { org?: string; retry: (() => void) | null }

function LabelDot({ color }: { color: string }) {
  return <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
}

function LabelNotice({
  children,
  batch,
  retry,
}: {
  children: string
  batch?: 'failed' | 'stuck'
  retry: (() => void) | null
}) {
  const t = useText('inbox')
  return (
    <div
      role="alert"
      data-labels-batch-note={batch}
      className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-text-2"
    >
      {children}
      <Button
        type="button"
        variant="ghost"
        className="h-control-sm text-sm"
        aria-disabled={!retry || undefined}
        onClick={retry ?? undefined}
      >
        {retry ? t('retry') : t('loading')}
      </Button>
    </div>
  )
}

function OrganizationLabels({
  org,
  search,
  field,
  restoreLostFocus,
  selected,
  onChange,
}: Selection & {
  org: string
  search: string
  field: RefObject<HTMLInputElement | null>
  restoreLostFocus: () => void
}) {
  const t = useText('inbox')
  const [start, setStart] = useState<string | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const move = (cursor: string | null) => {
    field.current?.focus({ preventScroll: true })
    group.current?.scrollIntoView({ block: 'start' })
    setStart(cursor)
  }
  const list = usePagedList<LabelBatch, LabelChoice>({
    key: start ?? org,
    source: {
      kind: 'live',
      query: api.labels.picker,
      start,
      onStartRefused: () => move(null),
      discardRetainedRows: true,
      args: ({ after, through }) => ({
        org_id: org,
        read_only: true,
        ...(search ? { search } : {}),
        ...(after ? { after } : {}),
        ...(through ? { through } : {}),
      }),
    },
    batch: (answer) => answer,
    id: (row) => row.id,
    most: PICKER_CAPS.labels,
  })
  const current = selected.filter((label) => label.org_id === org)
  const checked = new Map(current.map((label) => [label.id, label]))
  const listed = new Set(list.rows.map((label) => label.id))
  const last = list.answers.at(-1)
  const exact = last?.exact
  const words = allWordsMatcher(nameKey(search))
  const matches = (label: SearchLabel) => words(nameKey(label.name))
  const extra = current.filter(
    (label) => !listed.has(label.id) && (!search || (!label.stale && matches(label))),
  )
  if (exact && !listed.has(exact.id) && (!checked.has(exact.id) || checked.get(exact.id)?.stale))
    extra.push({ ...exact, org_id: org })
  const batches = list.batches.map((batch) => ({
    ...batch,
    rows: batch.rows
      .map((row) => {
        const pick = checked.get(row.id)
        return pick && !pick.stale ? pick : { ...row, org_id: org }
      })
      .filter(matches),
  }))
  const rows = [...extra, ...batches.flatMap((batch) => batch.rows)]
  const end = listEnd({ ...list, rows }, search !== '' && !start)
  const next = end === 'full' ? last?.next : null
  const focusSearch = () => field.current
  const { more } = useLoadMore(
    list,
    end,
    (id) =>
      [...(group.current?.querySelectorAll<HTMLElement>('[data-label-option]') ?? [])].find(
        (row) => row.dataset.labelOption === id,
      ) ?? null,
    focusSearch,
  )
  useFocusWhenGone(end === 'failed', focusSearch)
  const focusAfter = useFocusAfterRender()
  useLayoutEffect(restoreLostFocus)

  const option = (label: SearchLabel) => {
    const active = checked.has(label.id)
    return (
      <MenuItem
        key={label.id}
        data-label-option={label.id}
        data-label-unavailable={label.unavailable ? true : undefined}
        aria-label={label.unavailable ? t('removeNamedLabel', { name: label.name }) : undefined}
        active={active}
        aria-pressed={active}
        onClick={() => {
          if (active) {
            focusAfter(focusSearch)
            onChange(selected.filter((item) => item.id !== label.id))
          } else onChange([...selected, label])
        }}
      >
        {label.unavailable ? (
          <>
            <Icon name="close" size={14} />
            <span className="shrink-0 text-sm text-text-2">{t('unavailable')}</span>
          </>
        ) : label.stale ? (
          <>
            <Icon name="warning" size={14} />
            <span className="shrink-0 text-sm text-text-2">{t('lastName')}</span>
          </>
        ) : (
          <LabelDot color={label.color} />
        )}
        <span className="min-w-0 truncate">{label.name}</span>
      </MenuItem>
    )
  }

  const items = extra.map(option)
  for (const batch of batches) {
    items.push(...batch.rows.map(option))
    if (!batch.note || (batch.note === 'failed' && batch === batches.at(-1))) continue
    items.push(
      <LabelNotice
        key={`batch:${batch.id}`}
        batch={batch.note}
        retry={batch.retrying ? null : () => list.retry(batch.id)}
      >
        {batch.note === 'failed' ? t('labelLoadFailed') : t('labelCheckFailed')}
      </LabelNotice>,
    )
  }

  return (
    <div ref={group}>
      {start && (
        <MenuItem data-palette-label-first onClick={() => move(null)}>
          {t('backStart')}
        </MenuItem>
      )}
      {items}
      {next ? (
        <MenuItem data-palette-label-next onClick={() => move(next)}>
          {t('next')}
        </MenuItem>
      ) : (
        <ChoiceEnd
          end={end}
          list={{ ...list, answers: [], failure: null }}
          tooLong={false}
          words={start ? { ...LABEL_WORDS, empty: t('noMoreLabels') } : LABEL_WORDS}
          menu={false}
          choosable={rows.length}
          onMore={more}
        />
      )}
    </div>
  )
}

function LabelMenu({
  org,
  selected,
  onChange,
  retry,
  showRefreshNotice,
}: LabelMenuProps & { showRefreshNotice: boolean }) {
  const t = useText('inbox')
  const [text, setText] = useState('')
  const { typed, settled, tooLong } = useSettledSearch(text, LIMITS.search)
  const field = useRef<HTMLInputElement>(null)
  const focused = useRef<HTMLElement | null>(null)
  const restoreLostFocus = () => {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body)
      restoreFocus(field.current)
  }
  useLayoutEffect(restoreLostFocus)
  const lost = selected.filter((label) => label.unavailable === 'access')
  const denied = new Set(lost.map((label) => label.org_id))
  const orgs = P.orgs.filter((o) => (!org || o.id === org) && !denied.has(o.id))
  const all = selected.length === 0
  const note = tooLong
    ? limitSentence(LIMITS.search)
    : orgs.length === 0
      ? LABEL_WORDS.held(undefined)
      : typed !== settled
        ? t('loading')
        : null
  return (
    <div
      data-palette-label-picker
      className="flex min-h-0 flex-col"
      onFocus={(event) => {
        focused.current = event.target
      }}
    >
      <div className="border-b pb-1.5 pt-1">
        <FilterSearch
          limited
          ref={field}
          data-palette-label-search
          aria-label={t('searchLabels')}
          placeholder={t('searchLabelsPlaceholder')}
          value={text}
          onValue={setText}
          className="h-control-sm border-none bg-transparent"
        />
      </div>
      <PickerList className="max-h-[min(360px,55vh/var(--app-scale,1))] overflow-y-auto p-1">
        <MenuItem
          data-palette-all-labels
          active={all}
          aria-pressed={all}
          onClick={() => onChange([])}
        >
          {t('allLabels')}
        </MenuItem>
        <MenuDivider />
        {showRefreshNotice && <LabelNotice retry={retry}>{t('labelRefreshFailed')}</LabelNotice>}
        {lost.map((label, index) => {
          const number = lost.length > 1 ? index + 1 : null
          return (
            <MenuItem
              key={label.id}
              data-label-option={label.id}
              data-label-unavailable
              aria-label={number ? t('removeNumberedLabel', { number }) : t('removeLabel')}
              active
              aria-pressed
              onClick={() => onChange(selected.filter((item) => item.id !== label.id))}
            >
              <Icon name="close" size={14} />
              {number ? t('numberedLabel', { number }) : t('labelUnavailable')}
            </MenuItem>
          )
        })}
        {note ? (
          <p role="status" className="px-2 py-1 text-sm text-text-2">
            {note}
          </p>
        ) : (
          orgs.map((o) => (
            <section key={`${o.id}:${settled}`} aria-label={o.name}>
              {orgs.length > 1 && (
                <div className="truncate px-2 py-1 text-sm text-text-2">{o.name}</div>
              )}
              <OrganizationLabels
                org={o.id}
                search={settled}
                field={field}
                restoreLostFocus={restoreLostFocus}
                selected={selected}
                onChange={onChange}
              />
            </section>
          ))
        )}
      </PickerList>
    </div>
  )
}

export function SearchLabelPicker({ disabled, ...props }: LabelMenuProps & { disabled: boolean }) {
  const t = useText('inbox')
  const mobile = useMobile()
  const { selected } = props
  const unavailable = selected.filter((label) => label.unavailable).length
  const stale = props.retry !== null || selected.some((label) => label.stale)
  const text =
    selected.length > 1
      ? unavailable
        ? t('someUnavailable', { total: selected.length, count: unavailable })
        : t('selectedLabels', { count: selected.length })
      : unavailable
        ? t('labelUnavailable')
        : stale
          ? t('selectedLabels', { count: 1 })
          : (selected[0]?.name ?? t('allLabels'))
  return (
    <Popover
      picker
      backLayer
      modal
      label={t('labels')}
      width={mobile ? Math.min(358, window.innerWidth - 32) : 360}
      collisionPadding={16}
      onEscapeKeyDown={escapeClearsFirst('data-palette-label-search')}
      button={() => (
        <FieldTrigger
          data-palette-labels
          disabled={disabled}
          aria-label={t(stale ? 'staleLabels' : 'labelsSummary', { text })}
          className="h-control-sm min-w-0 max-w-[180px] font-sans"
        >
          {stale && <Icon name="warning" size={14} />}
          {selected.length === 1 && !unavailable && !stale && (
            <LabelDot color={selected[0].color} />
          )}
          <span className="min-w-0 truncate">{text}</span>
        </FieldTrigger>
      )}
    >
      {() => <LabelMenu {...props} showRefreshNotice={stale} />}
    </Popover>
  )
}
