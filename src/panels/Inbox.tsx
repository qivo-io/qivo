import {
  AtSign,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Clock,
  History,
  ListX,
  MessageSquare,
  Minus,
  Plus,
} from 'lucide-react'
import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  HoverTooltip,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { api } from '../../convex/_generated/api'
import { messagePreview } from '../../convex/lib/inbox'
import { LIMITS } from '../../convex/lib/limits'
import { ASSIGNED_TO_YOU, REVIEW_READY } from '../../convex/lib/messageDetails'
import { PageFold } from '../components/pageFold'
import { pagesState, useMoveFocus } from '../components/pageMoves'
import {
  AnchoredPop,
  Icon,
  MenuDivider,
  MenuItem,
  Popover,
  ProjectName,
  Seg,
} from '../components/qivo'
import { useHolds } from '../components/useHolds'
import { messages, useText } from '../i18n/text'
import { useAppearance } from '../lib/appearanceContext'
import { fmtDateTime } from '../lib/dates'
import { closeOrAsk, typesText } from '../lib/discardQuestion'
import { restoreFocus } from '../lib/focusVisibility'
import {
  emptyLine,
  heldLine,
  type InboxFilters,
  type InboxKind,
  type InboxPageAnswer,
  type InboxPageRow,
  inboxArgs,
  inboxBatch,
  inboxWords,
  KIND_LABELS,
  maySnooze,
  notReadyLine,
} from '../lib/inboxPage'
import { UnsentScopeContext, useUnsentScope } from '../lib/leaveGuard'
import { useLiveView } from '../lib/liveView'
import { noProjectsHint } from '../lib/noProjects'
import { notificationPermission, requestNotificationPermission } from '../lib/notify'
import { pageEnd, usePagedPages, useSettledSearch } from '../lib/pagedList'
import { OPEN_TASK_ON_BOARD } from '../lib/reveal'
import { sameTask, taskFacts } from '../lib/router'
import { fmtSnoozeUntil, SNOOZE_UNIT_MS, type SnoozeUnit, snoozeStepMax } from '../lib/snooze'
import type { UnreadStart } from '../lib/spine'
import { useMobile } from '../lib/useMobile'
import { OUT_OF_USE } from '../lib/viewHidden'
import {
  type BulkAction,
  bulkBusy,
  bulkName,
  bulkNoticeText,
  bulkProgressText,
} from '../store/inboxBulk'
import { P } from '../store/planner'
import { usePlannerVersion } from '../store/usePlannerVersion'
import {
  type InboxRowVM,
  inboxMarkKey,
  lastMessageMatches,
  markedRow,
  shapeInboxRow,
} from '../store/viewModels'
import { type InboxChoices, InboxToolbar } from './InboxToolbar'
import { IssueDetail } from './IssueDetail'
import { useTaskKey } from './taskKey'

const inboxText = messages('inbox')

/* Spec'd age form: hours up to 24 h, then days (minutes only under an hour —
   "0h" would read as broken). */
function shortDuration(minutes: number): string {
  if (minutes < 1) return inboxText('now')
  if (minutes < 60) return inboxText('minutesShort', { value: minutes })
  if (minutes < 1440) return inboxText('hoursShort', { value: Math.floor(minutes / 60) })
  return inboxText('daysShort', { value: Math.floor(minutes / 1440) })
}

function fmtMsgAge(ts: number): string {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000))
  return shortDuration(m)
}

/* One row of the menu's Snooze section: a unit, its stepper and its own
   Snooze button. The button pressed decides the unit; the other rows'
   numbers are ignored. Stepping never closes the menu, stops at 1 and at the
   server's snooze limit (snoozeStepMax); the button's hover help names the
   exact return time. */
function SnoozeRow({
  unit,
  count,
  onCount,
  onSnooze,
}: {
  unit: SnoozeUnit
  count: number
  onCount: (n: number) => void
  onSnooze: (until: string) => void
}) {
  const t = useText('inbox')
  // oxlint-disable-next-line react/purity -- the picker shows when a snooze from now would end
  const until = new Date(Date.now() + count * SNOOZE_UNIT_MS[unit])
  const max = snoozeStepMax(unit)
  const controls = {
    hours: { fewer: 'fewerHours', more: 'moreHours', snooze: 'snoozeHours' },
    days: { fewer: 'fewerDays', more: 'moreDays', snooze: 'snoozeDays' },
    weeks: { fewer: 'fewerWeeks', more: 'moreWeeks', snooze: 'snoozeWeeks' },
  } as const
  const stepClass =
    'inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-1 text-text-1 hover:border-border-strong hover:bg-hover disabled:cursor-default disabled:opacity-55 disabled:hover:border-border disabled:hover:bg-surface-1'
  return (
    <div
      data-msg-snooze-row={unit}
      className="flex min-h-8 flex-wrap items-center gap-2 px-2 py-1 text-base text-text-1"
    >
      <Icon name="clockFading" size={13} />
      {t(unit)}
      <div className="[flex:1]" />
      <Button
        type="button"
        variant="unstyled"
        className={stepClass}
        data-control-fill
        data-msg-snooze-step="fewer"
        aria-label={t(controls[unit].fewer)}
        disabled={count <= 1}
        onClick={() => onCount(Math.max(1, count - 1))}
      >
        <Minus size={12} strokeWidth={2} aria-hidden="true" />
      </Button>
      <span
        data-msg-snooze-count
        className="min-w-[18px] text-center !font-mono text-base"
        aria-live="polite"
      >
        {count}
      </span>
      <Button
        type="button"
        variant="unstyled"
        className={stepClass}
        data-control-fill
        data-msg-snooze-step="more"
        aria-label={t(controls[unit].more)}
        disabled={count >= max}
        onClick={() => onCount(Math.min(max, count + 1))}
      >
        <Plus size={12} strokeWidth={2} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="unstyled"
        data-msg-snooze-go
        data-control-fill
        className="ml-1 inline-flex h-6 shrink-0 items-center rounded-md border border-border bg-surface-1 px-2 text-sm text-text-1 hover:border-border-strong hover:bg-hover"
        title={t('until', { time: fmtDateTime(until) })}
        aria-label={t(controls[unit].snooze, { count })}
        onClick={() => onSnooze(until.toISOString())}
      >
        {t('snooze')}
      </Button>
    </div>
  )
}

/* A start of nothing unread, which the pop-out opens with. */
const NO_UNREAD: UnreadStart = { ts: null, change: false }

const KIND_ICONS: Record<string, string> = {
  mention: 'user',
  comment: 'comment',
  change: 'history',
}

/** The line an inbox row shows when the server's item cap deleted `n` of
    its earlier unread updates. */
const droppedLine = (count: number) => inboxText('dropped', { count })

const INITIAL_CHOICES: InboxChoices = {
  unread: false,
  oldest: false,
  comment: true,
  mention: true,
  change: true,
}
const SLEEPING = {
  order: 'newest',
  unread_only: false,
  include_snoozed: true,
  snoozed_only: true,
  kinds: [],
}

function remaining(until: number, now: number) {
  const minutes = Math.ceil((until - now) / 60000)
  return shortDuration(minutes)
}

function MessageRow({
  ref,
  reminderAt,
  row,
  selected,
  menuOpen,
  onSelect,
  onMenu,
}: {
  ref: React.Ref<HTMLDivElement>
  reminderAt?: number
  row: InboxRowVM
  selected: boolean
  menuOpen: boolean
  onSelect: (row: InboxRowVM) => void
  onMenu: (e: React.MouseEvent, row: InboxRowVM) => void
}) {
  const t = useText('inbox')
  const snoozed = row.snoozedUntil !== null
  const Kind = { comment: MessageSquare, mention: AtSign, change: History }[row.kind]
  const places = row.parent ? [row.parent, row.project] : [row.project]
  const preview = messagePreview(row.latest, row.latest.actor_name)
  const showDetail =
    (row.latest.kind === 'mention' && preview.detail !== '') ||
    (row.latest.kind === 'change' &&
      (preview.detail.startsWith(ASSIGNED_TO_YOU) || preview.detail.startsWith(REVIEW_READY)))
  return (
    <div
      ref={ref}
      data-message={row.uuid}
      data-message-org={row.org}
      data-message-key={row.key}
      data-selected={selected ? '' : undefined}
      data-kind={row.kind}
      data-kinds={row.kinds.join(' ')}
      data-unread={row.read ? undefined : ''}
      data-snoozed={snoozed ? '' : undefined}
      data-count={row.unreadCount}
      data-held={row.count}
      onContextMenu={(e) => onMenu(e, row)}
      style={{
        background: selected ? 'var(--accent-soft)' : menuOpen ? 'var(--hover)' : undefined,
      }}
      className="[display:flex] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [cursor:pointer] row-hover:bg-hover"
    >
      <Button
        type="button"
        variant="unstyled"
        className="inbox-message-open flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent p-0 text-left text-text-1"
        onClick={() => onSelect(row)}
      >
        {reminderAt !== undefined && (
          <Kind size={13} className="shrink-0 text-text-2" aria-hidden />
        )}
        <div className="[flex:1] [min-width:0]">
          <div className="[display:flex] [align-items:baseline] [gap:8px]">
            <span
              data-msg-title
              className={`flex-1 min-w-0 truncate text-base ${snoozed ? 'text-text-2' : 'text-text-1'} ${row.read ? 'font-normal' : 'font-semibold'}`}
            >
              {row.title}
            </span>
            {/* how much has happened to this task since you last read it. The
              line below shows the newest of them; the rest are listed when you
              open it. One alone needs no number — the dot already says it. */}
            {reminderAt === undefined && row.unreadCount > 1 && (
              <HoverTooltip content={t('updates', { count: row.unreadCount })}>
                <span
                  tabIndex={-1}
                  data-msg-count
                  className="[font-size:var(--fs-xs)] [font-weight:700] !font-mono [flex-shrink:0] [color:var(--text-1)] [background:var(--accent-soft)] [border-radius:var(--r-pill)] [padding:1px_6px]"
                >
                  {row.unreadCount}
                </span>
              </HoverTooltip>
            )}
            {/* a sleeping row says when it returns instead of how old it is */}
            {row.snoozedUntil !== null ? (
              <HoverTooltip
                content={t('returns', { time: fmtDateTime(new Date(row.snoozedUntil)) })}
              >
                <span
                  tabIndex={-1}
                  data-msg-until
                  className="[font-size:var(--fs-xs)] [color:var(--text-3)] !font-mono [flex-shrink:0] inline-flex items-center gap-1"
                >
                  {reminderAt !== undefined ? (
                    <>
                      <Clock size={12} />
                      {remaining(row.snoozedUntil, reminderAt)}
                    </>
                  ) : (
                    <>
                      <Icon name="clockFading" size={12} color="var(--text-3)" />
                      {fmtSnoozeUntil(row.snoozedUntil)}
                    </>
                  )}
                </span>
              </HoverTooltip>
            ) : (
              <HoverTooltip content={fmtDateTime(new Date(row.ts))}>
                <span
                  tabIndex={-1}
                  data-msg-age
                  className="[font-size:var(--fs-xs)] [color:var(--text-3)] !font-mono [flex-shrink:0]"
                >
                  {fmtMsgAge(row.ts)}
                </span>
              </HoverTooltip>
            )}
          </div>
          {/* …and under the title, WHERE it is — project → sub-project, the
            same breadcrumb notation the task window's own crumb uses, from
            the page's row, so every row says it. The counter beside the title promises
            the news and the window's Activity section lists it in full;
            the one thing the row could not say was which board the task
            sits on. */}
          {reminderAt === undefined && (
            <div
              data-msg-line2
              className="[margin-top:3px] [font-size:var(--fs-sm)] [color:var(--text-2)] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
            >
              {places.map((p, i) => (
                <React.Fragment key={p.id}>
                  {i > 0 && (
                    <Icon
                      name="chevronRight"
                      size={11}
                      color="var(--text-3)"
                      className="[display:inline-block] [vertical-align:-1px] [margin:0_1px]"
                    />
                  )}
                  <span data-msg-crumb>
                    <ProjectName project={p} />
                  </span>
                </React.Fragment>
              ))}
              <Kind size={13} className="inbox-row-kind" aria-hidden />
            </div>
          )}
          <div
            className="inbox-message-preview"
            data-personal-sender={row.latest.personal_agent ? '' : undefined}
            data-show-detail={showDetail ? '' : undefined}
          >
            {row.latest.personal_agent ? (
              <>
                {preview.sender}
                {preview.detail && <span className="line-clamp-2">{preview.detail}</span>}
              </>
            ) : (
              row.line
            )}
          </div>
          {/* an item keeps at most 50 unread updates (convex/model/messages.ts
            ITEM_UNREAD_CAP); say how many older ones it no longer lists */}
          {reminderAt === undefined && row.dropped > 0 && (
            <div
              data-msg-dropped={row.dropped}
              className="[margin-top:3px] [font-size:var(--fs-xs)] [color:var(--text-3)]"
            >
              {droppedLine(row.dropped)}
            </div>
          )}
        </div>
        {reminderAt === undefined && !row.read && (
          <span
            data-msg-dot
            className="[width:7px] [height:7px] [border-radius:50%] [background:var(--primary)] [flex-shrink:0] [align-self:center]"
          />
        )}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="inbox-message-actions"
        aria-label={t('messageActions', { title: row.title })}
        onClick={(e) => onMenu(e, row)}
      >
        <Icon name="more" size={16} />
      </Button>
    </div>
  )
}

/* What the pane shows with no task selected. */
function PaneNote({ children }: { children?: React.ReactNode }) {
  return (
    <div data-inbox-detail className="inbox-note">
      <div className="[text-align:center] [color:var(--text-3)] [font-size:var(--fs-base)]">
        {children}
      </div>
    </div>
  )
}

/** A row, by its key (organization and task), and the rows the list showed
    with it, in order, for focus once the row leaves (focusRowAfter). A
    null key stands for the whole list, whose first row takes focus. */
type ListedRows = { id: string | null; ids: string[] }

/** The row menu: where it opened, and the row it opened on as it showed
    then, which its actions name with that row's cutoff, also when the
    live page moves or drops the row while the menu is open, with the
    element it opened on, the row, the row's Message actions button or else
    the list, as the menu's opener (AnchoredPop). `atPointer`: it opened at
    the pointer, by a right-click or a long press, rather than from the
    button. */
type RowMenu = {
  x: number
  y: number
  atPointer: boolean
  row: InboxRowVM | null
  opener: Element
}

/** The task a row opens, by a reference with the row's organization, the
    task's number and its uuid, as two organizations can hold one task id
    (P.openTask). */
const rowTask = (row: InboxRowVM): string => P.openTask(row.uuid, row.org, row.num)

/** The organization `org` as the notes name it. */
const orgName = (org: string) => P.orgs.find((o) => o.id === org)?.name ?? inboxText('unknownOrg')

function usePageScroll(starts: readonly (string | null)[]) {
  const list = useRef<HTMLDivElement>(null)
  const at = `${starts.length}:${String(starts[starts.length - 1])}`
  const shown = useRef(at)
  useLayoutEffect(() => {
    if (shown.current === at) return
    shown.current = at
    if (list.current) list.current.scrollTop = 0
  }, [at])
  return list
}

type InboxList = { rows: readonly InboxPageRow[]; current: boolean }

function useInboxRows({ rows, current }: InboxList, other: InboxList) {
  const marks = P.inboxMarks
  const confirmed = P.inboxConfirmed
  const shaped = useMemo(() => rows.map(shapeInboxRow), [rows])
  const liveRows = !current && other.current && other.rows.length ? other.rows : null
  const latest = useMemo(
    () => new Map(liveRows?.map(shapeInboxRow).map((row) => [row.key, row])),
    [liveRows],
  )
  const [saved, setSaved] = useState<{
    source: readonly InboxPageRow[]
    rows: InboxRowVM[]
  } | null>(null)
  const base = !current && saved?.source === rows ? saved.rows : shaped
  const apply = (cached: InboxRowVM, settledOnly: boolean) => {
    const live = latest.get(cached.key)
    if (live && (live.through !== cached.through || live.ts !== cached.ts)) return []
    let row = live ?? cached
    if (!current && !live) {
      for (const change of confirmed.get(row.key) ?? []) {
        const next = markedRow(row, change)
        if (!next) return []
        row = next
      }
    }
    const mark = marks.get(row.key)
    if (settledOnly || !mark || mark.settled) return row
    return markedRow(row, mark) ?? []
  }
  useLayoutEffect(() => {
    if (!current && base.some((row) => latest.has(row.key) || confirmed.has(row.key)))
      setSaved({ source: rows, rows: base.flatMap((row) => apply(row, true)) })
    else if (saved && (current || saved.source !== rows)) setSaved(null)
  }, [rows, current, confirmed, latest])
  return base.flatMap((row) => apply(row, false))
}

export function Inbox({ showOnBoard, onExit, openTask, openIssue, onPlanOnRoadmap }) {
  const t = useText('inbox')
  const mobile = useMobile()
  const searchRef = useRef<HTMLInputElement>(null)
  const actionsRef = useRef<HTMLButtonElement>(null)
  const appearance = useAppearance()
  const hasChoices = mobile || appearance.preferences !== null
  const canSave =
    appearance.preferencesState === 'ok' && appearance.preferencesCurrent && hasChoices
  const filtersFailed = !mobile && appearance.preferencesState === 'failed'
  const [saving, setSaving] = useState<InboxChoices | null>(null)
  const choices = saving ?? appearance.preferences?.inbox_filters ?? INITIAL_CHOICES
  const saveChoices = (next: InboxChoices) => {
    setSaving(next)
    const finish = () => setSaving((current) => (current === next ? null : current))
    void P.setInboxFilters(next).then(finish, finish)
  }
  const queueScrollTop = useRef(0)
  const [sort, setSort] = useState<'new' | 'old'>('new')
  const [phoneUnread, setUnreadOnly] = useState(false)
  const [phoneSnoozed, setShowSnoozed] = useState(false) // sleeping items are hidden by default
  const [phoneKinds, setKinds] = useState<InboxKind[]>([]) // empty = all
  // the row menu's Hours / Days steppers — back to 1 on every open
  const [snoozeFor, setSnoozeFor] = useState({ hours: 1, days: 1, weeks: 1 })
  const [search, setSearch] = useState('')
  const [, setNoteN] = useState(0) // re-render after a permission grant
  const [menu, setMenu] = useState<RowMenu | null>(null) // right-click menu
  // the rows the list showed when the pane's row was last among them, and
  // when the row menu acted on its row or on the whole list, for focus once
  // that row leaves (focusRowAfter)
  const paneRows = useRef<ListedRows | null>(null)
  const menuRows = useRef<ListedRows | null>(null)
  // the bulk action, which the store runs and keeps (store/inboxBulk.ts),
  // so an Inbox shown again shows it as it goes on, and the marks of the
  // person's writes on rows
  usePlannerVersion('inbox')
  const bulk = P.inboxBulk
  const bulkRuns = bulkBusy(bulk)
  // where the bulk action was pressed: a toolbar button, or the row menu
  const bulkFrom = useRef<BulkAction | 'menu' | null>(null)
  // true while the unread summary has no answer, else from its seat flags,
  // which also count messages no page shows (P.canMarkAllRead,
  // P.canRemoveRead, store/planner.ts deriveInboxFlags)
  const hasReadMessages = P.canRemoveRead
  const hasUnreadMessages = P.canMarkAllRead

  /* The page on screen (lib/pagedList.ts usePagedPages). The desktop
     search goes to the server once typing rests, up to LIMITS.search; past
     it the page keeps the last text within it and the fold says the
     limit. A phone has no search, so its list sends none, and a change of
     width starts the list again. A change of any filter or the search
     starts again at the first page and drops the starts behind it. */
  const unreadOnly = mobile ? phoneUnread : choices.unread
  const showSnoozed = mobile && phoneSnoozed
  const enabled = (['mention', 'change', 'comment'] as const).filter((k) => choices[k])
  const noKinds = !mobile && !enabled.length
  const kinds = mobile ? phoneKinds : enabled.length === 3 ? [] : enabled
  const { typed, tooLong, settled } = useSettledSearch(mobile ? '' : search, LIMITS.search)
  const filters: InboxFilters = {
    order: (mobile ? sort === 'old' : choices.oldest) ? 'oldest' : 'newest',
    unreadOnly,
    showSnoozed,
    kinds,
    search: settled,
  }
  const page = usePagedPages<InboxPageAnswer, InboxPageRow>({
    key: !hasChoices || noKinds ? null : JSON.stringify(inboxArgs(filters, null)),
    query: api.inbox.page,
    args: (after) => inboxArgs(filters, after),
    batch: inboxBatch,
  })
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)
  useLayoutEffect(() => {
    setExpanded(false)
  }, [mobile])
  useEffect(() => {
    if (!expanded) return
    const tick = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(tick)
  }, [expanded])
  const reminders = usePagedPages<InboxPageAnswer, InboxPageRow>({
    key: mobile ? null : 'snoozed',
    query: api.inbox.page,
    args: (after) => (after ? { ...SLEEPING, after } : SLEEPING),
    batch: inboxBatch,
  })
  const toggleRef = useRef<HTMLButtonElement>(null)
  const remindersRef = usePageScroll(reminders.starts)
  const listScrollRef = usePageScroll(page.starts)
  const moveReminders = useMoveFocus(
    reminders,
    'snoozed-page',
    () => remindersRef.current?.querySelector<HTMLElement>('.inbox-message-open') ?? null,
    () => toggleRef.current,
  )
  const marks = P.inboxMarks
  const confirmed = P.inboxConfirmed
  const main = useInboxRows(page, reminders)
  const rows = noKinds
    ? []
    : main.filter(
        (row) =>
          (!unreadOnly || !row.read) &&
          (showSnoozed || row.snoozedUntil === null) &&
          (!kinds.length || row.kinds.some((kind) => kinds.includes(kind))) &&
          (page.current || !settled || row.count > 1 || lastMessageMatches(row, settled)),
      )
  const sleeping = useInboxRows(reminders, page).filter((row) => row.snoozedUntil !== null)
  const reminderCount = reminders.hasPrevious
    ? t('page', { page: reminders.starts.length })
    : !reminders.answer
      ? '…'
      : reminders.hasNext ||
          reminders.stopped ||
          reminders.answer.unchecked ||
          reminders.answer.not_ready.length
        ? sleeping.length
          ? `${sleeping.length}+`
          : '…'
        : sleeping.length
  const [wakePending, setWakePending] = useState(false)
  const showFailure = !mobile && page.phase === 'failed' && !tooLong && !noKinds
  if (wakePending && !showFailure) setWakePending(false)
  useEffect(() => {
    if (!confirmed.size || confirmed !== P.inboxConfirmed) return
    const changes = [...confirmed.values()].flat()
    P.endInboxMarks(changes)
    if (
      showFailure &&
      !page.failedMove &&
      !page.moving &&
      changes.some((mark) => mark.snoozedUntil === null)
    ) {
      setWakePending(true)
      page.retry()
    }
  }, [confirmed])

  // a search or a filter that narrows the list, which pageEnd answers
  // `none` for; Show snoozed widens it
  const searching = settled !== ''
  const filtered = searching || unreadOnly || kinds.length > 0
  const end = pageEnd(page, filtered)
  /* An empty first page with Show snoozed off cannot tell whether snoozed
     groups exist, so it asks the first page with them once, and says
     "No messages yet." only when that page says there are none. Until it
     answers, the end says it loads. */
  const asksSnoozed = mobile && end === 'empty' && !showSnoozed
  const snoozedPage = useLiveView<InboxPageAnswer>(
    api.inbox.page,
    asksSnoozed ? JSON.stringify(inboxArgs({ ...filters, showSnoozed: true }, null)) : null,
  )
  const snoozedKnown = snoozedPage.key !== null && snoozedPage.value !== undefined
  const snoozedMay =
    !asksSnoozed || snoozedPage.error !== undefined
      ? true
      : snoozedPage.value !== undefined && maySnooze(snoozedPage.value)
  const foldEnd = asksSnoozed && !snoozedKnown && snoozedPage.error === undefined ? 'loading' : end
  // whether the person sees no project at all, which the server confirms
  // (useHolds), asked only while the Inbox holds no message
  const noProject =
    useHolds(page.phase === 'ready' && page.rows.length === 0 && !page.hasPrevious && !filtered) ===
    'none'
  const words = inboxWords(page.answer, {
    order: filters.order,
    search: searching,
    filtered,
    empty:
      !mobile && (reminders.hasPrevious || !reminders.answer || maySnooze(reminders.answer))
        ? t('checkSnoozed')
        : emptyLine({
            snoozed: asksSnoozed && snoozedMay,
            hint: noProject ? noProjectsHint() : null,
          }),
    timeOf: (iso) => fmtDateTime(new Date(iso)),
  })
  // the notes above the rows of an answer the page shows; an answer with
  // no rows says them in the fold's held line instead
  const notes =
    page.phase === 'held'
      ? []
      : [
          { key: 'not-ready', text: notReadyLine(page.answer, orgName) },
          { key: 'unchecked', text: page.answer?.unchecked ? t('unchecked') : null },
        ].filter((note) => note.text !== null)
  // the empty sentences take focus when a phone's list lost its last row
  // (focusRowAfter)
  const emptyEnd = foldEnd === 'none' || foldEnd === 'empty' || foldEnd === 'nomore'
  const state = pagesState(page)
  const move = useMoveFocus(
    page,
    'inbox-page',
    () => listScrollRef.current?.querySelector<HTMLElement>('.inbox-message-open') ?? null,
    () =>
      searchRef.current ?? listScrollRef.current?.querySelector<HTMLElement>('[data-inbox-empty]'),
  )
  const focusOnRemoval = useCallback((element: HTMLElement | null) => {
    if (!element) return
    return () => {
      if (!element.contains(document.activeElement) || element.closest(OUT_OF_USE)) return
      const target = element.closest('[data-snoozed-list]') ? toggleRef.current : searchRef.current
      target?.focus()
    }
  }, [])
  const pageFooter = (
    <div
      ref={focusOnRemoval}
      data-inbox-empty={emptyEnd ? '' : undefined}
      tabIndex={emptyEnd ? -1 : undefined}
      className="inbox-page-fold [padding:4px_10px_10px] outline-none"
    >
      {filtersFailed && !hasChoices ? null : noKinds ? (
        <p className="text-sm text-text-2">{t('noKinds')}</p>
      ) : (
        <PageFold
          page={page}
          end={foldEnd}
          hook="inbox-page"
          words={wakePending ? { ...words, failed: t('refreshFailed') } : words}
          held={(answer) => heldLine(answer, orgName)}
          tooLong={tooLong}
          focus={move}
          retryRef={focusOnRemoval}
        />
      )}
    </div>
  )

  /** The rows on screen at a bulk press, which its marks follow. */
  const shownRows = () =>
    rows.map((row) => ({
      org: row.org,
      task: row.uuid,
      through: row.through,
      revision: row.revision,
      read: row.read,
      snoozed: row.snoozedUntil !== null,
    }))
  const ready =
    !bulkRuns &&
    canSave &&
    (noKinds || page.current) &&
    !tooLong &&
    typed === settled &&
    rows.every((row) => row.revision && marks.get(row.key)?.settled !== false)
  const counts = ready
    ? { read: rows.filter((row) => !row.read).length, remove: rows.length }
    : null
  const runBulkAction = (action: BulkAction) => {
    if (bulkRuns || (action === 'read' ? !hasUnreadMessages : !hasReadMessages)) return
    // from the row menu, focus goes to the first row still listed, at once
    // and again once the paint shows; from the toolbar, back to its button
    // once the action ends
    if (menu) menuRows.current = { id: null, ids: [] }
    bulkFrom.current = menu ? 'menu' : action
    setMenu(null)
    // a long action asks first (the keep-open notice below)
    void (action === 'read'
      ? P.markAllMessagesRead(true, shownRows())
      : P.deleteReadMessages(true, shownRows()))
  }
  const bulkActionButtons = (
    <TooltipProvider>
      <fieldset
        className="inbox-bulk-actions m-0 ml-auto flex min-w-0 items-center gap-2 border-0 p-0"
        aria-label={t('inboxActions')}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                type="button"
                size="icon"
                data-inbox-mark-all-read
                aria-label={t('readAll')}
                aria-busy={bulkRuns && bulk?.action === 'read'}
                disabled={bulkRuns || !hasUnreadMessages}
                onClick={() => runBulkAction('read')}
              >
                <CheckCheck size={16} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{t('readAll')}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                type="button"
                size="icon"
                data-inbox-remove-read
                aria-label={t('removeAll')}
                aria-busy={bulkRuns && bulk?.action === 'remove'}
                disabled={bulkRuns || !hasReadMessages}
                onClick={() => runBulkAction('remove')}
              >
                <ListX size={16} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>{t('removeAll')}</TooltipContent>
        </Tooltip>
      </fieldset>
    </TooltipProvider>
  )
  // A long action's progress. The live region stays in the page, empty and
  // without height while nothing runs, so a screen reader hears each step.
  const bulkProgress = (
    <p
      data-inbox-progress
      role="status"
      aria-live="polite"
      className="inbox-bulk-progress m-0 mb-2 min-w-0 text-right text-sm text-text-2 empty:mb-0"
    >
      {bulk?.long && bulk.state === 'running' ? bulkProgressText(bulk) : ''}
    </p>
  )

  /* What the pane shows is the task the ADDRESS names — `openIssue`, which
     is also what `/app/<org>/inbox/tasks/<task>` restores. So a row click, a deep
     link, Back, and following a subtask inside the pane are all one thing,
     and a reload lands where you were reading. A task the workspace does not
     hold opens by a reference with its organization (lib/taskReference.ts),
     and the window shows it from the server, or says it loads, can't be
     opened, or couldn't be opened. */
  const paneId = openIssue ?? null
  // one key while the pane is on the same task, so neither a reference
  // turning into its handle nor a change of the home organization, which
  // moves handles, remounts the pane's window
  const paneKey = useTaskKey(paneId)
  /* The pane is the discussion alone — no details column fits beside a 380px
     message list — so the header offers a way to the rest of it: the SAME
     window, floating, over the inbox. It holds no task of its own, which is
     the point: it is a second frame on the pane's task, so navigating inside
     it moves the pane too and closing it puts you back where you were. */
  const [poppedOut, setPoppedOut] = useState(false)
  // A move with no task here ends it too, such as leaving the Inbox, which
  // stays loaded (components/KeptView): the next task opens in the pane.
  if (poppedOut && !openIssue) setPoppedOut(false)
  // Where the pop-out's unread part starts. It starts nowhere, since the
  // pane behind it showed this visit's New mark already, until a return to
  // a hidden page freezes the pane's mark again while the pop-out is open,
  // which the pop-out then shows too. That start is kept with the task it
  // was frozen for. A task followed from it inside the pop-out, which moves
  // the pane too, starts nowhere, so the pop-out never shows one task's
  // mark on another, and back on the first task it shows again.
  const [popUnread, setPopUnread] = useState<{ task: string | null; start: UnreadStart }>({
    task: null,
    start: NO_UNREAD,
  })
  const paneReturned = useCallback(
    (start: UnreadStart) => {
      if (poppedOut) setPopUnread({ task: paneId, start })
    },
    [poppedOut, paneId],
  )
  const popOut = () => {
    setPopUnread({ task: null, start: NO_UNREAD })
    setPoppedOut(true)
  }
  // the text typed in the pane and its pop-out, and in the pop-out alone,
  // so closing either asks first (DiscardPrompt)
  const taskScope = useContext(UnsentScopeContext)
  const popScope = useUnsentScope()
  const showTask = (handle: string | null) => openTask(handle || null)
  const closeTask = () => {
    setPoppedOut(false)
    openTask(null)
  }
  // A kept Inbox shown again (components/KeptView) stays where it was: the
  // place goes back only when the pane closed since this last ran.
  const restoredFor = useRef<string | null>(null)
  useEffect(() => {
    const at = `${mobile}\n${!!paneId}`
    if (restoredFor.current === at) return
    restoredFor.current = at
    if (mobile && !paneId && listScrollRef.current) {
      listScrollRef.current.scrollTop = queueScrollTop.current
    }
  }, [mobile, !!paneId])

  // Escape leaves the inbox (Settings/Archive parity) — but only once the
  // pane is clear, innermost first. Anything that owns Escape — popovers, the
  // sort menu, a non-empty search field, a dirty composer, the mention
  // picker, the row menu — consumes it before it reaches window; an open task
  // window closes ITSELF on the same keypress, so this handler must not also
  // exit while one is up.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (paneId) return // the task window has it, and closes on it
      onExit?.()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onExit, paneId, openTask])

  // the lit row is the one whose organization and task the pane holds, by
  // uuid alone while the pane's reference names no organization yet
  const facts = taskFacts(paneId)
  const lit = (row: InboxRowVM) =>
    !!facts?.uuid && facts.uuid === row.uuid && (!facts.org || facts.org === row.org)
  // the pane's row's key, also while the page does not show it
  const paneRow = facts?.uuid
    ? facts.org
      ? inboxMarkKey(facts.org, facts.uuid)
      : (rows.find(lit)?.key ?? null)
    : null
  const select = (row: InboxRowVM) =>
    closeOrAsk([!sameTask(rowTask(row), openIssue) && taskScope], () => selectNow(row))
  // A press only opens the row's task. The pane's window freezes where the
  // unread part starts from the task's inbox item and then reads the whole
  // item, as any task window does, and that read's mark turns the row read
  // (P.inboxMarks). A snoozed row's item is not read, as it is a reminder
  // that returns unread (P.readOnOpen).
  const selectNow = (row: InboxRowVM) => {
    queueScrollTop.current = listScrollRef.current?.scrollTop || 0
    paneRows.current = { id: row.key, ids: rows.map((x) => x.key) }
    showTask(rowTask(row))
  }
  const filterCount = (unreadOnly ? 1 : 0) + (showSnoozed ? 1 : 0) + kinds.length
  const toggleKind = (k: InboxKind) =>
    setKinds((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]))
  const perm = notificationPermission()

  /* Focus a row took with it. The pane's Archive or delete window takes
     the pane's task away with its row, and the row menu's Remove and Snooze
     take their row; the pane or the menu then closes with focus nowhere.
     Focus goes to the row's open button, else to the row that followed it
     in the list as it showed, else to the one before, else to the first
     row listed, else to the search field, or on a phone, which has none,
     to the empty list's line. The menu's Mark all as read and Remove all
     read start at the first row, and the toolbar's at their own button.
     Focus that went elsewhere stays there. */
  useLayoutEffect(() => {
    if (!paneRow) return
    const ids = rows.map((row) => row.key)
    if (ids.includes(paneRow)) paneRows.current = { id: paneRow, ids }
    else if (paneRows.current?.id !== paneRow) paneRows.current = { id: paneRow, ids: [paneRow] }
  })
  /** Whether the Inbox shows and focus is nowhere, so it can take focus. */
  const focusFree = () => {
    const list = listScrollRef.current
    const active = document.activeElement
    if (!list || list.closest(OUT_OF_USE)) return false
    return !active || active === document.body || !active.isConnected
  }
  // a focus move that found nothing to take focus yet, as a phone's list
  // whose last row left before its page answered with the empty line,
  // which the next renders try again while focus stays nowhere
  const focusLater = useRef<ListedRows | null>(null)
  /** Gives focus to `rows.id`'s row or what took its place, while focus is
      nowhere and the Inbox shows. */
  const focusRowAfter = (listed: ListedRows) => {
    focusLater.current = null
    const list = listScrollRef.current
    if (!list || !focusFree()) return
    const { id, ids } = listed
    const at = id === null ? -1 : ids.indexOf(id)
    const order =
      id === null ? [] : [id, ...ids.slice(at + 1), ...ids.slice(0, Math.max(at, 0)).reverse()]
    const shown = [
      ...(list.closest('[data-inbox-list]') ?? list).querySelectorAll<HTMLElement>(
        '[data-message-key]',
      ),
    ]
    const byKey = new Map(shown.map((row) => [row.dataset.messageKey, row]))
    const row = order.map((item) => byKey.get(item)).find(Boolean) ?? shown[0]
    const target =
      row?.querySelector<HTMLElement>('.inbox-message-open') ??
      searchRef.current ??
      list.querySelector<HTMLElement>('[data-inbox-empty]')
    if (target) restoreFocus(target)
    else focusLater.current = listed
  }
  useEffect(() => {
    const listed = focusLater.current
    if (listed) focusRowAfter(listed)
  })
  // Effects, not layout effects: a phone's task window, which is modal,
  // releases the list it made inert, and gives focus back where it can, in
  // its own effect's cleanup, which runs before these.
  const paneOpen = !!paneId
  const paneWas = useRef(paneOpen)
  useEffect(() => {
    const was = paneWas.current
    paneWas.current = paneOpen
    const rows = paneRows.current
    if (!was || paneOpen || !rows) return
    paneRows.current = null
    focusRowAfter(rows)
  }, [paneOpen])
  useEffect(() => {
    const rows = menuRows.current
    if (menu || !rows) return
    menuRows.current = null
    focusRowAfter(rows)
  }, [menu])
  /** Gives focus back after a bulk action pressed on `from`: to the
      toolbar button when it is enabled again, else to the first row. */
  const focusAfterBulk = (from: BulkAction | 'menu') => {
    const button =
      from === 'menu'
        ? null
        : listScrollRef.current
            ?.closest('[data-inbox]')
            ?.querySelector<HTMLElement>(
              from === 'read' ? '[data-inbox-mark-all-read]' : '[data-inbox-remove-read]',
            )
    if (button && !button.matches(':disabled') && focusFree()) restoreFocus(button)
    else focusRowAfter({ id: null, ids: [] })
  }
  // A toolbar button disables itself while its action runs, and a browser
  // takes focus from a disabled button. Once the action ends, focus goes
  // back to the button when it is enabled again, else to the first row.
  // From the row menu, focus goes to the first row still listed once the
  // action's paint shows. The notice's close gives focus back itself.
  const bulkState = bulk?.state
  const bulkWas = useRef(bulkState)
  const undoRef = useCallback((buttons: HTMLDivElement | null) => {
    if (!buttons) return
    return () => {
      if (buttons.contains(document.activeElement))
        (
          actionsRef.current ??
          buttons.closest('[data-inbox]')?.querySelector<HTMLElement>('[data-inbox-filter]')
        )?.focus()
    }
  }, [])
  useEffect(() => {
    const was = bulkWas.current
    bulkWas.current = bulkState
    const from = bulkFrom.current
    if (!from || was === 'notice') return
    if (bulkState === 'running' && from === 'menu') focusRowAfter({ id: null, ids: [] })
    if (bulkRuns) return
    bulkFrom.current = null
    focusAfterBulk(from)
  }, [bulkState])
  // The notice opens only in a shown Inbox (P.hostInboxNotice). A kept
  // Inbox that hides, or one let go, ends a notice that waits or would
  // open, and sends nothing. Before it opens, the row menu closes, and a
  // notice that would open over a field the person types in does not: the
  // action ends as Cancel ends it.
  useEffect(
    () =>
      P.hostInboxNotice({
        prepare: () => {
          if (typesText(document.activeElement)) return false
          setMenu(null)
          return true
        },
      }),
    [],
  )
  // what a kept Inbox held before it hid (components/KeptView) moves no
  // focus once it shows again
  useEffect(
    () => () => {
      paneRows.current = null
      menuRows.current = null
      bulkFrom.current = null
    },
    [],
  )

  const openMenu = (e: React.MouseEvent, row?: InboxRowVM) => {
    e.preventDefault()
    e.stopPropagation()
    const opener = e.currentTarget
    // a click of the Message actions button opens the menu from the button,
    // as a click from the keyboard carries no pointer place
    const atPointer = e.type === 'contextmenu'
    const r = opener.getBoundingClientRect()
    setMenu({
      x: atPointer ? e.clientX : r.right,
      y: atPointer ? e.clientY : r.bottom,
      atPointer,
      row: row ?? null,
      opener,
    })
    setSnoozeFor({ hours: 1, days: 1, weeks: 1 })
  }
  /** Runs `fn` on the row the menu opened on, as it showed then, and
      closes the menu, giving focus back to the row or to what took its
      place (focusRowAfter), unless `fn` `leaves` the Inbox. */
  const runOnItem = (fn: (row: InboxRowVM) => void, leaves = false) => {
    const row = menu?.row
    if (row) {
      if (!leaves) menuRows.current = { id: row.key, ids: rows.map((x) => x.key) }
      fn(row)
    }
    setMenu(null)
  }
  const menuRow = menu?.row ?? null
  const menuBoard = menuRow ? menuRow.project.id : undefined

  return (
    <div
      data-inbox
      data-inbox-mobile-detail={mobile && paneId ? '' : undefined}
      className="inbox-layout animate-in fade-in"
    >
      {/* left: the message list */}
      {/* The frame fits a short queue; only the rows scroll when it reaches
          the viewport limit, keeping the filters and rounded edges intact. */}
      <section data-inbox-list className="inbox-message-list">
        {mobile && (
          <div className="inbox-list-controls [padding:20px_20px_0] [flex-shrink:0]">
            <fieldset
              className="inbox-mobile-filters m-0 border-0 p-0"
              aria-label={t('inboxMessages')}
            >
              <Seg
                menu
                fit
                value={
                  unreadOnly && !kinds.length
                    ? 'unread'
                    : !unreadOnly && kinds.length === 1 && kinds[0] === 'mention'
                      ? 'mentions'
                      : !unreadOnly && !kinds.length
                        ? 'all'
                        : undefined
                }
                onChange={(value) => {
                  setUnreadOnly(value === 'unread')
                  setKinds(value === 'mentions' ? ['mention'] : [])
                }}
                options={[
                  { value: 'unread', label: t('unread') },
                  { value: 'mentions', label: t('mention') },
                  { value: 'all', label: t('all') },
                ]}
              />
            </fieldset>
            <div className="inbox-options-row flex flex-wrap items-center gap-2 mb-2">
              <Popover
                width={240}
                button={(toggle) => (
                  <Button
                    type="button"
                    data-inbox-filter
                    aria-label={t('filtersOrder')}
                    variant="quiet"
                    data-on={filterCount ? '' : undefined}
                    onClick={toggle}
                    className="menu-control h-control w-16"
                  >
                    <Icon name="filter" size={16} />
                    {filterCount > 0 && <span className="font-semibold">({filterCount})</span>}
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem
                      data-inbox-sort="newest"
                      active={sort === 'new'}
                      onClick={() => setSort('new')}
                    >
                      {t('newest')}
                    </MenuItem>
                    <MenuItem
                      data-inbox-sort="oldest"
                      active={sort === 'old'}
                      onClick={() => setSort('old')}
                    >
                      {t('oldest')}
                    </MenuItem>
                    <MenuDivider />
                    <MenuItem active={unreadOnly} onClick={() => setUnreadOnly((v) => !v)}>
                      <Icon name="dot" size={13} />
                      {t('unread')}
                    </MenuItem>
                    <MenuItem
                      data-inbox-show-snoozed
                      active={showSnoozed}
                      onClick={() => setShowSnoozed((v) => !v)}
                    >
                      <Icon name="clockFading" size={13} />
                      <span className="whitespace-normal">{t('showSnoozed')}</span>
                    </MenuItem>
                    <MenuDivider />
                    {(Object.keys(KIND_LABELS) as InboxKind[]).map((k) => (
                      <MenuItem
                        key={k}
                        data-inbox-kind={k}
                        active={kinds.includes(k)}
                        onClick={() => toggleKind(k)}
                      >
                        <Icon name={KIND_ICONS[k]} size={13} />
                        {KIND_LABELS[k]}
                      </MenuItem>
                    ))}
                    {perm === 'default' && (
                      <>
                        <MenuDivider />
                        <MenuItem
                          data-inbox-enable-notify
                          onClick={() => {
                            close()
                            void requestNotificationPermission().then(() => setNoteN((n) => n + 1))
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
            </div>
            {bulkActionButtons}
            {bulkProgress}
          </div>
        )}
        {!mobile && (
          <InboxToolbar
            choices={choices}
            save={canSave ? saveChoices : undefined}
            search={search}
            setSearch={setSearch}
            searchRef={searchRef}
            actionsRef={actionsRef}
            counts={counts}
            run={(action) => {
              if (counts?.[action]) void P.actOnDisplayed(action, shownRows())
            }}
            enable={
              perm === 'default'
                ? () => {
                    void requestNotificationPermission().then(() => setNoteN((n) => n + 1))
                  }
                : undefined
            }
          />
        )}
        {!mobile && bulkProgress}
        {filtersFailed && (
          <div className="flex items-center justify-between gap-2 px-4 pt-3 text-sm" role="status">
            {t('filterFailed')}
            <Button
              type="button"
              variant="quiet"
              onClick={() => {
                searchRef.current?.focus()
                appearance.retryPreferences()
              }}
            >
              {t('tryAgain')}
            </Button>
          </div>
        )}
        {bulk?.state === 'undo' && (
          <div ref={undoRef} className="inbox-undo flex flex-wrap items-center gap-2" role="status">
            <span className="flex-1">
              {t(bulk.action === 'read' ? 'undoRead' : 'undoRemove', {
                total: bulk.displayed ?? '',
              })}
            </span>
            <Button
              type="button"
              variant="ghost"
              data-inbox-undo
              onClick={() => {
                P.finishDisplayed(false)
                actionsRef.current?.focus()
              }}
            >
              {t('undo')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              data-inbox-save
              onClick={() => {
                P.finishDisplayed(true)
                actionsRef.current?.focus()
              }}
            >
              {t('saveNow')}
            </Button>
          </div>
        )}
        <div
          ref={listScrollRef}
          className="inbox-list-scroll"
          data-inbox-page-state={
            filtersFailed && !hasChoices ? 'failed' : noKinds ? 'ready' : state
          }
          data-inbox-page-saved={
            page.current &&
            page.phase === 'ready' &&
            !notes.length &&
            ![...marks.values()].some((mark) => !mark.settled)
              ? ''
              : undefined
          }
          aria-busy={
            (!filtersFailed &&
              !noKinds &&
              (state === 'loading' || state === 'refreshing' || page.moving !== null)) ||
            undefined
          }
          onContextMenu={mobile ? (e) => openMenu(e) : undefined}
        >
          {notes.map((note) => (
            <p
              key={note.key}
              data-inbox-note={note.key}
              className="m-0 [padding:10px] [font-size:var(--fs-sm)] [color:var(--text-2)]"
            >
              {note.text}
            </p>
          ))}
          {rows.map((row) => (
            <MessageRow
              key={row.key}
              ref={focusOnRemoval}
              row={row}
              selected={lit(row)}
              menuOpen={menu?.row?.key === row.key}
              onSelect={select}
              onMenu={openMenu}
            />
          ))}
          {!showFailure && pageFooter}
        </div>
        {showFailure && pageFooter}
        {!mobile && (
          <div className="inbox-snoozed">
            <Button
              type="button"
              ref={toggleRef}
              variant="ghost"
              data-inbox-snoozed
              aria-expanded={expanded}
              onClick={() => {
                setNow(Date.now())
                setExpanded(!expanded)
              }}
            >
              {t('snoozed')}
              <span className="ml-auto tabular-nums">{reminderCount}</span>
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </Button>
            {expanded && (
              <div data-snoozed-list ref={remindersRef}>
                {reminders.phase !== 'held' && reminders.answer && (
                  <>
                    {reminders.answer.not_ready.length > 0 && (
                      <p>{notReadyLine(reminders.answer, orgName)}</p>
                    )}
                    {reminders.answer.unchecked && <p>{t('unchecked')}</p>}
                  </>
                )}
                {sleeping.map((row) => (
                  <MessageRow
                    key={row.key}
                    ref={focusOnRemoval}
                    row={row}
                    reminderAt={now}
                    selected={lit(row)}
                    menuOpen={menu?.row?.key === row.key}
                    onSelect={select}
                    onMenu={openMenu}
                  />
                ))}
                <PageFold
                  page={reminders}
                  end={pageEnd(reminders, false)}
                  hook="snoozed-page"
                  words={inboxWords(reminders.answer, {
                    order: 'newest',
                    search: false,
                    filtered: false,
                    empty: t('noSnoozed'),
                    timeOf: (iso) => fmtDateTime(new Date(iso)),
                  })}
                  held={(answer) => heldLine(answer, orgName)}
                  tooLong={false}
                  focus={moveReminders}
                  retryRef={focusOnRemoval}
                />
              </div>
            )}
          </div>
        )}
      </section>

      {/* right: the task window itself, filling the pane, for every task the
          pane opens: it says itself when the task loads, can't be opened or
          couldn't be opened. Keyed on the task so switching rows remounts
          it, the same reset an in-place issue swap does inside the floating
          window, and the only thing that re-freezes the New mark for the
          item just clicked. The key is the task's (useTaskKey), not the
          string that names it, so a reference that turns into its handle,
          or a handle a change of the home organization moves, keeps it. */}
      <div className={`inbox-detail-frame${paneId ? '' : ' inbox-detail-frame--note'}`}>
        {paneId ? (
          <IssueDetail
            embedded
            modalActive={!poppedOut}
            key={paneKey}
            issueId={paneId}
            onClose={closeTask}
            closeLabel={t('backInbox')}
            onOpen={showTask}
            onPlanOnRoadmap={onPlanOnRoadmap}
            onPopOut={popOut}
            onReturnUnread={paneReturned}
            onShowOnBoard={showOnBoard}
          />
        ) : (
          <PaneNote>
            <Icon name="mail" size={26} color="var(--text-3)" className="[margin:0_auto_8px]" />
            <div>{t('noSelection')}</div>
          </PaneNote>
        )}
      </div>

      {/* AnchoredPop owns Escape in the capture phase, so dismissing the menu
          can't also exit the inbox. */}
      {menu && (
        <AnchoredPop
          x={menu.x}
          y={menu.y}
          width={280}
          align={menu.atPointer ? 'left' : 'right'}
          gap={menu.atPointer ? 10 : 6}
          opener={menu.opener}
          atPointer={menu.atPointer}
          onClose={() => setMenu(null)}
        >
          <div data-msg-menu className="[padding:5px]">
            {menuRow && (
              <>
                {/* opening the task is what a plain click does now, so the menu
                offers the one place the pane can't reach: the board it sits
                on, for every row with a project, which opens as any scope
                does and says so where the person cannot open it */}
                {menuBoard && (
                  <MenuItem
                    data-msg-menu-board
                    onClick={() =>
                      runOnItem((row) => showOnBoard(row.project.id, rowTask(row)), true)
                    }
                  >
                    <Icon name="board" size={13} />
                    <span className="whitespace-normal">{OPEN_TASK_ON_BOARD()}</span>
                  </MenuItem>
                )}
                <MenuItem
                  data-msg-menu-read={menuRow.read ? 'unread' : 'read'}
                  onClick={() =>
                    runOnItem((row) =>
                      row.read
                        ? P.unreadItem({ org: row.org, task: row.uuid, through: row.through })
                        : P.readItem({ org: row.org, task: row.uuid, through: row.through }),
                    )
                  }
                >
                  <Icon name={menuRow.read ? 'dot' : 'check'} size={13} />
                  <span className="whitespace-normal">
                    {menuRow.read ? t('markUnread') : t('markRead')}
                  </span>
                </MenuItem>
                <MenuItem
                  data-msg-menu-remove
                  onClick={() =>
                    runOnItem((row) => {
                      P.removeItem({ org: row.org, task: row.uuid, through: row.through })
                      if (lit(row)) closeTask() // its pane just went away
                    })
                  }
                >
                  <Icon name="trash" size={13} />
                  <span className="whitespace-normal">{t('removeNotification')}</span>
                </MenuItem>
                {mobile && <MenuDivider />}
              </>
            )}
            {mobile && (
              <>
                <MenuItem
                  data-msg-menu-mark-all-read
                  disabled={bulkRuns || !hasUnreadMessages}
                  onClick={() => runBulkAction('read')}
                >
                  <CheckCheck size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="whitespace-normal">{t('readAll')}</span>
                </MenuItem>
                <MenuItem
                  data-msg-menu-remove-read
                  disabled={bulkRuns || !hasReadMessages}
                  onClick={() => runBulkAction('remove')}
                >
                  <ListX size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="whitespace-normal">{t('removeAll')}</span>
                </MenuItem>
              </>
            )}
            {/* last: put the item to sleep, or wake it early. Its own section
                because it is neither a read state nor a removal. */}
            {menuRow && (
              <>
                <MenuDivider />
                <div
                  data-msg-menu-snooze
                  className="[font-size:var(--fs-xs)] [color:var(--text-2)] [padding:6px_8px_2px]"
                >
                  {t('snooze')}
                </div>
                {menuRow.snoozedUntil !== null ? (
                  <MenuItem
                    data-msg-menu-unsnooze
                    onClick={() =>
                      runOnItem((row) =>
                        P.snoozeItem({ org: row.org, task: row.uuid, through: row.through }, null),
                      )
                    }
                  >
                    <Icon name="rotateCcw" size={13} />
                    <span className="whitespace-normal">{t('unsnooze')}</span>
                    <div className="[flex:1]" />
                    <span className="[font-size:var(--fs-xs)] [color:var(--text-2)] !font-mono">
                      {t('snoozedUntil', { time: fmtSnoozeUntil(menuRow.snoozedUntil) })}
                    </span>
                  </MenuItem>
                ) : (
                  (['hours', 'days', 'weeks'] as const).map((unit) => (
                    <SnoozeRow
                      key={unit}
                      unit={unit}
                      count={snoozeFor[unit]}
                      onCount={(n) => setSnoozeFor((cur) => ({ ...cur, [unit]: n }))}
                      onSnooze={(until) =>
                        runOnItem((row) => {
                          if (lit(row)) closeTask() // it just left the list
                          P.snoozeItem(
                            { org: row.org, task: row.uuid, through: row.through },
                            until,
                          )
                        })
                      }
                    />
                  ))
                )}
              </>
            )}
          </div>
        </AnchoredPop>
      )}

      {/* The keep-open notice of a bulk action that takes more than one
          round (P.answerInboxNotice). Cancel sends nothing. It renders
          only while it asks, so it closes at once, without a fade: a
          fading notice would still hold focus as the action goes on, and
          lose the words of what it asked. */}
      <AlertDialog
        open={bulk?.state === 'notice'}
        onOpenChange={(open) => {
          if (!open) P.answerInboxNotice(false)
        }}
      >
        {bulk?.state === 'notice' && (
          <AlertDialogContent
            data-inbox-notice
            onCloseAutoFocus={(event) => {
              // back to what opened it after Cancel, or once the action
              // ended; while it runs, the toolbar's button stays disabled
              event.preventDefault()
              if (bulk.displayed !== undefined) {
                actionsRef.current?.focus()
                return
              }
              const from = bulkFrom.current
              if (!from) return
              if (!bulkBusy(P.inboxBulk)) {
                bulkFrom.current = null
                focusAfterBulk(from)
              } else if (from === 'menu') focusRowAfter({ id: null, ids: [] })
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{t('keepTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{bulkNoticeText(bulk)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-wrap">
              <AlertDialogCancel data-inbox-notice-cancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-inbox-notice-confirm
                className="max-w-full h-auto! min-h-control whitespace-normal!"
                onClick={() => P.answerInboxNotice(true)}
              >
                {bulk.displayed !== undefined
                  ? bulk.action === 'read'
                    ? t('markRead')
                    : t('remove')
                  : bulkName(bulk.action)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>

      {/* The popped-out window: the same component, floating, on the same task
          the pane holds — so `holdThread` keeps it off the store's one comment
          cache, which the pane behind it still owns and would otherwise have
          released out from under itself when this closed. `onOpen` is the
          PANE's, so following a subtask in here moves both and there is never
          a second task to come back to, also to a related task the workspace
          does not hold, which both show from its reference. */}
      {paneId && poppedOut && (
        <UnsentScopeContext.Provider value={popScope}>
          <IssueDetail
            issueId={paneId}
            holdThread
            // the pane behind it showed this visit's New mark already,
            // until a return froze it again on this task
            unread={sameTask(popUnread.task, paneId) ? popUnread.start : NO_UNREAD}
            onPopOut={undefined} // this IS the pop-out
            onShowOnBoard={showOnBoard}
            onClose={() => closeOrAsk([popScope], () => setPoppedOut(false))}
            onOpen={showTask}
            onPlanOnRoadmap={onPlanOnRoadmap}
          />
        </UnsentScopeContext.Provider>
      )}
    </div>
  )
}
