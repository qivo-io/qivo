/* Roadmap owns the timeline window, folds, planning sessions and dependency
   corrections. Drag previews commit on release; grid epochs reject stale dates.
   TimelineMarks renders tasks/milestones, WindowControls edits the viewport,
   and PlanCard shows workload while ResourceStrip shares the same week grid.
   Which tasks it shows, their headings' Remaining, the arrows and Auto-move's
   inputs come from the server's Roadmap reads (roadmap/useRoadmapView.ts),
   less the Done tasks while the person's Hide Done in Roadmap is on
   (Settings › Appearance, lib/roadmapVisibility.ts withoutDone), and Team
   utilization and the
   planning panel read people's loads from the owner-load cache. Its
   milestone flags come from the server's range read for the weeks on
   screen (roadmap/useRoadmapMilestones.ts), never from the workspace's
   milestones. In a project or sub-project they sit in the header, and in
   My view each sits on its own project's track row. */
import type React from 'react'
import {
  memo,
  useCallback,
  useContext as useContextR,
  useEffect as useEffectR,
  useLayoutEffect as useLayoutEffectR,
  useMemo as useMemoR,
  useRef as useRefR,
  useState as useStateR,
} from 'react'
import { Button } from '@/components/ui/button'
import { HoverTooltip } from '@/components/ui/tooltip'
import { closeQuestion, currentQuestion } from '@/lib/discardQuestion'
import { focusAround } from '@/lib/focusWhenGone'
import { UnsentScopeContext } from '@/lib/leaveGuard'
import { REVEAL_MS } from '@/lib/reveal'
import {
  BACKLOG_HIDDEN,
  DONE_WITHOUT_DATES,
  doneWithoutDates,
  hideDoneSetting,
  hidesBacklog,
  isRoadmapTaskVisible,
  TURN_OFF_HIDE_DONE,
  withoutDone,
} from '@/lib/roadmapVisibility'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { useLatest } from '@/lib/useLatest'
import { useMobile } from '@/lib/useMobile'
import { useViewVisibility } from '@/lib/viewVisibility'
import type { PlannedTask } from '../../convex/lib/roadmap'
import { menuControl } from '../components/ground'
import { MenuLabel } from '../components/MenuLabel'
import { NoProjects } from '../components/NoProjects'
import { EmptyState, Icon } from '../components/qivo'
import { RoadmapUndo } from '../components/RoadmapUndo'
import { useHolds } from '../components/useHolds'
import { sortName, usePeople } from '../components/usePeople'
import { useProjects } from '../components/useProjects'
import { WorkspaceToolbar } from '../components/WorkspaceShell'
import { useAppearance } from '../lib/appearanceContext'
import { isoToWeek, monthStartWeeks, winWeeks } from '../lib/dates'
import { isIssueGroup } from '../lib/issueGroups'
import { type AutoMove, autoMoveTitle } from '../lib/schedule'
import { captureWeekDates, restoreWeekDates } from '../lib/weekDrafts'
import { autoFitEndWeek, type FitTask, type LoadItem, plannableHoursOf } from '../lib/workload'
import {
  AGENDA_MILESTONE_SLOTS,
  type IssueFilters,
  type IssueVM,
  type MilestoneVM,
  P,
  type ProjectFacts,
  ROADMAP_SLOT,
  type ScopeInfo,
} from '../store/planner'
import { planItemsOf } from '../store/viewDelay'
import { capacityOf, hoursLoading } from './capacity'
import { LandscapeRoadmap } from './LandscapeRoadmap'
import { MobileRoadmap } from './MobileRoadmap'
import { ResourceStrip, type TeamPerson } from './Resources'
import { STRIP_HEAD_H, stripHeight } from './resourcesLayout'
import { autoMoveKey, autoMoveMoves, autoMoveTasks } from './roadmap/autoMoveInputs'
import { type ChunkMemory, type LaidRow, stableChunks } from './roadmap/chunks'
import {
  type FlagView,
  flagBandHeight,
  flagLanesIn,
  layoutFlags,
  layoutTrackFlags,
  TRACK_FLAGS_H,
} from './roadmap/flagLanes'
import { GRID_X, GUTTER_W, HEAD_STICK, LABEL_W, ROW_H, SUB_STICK } from './roadmap/layout'
import { PlanCard, type PlanSession } from './roadmap/PlanCard'
import { DoneHiddenNote, RoadmapNote } from './roadmap/RoadmapNote'
import { RoadmapOptions } from './roadmap/RoadmapOptions'
import type { RoadmapPlan } from './roadmap/roadmapArgs'
import { type MarkerState, markerLine, markerProjects } from './roadmap/roadmapMilestones'
import { createRowObserver } from './roadmap/rowObserver'
import { FlagBand, MilestoneFlag, type RevealEdge } from './roadmap/TimelineMarks'
import { TimelineRow } from './roadmap/TimelineRow'
import { useRoadmapMilestones } from './roadmap/useRoadmapMilestones'
import {
  arrowsMissing,
  autoMoveUnavailable,
  cannotPlanReason,
  type RoadmapView,
  useRoadmapView,
} from './roadmap/useRoadmapView'
import { WeekLines } from './roadmap/WeekLines'
import { type WinAnchor, WinMenu, WinMenuButton, WinRangePicker } from './roadmap/WindowControls'
import { useScopeMilestones } from './useScopeMilestones'
import '../styles/mobile-views.css'
import './Roadmap.css'

type DateSpan = ReturnType<typeof captureWeekDates>
const NO_DATES: readonly DateSpan[] = []
const datesKey = (span: DateSpan) => `${span.start}|${span.end}`
const sameDates = (a: DateSpan, b: DateSpan) => a.start === b.start && a.end === b.end
const sessionGave = (dates: readonly DateSpan[], span: DateSpan) =>
  dates.some((sent) => sameDates(sent, span))

/* A failed highlight can release the only row for an open session.
   Keep its leave question and let the server check the last dates sent
   if the person discards before the row returns. */
function restorableDates(s: PlanSession, task: IssueVM | undefined, dates: readonly DateSpan[]) {
  if (task && isIssueGroup(task)) return null
  const now = task ? task.planDates : dates.at(-1)
  return now && !sameDates(now, s.orig) && sessionGave(dates, now) ? now : null
}

/** The facts a track shows under a heading while the project cache has
    not answered for its project (store/scopeGroups.ts): it says it is
    loading, never a wrong name, and keeps its rows. */
const loadingTrack = (id: string): ProjectFacts => ({
  id,
  org: '',
  name: 'Loading…',
  num: 0,
  parent: undefined,
  type: 'meta',
  trackDelay: true,
  lead: undefined,
  reviewHours: undefined,
})

const BASE_WEEK_W = 36
// Below this width the grid scrolls; wider weeks fill the selected window.
const MIN_WEEK_W = 24

// Week labels and, in a project or sub-project, milestone flags share a
// header above the task grid. The flag band under the week numbers is two
// rows of flags tall, and taller when milestones need more rows
// (roadmap/flagLanes.ts), up to what the panel leaves after its smallest
// share of task rows and Team. My view has no flag band, as its flags sit
// on their projects' track rows.
const HEAD_PAD_T = 6 // breathing room above the week numbers
const WEEK_BAND_H = 33 // calendar week number over the week's first workday

/* The timeline panel keeps its Task/week header above the task scrollport.
   Header, tasks and Team share a horizontal origin, while only task rows
   participate in the timeline's vertical scrolling. */
const CANVAS_PAD_X = 20
const CANVAS_PAD_B = 24
/* Mirrors --panel-gap in tokens.css. Team's height budget subtracts the gap
   above Team, so the budget and that gap read this number, on phones too.
   Keep it equal to the token. */
const PANEL_GAP = 8

/** A request to show a task on the Roadmap, from its window's Plan on
    roadmap (focusPlan) or Team sync's jump (revealTask): its handle, a
    nonce, the key a sentence names it by, and what its source knows of it,
    its uuid, sub-project and weeks, so the Roadmap pans to it and asks the
    server to keep it before it looks it up. A task without subtasks can
    send its status, and a reveal can say whether the task counts as Done
    (lib/reveal.ts RevealRequest). */
export type RoadmapRequest = {
  id: string
  n: number
  key?: string
  uuid?: string
  project?: string
  start?: number | null
  end?: number | null
  status?: string
  done?: boolean
}

/** A request the Roadmap takes and waits to resolve against an answer:
    planning or a read-only reveal. */
type PendingRequest = RoadmapRequest & { kind: 'plan' | 'reveal' }

/* No request of either kind. */
const NO_REQUESTS = { plan: null, reveal: null }

/** Why Auto-move is off once the visit's undo history is cleared, which
    takes its moves as one step (P.batchRoadmapChanges), and how to get it
    back, as Undo says (components/RoadmapUndo.tsx). */
const AUTO_MOVE_NO_HISTORY =
  'Auto-move is unavailable while undo history is cleared. Leave Roadmap and return to use it again.'

/** The Roadmap's own root, which names its state and its milestone flags'
    for drives, tests and the benchmark (data-roadmap-root,
    data-roadmap-state, data-roadmap-milestones) and is busy while it waits
    for an answer. */
function RoadmapRoot({
  view,
  milestones,
  children,
}: {
  view: RoadmapView
  milestones: MarkerState
  children: React.ReactNode
}) {
  return (
    <div
      data-roadmap-root
      data-roadmap-state={view.state}
      data-roadmap-milestones={milestones}
      aria-busy={view.busy || undefined}
      // the root lays nothing out: the timeline, the landscape portal and the
      // phone's agenda keep the places they had in the page
      className="[display:contents]"
    >
      {children}
    </div>
  )
}

/** Whether Auto-fit places task `it`'s end: a task without subtasks, with
    an owner and hours left, that is not Done, as a Done task's dates are
    a record of when the work happened. */
const autoFits = (it: IssueVM) => !!it.owner && !P.isGroup(it) && !P.isDone(it) && it.remaining > 0

const fitTask = (it: IssueVM, start: number): FitTask => ({
  issueUuid: it.uuid,
  start,
  remaining: it.remaining,
  remainingSet: it.remainingSet,
  paused: it.paused,
})

/** Whether task `it` has a subtask the views hold that is In Progress, In
    Review or Done. */
const subtasksStarted = (it: IssueVM) =>
  (it.children ?? []).some((id) => {
    const sub = P.anyTask(id)
    return !!sub && (sub.status === 'progress' || sub.status === 'review' || P.isDone(sub))
  })

/** A stretch of a track's task rows. It renders again only when `deps`
    changed or one of its rows did: another task, offset, height, bar or
    ring. `render` draws one row from the rows and deps it was given. */
const RowChunk = memo(
  function RowChunk({
    rows,
    render,
  }: {
    rows: LaidRow[]
    rings: Record<string, string>
    deps: readonly unknown[]
    render: (row: LaidRow) => React.ReactNode
  }) {
    return <>{rows.map(render)}</>
  },
  (a, b) =>
    a.deps.length === b.deps.length &&
    a.deps.every((value, i) => Object.is(value, b.deps[i])) &&
    a.rows.length === b.rows.length &&
    a.rows.every((x, i) => {
      const y = b.rows[i]
      return (
        x.row.kind === y.row.kind &&
        x.row.pid === y.row.pid &&
        x.row.proj === y.row.proj &&
        x.row.issue === y.row.issue &&
        x.top === y.top &&
        x.h === y.h &&
        x.start === y.start &&
        x.end === y.end &&
        x.stale === y.stale &&
        x.started === y.started &&
        (!x.row.issue || a.rings[x.row.issue.id] === b.rings[x.row.issue.id])
      )
    }),
)

function Roadmap({
  info,
  filters: rawFilters,
  actions,
  filterControls: renderFilterControls,
  focusPlan,
  onFocusConsumed,
  revealTask = null,
  onRevealConsumed,
}: {
  info: ScopeInfo
  filters: IssueFilters
  actions: Record<string, (...args: unknown[]) => void>
  filterControls: (mobile: boolean, timeline: boolean) => React.ReactNode
  /** Plan a task from its window: its handle, a nonce, the key the
      sentence names when the Roadmap does not show the task, and what its
      window knew of it (RoadmapRequest) */
  focusPlan: RoadmapRequest | null
  /** Gets the nonce of the request taken. */
  onFocusConsumed?: (n: number) => void
  /* Show a task without planning it (Team sync's Roadmap jump): like
     focusPlan, n a nonce. Its bar scrolls into view and wears the
     planning spotlight for a moment; no session, no card, nothing written. */
  revealTask?: RoadmapRequest | null
  onRevealConsumed?: (n: number) => void
}) {
  const phone = useMobile()
  useUpdateBlocker(P.roadmapUndo.count > 0)
  // Keep the phone layer after physical rotation crosses the desktop width.
  // A fresh desktop visit still gets the ordinary workspace timeline, and so
  // does a kept Roadmap shown again (components/KeptView): leaving it drops
  // the layer, which closes the landscape timeline as its unmount did.
  const [mobileLayout, setMobileLayout] = useStateR<'agenda' | 'timeline' | null>(null)
  const mobile = phone || mobileLayout !== null
  useEffectR(() => () => setMobileLayout(null), [])
  const filters = mobile ? { ...rawFilters, search: '' } : rawFilters
  const canvasPadX = mobile ? 12 : CANVAS_PAD_X
  const canvasPadB = mobile ? 12 : CANVAS_PAD_B
  const [mobileAgendaSection, setMobileAgendaSection] = useStateR<'milestones' | 'tasks'>(
    'milestones',
  )
  const [mobileTaskState, setMobileTaskState] = useStateR<'all' | 'planned' | 'unplanned'>('all')
  const returnToAgenda = useRefR(false)
  useEffectR(() => {
    if (mobileLayout !== 'agenda' || !returnToAgenda.current) return
    returnToAgenda.current = false
    document
      .querySelector<HTMLButtonElement>('.mobile-roadmap-open-timeline button')
      ?.focus({ preventScroll: true })
  }, [mobileLayout])
  // App makes its actions again every render; the rows keep one identity.
  // A task only the Roadmap's answer brings opens by a reference the task
  // window reads from the server (P.openTarget), as a Board card does
  const onOpenIssue = useLatest((id: string) => actions.openIssue(P.openTarget(id)))
  const onScope = useLatest(actions.setScope)
  const { visible } = useViewVisibility()
  // My view, the scope that names no project and narrows to my own tasks
  const mine = info.mine

  /* The active "Plan on roadmap" session (spotlight + card + auto-fit); a ref
     mirror lets commit() read it without a stale closure. It is declared this
     high because the rail's SHAPE now depends on which tasks pass the filters,
     and the session's own task is one of them (see `passes`). */
  const [session, setSession] = useStateR<PlanSession | null>(null)
  useUpdateBlocker(!!session)
  const sessionRef = useRefR<PlanSession | null>(null)
  /* The plan and reveal requests the Roadmap took and resolves once an
     answer on screen holds their task or says it cannot (`pending`), one
     of each kind, and the ones it resolved, which the effect below acts on
     once each (`resolved`). The task a plan request names goes with the
     Roadmap's read from the request on (`planAsk`), so the answer it
     waits for keeps the task past the filters until the request resolves. */
  type Requests<T> = { plan: T | null; reveal: T | null }
  const [pending, setPendingState] = useStateR<Requests<PendingRequest>>(NO_REQUESTS)
  /* The requests as the latest change left them. A request taken in the
     same commit as an older one resolves replaces it here before the
     render holds it, so the effect that resolves requests acts only on
     the one each slot still holds. */
  const pendingRef = useRefR<Requests<PendingRequest>>(NO_REQUESTS)
  const setPending = (next: Requests<PendingRequest>) => {
    pendingRef.current = next
    setPendingState(next)
  }
  const [resolved, setResolved] =
    useStateR<Requests<{ req: PendingRequest; id: string }>>(NO_REQUESTS)
  const acted = useRefR<Set<number>>(new Set())
  const [planAsk, setPlanAsk] = useStateR<PlannedTask | null>(null)
  const [revealed, setRevealed] = useStateR<{
    id: string
    n: number
    planned: PlannedTask | null
  } | null>(null)
  /* The planning session's task and the answers to its date changes, so
     Confirm says it was planned only once every change saved. */
  const plannedWrites = useRefR<{ id: string; writes: Promise<boolean>[] } | null>(null)
  const unsentPage = useContextR(UnsentScopeContext)
  /* An open question about the page names the planned dates it was asked
     over, and its Discard and Save act on the lease the page holds when
     they are pressed. When the two differ while a session is open, the
     question closes and the person stays: after another session took this
     one's place, after dates from outside the session ended the lease, or
     after a session began under a question about other text. A session
     the person ended is its own Confirm or Cancel, or the question's, and
     one the app ends closes the question where it ends it. `held` names
     the planned dates the page holds, or is empty. */
  const closePlannedQuestion = (held: string) => {
    const asked = currentQuestion()
    if (!unsentPage || !asked?.scopes.includes(unsentPage)) return
    if (asked.own.map((lease) => lease.what).join() !== held) closeQuestion()
  }
  /* The pairs of dates the task can have from its session, oldest first,
     so the Roadmap can tell them from dates the task got from outside the
     session (the planning lease): the last one the server accepted and
     those on their way after it. One the server accepts ends the ones
     before it, and one it refuses goes, which leaves the task with the
     pair before it or with the dates the session began from. As dates,
     since a week's index changes when the current week does. */
  const [sessionDates, setSessionDatesState] = useStateR(NO_DATES)
  const sessionDatesRef = useRefR(sessionDates)
  const setSessionDates = (dates: readonly DateSpan[]) => {
    sessionDatesRef.current = dates
    setSessionDatesState(dates)
  }
  /* Keeps the answer and the dates of a date write when it is of the
     session's task. */
  const noteSessionSend = (
    id: string,
    patch: { start: number; end: number },
    saved: Promise<boolean>,
  ) => {
    if (plannedWrites.current?.id !== id) return
    plannedWrites.current.writes.push(saved)
    const sent = captureWeekDates(patch)
    setSessionDates([...sessionDatesRef.current, sent])
    void saved.then((accepted) => {
      const all = sessionDatesRef.current
      const at = all.indexOf(sent)
      if (at >= 0) setSessionDates(accepted ? all.slice(at) : all.filter((other) => other !== sent))
    })
  }
  const sendDates = (id, patch) => noteSessionSend(id, patch, P.updateIssue(id, patch))
  const noteFit = (s: PlanSession, found: boolean) => {
    if (s.noFit === !found) return
    const next = { ...s, noFit: !found }
    sessionRef.current = next
    setSession(next)
  }
  sessionRef.current = session
  // the session ends when the Roadmap goes, and when it hides (a kept page,
  // components/KeptView), its dates as they were saved: leaving the page
  // leaves the planning, and the requests it had not resolved. The person's
  // move away asks first while the dates differ (the planning lease below)
  useEffectR(
    () => () => {
      sessionRef.current = null
      setSession(null)
      setPending(NO_REQUESTS)
      setResolved(NO_REQUESTS)
      setPlanAsk(null)
      setRevealed(null)
    },
    [],
  )
  const undoPlanning = () => {
    // A late workload reply must not re-apply auto-fit after Undo. Ending the
    // planning card also prevents Cancel from restoring its older baseline.
    sessionRef.current = null
    setSession(null)
    P.undoRoadmap()
  }
  /* ---------- view window (per-user, persisted) ----------
     TWO persisted windows, and they are different kinds of thing. `win` is
     where you are looking RIGHT NOW — written on every pan and every span
     pick, so it survives a reload the way a scroll position would if scroll
     positions were worth keeping. `winDefault` is where you WANT to be
     looking: the range ⟲ and `Default window` restore, and the one a person
     who has never panned opens on. It changes only when someone decides it
     should, from the menu's own row.

     It is per-user for the same reason the window itself is: a quarter is the
     right horizon for the person planning it and the wrong one for the person
     shipping this week, and neither of them is wrong. −2w … +6w stays as the
     value everybody starts from, not as the value everybody keeps. */
  // both read INSIDE the initializer, never in the render body: loadUI parses
  // localStorage on every call, and this component re-renders on every pan
  const [winDefault, setWinDefaultState] = useStateR(() =>
    P.sanitizeWin(P.loadUI().roadmapWinDefault),
  )
  // never panned? then open on your default rather than on the built-in —
  // otherwise the setting would only take effect the first time you pressed ⟲
  const [win, setWinState] = useStateR(() => {
    const ui = P.loadUI()
    return P.sanitizeWin(ui.roadmapWin ? ui.roadmapWin : ui.roadmapWinDefault)
  })
  const setWin = (w) => {
    setWinState(w)
    P.saveUI({ roadmapWin: w })
  }
  const [showProjection, setShowProjectionState] = useStateR(
    () => P.loadUI().roadmapProjection !== false,
  )
  const setShowProjection = (show: boolean) => {
    setShowProjectionState(show)
    P.saveUINow({ roadmapProjection: show })
  }
  const { w0, w1, capped } = P.resolveWin(win)
  const NW = w1 - w0 + 1
  /* What the Roadmap shows, from the server's answer for the selection, the
     filter row and this window. Planning can bypass the toolbar filters,
     but never the roadmap's status rule. A read-only highlight does not
     replace the current session, whose row also holds its leave prompt. */
  const sessionModel = session
    ? (P.anyTask(session.issueId) ?? P.viewTask(ROADMAP_SLOT, session.uuid))
    : undefined
  const active = session
    ? { id: session.uuid, project_id: sessionModel?.project ?? session.project }
    : null
  const requested = planAsk ?? revealed?.planned
  const planned: RoadmapPlan | null =
    requested &&
    active &&
    active.id !== requested.id &&
    (revealed?.planned || !P.canWrite(requested.project_id))
      ? { ...requested, active }
      : (requested ?? active)
  /* Both switches arrive together. Until then the read uses the default
     without Backlog and neither its rows nor a plan request can act. */
  const appearance = useAppearance()
  const hideDone = hideDoneSetting(appearance)
  const hideBacklog = hidesBacklog(appearance.preferences)
  const answered = useRoadmapView(info, filters, w0, w1, planned, !hideBacklog)
  const view: RoadmapView =
    hideDone === null && (answered.state === 'ok' || answered.state === 'refreshing')
      ? {
          ...answered,
          state: 'loading',
          busy: true,
          tasks: [],
          held: null,
          current: false,
          remaining: () => null,
        }
      : answered
  /* The tasks with a row, here and on the phone: the answer's, less the
     Done ones while Hide Done in Roadmap is on (`hiddenDone`). Team
     utilization and a request's lookup still read every task of the
     answer, so Team counts the same either way and a request for a hidden
     task hears why it does not show. */
  const { shown: rowTasks, hidden: hiddenDone } = withoutDone(view.tasks, !!hideDone, (it) =>
    P.isDone(it),
  )
  // the people the Roadmap shows, named while it shows: each task's
  // assignee and reviewer in the answer's order, Team utilization's people
  // and the planning panel's owner among them
  usePeople(
    useMemoR(
      () =>
        view.tasks.flatMap((it) => [
          { org: it.org, id: it.assignee ?? '' },
          { org: it.org, id: it.reviewer ?? '' },
        ]),
      [view.tasks],
    ),
  )
  /** The task handle `id` names on the Roadmap: one its answer brings, else
      another view's. */
  const taskOf = (id: string): IssueVM | undefined => view.family.byId[id] ?? P.anyTask(id)
  // for the callbacks that keep one identity across renders
  const taskOfRef = useRefR(taskOf)
  taskOfRef.current = taskOf
  // a task that gains a subtask mid-session takes its dates from it from then
  // on, so there is nothing left to plan
  const planningGroup = !!sessionModel && isIssueGroup(sessionModel)
  const planningHiddenBacklog = hideBacklog && !planningGroup && sessionModel?.status === 'backlog'
  const planningReadOnly = !!sessionModel && P.levelOn(sessionModel.project) === 'viewer'
  useEffectR(() => {
    const s = sessionRef.current
    if (!s) return
    if (P.roadmapUndo.disabled || planningHiddenBacklog || planningGroup || planningReadOnly) {
      sessionRef.current = null
      plannedWrites.current = null
      setSession(null)
      closePlannedQuestion('')
      if (planningHiddenBacklog)
        window.showToast?.(
          `${s.key} is in Backlog, and Backlog tasks are hidden on the Roadmap. Its dates stay as they were saved.`,
          'info',
        )
      else if (planningReadOnly)
        window.showToast?.(
          `You now have Viewer access to ${s.key}. Planning ended and its dates stay as they were saved.`,
          'info',
        )
    }
  }, [P.roadmapUndo.disabled, planningHiddenBacklog, planningGroup, planningReadOnly])
  /* Is a filter the Clear button can undo switched on? The same question the
     board asks (its `clearable`), and it gates the same two things here: the
     pruning below, and the zero-match note. **Focus** is not one of them: it
     has no button here and App hands this view `focus: false` (deviation
     #241), so it can never narrow the timeline. In My view the two people
     filters are not rendered and `effFilters` forces `mine` on, so neither
     counts there. */
  const clearable =
    (!mine && filters.mine) ||
    filters.assignees.length > 0 ||
    !!filters.priority ||
    !!filters.stale ||
    !!filters.search

  /* Tracks follow the scope's grouping unit: one per sub-project inside a
     project, one per PROJECT across all of them (deviation #47) — a track per
     sub-project of every project would bury the timeline. Alphabetical either
     way; the sort lives here (not in the store) because it is this view's. */
  const allTracks = view.groups
    .map((g) => ({ proj: g.proj ?? loadingTrack(g.id), subIds: g.subIds }))
    .sort((a, b) => a.proj.name.localeCompare(b.proj.name))

  /* One pass to bucket the shown tasks by sub-project; everything below
     reads the buckets. Two questions, and they are NOT the same question:
     · `held` — which sub-projects does the SCOPE put a task in? My view spans
       every project, so without this the rail would print one empty track per
       project I hold no task in, each labelled with that project's whole
       remaining hours. The answer names them (held_sub_projects); null
       wherever the scope narrows nothing.
     · `matched`, which of them hold a task the answer shows that also
       passes the TOOLBAR filters on screen, Done tasks Hide Done in Roadmap
       hides included, so a heading shows under a filter with the setting on
       exactly where it does with it off.
     · `bucket`, the tasks of each that have a row (`rowTasks`). */
  const held = view.held
  // whether the person sees any project or sub-project, which the server
  // answers (useHolds) only while My view's empty note could show
  const holds = useHolds(mine && view.state === 'ok' && !!held && held.size === 0)
  // the rows show while an answer for this scope is on screen; any note
  // takes their place
  const showing = view.state === 'ok' || view.state === 'refreshing'
  const matched = new Set(view.tasks.map((i) => i.project))
  const bucket = new Map()
  for (const i of rowTasks) {
    const b = bucket.get(i.project) || { dated: [], undated: [] }
    ;(i.start != null ? b.dated : b.undated).push(i)
    bucket.set(i.project, b)
  }
  /* Does this sub-project earn a place on the rail? Two independent gates, and
     both altitudes — the track list and the sub-project bands under a track —
     ask this one predicate, so the rail never opens onto a stack of empty
     headings.
     · The SCOPE decides whether it belongs to this roadmap at all.
     · The toolbar filters decide whether it has anything to show right now
       (deviation #50): a project or sub-project the filter empties drops off
       the rail entirely, the same rule the board's lanes and side-boards have
       always followed, rather than standing there as a heading over nothing.
       One whose matches are all Done tasks Hide Done in Roadmap hides keeps
       its place (`matched`), as it would with the setting off.
       Gated on `clearable` — with no filter on, every group keeps its place
       whether or not it holds work, so the rail's shape still reads as the
       scope's shape. */
  const shows = (id) => (!held || held.has(id)) && (!clearable || matched.has(id))
  /* …but only ASK when something is actually narrowing. With both gates open
     `shows` is identically true, so the filter would still differ from the
     whole list in one place: a project with no sub-project at all, whose
     `subIds.some()` is vacuously false. That project's empty track is the
     honest picture of the scope — it is what "the rail's shape is the scope's
     shape" means — and it kept it before either gate existed.
     A scope where no project has a sub-project is the exception. Its empty
     note (emptyNote below) already says that tasks live in sub-projects, so
     a track per project would only stack empty headings above that note.
     Its rail stays bare, like the rail of a project without sub-projects. */
  const pruning = !!held || clearable
  const tracks =
    allTracks.length === 0 || !showing
      ? []
      : pruning
        ? allTracks.filter((tr) => tr.subIds.some(shows))
        : allTracks
  // the track an issue's sub-project rolls up into
  const trackIdOf = (projectId) => {
    if (!mine) return projectId
    const m = P.metaOf(projectId)
    return m ? m.id : projectId
  }
  const pinnedHeight = (project: string) =>
    ROW_H.track + 1 + (trackIdOf(project) !== project ? ROW_H.sub + 1 : 0)
  const jump = Math.max(1, Math.ceil(NW * 0.2)) // pan = 20% of the span
  const isDefaultWin = P.sameWin(win, winDefault)
  // whether the DEFAULT itself has been moved off the one everybody starts on
  const winDefaultIsStock = P.sameWin(winDefault, P.DEFAULT_WIN)
  /* saveUINow, not saveUI: this is a decision, not a gesture, and the pan's
     600 ms debounce would lose it to a navigation made straight afterwards. */
  const saveWinDefault = (w) => {
    setWinDefaultState(w)
    P.saveUINow({ roadmapWinDefault: w })
    window.showToast?.(
      P.sameWin(w, P.DEFAULT_WIN)
        ? `Your default window is the standard one again, ${P.winLabel(w)}`
        : `The Roadmap will open on ${P.winLabel(w)} from now on`,
    )
  }
  /* Two popovers, one anchor: the calendar glyph opens the menu, and the
     menu's last row swaps it for the range picker at the same coordinates —
     so "Custom range…" reads as going one level deeper rather than as a
     second thing appearing somewhere else. */
  const [winMenu, setWinMenu] = useStateR<WinAnchor | null>(null)
  const [picker, setPicker] = useStateR<WinAnchor | null>(null)
  /* A span preset writes BOTH endpoints, off the RESOLVED start — so a pair
     left backwards by an earlier edit comes back forwards, and the endpoint
     KIND is preserved: a relative window stays relative (and goes on following
     today), a pinned one stays pinned. */
  const setSpan = (n) => {
    const mk = (w) =>
      win.start.mode === 'date'
        ? { mode: 'date', value: P.isoFromDate(P.weekToDate(w)) }
        : { mode: 'weeks', value: w - P.TODAY_WEEK }
    setWin({ start: mk(w0), end: mk(w0 + n - 1) })
  }

  // weeks stretch to fill the pane (down to MIN → horizontal scroll takes over)
  const [paneW, setPaneW] = useStateR(0)
  const [rowObserver] = useStateR(createRowObserver)
  const roRef = useRefR(null)
  const paneElRef = useRefR(null)
  const headerElRef = useRefR<HTMLDivElement>(null)
  const paneRefBox = useRefR(null) // stable callback ref — a fresh closure each
  if (!paneRefBox.current) {
    // render would detach/reattach every pass
    paneRefBox.current = (el) => {
      paneElRef.current = el
      rowObserver.setRoot(el)
      if (roRef.current) {
        roRef.current.disconnect()
        roRef.current = null
      }
      if (el) {
        setPaneW(el.clientWidth)
        roRef.current = new ResizeObserver(() => setPaneW(el.clientWidth))
        roRef.current.observe(el)
      }
    }
  }
  const paneRef = paneRefBox.current

  /* The dependency overlay is clipped to the timeline so it never paints over
     the sticky rail (see the <svg/> below). The rail is pinned to the pane's
     left edge, the overlay's coordinates are the content's, so the boundary
     is LABEL_W + however far the pane is scrolled. Read straight off the DOM
     rather than held in state: this changes on every horizontal scroll frame,
     and a re-render per frame would land on top of the bar drags.

     LABEL_W, not GRID_X. The rail is what must never be painted over, and it
     still occupies exactly [scrollLeft, scrollLeft + LABEL_W]; clipping at
     GRID_X instead would cut the gutter width off the left end of every path while the
     grid is scrolled home. Nothing reaches into the gutter band anyway —
     `geom.x0` clamps at GRID_X and a bezier between two points inside the grid
     cannot bow out of it — so the extra gutter width of clip is slack, not cover. */
  const depsRef = useRefR(null)
  const railClip = () => LABEL_W + (paneElRef.current ? paneElRef.current.scrollLeft : 0)
  const syncPinnedHeaders = () => {
    const pane = paneElRef.current
    if (!pane) return
    // These are timeline layout coordinates, so phone rotation does not
    // affect the pin boundary. Keep a departing heading raised while its
    // containing group pushes it out of the scrollport.
    for (const heading of pane.querySelectorAll('[data-roadmap-heading-top]')) {
      const stickyTop = heading.hasAttribute('data-subtrack') ? SUB_STICK : HEAD_STICK
      const pinned = pane.scrollTop + stickyTop >= Number(heading.dataset.roadmapHeadingTop)
      heading.dataset.roadmapPinned = String(pinned)
    }
  }
  const syncRailClip = (scrollLeft) => {
    if (depsRef.current) depsRef.current.style.clipPath = `inset(0 0 0 ${LABEL_W + scrollLeft}px)`
    // Transparent pinned labels share the panel's single tint/blur. Clip
    // scrolling weeks and bars at their edges instead of covering them up.
    for (const el of [paneElRef.current, headerElRef.current, stripBodyRef.current]) {
      if (!el) continue
      if (el.scrollLeft !== scrollLeft) el.scrollLeft = scrollLeft
      el.style.setProperty('--roadmap-scroll-left', `${scrollLeft}px`)
      el.style.setProperty('--roadmap-rail-clip', `${Math.max(0, scrollLeft - GUTTER_W)}px`)
    }
  }

  /* ---------- resource strip plumbing ---------- */
  // strip sizing: "normal" shares the pane, "max" fills the space below the
  // week header, "min" leaves only the strip's header bar
  const [stripMode, setStripMode] = useStateR('normal')
  const fittedPhone = useRefR(false)
  useEffectR(() => {
    if (!mobile) return
    // On a small phone, the sticky week/project headings otherwise consume
    // every task row. Start with Team's header; its expand controls still
    // reveal the people or give the whole panel to utilization.
    const fitPhone = () => {
      if (Math.min(innerWidth, innerHeight) < 360)
        setStripMode((mode) => (mode === 'normal' ? 'min' : mode))
    }
    // once a mount: a kept Roadmap shown again keeps the strip as it was
    if (!fittedPhone.current) fitPhone()
    fittedPhone.current = true
    window.addEventListener('resize', fitPhone)
    return () => window.removeEventListener('resize', fitPhone)
  }, [mobile])
  const taskScrollTop = useRefR<number | null>(null)
  const changeStripMode = (mode) => {
    if (mode === 'max') taskScrollTop.current = paneElRef.current?.scrollTop ?? 0
    setStripMode(mode)
  }
  // Hiding the task rows clamps the pane's scrollTop. Put it back when the
  // rows return so expanding Team does not lose the reader's place.
  useEffectR(() => {
    if (stripMode !== 'max' && taskScrollTop.current !== null && paneElRef.current) {
      paneElRef.current.scrollTop = taskScrollTop.current
      taskScrollTop.current = null
    }
  }, [stripMode])
  // person clicked in the strip: their bars ring, other rows fade. The
  // EFFECTIVE highlight is derived below (hl) — it suspends while the person
  // is out of the strip (filters, window, reassignment), so a stale selection
  // can never dim the whole roadmap with no visible cause.
  const [hlUser, setHlUser] = useStateR(null)
  const stripPanelRef = useRefR<HTMLElement | null>(null)
  const toolbarRef = useRefR<HTMLDivElement | null>(null)
  /* The Milestones window opened from a flag can delete that milestone, and
     the flag with it. Focus then goes to the next flag, the previous one,
     the toolbar's Milestone or its filter field, else, as on a phone, whose
     toolbar folds into a closed Filters & planning, that fold's summary. */
  const editMilestone = (id: string, project?: string) =>
    actions.editMilestone(
      id,
      focusAround(
        'data-msflag',
        id,
        (flag) => flag,
        () => {
          const toolbar = toolbarRef.current
          // a control in a closed fold shows nothing to focus
          const open = (element: HTMLElement | null | undefined) =>
            element && !element.closest('details:not([open])') ? element : null
          return (
            open(toolbar?.querySelector<HTMLElement>('[data-new-milestone]')) ??
            open(toolbar?.querySelector<HTMLElement>('[data-filter-group] input')) ??
            toolbar?.closest('details')?.querySelector<HTMLElement>(':scope > summary')
          )
        },
      ),
      project,
    )
  useEffectR(() => {
    if (!hlUser) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHlUser(null)
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (stripPanelRef.current?.contains(target) || toolbarRef.current?.contains(target)) return
      // Filter popovers render in portals. Their trigger's aria-controls
      // connects both desktop and landscape menus back to this toolbar.
      const menu = target instanceof Element ? target.closest('[role="dialog"][id]') : null
      if (
        menu &&
        [...(toolbarRef.current?.querySelectorAll('[aria-controls]') ?? [])].some(
          (trigger) => trigger.getAttribute('aria-controls') === menu.id,
        )
      )
        return
      setHlUser(null)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [hlUser])
  const [resourceWeek, setResourceWeek] = useStateR<number | null>(null)
  // total height shared by the roadmap pane and the resource strip
  const [splitAreaH, setSplitAreaH] = useStateR(0)
  const splitRoRef = useRefR(null)
  const splitRefBox = useRefR(null)
  if (!splitRefBox.current) {
    splitRefBox.current = (el) => {
      if (splitRoRef.current) {
        splitRoRef.current.disconnect()
        splitRoRef.current = null
      }
      if (el) {
        setSplitAreaH(el.clientHeight)
        splitRoRef.current = new ResizeObserver(() => setSplitAreaH(el.clientHeight))
        splitRoRef.current.observe(el)
      }
    }
  }
  // The two panes share a horizontal scroll origin, including keyboard focus
  // moving into another utilization week. Empty strips cannot drive the pane.
  const stripBodyRef = useRefR(null)
  const stripBodyRefBox = useRefR(null)
  if (!stripBodyRefBox.current) {
    stripBodyRefBox.current = (el) => {
      stripBodyRef.current = el
      if (el && paneElRef.current) el.scrollLeft = paneElRef.current.scrollLeft
    }
  }
  // re-pin after every render: when the strip empties (browser clamps its
  // scrollLeft to 0) and later repopulates, the scroller never remounts, so
  // neither the mount sync above nor a pane scroll event would re-align it
  useLayoutEffectR(() => {
    if (paneElRef.current) {
      syncRailClip(paneElRef.current.scrollLeft)
      syncPinnedHeaders()
    }
  })
  /* The gutters come off the top: they are not week columns, so a week must
     not be sized as though it could spend their pixels — that would overflow
     the pane by exactly 2 × GUTTER_W and put a horizontal scrollbar under the
     default window. */
  const weekW = paneW ? Math.max(MIN_WEEK_W, (paneW - GRID_X - GUTTER_W) / NW) : BASE_WEEK_W

  const edgeFocus = useRefR<{
    id: string
    follow: { top: number; height: number } | null
  } | null>(null)
  const revealEdge = useCallback<RevealEdge>(
    (side, endpoint, trigger) => {
      const row =
        document.activeElement === trigger ? trigger.closest('[data-roadmap-task-top]') : null
      const title = row?.querySelector<HTMLButtonElement>('[data-roadmap-task-open]')
      title?.focus({ preventScroll: true })
      const id = title?.dataset.roadmapTaskOpen
      const pane = paneElRef.current
      edgeFocus.current =
        id && pane ? { id, follow: { top: pane.scrollTop, height: pane.clientHeight } } : null
      setWin(P.shiftWin(win, endpoint - (side === 'before' ? w0 : w1)))
      syncRailClip(side === 'before' ? 0 : Math.max(0, GRID_X + NW * weekW + GUTTER_W - paneW))
    },
    [win, w0, w1, NW, weekW, paneW],
  )
  useLayoutEffectR(() => {
    const pending = edgeFocus.current
    if (!pending) return
    const { id, follow } = pending
    edgeFocus.current = null
    const pane: HTMLElement | null = paneElRef.current
    const title = pane?.querySelector<HTMLButtonElement>(`[data-roadmap-task-open="${id}"]`)
    const row = title?.closest<HTMLElement>('[data-roadmap-task-top]')
    const task = taskOf(id)
    if (!pane || !title || !row || !task) return
    if (document.activeElement === document.body) title.focus({ preventScroll: true })
    if (document.activeElement !== title) return
    if (view.state === 'refreshing') edgeFocus.current = pending
    if (!follow) return
    const top = Number(row.dataset.roadmapTaskTop)
    const bottom = top + ROW_H.task + 1
    const sticky = pinnedHeight(task.project)
    if (top < pane.scrollTop + sticky) pane.scrollTop = top - sticky
    else if (bottom > pane.scrollTop + pane.clientHeight)
      pane.scrollTop = bottom - pane.clientHeight
    follow.top = pane.scrollTop
    follow.height = pane.clientHeight
  })

  // live (uncommitted) drag positions; committed values live on the issues
  const [live, setLive] = useStateR({})
  useUpdateBlocker(Object.keys(live).length > 0)
  const liveRef = useRefR({})
  const draftEpoch = useRefR(P.gridEpoch)
  const draftCurrent = draftEpoch.current === P.gridEpoch
  /* A group's bar is its calculated span. A model shaped from the answer's
     row holds the server's, so its span is recalculated over its family on
     screen (view.family), which the answer brings whole and the person's
     pending writes paint, and it follows a subtask's saved move at once.
     While a subtask is dragged the span is recalculated with the live
     drafts too, once per group per render, so the group bar and its arrows
     follow the drag. A group's own draft (a bar that gained a subtask
     mid-drag) is never read. Where a subtask has no model the group keeps
     its own span. */
  const dragging = draftCurrent && Object.keys(live).length > 0
  const liveSpans = new Map<string, ReturnType<typeof view.family.span>>()
  const liveSpan = (it: IssueVM) => {
    if (!P.isGroup(it)) return null
    if (!liveSpans.has(it.id))
      liveSpans.set(it.id, view.family.span(it, dragging ? (leaf) => live[leaf.id] : undefined))
    return liveSpans.get(it.id)
  }
  const getS = (it: IssueVM) => {
    if (P.isGroup(it)) return liveSpan(it)?.start ?? it.start
    return draftCurrent && live[it.id] ? live[it.id].start : it.start
  }
  const getE = (it: IssueVM) => {
    if (P.isGroup(it)) return liveSpan(it)?.end ?? it.end
    return draftCurrent && live[it.id] ? live[it.id].end : it.end
  }
  // the drafts by task uuid, which Team utilization's items are keyed by
  const liveByUuid: Record<string, { start: number; end: number }> = {}
  if (draftCurrent)
    for (const [id, l] of Object.entries(live as Record<string, { start: number; end: number }>)) {
      const it = taskOf(id)
      if (it) liveByUuid[it.uuid] = l
    }
  const onSched = useCallback((id, start, end) => {
    const n = { ...liveRef.current, [id]: { start, end } }
    liveRef.current = n
    setLive(n)
  }, [])
  useEffectR(() => {
    // A realtime status/date change can hide a bar during a drag. Its removed
    // pointer target may never release, so discard that invisible draft here.
    const entries = Object.entries(liveRef.current)
    const shown = entries.filter(([id]) => {
      const it = taskOfRef.current(id)
      if (!it) return false
      const done = P.isDone(it)
      return isRoadmapTaskVisible(it, done, w0, w1, !hideBacklog) && !(hideDone && done)
    })
    if (shown.length === entries.length) return
    const next = Object.fromEntries(shown)
    liveRef.current = next
    setLive(next)
  })
  const commit = useCallback((id, epoch) => {
    const l = liveRef.current[id]
    liveRef.current = {}
    setLive({})
    // the grid re-anchored mid-drag: the held positions are OLD-grid units and
    // would silently write dates the user never saw — discard the gesture
    // (pickers/modals don't need this: they re-render their dates live)
    if (epoch !== undefined && epoch !== P.gridEpoch) {
      window.showToast?.('The week grid changed mid-drag. Reschedule discarded.', 'error')
      return
    }
    const it = taskOfRef.current(id)
    // a bar that gained a subtask mid-drag now takes its dates from it
    if (!l || !it || P.isGroup(it) || !P.canWrite(it.project)) return
    const sess = sessionRef.current
    const load = planLoadRef.current
    // auto-fit: the planned issue's end follows the owner's workload — a
    // move sets the start and recomputes the end; dragging the end is
    // overridden by the same recompute ("checked against the rest of the plan"),
    // unless the fit finds no end, when the drop keeps the end it dragged to
    // oxlint-disable-next-line react/immutability -- commit runs when a drag ends, after the render that declares capacityFor
    const cap = capacityFor(it)
    if (sess && sess.issueId === id && sess.autoFit && autoFits(it) && load && cap !== null) {
      const fitted = autoFitEndWeek(load, fitTask(it, l.start), cap, P.TODAY_WEEK)
      noteFit(sess, fitted !== null)
      const end = fitted ?? l.end
      if (l.start !== it.start || end !== it.end) sendDates(id, { start: l.start, end })
      return
    }
    // a drag that came back to (or was pinned at) its committed position is a
    // no-op: don't write, don't log 'rescheduled'
    if (l.start !== it.start || l.end !== it.end) sendDates(id, { start: l.start, end: l.end })
  }, [])

  // milestone live drag
  const [msLive, setMsLive] = useStateR({})
  useUpdateBlocker(Object.keys(msLive).length > 0)
  const msLiveRef = useRefR({})
  const msWeek = (m) => (draftCurrent && msLive[m.id] != null ? msLive[m.id] : m.week)
  const msOnLive = (id, w) => {
    const n = { ...msLiveRef.current, [id]: w }
    msLiveRef.current = n
    setMsLive(n)
  }
  /* A drop sends the flag's new week with the stored name and day of the
     answer it came from as what the person saw (P.setMilestone `seen`),
     read when it drops (storedOf), as a flag in a row that did not render
     again since may hold an older render's commit. A move sends only the
     day, so its expected value is that answer's stored day. */
  const msCommit = (id, epoch) => {
    const w = msLiveRef.current[id]
    msLiveRef.current = {}
    setMsLive({})
    // same mid-drag grid-re-anchor guard as the bar commit above
    if (epoch !== undefined && epoch !== P.gridEpoch) {
      window.showToast?.('The week grid changed mid-drag. Move discarded.', 'error')
      return
    }
    if (w != null) P.setMilestone(id, w, markers.storedOf(id))
  }
  // what the flag band shows while it scrolls (FlagBand), kept only when
  // its rows in sight or its scrollbar change, so scrolling it seldom renders
  const [msView, setMsView] = useStateR<FlagView | null>(null)
  const onMsView = useCallback(
    (v: FlagView | null) =>
      setMsView((was) => (was?.lo === v?.lo && was?.hi === v?.hi && was?.bar === v?.bar ? was : v)),
    [],
  )
  useLayoutEffectR(() => {
    if (draftEpoch.current === P.gridEpoch) return
    draftEpoch.current = P.gridEpoch
    liveRef.current = {}
    msLiveRef.current = {}
    setLive({})
    setMsLive({})
    setResourceWeek(null)
  }, [P.gridEpoch])

  /* ---------- milestone flags, from the server's range read ----------
     The flags of the weeks on screen come from milestones.between over the
     projects markerProjects names (roadmap/roadmapMilestones.ts), a
     project or sub-project's top-level project, or in My view the top-level
     projects of the scope's tracks before the toolbar's filters prune them,
     so a filter never asks again. While My view's answer reloads for the
     same scope, as after a Priority change, the projects it named last
     hold, so the read neither drops nor asks again. The read stops, keeping
     its flags, while the page or the tab hides, while the phone's agenda
     shows in place of the timeline, and while Team fills My view's panel,
     whose rows the flags sit on. */
  const lastNamed = useRefR<{ scope: string; projects: string[] } | null>(null)
  const markerScope = markerProjects(
    info,
    view.groups,
    held,
    view.state === 'loading' && lastNamed.current?.scope === info.id
      ? lastNamed.current.projects
      : null,
  )
  if (mine && held && markerScope) lastNamed.current = { scope: info.id, projects: markerScope }
  const showMobileAgenda =
    mobile && mobileLayout !== 'timeline' && !session && !focusPlan && !revealTask
  // whether the flags show at all, which they do neither under the
  // phone's agenda nor on My view's rows while Team fills the panel
  const markersActive = !showMobileAgenda && !(mine && stripMode === 'max')
  const markers = useRoadmapMilestones(markerScope, w0, w1, markersActive)
  /* Where the flags draw. In a project or sub-project, every flag of the
     read sits in the header and its guide runs through every row. In My
     view each sits on its own project's track row, with its guide through
     that track's rows only, so a project's guide never crosses another
     project's rows. A milestone whose project has no track on screen, as
     one a filter pruned, draws nowhere. */
  const projMilestones: readonly MilestoneVM[] = mine ? [] : markers.view.rows
  const trackMilestones = new Map<string, MilestoneVM[]>()
  if (mine) {
    const shown = new Set(tracks.map((tr) => tr.proj.id))
    for (const m of markers.view.rows)
      if (shown.has(m.project))
        trackMilestones.set(m.project, [...(trackMilestones.get(m.project) ?? []), m])
  }
  // the line beside the toolbar, which says nothing while the flags show
  // nowhere and their read stops, and stands down where the Roadmap's own
  // note already says that access could not be checked
  const markersLine =
    !markersActive ||
    (view.answer?.state === 'unavailable' && view.answer.reason === 'access_unchecked')
      ? null
      : markerLine(markers.view, mine, P.fmtISO)

  /* Tracks and their sub-project headers both start open, and both fold from
     this ONE set (a project id and a sub-project id can never collide). It
     holds what is CLOSED, not what is open, so that a group the user has never
     seen — a sub-project or project created, moved in, or arriving by realtime
     after this mount — renders expanded instead of silently hiding its rows. */
  const [collapsed, setCollapsed] = useStateR(() => new Set())
  const isOpen = (id) => !collapsed.has(id)
  const toggle = useCallback(
    (id) =>
      setCollapsed((s) => {
        const n = new Set(s)
        if (!n.delete(id)) n.add(id)
        return n
      }),
    [],
  )
  /* Every foldable heading the rail can hold — the tracks, plus the
     sub-project bands where a track is not simply itself (the same test the
     row build makes below). Read off the TRACKS, not the emitted rows: a band
     inside a closed track has no row, and must still fold with the rest so
     opening its track back up agrees with what the master toggle said.
     TWO lists, because the master toggle's halves ask different questions —
     they were the same list until a transient filter could shrink the rail:
     · `groupIds` — what is on screen right now. The button's LABEL reads this:
       it has to describe what clicking it does to the rail you can see.
     · `scopeGroupIds` — that, plus whatever the toolbar filter is hiding at
       this moment. Collapse-all WRITES this, for exactly the reason it already
       reaches a band inside a folded track: the fold is a fact about the rail,
       not about the rows that happen to be rendered. Writing the visible list
       instead would silently discard the fold state of everything the filter
       pruned, so clearing the search would hand back a rail unfolded in places
       the user had folded. A SCOPE switch still drops its ids — this list is
       built from this scope's own tracks, so nothing accumulates across one. */
  const groupIds = []
  const scopeGroupIds = []
  const onScreen = new Set(tracks.map((tr) => tr.proj.id))
  allTracks.forEach((tr) => {
    if (held && !tr.subIds.some((id) => held.has(id))) return // not this scope's
    const shown = onScreen.has(tr.proj.id)
    scopeGroupIds.push(tr.proj.id)
    if (shown) groupIds.push(tr.proj.id)
    if (tr.subIds.length === 1 && tr.subIds[0] === tr.proj.id) return
    tr.subIds.forEach((id) => {
      if (!P.project(id) || (held && !held.has(id))) return
      scopeGroupIds.push(id)
      if (shown && shows(id)) groupIds.push(id)
    })
  })
  // one master toggle in the column head: anything folded → open everything,
  // else fold everything. The set holds what is CLOSED, so expand-all empties
  // it and collapse-all rewrites it as exactly this scope's headings — either
  // way ids left behind by a scope switch are dropped rather than accumulated.
  const anyCollapsed = groupIds.some((id) => collapsed.has(id))
  const foldAll = () => setCollapsed(anyCollapsed ? new Set() : new Set(scopeGroupIds))

  /* Planning sessions preserve original dates for Cancel and size auto-fit to
     the effective owner's capacity. focusPlan.n distinguishes repeat requests;
     onFocusConsumed acknowledges each one. Resolve owner capacity on every use
     so reassignment or review transitions update both workload and capacity.
     Unowned tasks use the default but cannot auto-fit.

     The panel reads its owner's load live from the owner-load cache, under
     its own view key, while the session is open and the page shows
     (P.watchPlanLoad), reconciled with the person's own rows by task
     (P.ownerItems). So it follows changes made elsewhere, the person's own
     edits, an owner change and a moved grid, not only the session's
     start. */
  // the owner's weekly capacity as P.person knows it, or null while the
  // store does not know their hours, when auto-fit stays off (PlanCard)
  // rather than fit against the default
  const capacityFor = (it): number | null => {
    const owner = it?.owner ? P.person(it.owner, it.org) : null
    return owner ? capacityOf(owner) : plannableHoursOf(null)
  }
  const sessionOwner = sessionModel?.owner ?? null
  const sessionOrg = sessionModel?.org ?? null
  const sessionOpen = !!session
  useEffectR(() => {
    if (!sessionOpen || !sessionOwner || !sessionOrg) P.watchPlanLoad(null)
    else P.watchPlanLoad({ org: sessionOrg, owner: sessionOwner }, visible)
  }, [sessionOpen, sessionOwner, sessionOrg, visible])
  useEffectR(() => () => P.watchPlanLoad(null), [])
  /* The session owner's load as the panel and auto-fit read it: still
     loading, unavailable (no items), or the owner's work with hours. A
     guest reads another person's load without the projects they
     cannot see (`ownOnly`). */
  const planLoad = (() => {
    if (!sessionModel || !sessionOwner || !sessionOrg) return null
    const load = P.ownerLoad(sessionOrg, sessionOwner)
    if (load.state === 'waiting') return { loading: true, items: null, ownOnly: false }
    const items = P.ownerItems(sessionOrg, sessionOwner)
    return {
      loading: false,
      items: items ? planItemsOf(items, (id) => P.project(id)?.name ?? null) : null,
      ownOnly: load.state === 'ok' && load.hidden === 'own_only' && !P.isMine(sessionModel),
    }
  })()
  const planLoadRef = useRefR<LoadItem[] | null>(null)
  // oxlint-disable-next-line react/immutability -- a ref; commit above reads it when a drag ends, so the rule sees it captured before useRef returns it
  planLoadRef.current = planLoad?.items ?? null
  // the projects of the owner's work, which the panel names (PlanCard), at
  // most the owner's open tasks' projects
  useProjects(planLoad?.items?.map((item) => item.projectId) ?? [])
  const autoFitEnd = (s: PlanSession, it: IssueVM, load: LoadItem[], capacity: number) => {
    const end = autoFitEndWeek(load, fitTask(it, it.start), capacity, P.TODAY_WEEK)
    noteFit(s, end !== null)
    // an end the task already has is no change of the session's
    if (end !== null && end !== it.end) sendDates(it.id, { start: it.start, end })
  }
  /** Session `s`'s task as the Roadmap's answer names it, while no note
      takes the Roadmap's place and the account's settings do not hide it,
      else undefined. Auto-fit places only this task. One the answer no
      longer names, as after another person moved it out of the selection,
      or one that became Done, keeps the dates it has, and the session ends
      below with a word (the session-gone effect), though another view may
      still hold the task (taskOf). */
  const sessionTask = (s: PlanSession): IssueVM | undefined => {
    const it = cannotPlanReason(view) === null ? view.family.byId[s.issueId] : undefined
    if (!it || !P.canWrite(it.project)) return
    if ((hideBacklog && it.status === 'backlog') || (hideDone && P.isDone(it))) return
    return it
  }
  // The first fit of an unscheduled task, once an answer names the task.
  // While the owner's weekly hours are unknown (capacityFor), it waits
  // only while a read for the owner is on its way (hoursLoading). Once
  // that read failed or left them out, the panel says auto-fit is off, so
  // the first fit is spent at once, whether or not the workload is in,
  // and a later answer with their hours leaves the dates alone, as every
  // later answer does. With the hours known it waits for the workload. A
  // fit is computed and applied only with both, and a bar the person
  // moves while it waits gets it from where they dropped it.
  useEffectR(() => {
    const s = sessionRef.current
    if (!s?.fitOnLoad) return
    const it = sessionTask(s)
    if (!it) return
    const cap = capacityFor(it)
    const load = planLoad?.items
    const waits = cap === null ? hoursLoading(it.owner ? P.person(it.owner, it.org) : null) : !load
    if (waits) return
    const placed = { ...s, fitOnLoad: false }
    sessionRef.current = placed
    setSession(placed)
    const fits = s.autoFit && autoFits(it) && it.start != null
    if (fits && cap !== null && load) autoFitEnd(placed, it, load, cap)
  })
  const toggleAutoFit = () => {
    const s = sessionRef.current
    if (!s) return
    const toggled = { ...s, autoFit: !s.autoFit, noFit: false }
    sessionRef.current = toggled
    setSession(toggled)
    const it = sessionTask(s)
    const load = planLoadRef.current
    // side effect OUTSIDE the state updater — a store write there would setState
    // on App (its store subscription) mid-render
    const cap = capacityFor(it)
    if (toggled.autoFit && it && autoFits(it) && load && it.start != null && cap !== null)
      autoFitEnd(toggled, it, load, cap)
  }
  const confirmPlanning = () => {
    const s = sessionRef.current
    sessionRef.current = null
    setSession(null)
    const plan = plannedWrites.current
    plannedWrites.current = null
    if (!s || plan?.id !== s.issueId) return
    void Promise.all(plan.writes).then((saved) => {
      if (saved.every(Boolean)) window.showToast?.(`Planned ${s.key}`)
    })
  }
  const cancelPlanning = () => {
    const s = sessionRef.current
    sessionRef.current = null
    plannedWrites.current = null
    const it = s ? taskOf(s.issueId) : undefined
    const now = s && restorableDates(s, it, sessionDatesRef.current)
    if (s && now) {
      const restore = it
        ? P.updateIssue(s.issueId, restoreWeekDates(s.orig), {
            seen: { start_week: now.start, end_week: now.end },
          })
        : P.restoreUnloadedPlan(s.org, s.uuid, s.orig, now)
      void restore.then((restored) => {
        if (!restored)
          window.showToast?.(
            `Qivo could not restore the dates ${it?.key ?? s.key} had before your changes, so its dates stay as they were saved.`,
            'error',
          )
      })
    }
    setSession(null)
  }
  /* The planning lease: while the session's task has dates the session
     gave it, other than the ones it began from, the person's move that
     hides the Roadmap asks first. A group's Cancel restores nothing, so it
     asks nothing. Every date is saved as it changes, so the lease is only
     the page's (UnsentScope), with no browser warning as the tab closes or
     reloads (lib/leaveGuard holdUnsaved). */
  const sessionNow =
    session && sessionModel && !P.isGroup(sessionModel) ? sessionModel.planDates : null
  const sessionNowKey = sessionNow && datesKey(sessionNow)
  /* Dates the session did not give its task came from outside it, as
     from another person. They are not the session's to
     confirm or undo, so the session goes on from them: they are what
     Cancel restores from then on, and what the session gave the task
     before them no longer counts. That holds too when they are the dates
     the session began from, unless the session itself sent those, whose
     answer then settles what stands. The task's stored dates are
     compared, not their weeks, so another day of the same week counts as
     other dates and a new week grid as none. */
  useLayoutEffectR(() => {
    const s = sessionRef.current
    if (!s || !sessionNow) return
    const gave = sessionGave(sessionDatesRef.current, sessionNow)
    if (sameDates(sessionNow, s.orig)) {
      if (!gave && sessionDatesRef.current.length) setSessionDates(NO_DATES)
      return
    }
    if (gave) return
    const next = { ...s, orig: sessionNow }
    sessionRef.current = next
    setSession(next)
    setSessionDates(NO_DATES)
  }, [sessionNowKey])
  const changedKey =
    session && restorableDates(session, sessionModel, sessionDates)
      ? (sessionModel?.key ?? session.key)
      : null
  const plannedName = (key: string) => `planned dates for ${key}`
  const discardPlan = useLatest(cancelPlanning)
  const confirmPlan = useLatest(() => {
    confirmPlanning()
    return true
  })
  useLayoutEffectR(() => {
    if (!unsentPage || changedKey === null) return
    return unsentPage.hold(plannedName(changedKey), discardPlan, {
      run: confirmPlan,
      verb: 'confirm',
      question: {
        title: `Confirm your planned dates for ${changedKey}?`,
        body: 'Planning ends when you leave this Roadmap. Discard restores the dates from before your changes.',
        keep: 'Keep planning',
        among: (verb) =>
          verb
            ? `${verb} also confirms your planned dates for ${changedKey}. Discard restores the dates from before them.`
            : `Discard also restores the dates ${changedKey} had before your planned dates.`,
      },
    })
  }, [unsentPage, changedKey, discardPlan, confirmPlan])
  const sessionTaskId = session?.issueId
  useLayoutEffectR(() => {
    if (sessionRef.current) closePlannedQuestion(changedKey === null ? '' : plannedName(changedKey))
  }, [unsentPage, changedKey, sessionTaskId])
  /* The two ways here that must SHOW one task (planning and the read-only
     reveal) share these steps. `openTo` gives the timeline its pane back (a
     maxed strip hides it) and opens the task's track and, where they differ,
     the sub-project header under it. */
  const openTo = (it: IssueVM) => {
    setStripMode((m) => (m === 'max' ? 'normal' : m))
    const track = trackIdOf(it.project)
    setCollapsed((s) => {
      if (!s.has(track) && !s.has(it.project)) return s
      const n = new Set(s)
      n.delete(track)
      n.delete(it.project)
      return n
    })
  }
  /** Pans the window to include weeks `ps` to `pe`, with two weeks either
      side, where they reach past it. */
  const panTo = (ps: number | null | undefined, pe: number | null | undefined) => {
    if (ps == null || pe == null) return
    const { w0: cw0, w1: cw1 } = P.resolveWin(win)
    if (ps >= cw0 + 1 && pe <= cw1 - 1) return
    const pad = 2
    setWin({
      start: { mode: 'date', value: P.isoFromDate(P.weekToDate(ps - pad)) },
      end: { mode: 'date', value: P.isoFromDate(P.weekToDate(pe + pad)) },
    })
  }
  /* Pan the window to include the task's bar, then center it below the
     pinned headings once the expanded groups, restored task pane and new date
     window have laid out (a task with no bar centers its revealed row).
     `done` runs in that same frame; the returned cleanup cancels the frames,
     so a consumer that clears its signal must do it through `done`. */
  const bringIntoView = (
    it: IssueVM,
    done: () => void,
    dates: Pick<IssueVM, 'start' | 'end'> = it,
  ) => {
    const id = it.id
    panTo(dates.start, dates.end)
    const stickyH = pinnedHeight(it.project)
    let r1 = 0,
      r2 = 0
    r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => {
        const pane = paneElRef.current
        const el = pane?.querySelector(`[data-bar="${id}"]`)
        const row =
          el?.closest('[data-roadmap-task-top]') ||
          pane?.querySelector(`[data-roadmap-revealed="${id}"], [data-roadmap-planning="${id}"]`)
        if (pane && row) {
          // Layout coordinates also work in the phone's rotated timeline.
          // Center below pinned headings and to the right of the name rail;
          // the scrollport clamps naturally at either end of a short list.
          pane.scrollTo({
            top:
              Number(row.dataset.roadmapTaskTop) +
              (el ? el.offsetTop + el.offsetHeight / 2 : row.offsetHeight / 2) -
              (pane.clientHeight + stickyH) / 2,
            left: el
              ? GRID_X + el.offsetLeft + el.offsetWidth / 2 - (pane.clientWidth + LABEL_W) / 2
              : pane.scrollLeft,
            behavior: 'smooth',
          })
        }
        done()
      })
    })
    return () => {
      cancelAnimationFrame(r1)
      cancelAnimationFrame(r2)
    }
  }

  /* Says that the task asked for is not on the roadmap any more, when a
     current answer for the arguments on screen does not hold it, rather
     than dropping the request without a word. */
  const notOnRoadmap = (key?: string) =>
    window.showToast?.(`${key ?? 'This task'} is not on the roadmap any more.`, 'error')
  /* The nonces of the requests taken. A kept Roadmap (components/KeptView)
     shown again runs its effects again with the props it held, which can
     be a request it took before it hid: that one goes, not again. */
  const takenReveal = useRefR<number | null>(null)
  const takenPlan = useRefR<number | null>(null)
  /** The task plan request `req` sends with the Roadmap's read (`planAsk`),
      where its source knows the task's uuid and sub-project, else null. */
  const askOf = (req: PendingRequest): PlannedTask | null =>
    req.kind === 'plan' && req.uuid && req.project
      ? { id: req.uuid, project_id: req.project }
      : null
  /** Whether request `req`'s source showed its task Done: a plan request's
      status, as it names a task without subtasks, or a reveal's `done`,
      else undefined. */
  const sourceDone = (req: PendingRequest): boolean | undefined =>
    req.kind === 'plan' ? (req.status === undefined ? undefined : req.status === 'done') : req.done
  /** A Done task without dates hears instead that it has nothing to plan. */
  const hiddenAtOnce = (req: PendingRequest) =>
    (hideBacklog && req.status === 'backlog') ||
    (!!hideDone && sourceDone(req) === true && !(req.kind === 'plan' && doneWithoutDates(req)))
  /** Takes request `req`: pans the window to the weeks its source knows,
      sends a task to plan with the Roadmap's read from now on, so the answer
      keeps it past the filter row, and waits until an answer on screen
      resolves the request (below). The window waits for that answer while
      Hide Done in Roadmap is on and the source did not show the task
      unfinished, as only a Done task needs the window to be in the answer,
      and the setting hides it, so a request for a hidden task leaves the
      window where it was. */
  const take = (req: PendingRequest) => {
    if (mobile) setMobileLayout('timeline')
    setRevealed(null)
    const ask = askOf(req)
    if (ask) setPlanAsk(ask)
    if (!hideDone || sourceDone(req) === false) panTo(req.start, req.end ?? req.start)
    setPending({ ...pendingRef.current, [req.kind]: req })
  }
  const agendaHints = mobile && mobileLayout !== 'timeline'
  const priorityName = filters.priority && P.PRIORITIES[filters.priority].name
  const optionsLabel = priorityName ? `Options (shown as ${priorityName})` : 'Options'
  const optionsPath = mobile ? `Filters & planning → ${optionsLabel}` : optionsLabel
  const showDone = `open ${optionsPath} and turn on Show Done`
  const backlogHidden = agendaHints
    ? BACKLOG_HIDDEN
    : `Backlog tasks are hidden. To show them, open ${optionsPath} and turn on Show Backlog.`
  const sayDoneHidden = (req: PendingRequest) =>
    window.showToast?.(
      `${req.key ?? 'This task'} is Done, and Done tasks are hidden on the Roadmap. To ${req.kind === 'plan' ? 'plan' : 'show'} it, ${agendaHints ? TURN_OFF_HIDE_DONE : showDone}.`,
      'info',
    )
  /** Stops sending the task of plan request `req` with the read, once it
      resolved, unless a newer request sends its own, so an open session
      sends its task again. */
  const dropPlanAsk = (req: PendingRequest) =>
    setPlanAsk((was) => (was && was.id === req.uuid ? null : was))
  /** A request for a hidden task replaces the pending request of its
      kind, but keeps the window and any open planning session. */
  const refuseHidden = (req: PendingRequest) => {
    const was = pendingRef.current[req.kind]
    if (was) {
      setPending({ ...pendingRef.current, [req.kind]: null })
      if (was.kind === 'plan') dropPlanAsk(was)
    }
    if (req.kind === 'plan') onFocusConsumed?.(req.n)
    else onRevealConsumed?.(req.n)
    // a reveal without a key, such as a task window's, says nothing
    if (req.kind === 'plan' || req.key) {
      if (req.status === 'backlog') window.showToast?.(backlogHidden, 'info')
      else sayDoneHidden(req)
    }
  }
  useEffectR(() => {
    if (!revealTask || hideDone === null) return
    // App drops the request only while it is still this one
    const { n } = revealTask
    if (n === takenReveal.current) {
      onRevealConsumed?.(n)
      return
    }
    takenReveal.current = n
    const req: PendingRequest = { ...revealTask, kind: 'reveal' }
    if (hiddenAtOnce(req)) refuseHidden(req)
    else take(req)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTask?.n, hideDone === null])
  useEffectR(() => {
    if (!revealed) return
    const t = window.setTimeout(() => setRevealed(null), REVEAL_MS)
    return () => window.clearTimeout(t)
  }, [revealed?.n])
  useEffectR(() => {
    if (!focusPlan || hideDone === null) return
    const { n } = focusPlan
    if (n === takenPlan.current) {
      onFocusConsumed?.(n)
      return
    }
    takenPlan.current = n
    const req: PendingRequest = { ...focusPlan, kind: 'plan' }
    if (hiddenAtOnce(req)) refuseHidden(req)
    else take(req)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPlan?.n, hideDone === null])
  /* Resolves the request taken once the Roadmap can say: where the tasks on
     screen, from a current answer or the last one for this scope, hold its
     task, it acts at once; where the Roadmap shows a note instead, it says
     why the task cannot be planned or shown here; and where a current
     answer for the arguments on screen does not hold it, that it is not on
     the roadmap any more, or for a task its source showed Done without
     dates, which the Roadmap never shows, that it has nothing to plan. A
     task the tasks on screen hold but Hide Done in Roadmap hides resolves
     at once with a word of that and where to turn it off. A plan request
     that sends its task judges only an answer for arguments that carry it.
     Meanwhile it waits. */
  useEffectR(() => {
    for (const req of [pending.plan, pending.reveal]) {
      // A request taken since this render replaced this one, and the next
      // render resolves that one instead.
      if (!req || pendingRef.current[req.kind] !== req) continue
      const ask = askOf(req)
      if (ask && planned?.id !== ask.id) continue
      const done = () => setPending({ ...pendingRef.current, [req.kind]: null })
      const it = view.tasks.find((t) => (req.uuid ? t.uuid === req.uuid : t.id === req.id))
      const hidden = !!it && hideDone && P.isDone(it)
      if (it && !hidden) {
        if (req.kind === 'plan' && !P.isGroup(it) && P.projectState(it.project) === 'loading')
          continue
        done()
        setResolved((was) => ({ ...was, [req.kind]: { req, id: it.id } }))
        continue
      }
      const why = hidden ? null : cannotPlanReason(view)
      if (!hidden && !why && view.state !== 'ok') continue
      done()
      if (req.kind === 'plan') dropPlanAsk(req)
      if (req.kind === 'plan') onFocusConsumed?.(req.n)
      else onRevealConsumed?.(req.n)
      if (hidden) {
        // a reveal without a key, such as a task window's, says nothing
        if (req.kind === 'plan' || req.key) sayDoneHidden(req)
      } else if (req.kind === 'plan' && doneWithoutDates(req))
        window.showToast?.(
          `${req.key ?? 'This task'} can't be planned. ${DONE_WITHOUT_DATES}`,
          'error',
        )
      else if (why)
        window.showToast?.(
          `${req.key ?? 'This task'} can't be ${req.kind === 'plan' ? 'planned' : 'shown'} here. ${why}`,
          'error',
        )
      else if (req.kind === 'plan' || req.key) notOnRoadmap(req.key)
    }
  })
  /* A reveal, a group or a task without edit access leaves any open
     planning session alone. */
  const resolvedReveal = resolved.reveal
  useEffectR(() => {
    if (!resolvedReveal || acted.current.has(resolvedReveal.req.n)) return
    acted.current.add(resolvedReveal.req.n)
    return act(resolvedReveal)
  }, [resolvedReveal?.req.n])
  const resolvedPlan = resolved.plan
  useEffectR(() => {
    if (!resolvedPlan || acted.current.has(resolvedPlan.req.n)) return
    acted.current.add(resolvedPlan.req.n)
    return act(resolvedPlan)
  }, [resolvedPlan?.req.n])
  /** Acts on request `req`, resolved to the task with handle `id`; answers
      the cleanup of the frames that bring it into view. A plan request
      taken or refused since replaces this one, which then does nothing. */
  function act({ req, id }: { req: PendingRequest; id: string }) {
    const consumed = () =>
      req.kind === 'plan' ? onFocusConsumed?.(req.n) : onRevealConsumed?.(req.n)
    if (req.kind === 'plan' && (pendingRef.current.plan || req.n !== takenPlan.current)) {
      consumed()
      return
    }
    if (req.kind === 'plan') dropPlanAsk(req)
    const it = taskOf(id)
    if (!it) {
      consumed()
      return
    }
    if (req.kind === 'reveal' || P.isGroup(it) || !P.canWrite(it.project)) {
      openTo(it)
      setRevealed({ id: it.id, n: req.n, planned: askOf(req) })
      return bringIntoView(it, consumed)
    }
    // The task can change after the detail window requested planning.
    if (hideBacklog && it.status === 'backlog') {
      window.showToast?.(backlogHidden, 'info')
      consumed()
      return
    }
    // the planning task must be visible and draggable: a bar the session
    // can't show is a bar the session can't plan
    openTo(it)
    const wasUnscheduled = it.start == null
    let starter: { start: number; end: number } | undefined
    const orig = it.planDates
    plannedWrites.current = { id: it.id, writes: [] }
    setSessionDates(NO_DATES)
    // give an unscheduled issue a provisional bar to plan (due-capped, like the
    // Plan pickers); auto-fit refines its end once the workload arrives
    if (wasUnscheduled) {
      const dueWeek = it.due ? P.isoToWeek(it.due) : null
      let end = P.TODAY_WEEK + 1
      if (dueWeek != null) end = Math.min(end, dueWeek)
      starter = { start: Math.min(P.TODAY_WEEK, end), end }
      sendDates(it.id, starter)
    }
    // the session it replaces, if any, ends here, its dates as they were
    // saved, and this one sends its task with the read from now on
    const started: PlanSession = {
      issueId: it.id,
      org: it.org,
      uuid: it.uuid,
      key: it.key,
      project: it.project,
      autoFit: true,
      fitOnLoad: wasUnscheduled,
      noFit: false,
      orig,
    }
    sessionRef.current = started
    setSession(started)
    // Pan to the (possibly just placed) bar and center it. Consuming earlier
    // changes focusPlan and cancels these frames in the effect cleanup
    // before the task can be scrolled into view.
    return bringIntoView(it, consumed, starter)
  }
  /* A missing row only ends planning if the read asked for the session's
     task. A separate highlight can put that task second or push the read
     over the limit, so a failed highlight alone cannot end the session. */
  useEffectR(() => {
    const s = sessionRef.current
    if (!s) return
    const hidden = hiddenDone.some((t) => t.uuid === s.uuid)
    const primary = planned?.id === s.uuid
    const gone =
      hidden ||
      (view.state === 'ok'
        ? (primary || planned?.active?.id === s.uuid) && !rowTasks.some((t) => t.uuid === s.uuid)
        : primary && cannotPlanReason(view) !== null)
    if (!gone) return
    sessionRef.current = null
    plannedWrites.current = null
    setSession(null)
    closePlannedQuestion('')
    window.showToast?.(
      hidden
        ? `${s.key} is Done, and Done tasks are hidden on the Roadmap. Its dates stay as they were saved.`
        : `${s.key} left this roadmap. Its dates stay as they were saved.`,
      'info',
    )
  })

  /* WHAT THE WINDOW IS, in words — the accessible name and the tooltip of a
     glyph that has no label. Two endpoint chips used to say this at rest, in
     193px of toolbar; the ruler under the glyph says it in full and nine times
     over, so the button only has to answer when asked. */
  // a window wider than the Roadmap shows says so beside its glyph (resolveWin)
  const winCut = capped ? `First ${NW} of ${winWeeks(win).toLocaleString('en-US')} weeks` : null
  const winSays = `View window: ${P.fmtRange(w0, w1)}, ${NW} weeks${
    winCut ? `. ${winCut}, the most the Roadmap shows` : ''
  }`

  /* Auto-move works on the dependency answer's parts, the tasks linked to
     this Roadmap's tasks, here or in other projects, with the dates on
     screen for each task the Roadmap shows, so the count
     follows a saved drag at once. It moves nothing from part of its inputs:
     while they load, did not fit or failed, the button says why. It saves
     only as one batch of the visit's undo history (P.batchRoadmapChanges),
     so once that history is cleared (P.roadmapUndo.disabled) it says to
     leave the Roadmap and return. It also waits while a write is on its
     way (P.roadmapUndo.busy), a Roadmap write or any other, so a press
     never sends expected values a pending write has made stale. Above the
     early returns, as hooks. */
  const autoMoveInputs = view.deps.autoMove.state === 'ok' ? view.deps.autoMove.inputs : null
  const viewsNow = P.updates.views.getSnapshot()
  const partTasks = useMemoR(
    () =>
      autoMoveInputs &&
      autoMoveTasks(autoMoveInputs, isoToWeek, (uuid) => {
        const it = P.viewTask(ROADMAP_SLOT, uuid)
        return it ? { start: it.start, end: it.end, status: it.status } : undefined
      }),
    // the views' news covers every model and paint the dates come from
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [autoMoveInputs, viewsNow, P.gridEpoch],
  )
  // what the solver reads of the parts (autoMoveKey), so a delivery that
  // changed none of their dates, statuses, families, links or the reader's
  // right to edit each one's project moves nothing
  const partsRead = useMemoR(
    () => (autoMoveInputs && partTasks ? autoMoveKey(autoMoveInputs, partTasks) : ''),
    [autoMoveInputs, partTasks],
  )
  const pendingMoves: AutoMove[] = useMemoR(
    () => (autoMoveInputs && partTasks ? autoMoveMoves(autoMoveInputs, partTasks) : []),
    [partsRead],
  )
  const autoMoveBlock =
    autoMoveUnavailable(view.deps) ??
    (pendingMoves.length === 0
      ? null
      : P.roadmapUndo.disabled
        ? AUTO_MOVE_NO_HISTORY
        : P.roadmapUndo.busy
          ? 'Auto-move waits until your changes, here or elsewhere, are saved.'
          : null)
  const moves = autoMoveBlock ? [] : pendingMoves
  const autoMoveSays = autoMoveBlock ?? autoMoveTitle(moves.length)
  // the line beside the toolbar that says why no dependency arrow shows
  const depsLine = arrowsMissing(view.deps)
  const autoArrange = () => {
    if (!moves.length || !partTasks || P.refusePausedEdit()) return
    const rowOf = new Map(partTasks.map((t) => [t.id, t.row]))
    const count = moves.length
    // null only past the 24-hour expiry, which the store toasts, as the
    // button is off without a recording visit and behind a task window
    let planned: (typeof moves)[number] | undefined
    const saved = P.batchRoadmapChanges(() => {
      for (const m of moves) {
        // a task the Roadmap shows moves as its bar does; one only the
        // dependency answer holds moves from its stored dates
        const handle = P.viewTask(ROADMAP_SLOT, m.id)?.id
        if (handle) {
          P.updateIssue(handle, { start: m.start, end: m.end })
          if (plannedWrites.current?.id === handle) planned = m
        } else {
          const row = rowOf.get(m.id)
          if (row) void P.moveDependencyTask(row, m.start, m.end)
        }
      }
    })
    // the planning session's task moved by the person's own press, so the
    // dates are the session's to confirm or undo
    const sessionId = plannedWrites.current?.id
    if (planned && sessionId) noteSessionSend(sessionId, planned, saved ?? Promise.resolve(false))
    // once the server accepted the batch; a refusal is the store's toast,
    // and every task keeps its dates
    void saved?.then((ok) => {
      if (ok) window.showToast?.(`Moved ${count} task${count > 1 ? 's' : ''} after their blockers`)
    })
  }

  const toolbarNotices = (
    <>
      {showing && depsLine && (
        <p
          data-roadmap-deps={view.deps.state}
          role="status"
          className="[flex-basis:100%] [text-align:center] [font-size:var(--fs-xs)] [color:var(--text-3)]"
        >
          {depsLine}
        </p>
      )}
      {markersLine && (
        <p
          data-roadmap-milestones={markers.view.state}
          role="status"
          className="[flex-basis:100%] [display:flex] [flex-wrap:wrap] [align-items:center] [justify-content:center] [gap:0_8px] [text-align:center] [font-size:var(--fs-xs)] [color:var(--text-3)]"
        >
          {markersLine}
          {markers.view.state === 'failed' && (
            <Button type="button" variant="ghost" size="sm" onClick={markers.retry}>
              Retry
            </Button>
          )}
        </p>
      )}
    </>
  )

  // Keep controls available in empty states so filters can be cleared. Pass
  // moves explicitly, as an empty Roadmap offers none.
  const toolbarRow = (moves: { id: string; start: number; end: number }[]) => (
    <div
      ref={toolbarRef}
      data-roadmap-toolbar
      className={
        mobile ? 'flex shrink-0 flex-wrap items-center justify-center gap-2 pt-2 pb-3' : undefined
      }
    >
      <div
        data-filter-well
        className="flex min-w-0 flex-wrap items-center justify-center gap-1 rounded-md border border-border bg-background p-1"
      >
        <div data-filter-group className="flex min-w-0 flex-wrap items-center justify-center gap-1">
          {renderFilterControls(mobile, true)}
        </div>

        {/* the verbs wear the well's shape — quiet, the tighter radius its
            corners leave room for — the way ViewFilters' `ground` decides it */}
        <div data-roadmap-verbs className="flex shrink-0 items-center gap-1">
          {/* a milestone lands on ONE project's roadmap (0078) — across every
            them there is no project to put it on, so the button belongs to a
            project scope. Existing flags still render, and drag for people
            who can edit their project.
            "Milestone", not "New milestone": the row it now shares with the
            filters cannot afford the word, the diamond in front already says
            which kind of thing, and the shorter label fits beside the other
            verbs. */}
          {!mine && P.canAddMilestone(info.id) && (
            <Button
              type="button"
              variant="quiet"
              className={menuControl('well')}
              data-new-milestone
              onClick={() => actions.newMilestone({})}
            >
              <Icon name="diamond" size={16} />
              <MenuLabel>Milestone</MenuLabel>
            </Button>
          )}
          <RoadmapOptions
            priority={filters.priority}
            onPriority={actions.setPriorityFilter}
            showProjection={showProjection}
            onProjection={setShowProjection}
          />
          {/* "Auto-move" (deviation #236; "Auto-correct" before that, and
            "Auto-schedule" before that): it MOVES the tasks whose dates
            contradict a dependency they already have — after their blockers —
            and it can only ever be pressed when there are some. Neither old
            name said that: one promised a planner that fills an empty
            timeline, the other a judgement about what is correct. The
            `data-auto-correct` hook keeps its name — renaming one is a
            breaking change for the drives. */}
          <Button
            type="button"
            variant="quiet"
            className={menuControl('well')}
            data-auto-correct
            // why Auto-move offers no moves, the dependency read's state
            // where its inputs are not there, or waiting while a write is
            // on its way
            data-auto-move={
              autoMoveUnavailable(view.deps)
                ? view.deps.autoMove.state
                : autoMoveBlock === AUTO_MOVE_NO_HISTORY
                  ? 'no_history'
                  : autoMoveBlock
                    ? 'waiting'
                    : undefined
            }
            onClick={() => autoArrange()}
            disabled={moves.length === 0}
            title={
              moves.length === 0 && autoMoveBlock ? autoMoveBlock : autoMoveTitle(moves.length)
            }
          >
            <Icon name="arrowRightFromLine" size={16} />
            <MenuLabel>Auto-move</MenuLabel>
            <span className="flex w-[calc(4ch+12px)] !font-mono font-medium text-xs">
              {moves.length > 0 && (
                <span className="rounded-lg bg-primary-soft px-1.5 py-px text-text-1">
                  {moves.length}
                </span>
              )}
            </span>
          </Button>
          <RoadmapUndo ground="well" onUndo={undoPlanning} />
        </div>
      </div>
      {mobile && toolbarNotices}
    </div>
  )

  /* THE WINDOW'S TWO POPOVERS, in one place: the menu behind the calendar
     glyph and the range picker behind the menu's last row. Rendered by both
     the empty frame and the grid below, because the glyph they hang off is in
     the header — and an empty roadmap still has a header. */
  const winPops = (
    <>
      {winMenu && (
        <WinMenu
          x={winMenu.x}
          y={winMenu.y}
          opener={winMenu.opener}
          span={NW}
          isDefault={isDefaultWin}
          defaultWin={winDefault}
          defaultIsStock={winDefaultIsStock}
          onSpan={setSpan}
          onDefault={() => setWin(winDefault)}
          onSaveDefault={() => saveWinDefault(win)}
          // forgetting also LEAVES you on the stock default rather than on a
          // range that is no longer anybody's default — the row says "go back"
          onForgetDefault={() => {
            saveWinDefault(P.DEFAULT_WIN)
            setWin(P.DEFAULT_WIN)
          }}
          onCustom={() => {
            setPicker(winMenu)
            setWinMenu(null)
          }}
          onClose={() => setWinMenu(null)}
        />
      )}
      {picker && (
        <WinRangePicker
          x={picker.x}
          y={picker.y}
          opener={picker.opener}
          win={win}
          onApply={(w) => setWin(w)}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  )

  /* The frame an empty roadmap keeps: the toolbar, everything that still has
     something to do when there is no grid under it. The window controls are
     NOT here: they live in the timeline's header, which a person with no
     project does without in My view (emptyNote below). The phone shows
     its agenda in place of the timeline (showMobileAgenda above). */
  const mobileAgenda = (
    corrections: number,
    onAutoCorrect: () => void,
    empty?: React.ReactNode,
  ) => (
    <MobileRoadmap
      info={info}
      selection={view.selection}
      tasks={empty ? [] : rowTasks}
      hiddenDone={empty ? [] : hiddenDone}
      settled={view.current}
      filtered={clearable}
      filterControls={renderFilterControls(mobile, false)}
      overLimit={view.state === 'over_ceiling' || view.state === 'over_budget'}
      actions={actions}
      onTimeline={() => setMobileLayout('timeline')}
      corrections={corrections}
      correctionsTitle={corrections === 0 && empty === undefined ? autoMoveSays : undefined}
      onAutoCorrect={onAutoCorrect}
      undoControls={<RoadmapUndo onUndo={undoPlanning} />}
      section={mobileAgendaSection}
      onSectionChange={setMobileAgendaSection}
      taskState={mobileTaskState}
      onTaskStateChange={setMobileTaskState}
      empty={empty}
      milestones={agendaMilestones}
    />
  )
  const withMobileTimeline = (timeline: React.ReactNode) =>
    mobile ? (
      <LandscapeRoadmap
        title={info.name}
        planning={!!session}
        onClose={() => {
          if (sessionRef.current) cancelPlanning()
          returnToAgenda.current = true
          setMobileLayout('agenda')
        }}
      >
        {timeline}
      </LandscapeRoadmap>
    ) : (
      timeline
    )
  /** `timeline` with the Roadmap's root around it, the landscape portal
      on a phone. */
  const withRoot = (timeline: React.ReactNode) => (
    <RoadmapRoot view={view} milestones={markers.view.state}>
      {withMobileTimeline(timeline)}
    </RoadmapRoot>
  )
  const timelineToolbar = (moves: { id: string; start: number; end: number }[]) =>
    mobile ? (
      <details className="mobile-roadmap-timeline-tools mobile-roadmap-tools">
        <summary>
          <Icon name="sliders" size={16} />
          Filters &amp; planning
        </summary>
        {toolbarRow(moves)}
      </details>
    ) : (
      <>
        <WorkspaceToolbar>{toolbarRow(moves)}</WorkspaceToolbar>
        <div className="flex shrink-0 flex-wrap gap-2 px-5 pb-[var(--panel-gap)] empty:hidden">
          {toolbarNotices}
        </div>
      </>
    )
  // the phone's agenda shows the note in place of its sections (MobileRoadmap)
  const emptyFrame = (note: React.ReactNode) =>
    showMobileAgenda
      ? mobileAgenda(0, () => {}, note)
      : withMobileTimeline(
          <div className="roadmap-view [flex:1] [display:flex] [flex-direction:column] [overflow:hidden] [background:var(--bg)]">
            {timelineToolbar([])}
            {note}
          </div>,
        )

  // each track's chunks (stableChunks), kept across renders
  const chunkMemory = useRefR(new Map<string, ChunkMemory>())

  /* ---------- Team utilization: people owning work in the visible window ----------
     Membership follows the tasks the answer shows: those with a start and
     an owner that meet the window. Collapsed tracks still count, as folding
     a track hides its rows but doesn't remove them from the roadmap, and so
     do the Done tasks Hide Done in Roadmap gives no row, so Team reads the
     same with the setting on and off. Each person's load comes from the
     owner-load cache, registered under the Roadmap's own slot with how many
     of those tasks they own, so a guest's or Viewer's capped calls keep the
     people with the most rows. */
  const team: TeamPerson[] = []
  {
    const byOwner = new Map<string, { org: string; rows: number }>()
    for (const it of view.tasks) {
      if (it.start == null || !it.owner) continue
      if (getE(it) < w0 || getS(it) > w1) continue
      const was = byOwner.get(it.owner)
      if (was) was.rows++
      else byOwner.set(it.owner, { org: it.org, rows: 1 })
    }
    // every owner stays, one not loaded yet in place by id after the named
    // people, never dropped
    for (const [id, place] of byOwner)
      team.push({ id, ...place, person: P.person(id, place.org) ?? { state: 'loading', id } })
    team.sort((a, b) => {
      const an = sortName(a.person, 'Unknown user')
      const bn = sortName(b.person, 'Unknown user')
      if (an === undefined || bn === undefined)
        return an !== undefined ? -1 : bn !== undefined ? 1 : a.id.localeCompare(b.id)
      return an.localeCompare(bn) || a.id.localeCompare(b.id)
    })
  }
  const teamKey = team.map((p) => `${p.org}:${p.id}:${p.rows}`).join()
  useEffectR(() => {
    P.watchRoadmapTeam(team.map((p) => ({ org: p.org, owner: p.id, cards: p.rows })))
    // the people's signature covers the list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamKey])

  /* ---------- empty state ---------- */
  /* Why a scope has nothing to schedule. In a project or sub-project, and
     in My view, the timeline stays behind the note, as it does behind
     "Nothing matches your filters", with its week header and window
     controls, and in a project with its header's flags of the window. The
     empty state says why there are no rows, not that the scope plans
     nothing. My view has no flags then, as they sit on the rows. A person
     with no project shows the note alone in My view (emptyFrame). The
     phone's agenda lists
     the scope's milestones under its note. */
  const note = (
    <RoadmapNote
      view={view}
      info={info}
      actions={actions}
      phone={mobile}
      priorityPath={
        showMobileAgenda ? `Filters → ${priorityName ?? 'Priority'}` : `${optionsPath} → Priority`
      }
    />
  )
  let emptyNote: React.ReactNode = null
  // My view holds nothing of mine: whether the person sees any project or
  // sub-project at all is the server's word (useHolds)
  const mineEmpty = mine && view.state === 'ok' && !!held && held.size === 0
  if (!mine && info.isMeta && view.selection !== null && view.selection.length === 0) {
    emptyNote = (
      <EmptyState
        icon="timeline"
        title="Nothing to schedule yet"
        hint="Tasks live in sub-projects."
        actionLabel={P.canManageOwnProjectAccess(info.id) ? 'New sub-project' : undefined}
        onAction={() => actions.newProject({ parent: info.id })}
      />
    )
  } else if (mineEmpty && holds === 'none') {
    emptyNote = (
      <NoProjects
        icon="timeline"
        title="Nothing to schedule yet"
        onNewProject={() => actions.newProject({ kind: 'program' })}
      />
    )
  } else if (mineEmpty && holds === 'no_sub') {
    emptyNote = (
      <EmptyState
        icon="timeline"
        title="Nothing to schedule yet"
        hint="Tasks live in sub-projects."
      />
    )
  } else if (!showing) {
    // the answer's state: a wait, a limit, a failure, never part of a
    // Roadmap
    emptyNote = note
  } else if (mine && view.state === 'ok' && held && held.size === 0) {
    /* My view empties for a reason of its own, and the test above can't see
       it: the sub-projects all exist, they just hold none of my work — so the
       rail is empty while `subIds` is not. Without this it renders as a bare
       grid of weeks with nothing in it and no explanation. (The Board and
       Overview reach the same state through their own `scoped.length === 0`.)
       Asked of the SCOPE's own set, the answer's held sub-projects, never of
       `tracks`: since deviation #50 a toolbar filter can empty the rail too,
       and that has its own note, one the Clear button can actually act on.
       Only a current answer says so, never a wait or a refusal. */
    emptyNote = <EmptyState icon="user" title="Nothing assigned to you" />
  }
  /* The phone agenda's milestone sections, the Overview's
     (views/useScopeMilestones.ts) on the Roadmap page's own slots, read
     here rather than in MobileRoadmap, which mounts anew after the
     landscape timeline, a planning session or a reveal, so a Load more and
     an open Past outlive those and a return shows the kept rows as
     refreshing. They read only while the agenda shows its milestones, as
     it does under a note whatever its section, and stop and keep their
     answers otherwise; P.releaseRoadmap frees them. */
  const agendaMilestones = useScopeMilestones(
    info,
    AGENDA_MILESTONE_SLOTS,
    showMobileAgenda && (!!emptyNote || mobileAgendaSection === 'milestones'),
  )
  if (emptyNote && mineEmpty && holds === 'none')
    return (
      <RoadmapRoot view={view} milestones={markers.view.state}>
        {emptyFrame(emptyNote)}
      </RoadmapRoot>
    )

  /* Build rows; tasks within a group ordered by COMMITTED start date, so the
     list re-sorts only when a drag is released, never mid-drag.

     A track holding several sub-projects (a sentinel scope) gets one **sub-project
     header** per sub-project, so the timeline reads project → sub-project →
     task instead of dropping every discipline's work into one flat list. The
     headers collapse from the same `collapsed` set as the tracks do — project
     and sub-project ids can't collide — so folding one discipline away works
     exactly like folding a track. Inside one project the track already IS the
     sub-project, so there is nothing to insert. */
  const emit = (out, subIds, proj, pid) => {
    const dated = [],
      undated = []
    subIds.forEach((id) => {
      const b = bucket.get(id)
      if (b) {
        dated.push(...b.dated)
        undated.push(...b.undated)
      }
    })
    dated
      .sort((a, b) => a.start - b.start)
      .forEach((t) => {
        out.push({ kind: 'task', proj, issue: t, pid })
      })
    // undated issues after the scheduled rows (due-date order, undated last)
    undated
      .sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : 0))
      .forEach((t) => {
        out.push({ kind: 'unsched', proj, issue: t, pid })
      })
  }
  const rows = []
  tracks.forEach((tr) => {
    const proj = tr.proj
    const pid = proj.id
    rows.push({ kind: 'track', proj, pid, subIds: tr.subIds })
    if (!isOpen(pid)) return
    if (tr.subIds.length === 1 && tr.subIds[0] === pid) {
      emit(rows, tr.subIds, proj, pid)
      return
    }
    // the same rule the track list follows, one altitude down: a discipline I
    // hold no task in — or that the filter row has emptied — gets no band
    // either, or the track opens onto a stack of empty headings
    tr.subIds
      .filter(shows)
      .map((id) => P.project(id))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((sp) => {
        rows.push({ kind: 'sub', proj: sp, pid: sp.id, parentPid: pid, subIds: [sp.id] })
        if (isOpen(sp.id)) emit(rows, [sp.id], sp, sp.id)
      })
  })

  // one indent rule for the whole rail: task rows step past a sub-project
  // header only where the roadmap actually has them
  const hasSubHeads = rows.some((r) => r.kind === 'sub')
  /* Every track hides itself when a filter empties it, so a zero-match filter
     leaves the rail bare. Say so, with the same words and the same one
     action the board's note carries. It stays INSIDE the timeline rather
     than replacing it with a full-screen empty state. The window controls
     and the week grid are still the answer to "what am I looking at", and a
     filter is a thing you undo, not a state you are in. In a project or
     sub-project the header's milestone flags stay too. My view's flags sit
     on the tracks' rows, so they go with the tracks the filter prunes. */
  // only a current answer says nothing matches, never one on its way
  const noMatches = clearable && tracks.length === 0 && view.current
  // every task a current answer brings is Done and Hide Done in Roadmap
  // hides it, which the note says in place of an empty rail's silence
  const allHidden = view.current && rowTasks.length === 0 && hiddenDone.length > 0

  // vertical layout + bar geometry for dependency arrows (windowed bars only)
  const laid: LaidRow[] = []
  let top = 0
  const geom = {}
  rows.forEach((row) => {
    const h = ROW_H[row.kind]
    laid.push({
      row,
      top,
      h,
      start: row.issue ? getS(row.issue) : null,
      end: row.issue ? getE(row.issue) : null,
      stale:
        row.kind !== 'track' && row.kind !== 'sub' && !!row.issue && view.family.stale(row.issue),
      started: row.kind === 'task' && P.isGroup(row.issue) && subtasksStarted(row.issue),
    })
    if (row.kind === 'task' && getS(row.issue) != null) {
      const s = getS(row.issue),
        e = getE(row.issue)
      if (e >= w0 && s <= w1) {
        const barMid = 8 + 10
        // clamped to the grid edges: a clipped bar's arrow must anchor at its
        // visible edge, not at virtual coordinates past the timeline border
        // GRID_X: week 0 starts after the rail AND after the gutter the back
        // arrow stands in. Reading these off LABEL_W would point them all into the
        // gutter instead of at the bars they connect.
        geom[row.issue.id] = {
          x0: Math.max(GRID_X, GRID_X + (s - w0) * weekW),
          x1: Math.min(GRID_X + NW * weekW, GRID_X + (e + 1 - w0) * weekW - 6),
          yc: top + barMid,
        }
      }
    }
    top += h + 1
  })
  const totalH = top

  // effective highlight: only while the selected person is actually in the strip
  const hl = hlUser && team.some((p) => p.id === hlUser) ? hlUser : null
  // the rows ring and fade for it only while the person owns a task row
  // shown: Team also counts the owners of tasks under a collapsed heading
  // and of Done tasks Hide Done in Roadmap hides, and would otherwise fade
  // every row with none to highlight
  const hlRows = hl && rows.some((row) => row.issue?.owner === hl) ? hl : null
  const activeResourceWeek =
    stripMode !== 'min' &&
    team.length > 0 &&
    resourceWeek !== null &&
    resourceWeek >= w0 &&
    resourceWeek <= w1
      ? resourceWeek
      : null
  const splitT = splitAreaH || 480
  /* A project's or sub-project's milestone flags in the header, each in
     the row that keeps its label readable (roadmap/flagLanes.ts), and the
     header's height for them. The flag rows take at most what the split
     area leaves after Team's smallest strip, the week numbers and a
     project, a sub-project and a task row (or every row, when there are
     fewer), so a short screen, such as a phone turned to landscape, keeps
     tasks in view. Rows past that, for a week with more milestones, scroll
     in the band, and its labels end before the band's scrollbar. Rows come
     from the saved weeks, so a drag moves only its flag. My view's header
     has no band, and is the band's height shorter. */
  const flagLanes = flagLanesIn(
    splitT -
      PANEL_GAP -
      canvasPadB -
      stripHeight(Math.min(1, team.length)) -
      (HEAD_PAD_T + WEEK_BAND_H + 1 + 2) -
      Math.min(totalH, ROW_H.track + ROW_H.sub + ROW_H.task),
  )
  const shownMilestones = projMilestones.filter((m) => msWeek(m) >= w0 && msWeek(m) <= w1)
  const flagRows = layoutFlags(
    projMilestones
      .filter((m) => m.week >= w0 && m.week <= w1)
      .map((m) => ({ id: m.id, week: m.week, name: m.name, live: msWeek(m) })),
    { w0, weekW, end: NW * weekW, maxLanes: flagLanes, view: msView },
  )
  const flagsScroll = flagRows.lanes > flagLanes
  const msBandH = mine ? 0 : flagBandHeight(Math.min(flagRows.lanes, flagLanes))
  const headH = HEAD_PAD_T + WEEK_BAND_H + msBandH
  // Fit all visible people in Team utilization up to a 620px
  // panel. Leave the actual timeline's header, project/sub-project bands and
  // several task rows above it; smaller viewports scroll the remaining people.
  // Header and its rule, the rows, and the panel's two borders.
  const roadContentH = headH + 1 + totalH + 2
  const roadMinimum = Math.min(roadContentH, headH + ROW_H.track + ROW_H.sub + ROW_H.task * 3 + 6)
  const stripCap = Math.min(
    620,
    Math.max(stripHeight(Math.min(1, team.length)), splitT - PANEL_GAP - canvasPadB - roadMinimum),
  )
  const stripH =
    stripMode === 'min' ? STRIP_HEAD_H + 2 : Math.min(stripHeight(team.length), stripCap)

  /* Dependency pairs (blocker -> blocked) from the dependency answer, every
     blocks link between two of the selection's tasks with a span, kept
     where both bars are on screen. Their colors and rings read the bars'
     live dates, so they follow a drag. A task scheduled by a pending write
     shows its arrows once the write saved and the read answered again. */
  const deps = view.deps.pairs.filter((dp) => geom[dp.blocker] && geom[dp.blocked])
  const late = (dp: { blocker: string; blocked: string }) => {
    const blocker = taskOf(dp.blocker)
    const blocked = taskOf(dp.blocked)
    return !!blocker && !!blocked && getE(blocker) >= getS(blocked)
  }
  const barRing: Record<string, string> = {}
  deps.forEach((dp) => {
    if (late(dp)) barRing[dp.blocked] = 'color-mix(in oklab, var(--danger) 67%, transparent)'
  })

  // month boundaries across the window — the weeks whose first workday opens
  // a new month, so every month line sits on a week boundary (the window's
  // own left edge is not one). With the month band gone these carry the month
  // rhythm on their own: a solid gridline, and a brighter date in the cell
  // that opens the month. Team utilization's week lines read the same set.
  const monthStarts = monthStartWeeks(w0, w1)
  const timelineW = NW * weekW
  const dueX = (iso) =>
    ((P.isoToDate(iso).getTime() - P.weekToDate(w0).getTime()) / 86400000) * (weekW / 7)

  // The due tick of a scheduled row: a day-precise line, whose hover text
  // spells out the judgment. Null when the due date is outside the window
  // (x === timelineW is the Monday AFTER the last visible week). The
  // judgment is about the DUE date only: with delay tracking (0064) it uses
  // the projected finish.
  const dueMark = (iss) => {
    const x = dueX(iss.due)
    if (x < 0 || x >= timelineW) return null
    const dueT = P.isoToDate(iss.due).getTime()
    const endW = getE(iss)
    const wkStart = endW != null ? P.weekToDate(endW).getTime() : null
    const wkEnd = endW != null ? P.weekToDate(endW + 1).getTime() - 86400000 : null
    const di = P.tracksDelay(iss) ? P.delayOf(iss) : null
    let state: string
    if (P.isDone(iss)) state = 'Done'
    // the owner's load could not be read, so the plan says nothing either way
    else if (P.delayUnknown(iss)) state = 'Delay unknown'
    else if (di && di.status === 'late')
      state = iss.due < P.TODAY_ISO ? 'overdue' : 'projected to finish after the due date'
    else if (di && di.fin != null && di.fin === P.isoToWeek(iss.due))
      state = 'tight, projected to finish in the due week'
    else if (di) state = 'on track, projected to finish before the due date'
    else if (iss.due < P.TODAY_ISO) state = 'overdue'
    else if (wkStart != null && dueT < wkStart) state = 'planned end is after the due date'
    else if (wkEnd != null && dueT <= wkEnd) state = 'tight, due falls in the final planned week'
    // subtasks Qivo could not read may end later, so the plan it read
    // cannot show the group finishing before its due date
    else if (P.isGroup(iss) && view.family.partial(iss))
      state = 'Qivo could not read all of its subtasks'
    else state = 'on track, plan ends before the due date'
    return { x, state }
  }

  // every gridline sits on a week boundary — the first workday of that week:
  // month-start weeks get a solid line (aligned with the header's month
  // segments), every other week a thin dashed one. The today line is the one
  // exception: like a due-date marker it is drawn at DAY precision (TODAY_POS),
  // so it sits inside its week's column on the actual date. It is also the only
  // guide that carries the hook and the tooltip: the line the header used to
  // draw is gone, so `[data-today]` and the date-on-hover live here now — once
  // per row, because the "line" has always been one segment per row rather than
  // one element. The topmost segment is where it begins, directly under the
  // header's bottom border.
  const resourceWeekHighlight = () =>
    activeResourceWeek !== null && (
      <div
        aria-hidden="true"
        data-resource-week-column={activeResourceWeek}
        className="roadmap-resource-week"
        style={{ left: (activeResourceWeek - w0) * weekW, width: weekW }}
      />
    )
  /* The milestones whose guides and flags a row of track `track` draws:
     in My view that track's own, elsewhere the header's, through every
     row. */
  const milestonesOf = (track: string): readonly MilestoneVM[] =>
    mine ? (trackMilestones.get(track) ?? []) : projMilestones
  /* What a row's guides read, by track, so a drag of one project's
     milestone renders that track's rows and no other's (a rename changes
     only the track row's flags key, trackFlagsKeyOf). It holds the grid,
     today, the window, the week width, the resource week, and each
     milestone's id and the week it is drawn in. */
  const guidesKeys = new Map<string, string>()
  const guidesKeyOf = (track: string) => {
    const key = mine ? track : ''
    let found = guidesKeys.get(key)
    if (found === undefined) {
      found = JSON.stringify([
        P.gridEpoch,
        P.TODAY_ISO,
        P.TODAY_POS,
        w0,
        w1,
        weekW,
        activeResourceWeek,
        milestonesOf(track).map((milestone) => [milestone.id, msWeek(milestone)]),
      ])
      guidesKeys.set(key, found)
    }
    return found
  }
  const guides = (track: string) => (
    <>
      {resourceWeekHighlight()}
      <WeekLines w0={w0} w1={w1} weekW={weekW} monthStarts={monthStarts} />
      {milestonesOf(track)
        .filter((m) => msWeek(m) >= w0 && msWeek(m) <= w1)
        .map((m) => (
          <div
            key={m.id}
            data-msguide={m.id}
            style={{
              left: (msWeek(m) - w0) * weekW,
              borderLeft: `1px dashed color-mix(in oklab, ${P.MILESTONE_COLOR} 40%, transparent)`,
            }}
            className="[position:absolute] [top:0] [bottom:0] [width:0]"
          />
        ))}
      {P.TODAY_WEEK >= w0 && P.TODAY_WEEK <= w1 && (
        <HoverTooltip content={`Today, ${P.fmtISO(P.TODAY_ISO)}`}>
          <div
            data-today
            tabIndex={-1}
            style={{ left: (P.TODAY_POS - w0) * weekW }}
            className="[position:absolute] [top:0] [bottom:0] [width:2px] [background:var(--primary)] [opacity:0.9]"
          />
        </HoverTooltip>
      )}
    </>
  )

  /* My view's flags on track `track`'s row, in the rows of flags its
     height holds (roadmap/flagLanes.ts layoutTrackFlags), at its bottom and
     not scrolling, drawn in the order the layout gives them, so a crowded
     week's nudged diamonds each draw over the one before. A flag rides with
     its row, so a pinned heading keeps it in sight and a folded track keeps
     it. A drag stays in its row. The box takes no pointer, so the row's
     Today line keeps its tooltip under it, and only the flags take it
     (MilestoneFlag). */
  const trackFlagsKeyOf = (track: string) =>
    JSON.stringify([
      P.gridEpoch,
      w0,
      w1,
      weekW,
      milestonesOf(track).map((m) => [m.id, m.week, msWeek(m), m.name, P.canWrite(m.project)]),
    ])
  const trackFlags = (track: string) => {
    const flags = milestonesOf(track).filter((m) => m.week >= w0 && m.week <= w1)
    const places = layoutTrackFlags(
      flags.map((m) => ({ id: m.id, week: m.week, name: m.name, live: msWeek(m) })),
      { w0, weekW, end: NW * weekW },
    )
    const byId = new Map(flags.map((m) => [m.id, m]))
    return (
      <div
        data-msrow={track}
        style={{ height: TRACK_FLAGS_H }}
        className="[position:absolute] [left:0] [right:0] [bottom:0] [pointer-events:none]"
      >
        {[...places].map(([id, place]) => {
          const m = byId.get(id)
          return (
            m &&
            msWeek(m) >= w0 &&
            msWeek(m) <= w1 && (
              <MilestoneFlag
                key={m.id}
                m={m}
                week={msWeek(m)}
                w0={w0}
                w1={w1}
                weekW={weekW}
                place={place}
                movable={P.canWrite(m.project)}
                onLive={msOnLive}
                onCommit={msCommit}
                onEdit={editMilestone}
              />
            )
          )
        })}
      </div>
    )
  }

  /* Heading rows PIN while the rows they head scroll past, so a long track
     never leaves you reading nameless bars. A sticky element travels only
     inside its own containing block, which is why the flat row list is
     regrouped into one container per track and one per sub-project band —
     the track's heading then rides the top of the pane until the track ends
     and the next one pushes it out, and a band's heading does the same one
     step down. Row ORDER, the row heights and the `top` offsets `geom` gave
     the dependency arrows are all untouched: this only nests what was flat.
     A track always opens its group (`rows` is built that way), but the guard
     keeps a stray leading row out of a crash rather than into one. */
  const groups = []
  laid.forEach((L) => {
    if (L.row.kind === 'track') {
      groups.push({ head: L, own: [], bands: [] })
      return
    }
    const g = groups[groups.length - 1]
    if (!g) return
    if (L.row.kind === 'sub') {
      g.bands.push({ head: L, rows: [] })
      return
    }
    ;(g.bands.length ? g.bands[g.bands.length - 1].rows : g.own).push(L)
  })

  // an empty scope offers no moves, as its emptyFrame does
  if (showMobileAgenda)
    return (
      <RoadmapRoot view={view} milestones={markers.view.state}>
        {emptyNote ? mobileAgenda(0, () => {}, emptyNote) : mobileAgenda(moves.length, autoArrange)}
      </RoadmapRoot>
    )

  return withRoot(
    <div className="roadmap-view [flex:1] [display:flex] [flex-direction:column] [overflow:hidden] [background:var(--bg)]">
      {/* The row is drawn by `toolbarRow` above, so that the empty states can
          draw it too — see its header for why that matters. */}
      {timelineToolbar(emptyNote ? [] : moves)}

      {winPops}

      <div
        ref={splitRefBox.current}
        className="[flex:1] [display:flex] [flex-direction:column] [overflow:hidden]"
      >
        <div
          data-roadmap-panel
          style={{
            margin: `0 ${canvasPadX}px`,
          }}
          className={`flex flex-col overflow-hidden rounded-lg border border-border bg-surface-1 shadow-card ${
            stripMode === 'max' ? 'flex-none' : 'min-h-0 flex-initial'
          }`}
        >
          {/* The panel is as tall as its rows and no taller: a short roadmap
              ends after its last row and Team follows directly beneath it,
              with the canvas showing through the rest. Only when the rows
              outgrow the space Team leaves does the panel shrink and scroll. */}
          {/* The header has its own horizontal viewport, sized to the task
              scrollport so its week columns exclude the vertical scrollbar. */}
          <div className="shrink-0 border-b border-border">
            <div
              data-roadmap-header
              ref={headerElRef}
              style={{ width: paneW || undefined }}
              className="overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              onScroll={(e) => syncRailClip(e.currentTarget.scrollLeft)}
            >
              <div style={{ minWidth: GRID_X + timelineW + GUTTER_W }} className="flex">
                {/* column head: the master fold sits in the chevron column the track
              rows use, so it reads as the one above all of them. Both ride the
              week band's centre line, so the rail's heading and the week
              numbers read as one row. */}
                <div
                  style={{
                    width: LABEL_W,
                    padding: `${HEAD_PAD_T + Math.round((WEEK_BAND_H - 32) / 2)}px 12px 0`,
                  }}
                  className="[flex-shrink:0] [position:sticky] [left:0] [z-index:2] [border-right:1px_solid_var(--border)] [display:flex] [align-items:flex-start] [gap:8px] [font-size:var(--fs-sm)] [font-weight:600] [color:var(--text-1)]"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-rail-fold={anyCollapsed ? 'expand' : 'collapse'}
                    className="size-8"
                    onClick={foldAll}
                    aria-label={
                      anyCollapsed
                        ? 'Expand all projects and sub-projects'
                        : 'Collapse all projects and sub-projects'
                    }
                    title={
                      anyCollapsed
                        ? 'Expand all projects and sub-projects'
                        : 'Collapse all projects and sub-projects'
                    }
                  >
                    <Icon name={anyCollapsed ? 'chevronsDown' : 'chevronsUp'} size={16} />
                  </Button>
                  {/* hooked, because the cell no longer holds only this word: a check
                that read the cell's text to prove the heading says "Task" would
                now be reading the glyphs' company too */}
                  <span data-rail-cap className="[line-height:32px]">
                    Task
                  </span>

                  {/* ═══ THE VIEW WINDOW, in the corner of its own column heading ═══
                The far end of the heading row is the only 100px on this screen
                that was carrying nothing, and it is directly above the rail
                and beside the weeks — so a control for WHICH weeks lands
                between the two things it concerns. Two glyphs, no borders:
                they sit on the header's own ground beside a word, and a pair
                of framed buttons up here would read as a toolbar that had
                slipped into the grid. .iconbtn is already borderless and
                answers on hover, which is the affordance.

                THE RESET ONLY EXISTS WHEN IT CAN DO SOMETHING. A permanently
                dimmed ⟲ is a control you have to check before you can use it;
                absent, its arrival IS the signal that the view has moved off
                the default. It appears to the LEFT of the calendar so the
                calendar — the one that is always there — never moves. */}
                  <span
                    data-win-controls
                    className="[margin-left:auto] [display:inline-flex] [align-items:center] [gap:8px]"
                  >
                    {!isDefaultWin && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        data-win="reset"
                        className="size-8"
                        onClick={() => setWin(winDefault)}
                        aria-label="Restore the default window"
                        title={`Restore the default window (${P.winLabel(winDefault)})`}
                      >
                        <Icon name="rotateCcw" size={16} />
                      </Button>
                    )}
                    {winCut && (
                      <HoverTooltip content={winSays}>
                        <span
                          tabIndex={-1}
                          data-win-capped
                          className="[font-size:var(--fs-xs)] [color:var(--text-3)] [white-space:nowrap]"
                        >
                          {winCut}
                        </span>
                      </HoverTooltip>
                    )}
                    <WinMenuButton open={!!winMenu} label={winSays} onOpen={setWinMenu} />
                  </span>
                </div>
                {/* ═══ THE PAN ARROWS, one at each end of the ruler ═══════════════
              Press the end you want to see more of. They were two of the five
              controls in the toolbar row, where "back" and "forward" had to be
              read as words for a direction the screen was not pointing in;
              here the control IS the edge it moves toward.

              BESIDE the week cells, never over them — that is what the gutter
              is for, and it is why the weeks are sized against a pane
              2 × GUTTER_W narrower. An arrow floating on top of the first
              column would cover the one label that column has.

              STICKY, because past about twenty weeks the cells hit their 24px
              floor and the grid scrolls sideways: an arrow that scrolled away
              with the band would be gone exactly when the window is too wide
              to read. The left one pins against the rail, the right one
              against the pane's edge. */}
                <div
                  style={{
                    width: GUTTER_W,
                    left: LABEL_W,
                    padding: `${HEAD_PAD_T}px 0 ${msBandH}px`,
                  }}
                  className="roadmap-edge-column roadmap-edge-before [position:sticky] [z-index:3] [display:grid] [place-items:center]"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-win="back"
                    className="size-8"
                    onClick={() => setWin(P.shiftWin(win, -jump))}
                    aria-label={`Back ${jump} weeks`}
                    title={`Back ${jump} week${jump > 1 ? 's' : ''}`}
                  >
                    <Icon name="chevronLeft" size={16} />
                  </Button>
                </div>

                <div
                  style={{
                    width: timelineW,
                    height: headH,
                    // Keep the week ruler between its two pinned pan controls.
                    clipPath: `inset(0 max(0px, calc(${GRID_X + timelineW + GUTTER_W - paneW}px - var(--roadmap-scroll-left, 0px))) 0 var(--roadmap-scroll-left, 0px))`,
                  }}
                  className="[position:relative] [overflow:hidden]"
                >
                  {resourceWeekHighlight()}
                  {/* week band — the header's only labels now: calendar week number
                over the week's first workday. The week that OPENS a month
                brightens its date (with the month band gone, that plus the
                solid boundary gridline is the month rhythm), and the week
                that opens a YEAR appends it — the one thing the removed band
                said that no week label does. Every cell's full date and
                week-year stay one hover away, in the tooltip. Narrow columns
                drop the date, then the "W". */}
                  {Array.from({ length: NW }).map((_, i) => {
                    const w = w0 + i
                    const wk = P.weekNumberOf(w)
                    const d = P.weekToDate(w)
                    const curWeek = w === P.TODAY_WEEK
                    const opensMonth = monthStarts.has(w)
                    // ≥54 is the width "26 Jan 27" needs — a year that would be cut
                    // off mid-digit is worse than one the tooltip still carries
                    const opensYear =
                      weekW >= 54 &&
                      d.getMonth() === 0 &&
                      (i === 0 || P.weekToDate(w - 1).getFullYear() !== d.getFullYear())
                    return (
                      <HoverTooltip
                        key={w}
                        content={
                          'Week ' +
                          wk.num +
                          ' of ' +
                          wk.year +
                          ', starts ' +
                          P.fmtFull(d) +
                          (curWeek ? `, today is ${P.fmtISO(P.TODAY_ISO)}` : '')
                        }
                      >
                        <div
                          data-wkcell={w}
                          data-wkcur={curWeek ? '1' : undefined}
                          data-resource-week-active={activeResourceWeek === w || undefined}
                          style={{
                            left: i * weekW,
                            width: weekW,
                            top: HEAD_PAD_T,
                            height: WEEK_BAND_H,
                            borderLeft:
                              i > 0
                                ? opensMonth
                                  ? '1px solid var(--border-strong)'
                                  : '1px dashed var(--border)'
                                : 'none',
                            background:
                              activeResourceWeek === null && curWeek
                                ? 'var(--accent-soft)'
                                : 'transparent',
                          }}
                          className="[position:absolute] [display:flex] [flex-direction:column] [justify-content:center] [gap:1px] [padding:0_0_0_6px] [overflow:hidden]"
                        >
                          <span
                            style={{
                              fontSize: weekW >= 34 ? 'var(--fs-base)' : 'var(--fs-sm)',
                            }}
                            className="!font-mono [font-weight:700] [line-height:1.15] [white-space:nowrap] [color:var(--text-1)]"
                          >
                            {weekW >= 30 ? `W${wk.num}` : wk.num}
                          </span>
                          {weekW >= 46 && (
                            <span
                              style={{
                                fontWeight: opensMonth ? 600 : 500,
                              }}
                              className="[font-size:var(--fs-xs)] [line-height:1.15] [white-space:nowrap] [color:var(--text-2)]"
                            >
                              {P.fmtDate(d) +
                                (opensYear ? ` ${String(d.getFullYear()).slice(2)}` : '')}
                            </span>
                          )}
                        </div>
                      </HoverTooltip>
                    )
                  })}
                  {/* a project's or sub-project's flags; My view's sit on rows */}
                  {!mine && (
                    <FlagBand
                      width={timelineW}
                      height={msBandH}
                      lanes={flagRows.lanes}
                      scrolls={flagsScroll}
                      busy={markers.view.busy}
                      onView={onMsView}
                    >
                      {shownMilestones.map((m) => {
                        const place = flagRows.places.get(m.id)
                        return (
                          place && (
                            <MilestoneFlag
                              key={m.id}
                              m={m}
                              week={msWeek(m)}
                              w0={w0}
                              w1={w1}
                              weekW={weekW}
                              place={place}
                              movable={P.canWrite(m.project)}
                              onLive={msOnLive}
                              onCommit={msCommit}
                              onEdit={editMilestone}
                            />
                          )
                        )
                      })}
                    </FlagBand>
                  )}
                  {/* THE TODAY LINE IS NOT DRAWN HERE. It belongs to the grid, and
                it starts under the header's bottom border — where the rows do.
                Run up through this band and it crosses the one row of text the
                header has, striking through a week number to say a thing that
                band already says twice: the current week's cell is tinted and
                its label is in the accent colour. A ruler's own markings are
                what a ruler is for; the line measures what is under it. */}
                </div>

                {/* the forward arrow's gutter — pinned to the pane's right edge for
              the same reason its twin pins to the rail */}
                <div
                  style={{ width: GUTTER_W, padding: `${HEAD_PAD_T}px 0 ${msBandH}px` }}
                  className="roadmap-edge-column roadmap-edge-after [position:sticky] [right:0] [z-index:3] [display:grid] [place-items:center]"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-win="fwd"
                    className="size-8"
                    onClick={() => setWin(P.shiftWin(win, jump))}
                    aria-label={`Forward ${jump} weeks`}
                    title={`Forward ${jump} week${jump > 1 ? 's' : ''}`}
                  >
                    <Icon name="chevronRight" size={16} />
                  </Button>
                  {/* beside a scrolling flag band, how many flags its rows
                  above and below the ones in sight hold, as a phone shows
                  the band's scrollbar only while it moves */}
                  {(flagRows.above > 0 || flagRows.below > 0) && (
                    <div
                      aria-hidden
                      style={{ height: msBandH }}
                      className="[position:absolute] [left:0] [right:0] [bottom:0] [display:flex] [flex-direction:column] [justify-content:space-between] [align-items:center] [padding:2px_0] [pointer-events:none] [font-size:var(--fs-2xs)] [line-height:13px] [font-weight:600] [color:var(--text-3)] [white-space:nowrap]"
                    >
                      <span data-msband-more={flagRows.above > 0 ? 'above' : undefined}>
                        {flagRows.above > 0 && `+${flagRows.above} more`}
                      </span>
                      <span data-msband-more={flagRows.below > 0 ? 'below' : undefined}>
                        {flagRows.below > 0 && `+${flagRows.below} more`}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
          <div
            data-scroll
            ref={paneRef}
            onBlur={(e) => {
              if (document.activeElement !== e.target) edgeFocus.current = null
            }}
            onScroll={(e) => {
              const pending = edgeFocus.current
              if (pending?.follow) {
                const { scrollTop, clientHeight } = e.currentTarget
                const { top, height } = pending.follow
                if (height !== clientHeight) {
                  pending.follow = { top: scrollTop, height: clientHeight }
                } else if (top !== scrollTop) pending.follow = null
              }
              syncRailClip(e.currentTarget.scrollLeft)
              syncPinnedHeaders()
            }}
            className={`[scrollbar-gutter:stable] ${
              stripMode === 'max' ? 'h-0 flex-none overflow-hidden' : 'min-h-0 flex-1 overflow-auto'
            }`}
          >
            {/* Keep a nonempty scroll extent when Team hides the task rows. */}
            <div style={{ minWidth: GRID_X + timelineW + GUTTER_W }} className="min-h-px">
              {/* rows + dependency overlay */}
              <div
                hidden={stripMode === 'max'}
                style={{ width: GRID_X + timelineW + GUTTER_W }}
                className="relative min-w-full"
              >
                {(() => {
                  /* Row `L` of track `track`, whose milestones' guides it
                     draws, and on a track row in My view their flags. */
                  const renderRow = (L: LaidRow, track: string) => {
                    const { row, h, top } = L
                    const isTrack = row.kind === 'track'
                    const isSub = row.kind === 'sub'
                    const isGroup = isTrack || isSub // the two heading kinds
                    const planning = !isGroup && session?.issueId === row.issue.id
                    // planning and a read-only reveal wear the same spotlight
                    const revealing = !isGroup && revealed?.id === row.issue.id
                    const spotlit = planning || revealing
                    const remH = isGroup ? (view.remaining(row.subIds) ?? 0) : 0
                    // stale rows fade label contents + timeline cell, NOT the row div:
                    // opacity on the row would wrap the sticky label in a stacking
                    // context and hoist the dependency-arrow overlay above it
                    const stale = !isGroup && L.stale
                    // a person highlighted in the strip fades everyone else's rows the
                    // same way; the planning row stays fully visible.
                    const hlDim = hlRows && !isGroup && row.issue.owner !== hlRows && !spotlit
                    const fade = spotlit ? 1 : (stale ? 0.5 : 1) * (hlDim ? 0.3 : 1)
                    // due ticks belong to scheduled rows (spec §5) — the unsched
                    // pill carries its own due text instead
                    const due = row.kind === 'task' && row.issue.due ? dueMark(row.issue) : null
                    // the bar's highlight ring, shared with its connected edge chips
                    const ring =
                      row.kind !== 'task'
                        ? undefined
                        : spotlit || (hlRows && row.issue.owner === hlRows)
                          ? 'var(--primary)'
                          : barRing[row.issue.id]
                    return (
                      <TimelineRow
                        key={row.pid + row.kind + (row.issue?.uuid ?? '')}
                        row={row}
                        top={top}
                        h={h}
                        remH={remH}
                        open={isOpen(row.pid)}
                        planning={planning}
                        revealing={revealing}
                        fade={fade}
                        ring={ring}
                        due={due}
                        start={L.start}
                        end={L.end}
                        showProjection={showProjection}
                        started={L.started}
                        w0={w0}
                        w1={w1}
                        weekW={weekW}
                        timelineW={timelineW}
                        hasSubHeads={hasSubHeads}
                        context={P.contextVersion}
                        observer={rowObserver}
                        guidesKey={guidesKeyOf(track)}
                        renderGuides={() => guides(track)}
                        {...(mine && isTrack
                          ? {
                              flagsKey: trackFlagsKeyOf(track),
                              renderFlags: () => trackFlags(track),
                            }
                          : {})}
                        onToggle={toggle}
                        onScope={onScope}
                        onOpen={onOpenIssue}
                        onSchedule={onSched}
                        onCommit={commit}
                        onEdgeReveal={revealEdge}
                      />
                    )
                  }
                  /* One container per track, one per band inside it — the nesting the
             pinned headings need. Nothing else about the rail changes: the
             rows come out in exactly the order `laid` put them in. */
                  /* Task rows render in chunks a delivery skips unless one of
                     their rows changed, so a change to one task renders its
                     chunk alone. A chunk reads everything else through
                     `chunkDeps` and its track's guides key, so a change to
                     one project's milestones in My view renders that
                     track's chunks alone. */
                  const chunkDeps = [
                    session?.issueId,
                    revealed?.id,
                    hlRows,
                    w0,
                    w1,
                    weekW,
                    timelineW,
                    hasSubHeads,
                    showProjection,
                    P.contextVersion,
                    P.TODAY_ISO,
                    rowObserver,
                    toggle,
                    onScope,
                    onOpenIssue,
                    onSched,
                    commit,
                    revealEdge,
                  ]
                  const chunks = (pid: string, list: LaidRow[], track: string) => {
                    let memory = chunkMemory.current.get(pid)
                    if (!memory) {
                      memory = { owners: new Map(), places: new Map(), next: 0 }
                      chunkMemory.current.set(pid, memory)
                    }
                    const deps = [...chunkDeps, guidesKeyOf(track)]
                    return stableChunks(list, memory).map((chunk) => (
                      <RowChunk
                        key={`${pid}:${chunk.key}`}
                        rows={chunk.rows}
                        rings={barRing}
                        deps={deps}
                        render={(row) => renderRow(row, track)}
                      />
                    ))
                  }
                  return groups.map((g) => {
                    const track = g.head.row.pid
                    return (
                      <div key={`track:${track}`}>
                        {renderRow(g.head, track)}
                        {chunks(track, g.own, track)}
                        {g.bands.map((b) => (
                          <div key={`band:${b.head.row.pid}`}>
                            {renderRow(b.head, track)}
                            {chunks(b.head.row.pid, b.rows, track)}
                          </div>
                        ))}
                      </div>
                    )
                  })
                })()}

                {/* the rail pruned to nothing — sticky-left so the note sits in the
              visible pane, not centred somewhere out along the week grid. A
              scope with nothing to schedule says that instead (emptyNote). */}
                {emptyNote || allHidden ? (
                  <div
                    className="[position:sticky] [left:0] [display:flex] [&>.qivo-empty-state]:slide-in-from-bottom-1"
                    data-roadmap-empty={emptyNote ? '' : undefined}
                    data-roadmap-done-hidden={emptyNote ? undefined : ''}
                    style={{ width: paneW || GRID_X + timelineW + GUTTER_W }}
                  >
                    {emptyNote ?? (
                      <DoneHiddenNote
                        filtered={clearable}
                        onClear={actions.clearFilters}
                        showDone={showDone}
                      />
                    )}
                  </div>
                ) : (
                  noMatches && (
                    <div
                      className="animate-in fade-in slide-in-from-bottom-1 [position:sticky] [left:0] [display:flex] [flex-direction:column] [align-items:center] [gap:8px] [padding:26px_16px]"
                      data-no-match
                      data-empty-state
                      style={{ width: paneW || GRID_X + timelineW + GUTTER_W }}
                    >
                      <span className="[font-size:var(--fs-base)] [color:var(--text-3)]">
                        Nothing matches your filters
                      </span>
                      <Button type="button" onClick={actions.clearFilters}>
                        Clear filters
                      </Button>
                    </div>
                  )
                )}

                {/* Arrows cross heading rows while they scroll normally. Only
                    pinned headings rise above this overlay, covering the
                    segments beneath them without removing the rest of a line.
                    Horizontal clipping keeps all arrows out of the label rail. */}
                {deps.length > 0 && (
                  <svg
                    ref={depsRef}
                    aria-hidden="true"
                    style={{
                      width: GRID_X + timelineW + GUTTER_W,
                      height: totalH,
                      clipPath: `inset(0 0 0 ${railClip()}px)`,
                    }}
                    className="[position:absolute] [left:0] [top:0] [pointer-events:none] [z-index:5] [overflow:visible]"
                  >
                    {deps.map((dp) => {
                      const a = geom[dp.blocker],
                        b = geom[dp.blocked]
                      const x1 = a.x1,
                        y1 = a.yc,
                        x2 = b.x0,
                        y2 = b.yc
                      const c = Math.max(16, Math.abs(x2 - x1) / 2)
                      const d = `M ${x1} ${y1} C ${x1 + c} ${y1}, ${x2 - c} ${y2}, ${x2 - 7} ${y2}`
                      const conflict = late(dp)
                      const end = conflict ? 'var(--danger)' : 'var(--roadmap-dep-end)'
                      return (
                        // one arrow per dedup'd pair, the same key dependencyPairs uses
                        <g key={`${dp.blocker}>${dp.blocked}`}>
                          <circle cx={x1} cy={y1} r={3} fill={end} />
                          <path
                            d={d}
                            fill="none"
                            stroke={conflict ? 'var(--danger)' : 'var(--roadmap-dep)'}
                            strokeWidth={conflict ? 1.6 : 1.4}
                            strokeOpacity={conflict ? 0.9 : 1}
                          />
                          <path d={`M ${x2} ${y2} l -7 -4 l 0 8 Z`} fill={end} />
                        </g>
                      )
                    })}
                  </svg>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* In "max", the week header keeps its natural height and the strip
          fills the remaining canvas. Both retain the same horizontal grid. */}
        <div
          style={{ padding: `${PANEL_GAP}px ${canvasPadX}px ${canvasPadB}px` }}
          className={stripMode === 'max' ? 'min-h-0 flex-1' : 'shrink-0'}
        >
          {/* `gutter` keeps the strip's week columns under the roadmap's. The two
          panels are separate scrollers kept in sync by scrollLeft, so a
          timeline that starts a gutter further right and a strip that does not
          would put every load box a fifth of a column off the week it counts. */}
          <ResourceStrip
            people={team}
            status={view.current ? 'ok' : view.busy ? 'waiting' : 'none'}
            w0={w0}
            w1={w1}
            weekW={weekW}
            monthStarts={monthStarts}
            labelW={LABEL_W}
            gutter={GUTTER_W}
            height={stripMode === 'max' ? '100%' : stripH}
            info={info}
            selection={view.selection}
            panelRef={stripPanelRef}
            bodyRef={stripBodyRefBox.current}
            livePositions={liveByUuid}
            mode={stripMode}
            onMode={changeStripMode}
            selectedUser={hl}
            onSelectUser={(id) => setHlUser((h) => (h === id ? null : id))}
            filterKey={JSON.stringify(filters)}
            onActiveWeek={setResourceWeek}
            // Horizontal wheel, scrollbar and keyboard focus in either pane
            // keep each cell under the timeline's week. Ignore an empty strip's
            // clamp-to-zero so clearing filters cannot pan the timeline.
            onBodyScroll={team.length > 0 ? syncRailClip : undefined}
          />
        </div>
      </div>
      {session && sessionModel && (
        <PlanCard
          issue={sessionModel}
          session={session}
          load={planLoad}
          onToggleAutoFit={toggleAutoFit}
          onConfirm={confirmPlanning}
          onCancel={cancelPlanning}
        />
      )}
    </div>,
  )
}

export { Roadmap }
