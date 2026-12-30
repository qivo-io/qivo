// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from './components/ui/tooltip'
import { TODAY_WEEK, weekToISO } from './lib/dates'
import { MOBILE_QUERY } from './lib/useMobile'
import { editorOf } from './panels/taskEditor.setup'
import { type BoardArgs, boardStandIn } from './store/boardStandIn.setup'
import { answerMilestones, isMilestoneRead } from './store/milestoneStandIn.setup'
import { oracleLevels } from './store/oracleScope.setup'
import { answerOverview } from './store/overviewStandIn.setup'
import { plannerFixture, underProgram } from './store/plannerFixture.setup'
import {
  answerProjectNav,
  type ForcedProjectNav,
  isProjectNavRead,
  projectNavStandIn,
} from './store/projectNavStandIn.setup'
import { answerRoadmap } from './store/roadmapStandIn.setup'
import { type SyncArgs, teamSyncStandIn } from './store/teamSyncStandIn.setup'
import { Appearance } from './views/appearanceStandIn.setup'
import { taskRow } from './views/boardFixture.setup'

/* The main pages stay loaded while the person moves between them, on App
   and the real store (lib/keptPages.ts): each page opened stays in the
   page, hidden, and shows again as the same elements; Settings goes when
   the person leaves it; and once the person leaves the app alone for 30
   minutes, every kept page but the one shown goes. A page that holds
   input it could not save asks before another page hides it. A Plan on
   roadmap made while the Roadmap waits for its answer plans the task once
   the answer holds it, only while the person stays on the Roadmap. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
const double = vi.hoisted(() => ({
  live: null as null | { forceProjectNav(force: ForcedProjectNav | null): void },
}))
vi.mock('./lib/convex', async () => {
  const { liveOver } = await import('./store/guard/liveDouble.setup')
  const live = liveOver(network, { taskWindow: 'client' })
  double.live = live
  return { convex: network, live }
})
vi.mock('./lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

const MINUTE = 60_000
// the task comment threads the store subscribed to, and whether each stopped
const threads: { stopped: boolean }[] = []
// the milestone reads the store subscribed to, and whether each stopped
const milestoneWatches: { name: string; stopped: boolean }[] = []
const realTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  // the clock jumps when a test says so, and runs on its own meanwhile
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  })
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.getAnimations = () => []
  Element.prototype.scrollIntoView = () => {}
  // jsdom does not scroll: a scroll to a place sets the element's offset
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    if (typeof options === 'object') this.scrollTop = options.top ?? 0
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  /* Frames on the real clock: jsdom schedules its frames on the timer
     functions it found first, so once a case faked them and the clock
     moved, a later case would wait for frames that never come, and no page
     that leaves (components/KeptView.tsx) would ever go. */
  const frames = new Map<number, ReturnType<typeof realTimeout>>()
  let frame = 0
  vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => {
    const id = ++frame
    frames.set(
      id,
      realTimeout(() => {
        frames.delete(id)
        step(performance.now())
      }, 16),
    )
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    realClearTimeout(frames.get(id))
    frames.delete(id)
  })
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  double.live?.forceProjectNav(null)
  container.remove()
  document.body.innerHTML = ''
  history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Waits for `find` to answer, through lazy modules that can take seconds
    to load on a busy worker. It polls on the real clock: the faked one
    runs only when a test moves it. */
async function waitFor<T>(find: () => T | null | undefined | false, what: string) {
  const end = performance.now() + 10_000
  for (;;) {
    const found = await act(async () => find())
    if (found) return found
    if (performance.now() > end) throw new Error(`missing ${what}`)
    await new Promise((resolve) => realTimeout(resolve, 20))
  }
}

type Snapshot = ReturnType<typeof plannerFixture>

/* The task whose window read boot's server holds back while it is set, by
   its number as the read names it (qn-5), and the read it holds back. */
let heldTask: string | null = null
let releaseTask = () => {}
/* The Roadmap's reads boot's server holds back until `answerRoadmaps`
   answers them from the snapshot (store/roadmapStandIn.setup.ts), while
   `holdRoadmaps` is on. */
let holdRoadmaps = false
let answerRoadmaps = () => {}
/* The milestone reads boot's server holds back while `holdMilestones` is
   on, each sent by its entry in `heldMilestones` once a test calls it. */
let holdMilestones = false
const heldMilestones: (() => void)[] = []

/** The task window's read (convex/taskWindow.ts task) of the task `ref`
    names in `snap`, by its number (QN-n) or uuid, as an editor's, with its
    parent or subtasks, or null for none. */
function windowTask(snap: Snapshot, ref: string) {
  const row = snap.issues.find((it) => it.id === ref || `QN-${it.num}` === ref.toUpperCase())
  if (!row) return null
  const related = (task: Snapshot['issues'][number], has_subtasks: boolean) => {
    const { description: _d, parent_id: _p, ...short } = task
    return { ...short, has_subtasks, level: 'lead' }
  }
  const parent = snap.issues.find((it) => it.id === row.parent_id)
  const subtasks = snap.issues
    .filter((it) => it.parent_id === row.id)
    .map((it) => related(it, false))
  return {
    state: 'ok',
    task: { ...row, has_subtasks: subtasks.length > 0 },
    level: 'lead',
    labels: [],
    follow: null,
    parent: parent ? related(parent, true) : null,
    subtasks: { rows: subtasks, complete: true },
  }
}

/** Boots App on the fixture workspace, with what `prepare` adds. Answers
    the organization's slug. */
async function boot(
  prepare: (snap: Snapshot, publish: () => void) => void = () => {},
  holdBoard?: (answer: () => void) => void,
) {
  vi.resetModules()
  const snap = plannerFixture()
  for (let n = 1; n <= 3; n++) snap.issues.push(taskRow(snap, `t${n}`, 'todo', n))
  snap.issues[0].title = 'Write the release notes'
  let publishWhole = () => {}
  prepare(snap, () => publishWhole())
  // the fixture's project under a top-level project, as every writer stores
  // one that holds tasks, so the navigation reads and the project cache
  // answer it, where `prepare` did not place it
  if (snap.projects[0].parent_id === undefined && snap.projects[0].type !== 'meta')
    underProgram(snap)
  threads.length = 0
  milestoneWatches.length = 0
  holdMilestones = false
  heldMilestones.length = 0
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') {
      publishWhole = () => next(structuredClone(snap))
      publishWhole()
    } else if (name === 'tasks:board') {
      const answer = () => next(boardStandIn(snap, args as BoardArgs))
      if (holdBoard) holdBoard(answer)
      else answer()
    } else if (name === 'teamSync:agenda') {
      // the agenda judges sight by the server's rule, as the server does,
      // not by what the store's project cache has read so far
      const levels = oracleLevels(snap)
      next(
        teamSyncStandIn(snap, args as SyncArgs, {
          sees: (id) => levels.has(id),
          writes: (id) => levels.get(id) === 'lead' || levels.get(id) === 'user',
        }),
      )
    } else if (name === 'tasks:roadmap' || name === 'tasks:roadmapDependencies') {
      const answer = () => next(structuredClone(answerRoadmap(snap, name, args)))
      if (!holdRoadmaps) answer()
      else {
        const before = answerRoadmaps
        answerRoadmaps = () => {
          before()
          answer()
        }
      }
    } else if (name.startsWith('overview:')) answerOverview(snap, name, args, next, fail)
    else if (isMilestoneRead(name)) {
      const watch = { name, stopped: false }
      const answer = () => {
        if (!watch.stopped) answerMilestones(snap, name, args, next, fail)
      }
      if (holdMilestones) heldMilestones.push(answer)
      else answer()
      milestoneWatches.push(watch)
      return () => {
        watch.stopped = true
      }
    } else if (name === 'teamSync:lastComments')
      next({ rows: [{ issue_id: 't1', at: '2026-09-10T08:00:00.000Z' }], complete: true })
    else if (name === 'taskWindow:task') {
      // the window's own read of a task, by its number or uuid; one the
      // server does not hold here stays on its way, and so does `heldTask`
      // until releaseTask
      const ref = String((args as { ref: string }).ref)
      const answer = () => {
        const found = windowTask(snap, ref)
        if (found) next(found)
      }
      if (heldTask !== null && ref.toLowerCase() === heldTask) releaseTask = answer
      else answer()
    } else if (name === 'snapshot:threadComments') {
      next({ comments: [], earlier: false })
      const thread = { stopped: false }
      threads.push(thread)
      return () => {
        thread.stopped = true
      }
    }
    // the navigation lists the views and pickers read, as the server
    // answers them
    if (isProjectNavRead(name) && name !== 'projectNav:byIds')
      answerProjectNav(snap, name, args, next, fail)
    return () => {}
  })
  // a numbered project address resolves through projectNav.resolve
  network.query.mockImplementation(async (ref, args) =>
    getFunctionName(ref) === 'projectNav:resolve'
      ? projectNavStandIn(snap, 'projectNav:resolve', args)
      : null,
  )
  // the server holds an Inbox read and sends its rows before it answers, as
  // Convex does, so the inbox item a task window reads follows it
  network.mutation.mockImplementation(async (ref, args) => {
    await Promise.resolve()
    const name = getFunctionName(ref)
    const a = args as { issue_id?: string }
    const read =
      name === 'messages:readItem'
        ? (m: Snapshot['messages'][number]) => m.issue_id === a.issue_id
        : null
    if (read) {
      const at = '2026-09-14T09:00:00.000Z'
      snap.messages = snap.messages.map((m) => (!m.read_at && read(m) ? { ...m, read_at: at } : m))
      publishWhole()
    }
    return null
  })
  const store = await import('./store/planner')
  await store.initStore()
  const { syncStatus } = await import('./lib/syncStatus')
  syncStatus.setSocket({ connected: true, everConnected: true })
  const { default: App } = await import('./App')
  // the question about unsent text, which main.tsx mounts beside App
  const { DiscardPrompt } = await import('./components/DiscardPrompt')
  // the account's appearance as the sign-in gate hands it on, which the
  // Roadmap waits for
  const appearance = await import('./lib/appearanceContext')
  await act(async () =>
    root.render(
      <Appearance context={appearance}>
        <TooltipProvider>
          <App />
          <DiscardPrompt />
        </TooltipProvider>
      </Appearance>,
    ),
  )
  return location.pathname.split('/')[2]
}

/** Goes to `address` as Back or Forward would. */
const go = (address: string) =>
  act(async () => {
    history.pushState(null, '', address)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })

/** The container of the shown main page `page`, once its content is in. */
const shownPage = (page: string) =>
  waitFor(() => {
    const box = document.querySelector<HTMLElement>(`[data-workspace-view="${page}"]`)
    return box?.querySelector('[data-kept-content]')?.firstElementChild && box
  }, `the shown ${page}`)

const hiddenPages = () =>
  [...document.querySelectorAll<HTMLElement>('main [data-hidden-view]')].map(
    (box) => box.dataset.hiddenView,
  )

describe('the main pages kept while the person uses the app', { timeout: 30_000 }, () => {
  it('updates an open conflict notice when the language changes', async () => {
    history.replaceState(null, '', '/app/testbed/inbox')
    const org = await boot()
    const { P } = await import('./store/planner')
    const { createAppI18n } = await import('./i18n')
    const { setAppI18n } = await import('./i18n/active')
    const language = await createAppI18n(['en'])
    setAppI18n(language)
    try {
      await go(`/app/${org}/inbox/tasks/qn-1`)
      const task = await waitFor(() => P.taskDetail('t1')?.view, 'the open task')
      network.mutation.mockRejectedValueOnce(
        new ConvexError({
          code: 'conflict',
          reason: 'field_changed',
          message: 'status changed',
          changes: [{ record: 'task', id: 't1', field: 'status', by: P.CURRENT_USER }],
        }),
      )
      await act(async () => {
        await P.updateIssue(task.id, { status: 'progress' })
      })
      const notice = () => document.querySelector('[data-toast-tone="error"]')?.textContent
      expect(notice()).toContain('Not saved. You changed the status of QN-1 elsewhere.')
      await go(`/app/${org}/inbox`)
      await waitFor(() => !P.taskDetail('t1'), 'the task pane to close')
      await act(async () => {
        await language.changeLanguage('de')
      })
      expect(notice()).toContain(
        'Nicht gespeichert. Du hast bei QN-1 an anderer Stelle Folgendes geändert: Status.',
      )
    } finally {
      setAppI18n(undefined)
    }
  })

  it('keeps each page opened, unloads Settings, and releases the hidden pages after 30 idle minutes', async () => {
    history.replaceState(null, '', '/app/my/board')
    await boot()
    const board = await shownPage('kanban')
    await go('/app/my/overview')
    const overview = await shownPage('overview')
    await go('/app/my/roadmap')
    await shownPage('roadmap')
    await go('/app/~/inbox')
    const inbox = await shownPage('inbox')
    expect(hiddenPages().sort()).toEqual(['kanban', 'overview', 'roadmap'])

    // back to a kept page: the same elements show again
    await go('/app/my/board')
    expect(await shownPage('kanban')).toBe(board)
    expect(board.isConnected && overview.isConnected && inbox.isConnected).toBe(true)

    // Settings shows over the kept pages, and goes when the person leaves
    await go('/app/~/settings/account')
    await waitFor(() => document.querySelector('[data-settings-page]'), 'Settings')
    expect(hiddenPages().sort()).toEqual(['inbox', 'kanban', 'overview', 'roadmap'])
    const back = await waitFor(
      () => document.querySelector<HTMLElement>('[data-settings-back]'),
      "Settings' way back",
    )
    await act(async () => back.click())
    expect(await shownPage('kanban')).toBe(board)
    expect(document.querySelector('[data-settings-page]')).toBeNull()

    // input within the 30 minutes keeps every page
    await act(async () => vi.advanceTimersByTime(29 * MINUTE))
    window.dispatchEvent(new PointerEvent('pointermove'))
    await act(async () => vi.advanceTimersByTime(29 * MINUTE))
    expect(hiddenPages().sort()).toEqual(['inbox', 'overview', 'roadmap'])

    // 30 minutes without input: only the page on screen stays. Each
    // released page leaves on its own idle callback (components/KeptView.tsx),
    // so the wait is for every hidden page, not for the first ones to go
    await act(async () => vi.advanceTimersByTime(MINUTE))
    await waitFor(
      () => hiddenPages().length === 0 && !overview.isConnected && !inbox.isConnected,
      'the released pages gone',
    )
    expect(hiddenPages()).toEqual([])
    expect(board.isConnected).toBe(true)

    // a released page opens anew, as on a first visit
    await go('/app/my/overview')
    const again = await shownPage('overview')
    expect(again).not.toBe(overview)
    expect(hiddenPages()).toEqual(['kanban'])
  })

  it('keeps Team sync through its sitting, where it was, and opens it anew after Done', async () => {
    // the fixture's project as a sub-project (p/1) of a top-level one, as
    // the agenda answers only those
    const org = await boot((snap) => void underProgram(snap))
    const { P } = await import('./store/planner')
    const me = P.CURRENT_USER
    await go(`/app/${org}/sync/p/1/people/${me}`)
    const sync = await shownPage('sync')
    const page = await waitFor(
      () => sync.querySelector<HTMLElement>('[data-sync-page]'),
      'the Team sync page',
    )
    // the tasks wait under Later, which opens for this sitting
    const later = await waitFor(
      () => sync.querySelector<HTMLElement>(`[data-sync-later="${me}"]`),
      'Later',
    )
    await act(async () => later.click())
    const tick = await waitFor(
      () => sync.querySelector<HTMLElement>('[data-sync-tick="QN-1"]'),
      "a task's review tick",
    )
    await act(async () => tick.click())
    expect(tick.dataset.syncReviewed).toBe('1')
    page.scrollTop = 120
    await waitFor(() => P.lastComments.size > 0, 'the comment marks')

    // a jump to the Board keeps the page, which reads no comment while it
    // hides and keeps its marks for its return
    const marks = P.lastComments.size
    await go(`/app/${org}/board/mine`)
    await shownPage('kanban')
    expect(sync.dataset.hiddenView).toBe('sync')
    expect(P.lastComments.size).toBe(marks)
    // and its agenda's read stops, keeping its meeting
    expect(P.syncRead()).toMatchObject({ current: false, value: { state: 'ok' } })
    // the sidebar's Team sync goes back to the same page, where it was
    const nav = await waitFor(
      () => document.querySelector<HTMLElement>('[data-sync-nav]'),
      "the sidebar's Team sync",
    )
    await act(async () => nav.click())
    expect(await shownPage('sync')).toBe(sync)
    expect(location.pathname).toContain(`/people/${me}`)
    expect(page.scrollTop).toBe(120)
    expect(tick.dataset.syncReviewed).toBe('1')

    // Done on the last step ends the sitting
    for (;;) {
      const next = await waitFor(
        () =>
          document.querySelector<HTMLElement>(
            '[data-workspace-bar="sync"]:not([data-hidden-view]) [data-sync-next]',
          ),
        'Next or Done',
      )
      const done = next.textContent?.includes('Done')
      await act(async () => next.click())
      if (done) break
    }
    await waitFor(() => !sync.isConnected, 'the ended sitting gone')
    // the ended sitting let its meeting and its marks go
    expect(P.lastComments.size).toBe(0)
    expect(P.syncRead().key).toBeNull()
    await act(async () => nav.click())
    const again = await shownPage('sync')
    expect(again).not.toBe(sync)
    expect(location.pathname).not.toContain('/people/')
    await go(`/app/${org}/sync/p/1/people/${me}`)
    await waitFor(() => again.querySelector(`[data-sync-later="${me}"]`), 'Later again')
    expect(again.querySelector('[data-sync-tick]')).toBeNull()
    await act(async () => again.querySelector<HTMLElement>(`[data-sync-later="${me}"]`)?.click())
    const fresh = await waitFor(
      () => again.querySelector<HTMLElement>('[data-sync-tick="QN-1"]'),
      "the new sitting's review tick",
    )
    expect(fresh.dataset.syncReviewed).toBe('0')
  })

  it("keeps the opening's milestone reads while Team sync is kept, and forgets them once it is not", async () => {
    const org = await boot((snap) => void underProgram(snap))
    const { P } = await import('./store/planner')
    const { SYNC_MILESTONE_SLOTS } = await import('./lib/teamSync')
    await go(`/app/${org}/sync/p/1`)
    const sync = await shownPage('sync')
    await waitFor(
      () => sync.querySelector('[data-sync-next-milestone="none"]'),
      "the opening's next milestone",
    )
    const live = () => milestoneWatches.filter((w) => !w.stopped).map((w) => w.name)
    expect(live().sort()).toEqual(['milestones:between', 'milestones:section'])
    // hidden behind the Board, the reads stop and keep their answers
    await go(`/app/${org}/board/mine`)
    await shownPage('kanban')
    await waitFor(() => live().length === 0, 'the stopped milestone reads')
    expect(P.milestoneRead(SYNC_MILESTONE_SLOTS.next)).toMatchObject({
      state: 'ok',
      current: false,
    })
    // 30 minutes without input: Team sync is no longer kept, and its reads go
    await act(async () => vi.advanceTimersByTime(30 * MINUTE))
    await waitFor(() => !sync.isConnected, 'the released Team sync page')
    for (const slot of Object.values(SYNC_MILESTONE_SLOTS))
      expect(P.milestoneRead(slot)).toEqual({ state: 'loading' })
    expect(live()).toEqual([])
  })

  it("keeps the Overview's milestone reads on their fixed slots while it is kept, and forgets them once it is not", async () => {
    const org = await boot((snap) => {
      // the fixture's project as a sub-project (p/1) of a top-level one,
      // which holds a milestone next week
      const program = underProgram(snap).projects[1]
      const day = new Date()
      day.setDate(day.getDate() + 7 - ((day.getDay() + 6) % 7))
      const week = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      snap.milestones.push({
        id: 'ms-1',
        project_id: program.id,
        name: 'Program launch',
        week,
        created_at: '2026-09-14T08:00:00.000Z',
      })
    })
    const { P, OVERVIEW_MILESTONE_SLOTS } = await import('./store/planner')
    const live = () => milestoneWatches.filter((w) => !w.stopped && w.name === 'milestones:section')
    const holding = () =>
      OVERVIEW_MILESTONE_SLOTS.upcoming.filter((slot) => P.milestoneRead(slot).state !== 'loading')
    await go(`/app/${org}/overview/p/1`)
    const page = await shownPage('overview')
    await waitFor(() => page.querySelector('[data-overview-milestone="ms-1"]'), 'the row')
    expect(live()).toHaveLength(1)
    // must fail for numbered slots: the answer is on a fixed slot
    expect(holding()).toHaveLength(1)
    // hidden behind the Board, the read stops and keeps its answer
    await go(`/app/${org}/board/p/1`)
    await shownPage('kanban')
    await waitFor(() => live().length === 0, 'the stopped milestone read')
    expect(P.milestoneRead(holding()[0] ?? '')).toMatchObject({ state: 'ok', current: false })
    // 30 minutes without input: the Overview is no longer kept, and its reads go
    await act(async () => vi.advanceTimersByTime(30 * MINUTE))
    await waitFor(() => !page.isConnected, 'the released Overview page')
    expect(holding()).toEqual([])
    expect(live()).toEqual([])
  })

  it("keeps the Roadmap's milestone reads while it is kept, two at most through a scope switch, and forgets them once it is not", async () => {
    const org = await boot((snap) => {
      // the fixture's project as a sub-project (p/1) of a top-level one,
      // and another top-level project with a sub-project of its own (p/51),
      // each with a milestone next week
      const program = underProgram(snap).projects[1]
      const day = new Date()
      day.setDate(day.getDate() + 7 - ((day.getDay() + 6) % 7))
      const week = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      for (const [id, project, name] of [
        ['ms-1', program.id, 'Program launch'],
        ['ms-2', 'other', 'Other launch'],
      ])
        snap.milestones.push({
          id,
          project_id: project,
          name,
          week,
          created_at: '2026-09-14T08:00:00.000Z',
        })
      snap.projects.push(
        { ...program, id: 'other', key: 'OTH', num: 50, name: 'Other' },
        {
          ...snap.projects[0],
          id: 'other-a',
          key: 'OTA',
          num: 51,
          name: 'Other work',
          parent_id: 'other',
        },
      )
    })
    const { P, ROADMAP_MILESTONE_SLOTS } = await import('./store/planner')
    const live = () => milestoneWatches.filter((w) => !w.stopped && w.name === 'milestones:between')
    // the answers the Roadmap's two slots hold
    const held = () =>
      ROADMAP_MILESTONE_SLOTS.map((slot) => P.milestoneRead(slot)).filter(
        (read) => read.state !== 'loading',
      )
    await go(`/app/${org}/roadmap/p/1`)
    const first = await shownPage('roadmap')
    await waitFor(() => first.querySelector('[data-msflag="ms-1"]'), 'the flag')
    expect(live()).toHaveLength(1)
    // a pan reads the new window, then lets the old one go
    await act(async () => first.querySelector<HTMLElement>('[data-win="fwd"]')?.click())
    await waitFor(() => live().length === 1 && held().length === 1, 'the new window alone')
    // another scope mounts a Roadmap anew, which takes the two slots over
    await go(`/app/${org}/roadmap/p/51`)
    const other = await waitFor(
      () =>
        document.querySelector('[data-workspace-view="roadmap"] [data-roadmap-milestones="ok"]'),
      "the other project's flags",
    )
    expect(other.querySelector('[data-msflag="ms-2"]')).not.toBeNull()
    expect(live()).toHaveLength(1)
    expect(held()).toHaveLength(1)
    // the slot that holds the shown answer
    const holding = () =>
      ROADMAP_MILESTONE_SLOTS.filter((slot) => P.milestoneRead(slot).state !== 'loading')
    const [shown] = holding()
    /** Hides the Roadmap behind the same scope's Board: its read stops and
        keeps its answer, as a kept page's effects stop while it hides. */
    const hide = async () => {
      await go(`/app/${org}/board/p/51`)
      await shownPage('kanban')
      await waitFor(() => live().length === 0, 'the stopped read')
      expect(held()).toEqual([expect.objectContaining({ state: 'ok', current: false })])
      expect(document.querySelector('[data-hidden-view="roadmap"]')).not.toBeNull()
    }
    await hide()
    // back on the Roadmap, while the server holds the read's answer back,
    // the kept flag shows at once, refreshing, and the same slot reads again
    holdMilestones = true
    const watched = milestoneWatches.length
    await go(`/app/${org}/roadmap/p/51`)
    const back = await waitFor(
      () =>
        document.querySelector(
          '[data-workspace-view="roadmap"] [data-roadmap-milestones="refreshing"]',
        ),
      'the kept flags, refreshing',
    )
    // must fail: a show that releases the shown slot, so the flag goes and
    // the read starts again from loading
    expect(back.querySelector('[data-msflag="ms-2"]')).not.toBeNull()
    expect(live()).toHaveLength(1)
    expect(milestoneWatches).toHaveLength(watched + 1)
    expect(holding()).toEqual([shown])
    expect(held()).toEqual([expect.objectContaining({ state: 'ok', current: false })])
    holdMilestones = false
    await act(async () => {
      for (const send of heldMilestones.splice(0)) send()
    })
    await waitFor(
      () =>
        document.querySelector('[data-workspace-view="roadmap"] [data-roadmap-milestones="ok"]'),
      'the current flags',
    )
    expect(holding()).toEqual([shown])
    await hide()
    // 30 minutes without input: the Roadmap is no longer kept, and its reads go
    await act(async () => vi.advanceTimersByTime(30 * MINUTE))
    await waitFor(
      () => !document.querySelector('[data-hidden-view="roadmap"]'),
      'the released Roadmap',
    )
    expect(held()).toEqual([])
    for (const slot of ROADMAP_MILESTONE_SLOTS)
      expect(P.milestoneRead(slot)).toEqual({ state: 'loading' })
    expect(live()).toEqual([])
  })

  it("opens an all-project sync row's Board and Roadmap jumps on the task's sub-project", async () => {
    // the fixture's project as a sub-project (p/1) of a top-level one
    const org = await boot((snap) => void underProgram(snap))
    const { P } = await import('./store/planner')
    const me = P.CURRENT_USER
    const later = async () => {
      await go(`/app/${org}/sync/all/people/${me}`)
      const sync = await shownPage('sync')
      const open = await waitFor(
        () => sync.querySelector<HTMLElement>(`[data-sync-later="${me}"]`),
        'Later',
      )
      // Later stays open while the sitting is kept
      if (!sync.querySelector('[data-sync-board="QN-1"]')) await act(async () => open.click())
      return sync
    }
    let sync = await later()
    const roadmap = await waitFor(
      () => sync.querySelector<HTMLElement>('[data-sync-roadmap="QN-1"]'),
      'the Roadmap jump',
    )
    await act(async () => roadmap.click())
    const page = await shownPage('roadmap')
    // the jump opens the task's sub-project
    expect(location.pathname).toBe(`/app/${org}/roadmap/p/1`)
    await waitFor(
      () =>
        page.querySelector('[data-roadmap-root]')?.getAttribute('data-roadmap-state') === 'ok' &&
        page.querySelector('[data-roadmap-task-open="QN-1"]'),
      "the task's row",
    )
    sync = await later()
    const board = await waitFor(
      () => sync.querySelector<HTMLElement>('[data-sync-board="QN-1"]'),
      'the Board jump',
    )
    await act(async () => board.click())
    await shownPage('kanban')
    // the project form of a task's address
    expect(location.pathname).toBe(`/app/${org}/board/tasks/qn-1`)
    await waitFor(
      () =>
        document
          .querySelector('[data-workspace-view="kanban"] [data-board-root]')
          ?.getAttribute('data-board-state') === 'ok',
      "the sub-project's Board",
    )
    expect(
      document.querySelector('[data-workspace-view="kanban"] [data-card="QN-1"]'),
    ).not.toBeNull()
  })

  it('keeps the remembered project under task addresses, at boot, on Back or Forward and for a task still to load', async () => {
    let key = ''
    let other = { org_id: '', project_id: 'other' }
    // QN-5's window read stays on its way until releaseTask
    heldTask = 'qn-5'
    const org = await boot((snap) => {
      underProgram(snap)
      snap.issues.push(
        taskRow(snap, '01000000-early', 'todo', 4),
        taskRow(snap, 'fd000000-late', 'todo', 5),
      )
      // another project the person was in last, saved before the page loaded
      snap.projects.push({ ...snap.projects[1], id: 'other', key: 'OTH', num: 98, name: 'Other' })
      other = { org_id: snap.orgs[0].id, project_id: 'other' }
      key = `planner.ui.v1:${snap.myProfileIds[0]}`
      localStorage.setItem(key, JSON.stringify({ lastProject: other, view: 'kanban' }))
      history.replaceState(null, '', '/app/testbed/inbox/tasks/qn-4')
    })
    try {
      const { P } = await import('./store/planner')
      // the scope beneath the Inbox is not remembered
      await shownPage('inbox')
      expect(P.loadUI().lastProject).toEqual(other)
      // nor My view
      await go(`/app/${org}/board/mine`)
      await shownPage('kanban')
      await go(`/app/${org}/inbox/tasks/qn-4`)
      await shownPage('inbox')
      expect(P.loadUI().lastProject).toEqual(other)
      // a task still to load, which the app opens once its read answered
      await go(`/app/${org}/inbox/tasks/qn-5`)
      expect(P.loadUI().lastProject).toEqual(other)
      await act(async () => {
        releaseTask()
        await new Promise((resolve) => realTimeout(resolve, 0))
      })
      await waitFor(
        () => P.taskDetail('fd000000-late', other.org_id)?.state === 'ok',
        'the task that arrived',
      )
      expect(location.pathname).toMatch(/\/inbox\/tasks\/qn-5$/)
      expect(P.loadUI().lastProject).toEqual(other)
      // nor the sub-project of the Board Back opens for a task's address
      await go(`/app/${org}/board/tasks/qn-4`)
      await shownPage('kanban')
      expect(P.loadUI().lastProject).toEqual(other)
    } finally {
      heldTask = null
      releaseTask = () => {}
      localStorage.removeItem(key)
    }
  })

  it('shows the Inbox again with an empty pane, holding nothing of the item picked before', async () => {
    const org = await boot((snap) => {
      const message = (id: string, issue: string, title: string) => ({
        id,
        org_id: snap.orgs[0].id,
        recipient_id: snap.profiles[0].id,
        issue_id: issue,
        issue_title: title,
        kind: 'comment' as const,
        detail: 'New comment',
        created_at: '2026-09-14T08:30:00.000Z',
      })
      snap.messages.push(message('m1', 't1', 'Write the release notes'))
      // an item whose task the server holds and the workspace's parts do
      // not send (the live double's `unheld`), which the Inbox's page lists
      // and its pane opens from the server
      snap.messages.push(message('m2', 'gone', 'Plan the offsite'))
      Object.assign(snap, {
        unheld: { issues: [{ ...taskRow(snap, 'gone', 'todo', 99), title: 'Plan the offsite' }] },
      })
    })
    await go(`/app/${org}/inbox`)
    const inbox = await shownPage('inbox')
    const pick = async (id: string) => {
      const row = await waitFor(
        () => inbox.querySelector<HTMLElement>(`[data-message="${id}"] button`),
        `the item ${id}`,
      )
      await act(async () => row.click())
    }
    // the pane opens its task from the server, which has not answered
    // here, by the row's number too, which its loading note names
    await pick('gone')
    expect(inbox.textContent).toContain('Loading QN-99…')
    await go(`/app/${org}/board/mine`)
    await shownPage('kanban')
    await go(`/app/${org}/inbox`)
    expect(await shownPage('inbox')).toBe(inbox)
    expect(inbox.textContent).not.toContain('Loading QN-99')

    // the item read as it opened is not new when its task opens again
    await pick('t1')
    await waitFor(() => inbox.querySelector('[data-unread-divider]'), "the item's new part")
    await go(`/app/${org}/board/tasks/qn-1`)
    await shownPage('kanban')
    await go(`/app/${org}/inbox/tasks/qn-1`)
    await shownPage('inbox')
    await waitFor(() => inbox.textContent?.includes('Write the release notes'), 'the task pane')
    expect(inbox.querySelector('[data-unread-divider]')).toBeNull()
  })

  it('opens an address that once named all projects on the project selected at startup', async () => {
    const org = await boot((snap) => {
      underProgram(snap)
      history.replaceState(null, '', '/app/testbed')
    })
    await shownPage('kanban')
    expect(location.pathname).toBe('/app/testbed/board/p/99')
    await go(`/app/${org}/roadmap/all`)
    await shownPage('roadmap')
    expect(location.pathname).toBe('/app/testbed/roadmap/p/99')
    expect(document.body.textContent).not.toContain('opens once every task has loaded')
  })

  it('runs what the Overview page held back when a new scope takes its place, and not while it hides behind the Board', async () => {
    const org = await boot()
    const { P } = await import('./store/planner')
    await go(`/app/${org}/overview/mine`)
    const mine = await shownPage('overview')
    const left = vi.fn()
    P.beforeOverviewRelease(left)
    await go(`/app/${org}/board/mine`)
    await shownPage('kanban')
    await go(`/app/${org}/overview/mine`)
    expect(await shownPage('overview')).toBe(mine)
    expect(left).not.toHaveBeenCalled()
    // a project in the sidebar opens on the Overview too: the Overview
    // stays kept, so P.releaseOverview does not run, and its page is new
    const releases = vi.spyOn(P, 'releaseOverview')
    const project = await waitFor(
      () => document.querySelector<HTMLElement>('aside [data-project-row] > button'),
      'a project in the sidebar',
    )
    await act(async () => project.click())
    await waitFor(() => !mine.isConnected, "My view's Overview page gone")
    expect(await shownPage('overview')).not.toBe(mine)
    expect(releases).not.toHaveBeenCalled()
    expect(left).toHaveBeenCalledTimes(1)
  })

  it('mounts the pages of a new scope anew, and keeps the Inbox', async () => {
    const org = await boot()
    await go(`/app/${org}/inbox`)
    const inbox = await shownPage('inbox')
    await go(`/app/${org}/board/p/1`)
    const board = await shownPage('kanban')
    await go(`/app/${org}/board/mine`)
    const mine = await shownPage('kanban')
    expect(mine).not.toBe(board)
    await waitFor(() => !board.isConnected, "the old scope's Board gone")
    await go(`/app/${org}/inbox`)
    expect(await shownPage('inbox')).toBe(inbox)
  })

  it('hides the Inbox without its task pane, and keeps the task window that opens over the Board', async () => {
    const org = await boot()
    await go(`/app/${org}/inbox/tasks/qn-1`)
    const inbox = await shownPage('inbox')
    await waitFor(() => inbox.textContent?.includes('Write the release notes'), 'the task pane')
    await waitFor(() => threads.length > 0, "the task's comments")
    await go(`/app/${org}/board/tasks/qn-1`)
    await shownPage('kanban')
    expect(inbox.dataset.hiddenView).toBe('inbox')
    expect(inbox.textContent).not.toContain('Write the release notes')
    await waitFor(
      () =>
        document.querySelector('[role="dialog"]')?.textContent?.includes('Write the release notes'),
      'the task window',
    )
    expect(threads.at(-1)?.stopped).toBe(false)
  })

  it("opens the next Inbox task in the pane after the person left the Inbox from the task's pop-out", async () => {
    const org = await boot()
    await go(`/app/${org}/inbox/tasks/qn-1`)
    const inbox = await shownPage('inbox')
    const popOut = await waitFor(
      () => inbox.querySelector<HTMLElement>('[data-task-popout]'),
      'the pop-out button',
    )
    await act(async () => popOut.click())
    await waitFor(() => document.querySelector('[role="dialog"]'), 'the popped-out window')
    await go(`/app/${org}/board/tasks/qn-1`)
    await shownPage('kanban')
    await go(`/app/${org}/inbox/tasks/qn-2`)
    expect(await shownPage('inbox')).toBe(inbox)
    await waitFor(() => inbox.querySelector('[data-task-popout]'), 'the next task in the pane')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  async function emptyProjectBoard(several: boolean) {
    const org = await boot((snap) => {
      snap.issues = []
      underProgram(snap)
      if (several)
        snap.projects.push({ ...snap.projects[0], id: 'other', key: 'OTH', num: 2, name: 'Other' })
    })
    await go(`/app/${org}/board/p/99`)
    return { org, board: await shownPage('kanban') }
  }

  it('keeps focus on the Board when an empty sub-project opens from its heading', async () => {
    const { org, board } = await emptyProjectBoard(true)
    const heading = await waitFor(
      () => board.querySelector<HTMLElement>('[data-lane-open="other"]'),
      'the empty sub-project heading',
    )
    await act(async () => {
      heading.focus()
      heading.click()
    })
    expect(location.pathname).toBe(`/app/${org}/board/p/2`)
    expect(document.activeElement?.textContent?.trim()).toBe('Board')
  })

  it.each([
    ['a sub-project heading', '[data-lane-open="other"]', true, 'Board'],
    ['a sub-project’s +', '[data-lane-add="other"]', true, 'Filter tasks…'],
    ['New task', '[data-empty-state] button', false, 'No tasks yet'],
  ] as const)(
    'keeps focus when switching tabs from %s on an empty project',
    async (label, selector, several, expected) => {
      const { board } = await emptyProjectBoard(several)
      const control = await waitFor(() => board.querySelector<HTMLElement>(selector), label)
      await act(async () => control.focus())
      const visibility = vi.spyOn(document, 'visibilityState', 'get')
      for (const state of ['hidden', 'visible'] as const) {
        visibility.mockReturnValue(state)
        await act(async () => document.dispatchEvent(new Event('visibilitychange')))
      }
      await waitFor(() => board.querySelector(selector), `${label} after the refresh`)
      const active = document.activeElement
      expect(active?.getAttribute('aria-label') ?? active?.textContent?.trim()).toBe(expected)
    },
  )

  it('focuses the Board after discarding a draft from the Inbox project link', async () => {
    const org = await boot()
    await go(`/app/${org}/inbox/tasks/qn-1`)
    const inbox = await shownPage('inbox')
    const project = await waitFor(
      () => inbox.querySelector<HTMLElement>('[data-task-crumb-project]'),
      'the project link in the task pane',
    )
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('Please check these notes'))
    await act(async () => {
      project.focus()
      project.click()
    })
    const discard = await waitFor(
      () => document.querySelector<HTMLElement>('[data-discard-prompt] [data-discard-confirm]'),
      'Discard in the question about the unsent comment',
    )
    expect(location.pathname).toBe(`/app/${org}/inbox/tasks/qn-1`)
    await act(async () => {
      discard.focus()
      discard.click()
    })
    await shownPage('kanban')
    expect(location.pathname).toBe(`/app/${org}/board/p/99`)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(inbox.querySelector('[data-task-title]')).toBeNull()
    expect(document.activeElement?.textContent?.trim()).toBe('Board')
  })

  function withParent(snap: Snapshot) {
    snap.issues[0].parent_id = 't2'
  }

  async function followParentToBoard(destination: 'project' | 'sub-project') {
    const parent = await waitFor(
      () => document.querySelector<HTMLElement>('[data-task-crumb-parent]'),
      'the parent link',
    )
    await act(async () => parent.click())
    const index = destination === 'project' ? 0 : 1
    const project = await waitFor(
      () =>
        document.querySelector('[data-section="subtasks"]') &&
        document.querySelectorAll<HTMLElement>('[data-task-crumb-project]')[index],
      `the ${destination} link on the parent`,
    )
    await act(async () => {
      project.focus()
      project.click()
    })
    const board = await shownPage('kanban')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    return board
  }

  async function openChildFromBoard() {
    const org = await boot(withParent)
    await go(`/app/${org}/board/p/1`)
    const board = await shownPage('kanban')
    const child = await waitFor(
      () => board.querySelector<HTMLElement>('[data-card="QN-1"] [data-focus-key="title"]'),
      'the subtask title',
    )
    await act(async () => {
      child.focus()
      child.click()
    })
    return { org, child }
  }

  it('returns to the original card on Close after cancelling the project link', async () => {
    const { child } = await openChildFromBoard()
    const parent = await waitFor(
      () => document.querySelector<HTMLElement>('[data-task-crumb-parent]'),
      'the parent link',
    )
    await act(async () => parent.click())
    await waitFor(() => document.querySelector('[data-section="subtasks"]'), 'the parent task')
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('Please check the release notes'))
    async function press(selector: string) {
      const control = await waitFor(() => document.querySelector<HTMLElement>(selector), selector)
      await act(async () => {
        control.focus()
        control.click()
      })
    }
    await press('[data-task-crumb-project]')
    await press('[data-discard-keep]')
    expect(composer.getText()).toBe('Please check the release notes')
    await press('[data-task-close]')
    await press('[data-discard-confirm]')
    await waitFor(() => !document.querySelector('[data-task-title]'), 'the closed task')
    expect(document.activeElement === child).toBe(true)
  })

  it('focuses the parent on the same Board instead of returning to the subtask that opened the window', async () => {
    const { org } = await openChildFromBoard()
    const shown = await followParentToBoard('sub-project')
    const heading = await waitFor(
      () => shown.querySelector('[data-board-revealed] [data-parent-heading="QN-2"]'),
      'the highlighted parent',
    )
    expect(location.pathname).toBe(`/app/${org}/board/p/1`)
    expect(heading.contains(document.activeElement)).toBe(true)
  })

  it('leaves the task unmarked when switching projects before the sub-project Board loads', async () => {
    let send: (() => void) | undefined
    const org = await boot(withParent, (answer) => {
      send = answer
    })
    await go(`/app/${org}/overview/tasks/qn-1`)
    await followParentToBoard('sub-project')
    await waitFor(() => send, 'the sub-project Board request')
    expect(location.pathname).toBe(`/app/${org}/board/p/1`)
    const project = await waitFor(
      () => document.querySelector<HTMLElement>('aside [data-project-row] > button'),
      'the top-level project',
    )
    send = undefined
    await act(async () => project.click())
    const board = await shownPage('kanban')
    const answer = await waitFor(() => send, 'the top-level Board request')
    await act(async () => answer())
    await waitFor(() => board.querySelector('[data-parent-heading="QN-2"]'), 'the parent task')
    expect(location.pathname).toBe(`/app/${org}/board/p/99`)
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
    })
    expect(board.querySelector('[data-board-revealed]')).toBeNull()
  })

  async function failedProjectJump() {
    await go('/app/testbed/overview/p/1')
    await shownPage('overview')
    await go('/app/testbed/overview/tasks/qn-1')
    const project = await waitFor(
      () => document.querySelector<HTMLElement>('[data-task-crumb-project]'),
      'the project link',
    )
    await act(async () => double.live?.forceProjectNav({ fail: true }))
    await act(async () => {
      project.focus()
      project.click()
    })
    const retry = await waitFor(
      () => document.querySelector<HTMLElement>('[data-project-chooser-retry]'),
      'Retry for the failed project lookup',
    )
    expect(location.pathname).toBe('/app/testbed/board/p/99')
    expect(document.querySelector('[data-task-title]')).toBeNull()
    return retry
  }

  it('keeps focus on the Board when opening the project fails and when Retry succeeds', async () => {
    history.replaceState(null, '', '/app/testbed/overview/p/1')
    await boot(withParent)
    const retry = await failedProjectJump()
    expect(document.activeElement?.textContent?.trim()).toBe('Board')
    await act(async () => {
      retry.focus()
      retry.click()
      double.live?.forceProjectNav(null)
    })
    const board = await shownPage('kanban')
    await waitFor(() => board.querySelector('[data-board-revealed]'), 'the highlighted task')
    expect(document.activeElement?.textContent?.trim()).toBe('Board')
  })

  function stubPhoneLayout() {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === MOBILE_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  }

  it('focuses Projects on a phone when Retry finds the breadcrumb project unavailable', async () => {
    stubPhoneLayout()
    let loseAccess = () => {}
    await boot((snap, publish) => {
      withParent(snap)
      loseAccess = () => {
        snap.projects = []
        snap.issues = []
        publish()
      }
    })
    const retry = await failedProjectJump()
    expect(document.activeElement?.textContent?.trim()).toBe('Tasks')
    await act(async () => {
      retry.focus()
      retry.click()
      loseAccess()
      double.live?.forceProjectNav(null)
    })
    await waitFor(
      () =>
        document
          .querySelector('[data-project-chooser-note]')
          ?.textContent?.includes('no longer available'),
      'the project no longer available',
    )
    expect(document.querySelector('[data-view-switch]')).toBeNull()
    expect(document.activeElement?.matches('[data-projects-nav]')).toBe(true)
  })

  it('opens the phone Roadmap agenda when leaving the Board before the linked task arrives', async () => {
    stubPhoneLayout()
    let send: (() => void) | undefined
    await boot(withParent, (answer) => {
      send = answer
    })
    await go('/app/testbed/overview/tasks/qn-1')
    await followParentToBoard('sub-project')
    await waitFor(() => send, 'the Board request')
    const switcher = await waitFor(
      () =>
        [...document.querySelectorAll<HTMLButtonElement>('[data-view-switch] button')].find(
          (button) => button.textContent?.trim() === 'Roadmap',
        ),
      'the Roadmap button',
    )
    await act(async () => switcher.click())
    const roadmap = await shownPage('roadmap')
    await waitFor(
      () => roadmap.querySelector('[data-roadmap-root][data-roadmap-state="ok"]'),
      'the Roadmap tasks',
    )
    expect(location.pathname).toBe('/app/testbed/roadmap/p/1')
    expect(roadmap.querySelector('[data-agenda-milestones]')).not.toBeNull()
  })

  it('closes the task from Overview and keeps focus on the project Board while it loads', async () => {
    let send: (() => void) | undefined
    const org = await boot(withParent, (answer) => {
      send = answer
    })
    await go(`/app/${org}/overview/mine`)
    const overview = await shownPage('overview')
    const child = await waitFor(
      () => overview.querySelector<HTMLElement>('[data-work-id="t1"] [data-focus-key="row"]'),
      'the subtask in Your work',
    )
    await act(async () => {
      child.focus()
      child.click()
    })
    const board = await followParentToBoard('project')
    const answer = await waitFor(() => send, 'the Board request')
    expect(location.pathname).toBe(`/app/${org}/board/p/99`)
    expect(document.activeElement?.textContent?.trim()).toBe('Board')
    const filter = await waitFor(
      () => document.querySelector<HTMLElement>('[data-filter-row] input'),
      'the task filter',
    )
    await act(async () => filter.focus())
    await act(async () => answer())
    await waitFor(
      () => board.querySelector('[data-board-revealed] [data-parent-heading="QN-2"]'),
      'the highlighted parent',
    )
    expect(document.activeElement).toBe(filter)
  })

  it("asks before another page hides My view's Overview with remaining hours it could not save, and Discard puts the saved hours back", async () => {
    const org = await boot((snap) => {
      const task = snap.issues.find((t) => t.id === 't1')
      if (task) task.remaining_hours = 4
    })
    await go(`/app/${org}/overview/mine`)
    const overview = await shownPage('overview')
    const field = await waitFor(
      () => overview.querySelector<HTMLInputElement>('[data-work-id="t1"] input'),
      'the remaining hours of Write the release notes',
    )
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      field.focus()
      set?.call(field, 'four')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => field.blur())
    const board = () =>
      [...document.querySelectorAll<HTMLElement>('[data-view-switch] button')].find(
        (b) => b.textContent?.trim() === 'Board',
      )
    await act(async () => board()?.click())
    const keep = await waitFor(
      () => document.querySelector<HTMLElement>('[data-discard-prompt] [data-discard-keep]'),
      'the question',
    )
    expect(document.querySelector('[data-discard-prompt] h2')?.textContent).toBe(
      'Discard your unsent remaining hours?',
    )
    expect(document.querySelector('[data-discard-prompt] [data-discard-save]')).toBeNull()
    await act(async () => keep.click())
    await waitFor(() => !document.querySelector('[data-discard-prompt]'), 'the question closed')
    expect(await shownPage('overview')).toBe(overview)
    expect(field.value).toBe('four')

    await act(async () => board()?.click())
    const discard = await waitFor(
      () => document.querySelector<HTMLElement>('[data-discard-prompt] [data-discard-confirm]'),
      'the question again',
    )
    await act(async () => discard.click())
    await shownPage('kanban')
    expect(overview.dataset.hiddenView).toBe('overview')
    await waitFor(() => field.value === '4', 'the saved hours back in the hidden Overview')
  })
})

describe('Plan on roadmap while the Roadmap reads its answer', { timeout: 30_000 }, () => {
  /* QN-5, Plan the launch, unassigned and unplanned. The store boots
     without the workspace's tasks, as the app does, so its window shows it
     from its own read, and Plan on roadmap opens the Roadmap at once, which
     asks the server for its tasks, the planned one among them, and asks for
     no task of the workspace. Boot's server holds the Roadmap's answers
     back until `answerRoadmaps`. */
  const LAUNCH = '01000000-0000-4000-8000-000000000005'
  beforeEach(async () => {
    holdRoadmaps = true
    answerRoadmaps = () => {}
  })
  afterEach(async () => {
    holdRoadmaps = false
    answerRoadmaps = () => {}
    // no write went out on a path that needs every task, and no paint threw
    const { __layerProbe } = await import('./store/planner')
    expect(__layerProbe?.faults()).toEqual([])
  })
  /* The writes of a planning session, which gives an unscheduled task its
     starter bar. */
  const dateWrites = () =>
    network.mutation.mock.calls
      .map(([ref]) => getFunctionName(ref))
      .filter((name) => name === 'issues:update' || name === 'roadmap:change')

  async function planWhileLoading({ planned = false, prepare = (_: Snapshot) => {} } = {}) {
    const org = await boot((snap) => {
      underProgram(snap)
      snap.issues.push({
        ...taskRow(snap, LAUNCH, 'todo', 5),
        title: 'Plan the launch',
        assignee_id: undefined,
        ...(planned
          ? { start_week: weekToISO(TODAY_WEEK), end_week: weekToISO(TODAY_WEEK + 1) }
          : {}),
      })
      prepare(snap)
    })
    network.mutation.mockClear()
    // the journal answers how many operations the visit holds, as the
    // server's roadmap.change does
    network.mutation.mockImplementation(async (ref) =>
      getFunctionName(ref) === 'roadmap:change' ? { count: 1 } : null,
    )
    await go(`/app/${org}/board/tasks/qn-5`)
    const plan = await waitFor(
      () => document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]'),
      'Plan on roadmap',
    )
    expect(plan.textContent).toBe('Plan on roadmap')
    await act(async () => plan.click())
    const roadmap = await shownPage('roadmap')
    await waitFor(
      () =>
        roadmap.querySelector('[data-roadmap-root]')?.getAttribute('data-roadmap-state') ===
        'loading',
      'the Roadmap waiting for its answer',
    )
    expect(roadmap.textContent).not.toContain('opens once every task has loaded')
    return org
  }

  /** Lets the Roadmap's held answers arrive, and those it asks for later. */
  async function loadTheAnswer() {
    holdRoadmaps = false
    await act(async () => {
      answerRoadmaps()
      answerRoadmaps = () => {}
      await new Promise((resolve) => realTimeout(resolve, 0))
    })
    await (await import('./lib/workspaceChunks')).loadRoadmap()
  }

  it("plans the task once the Roadmap's answer holds it, while the person waits on the Roadmap", async () => {
    await planWhileLoading()
    await loadTheAnswer()
    await waitFor(() => dateWrites().length > 0, "the planning session's starter bar")
    await waitFor(() => document.querySelector('[data-plan-card]'), 'the planning card')
    // the session's task went with the Roadmap's read, past its filters
    const asked = network.onUpdate.mock.calls
      .filter(([ref]) => getFunctionName(ref) === 'tasks:roadmap')
      .map(([, args]) => args as { planned_task?: { id: string } })
    expect(asked.some((args) => args.planned_task?.id === LAUNCH)).toBe(true)
  })

  /** The weeks each date write sets, in the order they went out. */
  const datesSent = () =>
    network.mutation.mock.calls.flatMap(([ref, args]) => {
      const name = getFunctionName(ref)
      if (name === 'roadmap:change')
        return (args as { operations: { patch: object }[] }).operations.map((op) => op.patch)
      return name === 'issues:update' ? [(args as { patch: object }).patch] : []
    })
  const pressBoard = () =>
    act(async () =>
      [...document.querySelectorAll<HTMLElement>('[data-view-switch] button')]
        .find((button) => button.textContent?.trim() === 'Board')
        ?.click(),
    )
  const question = (selector: string) =>
    waitFor(
      () => document.querySelector<HTMLElement>(`[data-discard-prompt] ${selector}`),
      'the question',
    )

  /** Plans QN-5 as planWhileLoading does, and answers the Roadmap shown
      once its planning card is open. */
  async function planSession(planned = false) {
    await planWhileLoading({ planned })
    await loadTheAnswer()
    await waitFor(() => document.querySelector('[data-plan-card]'), 'the planning card')
    return shownPage('roadmap')
  }

  it('asks before another page hides a planning session whose dates changed, and Discard restores them', async () => {
    // the starter bar gives QN-5 dates it did not have
    const roadmap = await planSession()
    const sent = datesSent().length
    expect(sent).toBeGreaterThan(0)
    await pressBoard()
    const keep = await question('[data-discard-keep]')
    expect(document.querySelector('[data-discard-prompt] h2')?.textContent).toBe(
      'Confirm your planned dates for QN-5?',
    )
    expect(
      [...document.querySelectorAll('[data-discard-prompt] button')].map((b) => b.textContent),
    ).toEqual(['Keep planning', 'Discard', 'Confirm'])
    await act(async () => keep.click())
    await waitFor(() => !document.querySelector('[data-discard-prompt]'), 'the question closed')
    expect(await shownPage('roadmap')).toBe(roadmap)
    expect(document.querySelector('[data-plan-card]')).not.toBeNull()
    expect(datesSent()).toHaveLength(sent)

    await pressBoard()
    const discard = await question('[data-discard-confirm]')
    await act(async () => discard.click())
    await shownPage('kanban')
    await waitFor(() => datesSent().length > sent, 'the original dates sent')
    expect(datesSent().slice(sent)).toEqual([{ start_week: null, end_week: null }])
  })

  it('keeps the changed dates of a planning session when the person confirms them on leaving', async () => {
    await planSession()
    const sent = datesSent().length
    await pressBoard()
    const confirm = await question('[data-discard-save]')
    await act(async () => confirm.click())
    await shownPage('kanban')
    await waitFor(
      () =>
        [...document.querySelectorAll('[data-toast-tone]')].some((toast) =>
          toast.textContent?.includes('Planned QN-5'),
        ),
      'the word that QN-5 is planned',
    )
    expect(datesSent()).toHaveLength(sent)
  })

  it('leaves a planning session at once while its dates are as they were', async () => {
    await planSession(true)
    await pressBoard()
    await shownPage('kanban')
    expect(document.querySelector('[data-discard-prompt]')).toBeNull()
    expect(datesSent()).toEqual([])
  })

  it("keeps the scope and a planning session whose dates changed when Back reaches a task of another project's Roadmap", async () => {
    // QN-7, in a sub-project of another top-level project, which the
    // workspace does not hold, so its address waits for the task's answer
    let elsewhere = ''
    await planWhileLoading({
      prepare: (snap) => {
        const program = {
          ...snap.projects[1],
          id: crypto.randomUUID(),
          key: 'ELSE',
          num: 98,
          name: 'Elsewhere',
        }
        const project = {
          ...snap.projects[0],
          id: crypto.randomUUID(),
          key: 'DRIFT',
          num: 97,
          name: 'Drift',
          parent_id: program.id,
        }
        elsewhere = project.id
        snap.projects.push(program, project)
        snap.issues.push({
          ...taskRow(snap, '01000000-0000-4000-8000-000000000007', 'todo', 7),
          project_id: project.id,
          title: 'Measure the drift',
        })
      },
    })
    await loadTheAnswer()
    await waitFor(() => datesSent().length > 0, "the planning session's starter bar")
    const roadmap = await shownPage('roadmap')
    const org = location.pathname.split('/')[2]
    await go(`/app/${org}/roadmap/tasks/qn-7`)
    await waitFor(
      () => document.querySelector('[role="dialog"]')?.textContent?.includes('Measure the drift'),
      "QN-7's window",
    )
    const { P } = await import('./store/planner')
    await waitFor(() => P.project(elsewhere), "QN-7's sub-project named")
    await act(async () => new Promise((resolve) => realTimeout(resolve, 50)))
    expect(document.querySelector('[data-discard-prompt]')).toBeNull()
    expect(await shownPage('roadmap')).toBe(roadmap)
    expect(document.querySelector('[data-plan-card]')).not.toBeNull()
  })

  it('starts no planning session at a later visit when the person left the Roadmap while it waited', async () => {
    const org = await planWhileLoading()
    await go(`/app/${org}/board/mine`)
    await shownPage('kanban')
    await loadTheAnswer()
    await go(`/app/${org}/roadmap/p/99`)
    const roadmap = await shownPage('roadmap')
    await waitFor(
      () => roadmap.querySelector('[data-roadmap-root][data-roadmap-state="ok"]'),
      'the Roadmap with its answer',
    )
    await act(async () => new Promise((resolve) => realTimeout(resolve, 50)))
    expect(document.querySelector('[data-plan-card]')).toBeNull()
    expect(dateWrites()).toEqual([])
  })

  it('starts no planning session at a later visit when the Inbox covered the Roadmap while it waited', async () => {
    // the Inbox is a page over the Roadmap, so the view stays roadmap meanwhile
    const org = await planWhileLoading()
    await go(`/app/${org}/inbox`)
    await shownPage('inbox')
    await loadTheAnswer()
    await go(`/app/${org}/roadmap/p/99`)
    const roadmap = await shownPage('roadmap')
    await waitFor(
      () => roadmap.querySelector('[data-roadmap-root][data-roadmap-state="ok"]'),
      'the Roadmap with its answer',
    )
    await act(async () => new Promise((resolve) => realTimeout(resolve, 50)))
    expect(document.querySelector('[data-plan-card]')).toBeNull()
    expect(dateWrites()).toEqual([])
  })

  it('says at once that Plan on roadmap targets a hidden Done task and keeps the Roadmap window', async () => {
    const far = weekToISO(TODAY_WEEK + 30)
    const org = await boot((snap) => {
      underProgram(snap)
      snap.issues.push({
        ...taskRow(snap, LAUNCH, 'done', 5),
        title: 'Plan the launch',
        start_week: far,
        end_week: far,
      })
    })
    const { P } = await import('./store/planner')
    const saved = P.loadUI().roadmapWin
    await go(`/app/${org}/board/tasks/qn-5`)
    const plan = await waitFor(
      () => document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]'),
      'Plan on roadmap',
    )
    await act(async () => plan.click())
    const roadmap = await shownPage('roadmap')
    // before the Roadmap's answer arrives
    await waitFor(
      () =>
        [...document.querySelectorAll('[data-toast-tone]')].some((toast) =>
          toast.textContent?.includes(
            'QN-5 is Done, and Done tasks are hidden on the Roadmap. To plan it, open Options and turn on Show Done.',
          ),
        ),
      'the word that QN-5 is hidden',
    )
    expect(P.loadUI().roadmapWin).toEqual(saved)
    await loadTheAnswer()
    await waitFor(
      () => roadmap.querySelector('[data-roadmap-root][data-roadmap-state="ok"]'),
      'the Roadmap with its answer',
    )
    expect(document.querySelector('[data-plan-card]')).toBeNull()
    expect(P.loadUI().roadmapWin).toEqual(saved)
  })
})
