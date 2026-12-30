/* Every figure is the server's (convex/overview.ts): the summary's counts
   for Tasks left and Hours left, and the Needs attention list's kinds,
   counts, people and Late tasks by due date (overview.needs), whose answer
   for a project also holds its health table, sorted by Late, for
   Sub-projects, through the store's reads (store/overviewLists.ts, page
   'status'). Sub-projects shows that answer's rows 10 at a time. The people's
   loads come from the owner-load cache, as the Roadmap's Team utilization
   reads them (planning.ownerLoads, views/teamWeeks.ts), so a load counts
   the projects the reader can see. A figure the server answers unavailable
   shows a dash or "unknown" and why, never a number. The milestones are
   views/useScopeMilestones.ts's, as My view's Overview reads them. */

import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { AssigneeAvatar } from '@/components/AssigneeAvatar'
import { Button } from '@/components/ui/button'
import { currentLocale, type TextKey, useText } from '@/i18n/text'
import { afterPress, pressing } from '@/lib/afterPress'
import { TODAY_WEEK, weekNumLabel } from '@/lib/dates'
import { focusAround } from '@/lib/focusWhenGone'
import { StaticControlsContext, useLiveControls } from '@/lib/liveControls'
import { usePagedList } from '@/lib/pagedList'
import { shownEmptyState } from '@/lib/taskFocus'
import { useLatest } from '@/lib/useLatest'
import { useMobile } from '@/lib/useMobile'
import { cn } from '@/lib/utils'
import { fmtHours, fmtLoadPercent, hasPlannableWeek, loadTone } from '@/lib/workload'
import { type NeedsView, OVERVIEW_BATCH } from '@/store/overviewLists'
import { api } from '../../../convex/_generated/api'
import { LIST_BATCH } from '../../../convex/lib/limits'
import type { NeedsKind, NeedsRow } from '../../../convex/lib/overviewNeeds'
import { taskOwnerId } from '../../../convex/lib/review'
import type { NavChildRow, NavChildren } from '../../../convex/model/projectNavReads'
import { navCursors } from '../../components/projectNavRows'
import { Avatar, DateInput, EmptyState, Icon, ProjectName } from '../../components/qivo'
import { personLabel, useOrgPeople, usePeople } from '../../components/usePeople'
import { useProjects } from '../../components/useProjects'
import { ViewNote } from '../../components/ViewNote'
import { type IssueVM, OVERVIEW_MILESTONE_SLOTS, P, type ScopeInfo } from '../../store/planner'
import { capacityOf } from '../capacity'
import { figuresOf } from '../teamWeeks'
import { useOverviewPanelClipping } from '../useOverviewPanelClipping'
import { useScopeMilestones } from '../useScopeMilestones'
import { OvSection } from './OvSection'
import {
  factOf,
  KIND_LABEL,
  lateLine,
  overviewList,
  overviewNumber,
  reasonsOf,
  useRowFocus,
} from './overviewFacts'
import {
  given,
  type OverviewActions,
  type OverviewState,
  onePersonAtATime,
  shownOf,
  unavailableText,
  useOverviewRead,
} from './overviewParts'
import {
  LoadMore,
  MilestonesPanel,
  NeedFlag,
  ProjectsPanel,
  type ProjectsView,
  type SentenceFacts,
} from './overviewRows'
import { useOverviewSummary } from './useOverviewSummary'
import './ProjectOverview.css'
import '../Overview.css'
import '../../styles/mobile-views.css'

const NEEDS_SLOT = 'overview:needs'

const KIND_EMPTY: Record<NeedsKind, TextKey<'overview'>> = {
  overdue: 'emptyOverdue',
  projected: 'emptyProjected',
  behind: 'emptyBehind',
  blocked: 'emptyBlocked',
  no_reviewer: 'emptyNoReviewer',
  paused: 'emptyPaused',
}

/** What an empty tab says where its count is not a confirmed zero, as
    where some verdict could not be read. */
const KIND_NONE_FOUND: Record<'all' | 'projected' | 'behind', TextKey<'overview'>> = {
  all: 'noneFound',
  projected: 'noProjectedFound',
  behind: 'noBehindFound',
}

type Filter = 'all' | NeedsKind

type Tab = { id: Filter; label: string; count: number | null }

function Tabs({
  tabs,
  active,
  onChange,
  panel,
  idOf,
}: {
  tabs: Tab[]
  active: Filter
  onChange: (id: Filter) => void
  panel: string
  idOf: (id: Filter) => string
}) {
  const t = useText('overview')
  const root = useRef<HTMLDivElement>(null)
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
    if (!keys.includes(e.key)) return
    e.preventDefault()
    const at = tabs.findIndex((tab) => tab.id === active)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : (at + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    const tab = tabs[next]
    if (!tab) return
    onChange(tab.id)
    root.current?.querySelector<HTMLElement>(`#${CSS.escape(idOf(tab.id))}`)?.focus()
  }
  return (
    <div
      ref={root}
      role="tablist"
      aria-label={t('show')}
      className="pov-tabs"
      onKeyDown={move}
      data-ov-tabs
    >
      {tabs.map((tab) => (
        <Button
          key={tab.id}
          id={idOf(tab.id)}
          type="button"
          variant="unstyled"
          role="tab"
          aria-selected={tab.id === active}
          aria-controls={panel}
          aria-label={
            tab.count === null
              ? t('tabUnknown', { label: tab.label })
              : t('tabTasks', { label: tab.label, count: tab.count })
          }
          tabIndex={tab.id === active ? 0 : -1}
          data-ov-tab={tab.id}
          className="pov-tab"
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
          <span aria-hidden="true">{tab.count === null ? '–' : overviewNumber(tab.count)}</span>
        </Button>
      ))}
    </div>
  )
}

const modelOf = (row: NeedsRow): IssueVM | undefined =>
  P.viewTask(NEEDS_SLOT, row.id) ?? P.anyTask(P.handleNow(row.id, row.org_id, row.num))

function MoveDue({ it }: { it: IssueVM }) {
  const t = useText('overview')
  if (!P.canWrite(it.project) || P.createOnItsWay(it.uuid)) return null
  return (
    <DateInput
      value={it.due || null}
      onChange={(due) => {
        void P.updateIssue(it.id, { due })
      }}
      className="pov-action"
      label={
        it.due
          ? t('moveTaskDue', { title: it.title, date: P.fmtISO(it.due) })
          : t('moveTaskNoDue', { title: it.title })
      }
      face={
        <>
          <Icon name="calendar" size={14} color="var(--text-2)" />
          <span data-action-label>{t('moveDue')}</span>
        </>
      }
    />
  )
}

/* As a Board card, a row mounts its picker's popover root only once a
   mouse points at it, keyboard focus enters it or a press reaches the
   picker (lib/liveControls.tsx), as the list can hold a thousand rows. */
function NeedRow({
  row,
  day,
  inProject,
  onOpen,
  onFocusIn,
  onFocusOut,
}: {
  row: NeedsRow
  day: string
  inProject: boolean
  onOpen: (id: string) => void
  /** focus entered the row, also its calendar or picker */
  onFocusIn: (handle: string, uuid: string) => void
  /** focus left an element of the row, for another one or for none */
  onFocusOut: (e: FocusEvent) => void
}) {
  const t = useText('overview')
  const it = modelOf(row)
  // the handle the row names its task by, as the task window and its focus
  // return name it (lib/taskFocus.ts)
  const handle = it?.id ?? P.handleNow(row.id, row.org_id, row.num)
  const kind = row.needs.kind
  const { fact, date } = factOf(row, day)
  const reasons = reasonsOf(row)
  const owner = it?.owner ?? taskOwnerId(row, row.has_subtasks) ?? null
  const [ownerName] = useOrgPeople(row.org_id, [owner])
  const root = useRef<HTMLLIElement>(null)
  const controls = useLiveControls(root)
  const [keepActions, setKeepActions] = useState(false)
  const place = inProject ? P.projectPlace(row.project_id, false) : null
  const placeName = place ? P.placeLabel(place) : null
  const name = overviewList([
    t('kindAndTitle', { kind: KIND_LABEL[kind], title: row.title }),
    placeName,
    ...reasons.map((r) => r.text),
    fact,
    date,
    owner ? personLabel(ownerName, t('unassigned')) : t('unassigned'),
  ])
  return (
    <li
      ref={root}
      {...controls.rootProps}
      onFocusCapture={() => onFocusIn(handle, row.id)}
      onBlurCapture={onFocusOut}
      onBlur={(e) => {
        if (!pressing()) return
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        setKeepActions(true)
        afterPress(() => setKeepActions(false))
      }}
      className="pov-need"
      data-need={handle}
      data-need-id={row.id}
      data-kind={kind}
      data-keep-actions={keepActions || undefined}
    >
      <StaticControlsContext.Provider value={controls.value}>
        <NeedFlag kind={kind} />
        <span className="pov-need-main">
          <Button
            type="button"
            variant="unstyled"
            className="pov-need-open"
            data-focus-key="row"
            aria-label={name}
            onClick={() => onOpen(P.openTask(row.id, row.org_id, row.num))}
          >
            {row.title}
          </Button>
          <span className="pov-need-sub">
            {place && (
              <span className="pov-need-place">
                <ProjectName {...place} />
              </span>
            )}
            {reasons.map((r) => (
              <span key={r.kind} className="pov-need-reason">
                {r.kind === 'blocks' || r.kind === 'blocked' ? (
                  <Icon name="link" size={12} color="var(--text-2)" />
                ) : null}
                {r.text}
              </span>
            ))}
          </span>
        </span>
        {it && (
          <span className="pov-need-actions">
            <AssigneeAvatar issue={it} variant="action" className="pov-action" />
            <MoveDue it={it} />
          </span>
        )}
        <span className="pov-need-fact" data-kind={kind}>
          <b className="pov-fact-top">{fact}</b>
          {date && <span>{date}</span>}
        </span>
        <span className="pov-need-owner">{owner && <Avatar id={owner} size={28} />}</span>
      </StaticControlsContext.Provider>
    </li>
  )
}

function NeedsPanel({
  info,
  reading,
  needs,
  filter,
  setFilter,
  day,
  onOpen,
}: {
  info: ScopeInfo
  reading: ReactNode
  needs: NeedsView
  filter: Filter
  setFilter: (f: Filter) => void
  day: string
  onOpen: (id: string) => void
}) {
  const t = useText('overview')
  const ids = useId()
  const panel = `${ids}-panel`
  const idOf = (id: Filter) => `${ids}-tab-${id}`
  const answer = needs?.value?.state === 'ok' ? needs.value : null
  const c = answer?.counts
  const figure = (f: { state: string; count?: number } | undefined) =>
    f?.state === 'ok' ? (f.count ?? null) : null
  const tracks = answer?.tracks_delay ?? true
  const tabs: Tab[] = [
    { id: 'all', label: t('all'), count: figure(c?.all) },
    { id: 'overdue', label: KIND_LABEL.overdue, count: c?.overdue ?? null },
    ...(tracks
      ? ([
          { id: 'projected', label: KIND_LABEL.projected, count: figure(c?.projected) },
          { id: 'behind', label: KIND_LABEL.behind, count: figure(c?.behind) },
        ] satisfies Tab[])
      : []),
    { id: 'blocked', label: KIND_LABEL.blocked, count: c?.blocked ?? null },
    { id: 'no_reviewer', label: KIND_LABEL.no_reviewer, count: c?.no_reviewer ?? null },
    { id: 'paused', label: KIND_LABEL.paused, count: c?.paused ?? null },
  ]
  const unknown = c !== undefined && c.all.state !== 'ok' ? c.all : null
  const rows = answer?.rows ?? []
  const listRoot = useRef<HTMLDivElement>(null)
  const { focusIn, focusOut } = useRowFocus(
    'need',
    (uuid) => rows.some((r) => r.id === uuid),
    () => listRoot.current?.closest('section')?.querySelector<HTMLElement>('h2'),
  )
  // the rows the answer shown answers, so a tab on its way keeps the last
  // answer's rows, dimmed, rather than none
  const shownKind = needs?.ask.kind ?? filter
  let body: ReactNode
  if (needs === null || (needs.value === undefined && needs.error === undefined))
    body = (
      <div role="status" className="pov-placeholder" data-ov-needs-state="loading">
        {t('loading')}
      </div>
    )
  else if (needs.value === undefined)
    body = (
      <div role="alert" className="pov-note" data-ov-needs-state="error">
        {t('listFailed')}
        <Button
          type="button"
          variant="ghost"
          className="h-control-sm text-sm"
          onClick={() => {
            P.overviewRetry('needs')
            listRoot.current?.focus()
          }}
        >
          {t('tryAgain')}
        </Button>
      </div>
    )
  else if (needs.value.state === 'over_budget')
    body = (
      <div className="pov-note" data-ov-needs-state="over_budget">
        {t('attentionPartial')}
        {info.isMeta ? ` ${t('openSubAttention')}` : ''}
      </div>
    )
  else if (needs.value.state === 'unavailable')
    body = (
      <div className="pov-note" data-ov-needs-state="unavailable">
        {unavailableText(needs.value, t('listUnavailable'))}
      </div>
    )
  else
    body = (
      <>
        {rows.length > 0 ? (
          <ul
            className={cn('pov-list', (!needs.current || needs.kept) && 'opacity-60')}
            data-ov-needs-state={!needs.current || needs.kept ? 'refreshing' : 'ok'}
          >
            {rows.map((row) => (
              <NeedRow
                key={row.id}
                row={row}
                day={day}
                inProject={info.isMeta}
                onOpen={onOpen}
                onFocusIn={focusIn}
                onFocusOut={focusOut}
              />
            ))}
          </ul>
        ) : (
          <p className="pov-empty" data-ov-needs-state="empty">
            {(shownKind === 'all' || shownKind === 'projected' || shownKind === 'behind') &&
            c?.[shownKind].state !== 'ok'
              ? t(KIND_NONE_FOUND[shownKind])
              : shownKind === 'all'
                ? t('nothingNeedsAttention')
                : t(KIND_EMPTY[shownKind])}
          </p>
        )}
        <LoadMore
          more={needs.more}
          failed={needs.moreFailed}
          what="tasks"
          root={() => listRoot.current}
          onMore={() => P.overviewMore('needs')}
          onRetry={() => P.overviewRetry('needs')}
          hook={{ more: 'data-ov-more', retry: 'data-ov-needs-retry' }}
        />
        {answer && answer.rows.length >= answer.most && answer.total > answer.most && (
          <p className="pov-note">
            {t('listCap', { limit: answer.most.toLocaleString(currentLocale()) })}
          </p>
        )}
      </>
    )
  return (
    <OvSection
      title={
        <>
          {t('needsAttention')}
          <span className="pov-count" data-ov-figure="needs">
            {c?.all.state === 'ok' ? overviewNumber(c.all.count) : ''}
          </span>
        </>
      }
      reading={reading}
    >
      <Tabs tabs={tabs} active={filter} onChange={setFilter} panel={panel} idOf={idOf} />
      {unknown && (
        <p className="pov-note" data-ov-unknown data-ov-reason={unknown.reason}>
          {unknown.reason === 'loads' && onePersonAtATime(info)
            ? t('limitedAccess')
            : unknown.reason === 'loads'
              ? t('limitedLoads')
              : t('limitedDelays')}
        </p>
      )}
      <div
        ref={listRoot}
        id={panel}
        role="tabpanel"
        tabIndex={-1}
        className="outline-none"
        aria-labelledby={idOf(filter)}
        aria-busy={
          (needs && (!needs.current || needs.kept)) || needs?.more === 'loading' || undefined
        }
        data-ov-needs
      >
        {body}
      </div>
    </OvSection>
  )
}

const PEOPLE_FIRST = 8

function LoadPanel({
  people,
  failed,
  org,
  live,
}: {
  people: readonly { id: string; listed: number }[] | null
  failed: boolean
  org: string
  live: boolean
}) {
  const t = useText('overview')
  const [all, setAll] = useState(false)
  // the people's loads read while the panel and the tab show, as Team
  // utilization's do, a guest's or Viewer's capped calls going first to
  // those who hold the most listed tasks. A new count replaces the
  // registration in place, so the reads it keeps go on without a restart.
  // A kept page that hides, or a body that gives way to a note, stops the
  // reads and keeps their answers for a return
  const owners = (people ?? []).map((p) => ({ org, owner: p.id, cards: p.listed + 1 }))
  const key = JSON.stringify(owners)
  useEffect(() => {
    P.watchOverviewPeople(JSON.parse(key), live)
  }, [key, live])
  useEffect(() => () => P.stopOverviewPeople(), [])
  const named = usePeople((people ?? []).map((p) => ({ org, id: p.id })))
  const week = TODAY_WEEK
  const rows = (people ?? []).map((p, i) => {
    const person = named[i] ?? { state: 'loading' as const, id: p.id }
    const load = P.ownerLoad(org, p.id)
    const items = P.ownerItems(org, p.id)
    const hours: number | 'waiting' | 'unknown' =
      load.state === 'waiting'
        ? 'waiting'
        : items
          ? (figuresOf(p.id, items, { from: week, to: week }, undefined).hours.get(week) ?? 0)
          : 'unknown'
    const cap = capacityOf(person)
    const pct =
      typeof hours === 'number' && cap !== null && hasPlannableWeek(cap)
        ? Math.round((hours / cap) * 100)
        : null
    return { p, person, hours, pct }
  })
  const rank = (r: (typeof rows)[number]) =>
    typeof r.hours !== 'number' ? -2 : r.pct === null ? -1 : r.pct
  rows.sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (typeof b.hours === 'number' ? b.hours : 0) - (typeof a.hours === 'number' ? a.hours : 0) ||
      personLabel(a.person, '').localeCompare(personLabel(b.person, '')),
  )
  const shown = all ? rows : rows.slice(0, PEOPLE_FIRST)
  // where the panel stands, as its root's data-ov-people-state names it:
  // loading until every person's load and name has answered
  const state =
    people === null
      ? failed
        ? 'unavailable'
        : 'loading'
      : rows.some((r) => r.hours === 'waiting' || r.person.state === 'loading')
        ? 'loading'
        : 'ok'
  return (
    <OvSection
      title={t('loadThisWeek')}
      action={
        <span className="pov-head-note">{t('weekAllProjects', { week: weekNumLabel(week) })}</span>
      }
    >
      <div data-ov-people-state={state} aria-busy={state === 'loading' || undefined}>
        {people === null && failed ? (
          <p className="pov-note">{t('peopleFailed')}</p>
        ) : people === null ? (
          <div role="status" className="pov-placeholder pov-placeholder-short">
            {t('loading')}
          </div>
        ) : rows.length === 0 ? (
          <p className="pov-empty">{t('noOpenWork')}</p>
        ) : (
          <>
            <ul className="pov-list" data-ov-people>
              {shown.map(({ p, person, hours, pct }) => {
                const tone = pct === null ? 'normal' : loadTone(pct)
                const name = personLabel(person, t('unknownUser'))
                const value =
                  hours === 'waiting'
                    ? '…'
                    : hours === 'unknown'
                      ? t('unknown')
                      : pct === null
                        ? t('shortHours', { hours: fmtHours(hours) })
                        : fmtLoadPercent(pct)
                const said =
                  hours === 'waiting'
                    ? t('loadingLoad')
                    : hours === 'unknown'
                      ? t('loadUnknown')
                      : pct === null
                        ? t('weekHours', { count: Math.round(hours * 10) / 10 })
                        : t('weekShare', {
                            percent: fmtLoadPercent(pct),
                            count: Math.round(hours * 10) / 10,
                          })
                return (
                  <li
                    key={p.id}
                    className="pov-person"
                    data-tone={tone}
                    data-ov-person={p.id}
                    aria-label={overviewList([
                      name,
                      said,
                      p.listed ? t('listedTasks', { count: p.listed }) : null,
                    ])}
                  >
                    <Avatar id={p.id} size={28} />
                    <span className="pov-person-name">
                      <span>{name}</span>
                      {p.listed > 0 && <small>{t('ofListedTasks', { count: p.listed })}</small>}
                    </span>
                    {pct !== null ? (
                      <span className="pov-meter" aria-hidden="true">
                        <i style={{ width: `${Math.min(pct, 100)}%` }} />
                      </span>
                    ) : (
                      <span aria-hidden="true" />
                    )}
                    <b className="pov-person-pct" aria-hidden="true">
                      {value}
                    </b>
                  </li>
                )
              })}
            </ul>
            {rows.length > PEOPLE_FIRST && (
              <Button
                type="button"
                variant="ghost"
                className="pov-more"
                onClick={() => setAll(!all)}
              >
                {all ? t('showFewer') : t('showAll', { total: overviewNumber(rows.length) })}
              </Button>
            )}
          </>
        )}
      </div>
    </OvSection>
  )
}

/** The Sub-projects a top-level project's Needs attention answer holds
    (convex/lib/overviewNeeds.ts NeedsAnswer health), as ProjectsPanel
    shows them: the first `shown` rows, with Load more while the answer
    holds more. */
function subProjectsOf(needs: NeedsView, shown: number): ProjectsView {
  if (needs === null) return null
  const read = { current: needs.current, kept: needs.kept, more: null, moreFailed: false }
  if (needs.value === undefined)
    return needs.error === undefined ? null : { ...read, error: needs.error }
  if (needs.value.state !== 'ok') return { ...read, value: needs.value }
  const table = needs.value.health
  if (table === undefined) return null
  return {
    ...read,
    value: { ...table, rows: table.rows.slice(0, shown) },
    more: shown < table.rows.length ? 'ready' : null,
  }
}

/** The sentence's facts from the Needs attention list's answer. */
function sentenceFacts(needs: NeedsView): SentenceFacts {
  if (needs === null || (needs.value === undefined && needs.error === undefined)) return 'loading'
  if (needs.value === undefined) return 'error'
  if (needs.value.state !== 'ok') return 'partial'
  const c = needs.value.counts
  return {
    overdue: c.overdue,
    projected: c.projected.state === 'ok' ? c.projected.count : null,
    blocked: c.blocked,
    clear: c.all.state === 'ok' && c.all.count === 0,
  }
}

export function ProjectOverview({ info, actions }: { info: ScopeInfo; actions: OverviewActions }) {
  const t = useText('overview')
  const mobile = useMobile()
  const { paneRef } = useOverviewPanelClipping(!mobile)
  const openIssue = useLatest((open: string) => actions.openIssue(open))
  const [filter, setFilter] = useState<Filter>('all')
  const read = useOverviewRead(info, { kind: filter })
  const [subsShown, setSubsShown] = useState(OVERVIEW_BATCH)
  const ms = useScopeMilestones(info, OVERVIEW_MILESTONE_SLOTS)
  const newMilestone = useRef<HTMLButtonElement>(null)
  const milestonesRoot = useRef<HTMLDivElement>(null)
  const editMilestone = (id: string, project?: string) =>
    actions.editMilestone(
      id,
      focusAround(
        'data-overview-milestone',
        id,
        (row) => row,
        () =>
          newMilestone.current ??
          milestonesRoot.current?.querySelector<HTMLElement>(
            '[data-milestone-section="upcoming"] [data-milestone-note="empty"]',
          ) ??
          shownEmptyState(),
      ),
      project,
    )

  const summaryAnswer = read.summary?.value
  let state: OverviewState
  if (read.summary === null) state = 'loading'
  else if (read.summary.error !== undefined) state = 'error'
  else if (summaryAnswer?.state === 'unavailable') state = 'unavailable'
  else if (summaryAnswer?.state === 'over_budget') state = 'over_budget'
  else state = read.summary.current ? 'ok' : 'refreshing'
  const ok = summaryAnswer?.state === 'ok' ? summaryAnswer : null
  const summary = useOverviewSummary(info, read.summary, sentenceFacts(read.needs))
  const anyTask = shownOf(read.summary, (s) => s.any_task)
  // the scope's sub-projects as the summary names them; while it holds no
  // task, the first LIST_BATCH are named, so the project cache answers
  // their names and whether the person may write in them for the empty note
  const subs = ok?.sub_projects ?? []
  const noTask = !!ok && given(anyTask)?.value === false
  const listed = noTask ? subs.slice(0, LIST_BATCH) : []
  const retryListed = useProjects(listed)
  // the one sub-project a sub-project's own Overview or a top-level
  // project's with one holds, which the empty Overview's New task creates in
  const onlySub = subs.length === 1 ? subs[0] : null
  // where the phone and the desktop list every project
  const rest = mobile ? t('restTab') : t('restSidebar')
  const day = read.request.base.clock.day
  const needsAnswer = read.needs?.value?.state === 'ok' ? read.needs.value : null
  // a project that tracks no delay has no Projected to miss or Behind plan
  // tab, so a choice of one goes back to All
  if (needsAnswer && !needsAnswer.tracks_delay && (filter === 'projected' || filter === 'behind'))
    setFilter('all')

  // the sub-projects a top-level project past its limits offers
  const overBudgetChoices = usePagedList<NavChildren, NavChildRow>({
    key: state === 'over_budget' && info.isMeta ? JSON.stringify(['ov-children', info.id]) : null,
    source: {
      kind: 'live',
      query: api.projectNav.children,
      args: (at) => ({ project_id: info.id, ...navCursors(at) }),
    },
    batch: (a) => (a.state === 'ok' ? a : null),
    id: (row) => row.id,
    most: 25,
  })

  let note: ReactNode = null
  if (state === 'unavailable')
    note = (
      <ViewNote
        hooks="ov"
        phone={mobile}
        icon="eyeOff"
        title={t('overviewUnavailable')}
        hint={
          summaryAnswer?.state === 'unavailable'
            ? unavailableText(summaryAnswer, t('chooseAnother'))
            : t('chooseAnother')
        }
      />
    )
  else if (state === 'over_budget')
    note = (
      <ViewNote
        hooks="ov"
        phone={mobile}
        icon="filter"
        title={t('overviewLimit')}
        hint={
          info.isMeta
            ? overBudgetChoices.next || overBudgetChoices.stopped
              ? `${t('chooseSub')} ${rest}`
              : t('chooseSub')
            : t('boardOrSearch')
        }
        projects={info.isMeta ? overBudgetChoices.rows : undefined}
        onProject={(id) => actions.setScope(id)}
        action={
          !info.isMeta && actions.openPalette
            ? { label: t('searchSub'), onClick: () => actions.openPalette?.(info.id) }
            : undefined
        }
      />
    )
  else if (state === 'error')
    note = (
      <ViewNote
        hooks="ov"
        phone={mobile}
        icon="alert"
        title={t('overviewFailed')}
        hint={t('retryOverviewHint')}
        action={{ label: t('tryAgain'), onClick: read.retry }}
      />
    )
  let emptyNote: ReactNode = null
  if (ok && (state === 'ok' || state === 'refreshing')) {
    if (ok.sub_projects?.length === 0)
      emptyNote = (
        <EmptyState
          icon="chart"
          title={t('nothingToSummarize')}
          hint={t('tasksInSubs')}
          actionLabel={P.canManageOwnProjectAccess(info.id) ? t('newSub') : undefined}
          onAction={() => actions.newProject({ parent: info.id })}
        />
      )
    else if (noTask && onlySub !== null)
      emptyNote = (
        <EmptyState
          icon="chart"
          title={t('noTasks')}
          actionLabel={P.canWrite(onlySub) ? t('newTask') : undefined}
          onAction={() => actions.newIssue({ project: onlySub })}
        />
      )
    else if (noTask) {
      // the listed sub-projects the project cache has named
      const named = listed.flatMap((id) => {
        const p = P.project(id)
        return p ? [{ id, name: p.name }] : []
      })
      // a listed sub-project the cache has not answered yet, or could not
      // read or check, is missing from the list, which says so, the second
      // with Try again
      const loading = listed.some((id) => P.projectState(id) === 'loading')
      const unread = listed.some((id) => {
        const known = P.projectState(id)
        return known === 'failed' || known === 'unchecked'
      })
      const hint = [
        listed.some((id) => P.canWrite(id)) && t('openSubTasks'),
        subs.length > listed.length && rest,
        unread && t('someSubsFailed'),
        loading && t('loadingSubs'),
      ]
        .filter(Boolean)
        .join(' ')
      emptyNote = (
        <ViewNote
          hooks="ov"
          phone={mobile}
          icon="chart"
          title={t('noTasks')}
          hint={hint || undefined}
          action={unread ? { label: t('tryAgain'), onClick: retryListed } : undefined}
          projects={named}
          onProject={actions.showBoardOf}
        />
      )
    }
  }
  const replaced = note ?? emptyNote
  const alone = replaced !== null && !ms.stands
  const busy = state === 'loading' || state === 'refreshing'
  const canAdd = P.canAddMilestone(info.id)

  const lateDays = needsAnswer?.late_due.state === 'ok' ? needsAnswer.late_due.days : null
  const milestones = (
    <MilestonesPanel
      ms={ms}
      mine={false}
      onNew={canAdd ? () => actions.newMilestone({}) : null}
      newRef={newMilestone}
      rootRef={milestonesRoot}
      lineOf={(m, i, rows) =>
        needsAnswer && !needsAnswer.tracks_delay
          ? null
          : lateDays === null
            ? needsAnswer
              ? t('lateUnknown')
              : null
            : lateLine(
                lateDays,
                m,
                i > 0 ? (rows[i - 1] ?? null) : null,
                P.orgWeekStart(info.proj?.org ?? ''),
              )
      }
      onEdit={editMilestone}
    />
  )

  return (
    <div
      ref={paneRef}
      data-scroll
      data-screen-label={t('overview')}
      data-overview-root
      data-overview-page="status"
      data-overview-state={state}
      {...(state === 'unavailable' && summaryAnswer?.state === 'unavailable' && summaryAnswer.reason
        ? { 'data-ov-reason': summaryAnswer.reason }
        : {})}
      aria-busy={busy || undefined}
      className={cn('overview-view pov [flex:1] [overflow:auto]', alone && 'flex flex-col')}
    >
      {alone ? (
        replaced
      ) : (
        <div className="pov-page">
          {replaced ?? summary.panel}
          <div className="pov-cols">
            {replaced === null && (
              <div className="pov-col">
                <NeedsPanel
                  info={info}
                  reading={summary.reading}
                  needs={read.needs}
                  filter={filter}
                  setFilter={setFilter}
                  day={day}
                  onOpen={openIssue}
                />
              </div>
            )}
            <div className="pov-col">
              {replaced === null && info.isMeta && (
                <ProjectsPanel
                  title={t('subProjects')}
                  noun="sub-projects"
                  health={subProjectsOf(read.needs, subsShown)}
                  orgOf={() => info.proj?.org ?? ''}
                  onOpen={actions.showBoardOf}
                  onMore={() => setSubsShown((n) => n + OVERVIEW_BATCH)}
                  onRetry={() => P.overviewRetry('needs')}
                />
              )}
              {replaced === null && (
                <LoadPanel
                  people={needsAnswer?.people ?? null}
                  failed={
                    read.needs !== null &&
                    (read.needs.value === undefined
                      ? read.needs.error !== undefined
                      : read.needs.value.state !== 'ok')
                  }
                  org={info.proj?.org ?? ''}
                  live={read.visible}
                />
              )}
              {milestones}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
