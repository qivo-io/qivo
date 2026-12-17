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
import { limitSentence } from '../lib/fieldLimits'
import { restoreFocus } from '../lib/focusVisibility'
import { useFocusAfterRender, useFocusWhenGone } from '../lib/focusWhenGone'
import { useLoadMore } from '../lib/loadMore'
import { listEnd, usePagedList, useSettledSearch } from '../lib/pagedList'
import { PICKER_CAPS } from '../lib/pickerCaps'
import { useMobile } from '../lib/useMobile'
import { type LabelChoice, P } from '../store/planner'

type LabelBatch = FunctionReturnType<typeof api.labels.picker>

export type SearchLabel = LabelChoice & { org_id: string; unavailable?: 'deleted' | 'access' }

type Selection = {
  selected: SearchLabel[]
  onChange: (labels: SearchLabel[]) => void
}

function LabelDot({ color }: { color: string }) {
  return <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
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
  const [start, setStart] = useState<string | null>(null)
  const list = usePagedList<LabelBatch, LabelChoice>({
    key: start ?? org,
    source: {
      kind: 'live',
      query: api.labels.picker,
      args: ({ after, through }) => {
        const cursor = after ?? start
        return {
          org_id: org,
          ...(search ? { search } : {}),
          ...(cursor ? { after: cursor } : {}),
          ...(through ? { through } : {}),
        }
      },
    },
    batch: (answer) => answer,
    id: (row) => row.id,
    most: PICKER_CAPS.labels,
  })
  const current = selected.filter((label) => label.org_id === org)
  const checked = new Map(current.map((label) => [label.id, label]))
  const loaded = list.batches.flatMap((batch) => (batch.note === 'failed' ? [] : batch.rows))
  const listed = new Set(loaded.map((label) => label.id))
  const last = list.answers.at(-1)
  const exact = last?.exact
  const extra = exact && !checked.has(exact.id) ? [...current, exact] : current
  const matches = allWordsMatcher(nameKey(search))
  const rows: SearchLabel[] = []
  for (const row of [...extra.filter((label) => !listed.has(label.id)), ...loaded]) {
    const label = checked.get(row.id) ?? { ...row, org_id: org }
    if (matches(nameKey(label.name))) rows.push(label)
  }
  const end = listEnd({ ...list, rows }, search !== '' && !start)
  const next = end === 'full' ? last?.next : null
  const group = useRef<HTMLDivElement>(null)
  const move = (cursor: string | null) => {
    field.current?.focus({ preventScroll: true })
    group.current?.scrollIntoView({ block: 'start' })
    setStart(cursor)
  }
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

  return (
    <div ref={group}>
      {start && (
        <MenuItem data-palette-label-first onClick={() => move(null)}>
          Back to start
        </MenuItem>
      )}
      {rows.map((label) => {
        const active = checked.has(label.id)
        return (
          <MenuItem
            key={label.id}
            data-label-option={label.id}
            data-label-unavailable={label.unavailable ? true : undefined}
            aria-label={label.unavailable ? `Remove unavailable label ${label.name}` : undefined}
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
                <span className="text-sm text-text-2">Unavailable</span>
              </>
            ) : (
              <LabelDot color={label.color} />
            )}
            <span className="min-w-0 truncate">{label.name}</span>
          </MenuItem>
        )
      })}
      {list.batches.map((batch, index) => {
        if (!batch.note || (batch.note === 'failed' && index === list.batches.length - 1))
          return null
        return (
          <div
            key={batch.id}
            role="alert"
            data-labels-batch-note={batch.note}
            className="flex flex-wrap items-center gap-2 px-2 py-1 text-sm text-text-2"
          >
            {batch.note === 'failed'
              ? "Couldn't load these labels."
              : 'Qivo could not check part of the list.'}
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm text-sm"
              aria-disabled={batch.retrying || undefined}
              onClick={() => !batch.retrying && list.retry(batch.id)}
            >
              {batch.retrying ? 'Loading…' : 'Retry'}
            </Button>
          </div>
        )
      })}
      {next ? (
        <MenuItem data-palette-label-next onClick={() => move(next)}>
          Next
        </MenuItem>
      ) : (
        <ChoiceEnd
          end={end}
          list={{ ...list, answers: [], failure: null }}
          tooLong={false}
          words={start ? { ...LABEL_WORDS, empty: 'No more labels.' } : LABEL_WORDS}
          menu={false}
          choosable={rows.length}
          onMore={more}
        />
      )}
    </div>
  )
}

function LabelMenu({ org, selected, onChange }: Selection & { org?: string }) {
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
        ? 'Loading…'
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
          aria-label="Search labels"
          placeholder="Search labels…"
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
          All labels
        </MenuItem>
        <MenuDivider />
        {lost.map((label, index) => {
          const number = lost.length > 1 ? ` ${index + 1}` : ''
          return (
            <MenuItem
              key={label.id}
              data-label-option={label.id}
              data-label-unavailable
              aria-label={`Remove unavailable label${number}`}
              active
              aria-pressed
              onClick={() => onChange(selected.filter((item) => item.id !== label.id))}
            >
              <Icon name="close" size={14} />
              Unavailable label{number}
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

export function SearchLabelPicker({
  org,
  disabled,
  selected,
  onChange,
}: Selection & { org?: string; disabled: boolean }) {
  const mobile = useMobile()
  const unavailable = selected.filter((label) => label.unavailable).length
  const text =
    selected.length > 1
      ? `${selected.length} labels${unavailable ? `, ${unavailable} unavailable` : ''}`
      : unavailable
        ? 'Unavailable label'
        : (selected[0]?.name ?? 'All labels')
  return (
    <Popover
      picker
      backLayer
      modal
      label="Labels"
      width={mobile ? Math.min(358, window.innerWidth - 32) : 360}
      collisionPadding={16}
      onEscapeKeyDown={escapeClearsFirst('data-palette-label-search')}
      button={() => (
        <FieldTrigger
          data-palette-labels
          disabled={disabled}
          aria-label={`Labels, ${text}`}
          className="h-control-sm min-w-0 max-w-[180px] font-sans"
        >
          {selected.length === 1 && !unavailable && <LabelDot color={selected[0].color} />}
          <span className="min-w-0 truncate">{text}</span>
        </FieldTrigger>
      )}
    >
      {() => <LabelMenu org={org} selected={selected} onChange={onChange} />}
    </Popover>
  )
}
