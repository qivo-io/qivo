// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueVM } from '../store/planner'
import { plannerFixture, type Snapshot, underProgram } from '../store/plannerFixture.setup'
import type { ProjectFacts } from '../store/viewModels'

/* The Board's cards, the Roadmap's rows, Team sync's cards and the Needs
   an owner rows on the real store skip a task whose view model kept its
   identity. The store holds no task: the rows here are the view models the
   Board's answer brings (tasks.board, store/viewRows.ts), which keep their
   object while their row holds, and the server here answers the Board
   again on each delivery, from the published whole. The owner's portrait
   renders once per task row, so the test counts its renders per task: a
   delivery that renames one task renders that task's row again and no
   other, and a change every row reads (a person's name) renders them
   all. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))
/* A row renders its owner's portrait each time it renders: a live row
   through AssigneeAvatar, a static Board card through staticOwnerPortrait. */
const portraits = vi.hoisted(() => ({ rendered: [] as string[] }))
vi.mock('@/components/AssigneeAvatar', () => ({
  AssigneeAvatar: ({ issue }: { issue: IssueVM }) => {
    portraits.rendered.push(issue.uuid)
    return null
  },
  OwnerPickList: () => null,
}))
vi.mock('@/components/rowElements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/rowElements')>()),
  staticOwnerPortrait: (_statics: unknown, issue: IssueVM) => {
    portraits.rendered.push(issue.uuid)
    return null
  },
}))

const AT = '2026-09-14T08:00:00.000Z'
const TASKS = ['one', 'two', 'three']
const noop = () => {}
/* The Board's slot whose answer brings the rows. */
const SLOT = 'board:desktop'

/** The view models of the Board's answer, in the published order. */
function models(P: typeof import('../store/planner')['P']): IssueVM[] {
  return snapshot.issues.flatMap((row) => {
    const it = P.viewTask(SLOT, row.id)
    return it ? [it] : []
  })
}

let snapshot: Snapshot
let deliver: (snap: Snapshot) => void
let container: HTMLDivElement
let root: Root

/* The facts of the rows' project as a Roadmap row holds them, one object
   for every render of a case, as the project cache keeps one per answer,
   so a row's memo compares the same facts. */
let factsKept: ProjectFacts | null = null
function projectFacts(id: string, org: string): ProjectFacts {
  if (factsKept?.id !== id || factsKept.org !== org)
    factsKept = {
      id,
      org,
      name: 'Project',
      num: 1,
      parent: undefined,
      type: 'project',
      trackDelay: true,
      lead: undefined,
      reviewHours: undefined,
    }
  return factsKept
}

/* Boots a fresh store on three tasks, changed by `prepare`, then loads the
   views on it. */
async function load(prepare: (snap: Snapshot) => void = noop) {
  vi.resetModules()
  snapshot = plannerFixture()
  for (const [n, id] of TASKS.entries())
    snapshot.issues.push({
      id,
      org_id: snapshot.orgs[0].id,
      project_id: snapshot.projects[0].id,
      num: n + 1,
      title: `Task ${id}`,
      description: '',
      status: 'todo',
      priority: 'medium',
      assignee_id: snapshot.profiles[0].id,
      created_at: AT,
      updated_at: AT,
      paused: false,
    })
  prepare(snapshot)
  // the project under a top-level project, as every writer stores one that
  // holds tasks
  if (snapshot.projects[0].parent_id === undefined) underProgram(snapshot)
  network.query.mockResolvedValue(null)
  // the Board's read, which the server answers again on each delivery
  let board: ((snap: Snapshot) => void) | null = null
  network.onUpdate.mockImplementation((ref, _args, next) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') {
      deliver = (snap) => {
        next(structuredClone(snap))
        board?.(snap)
      }
      deliver(snapshot)
    } else if (name === 'tasks:board') {
      board = (snap) =>
        next(
          structuredClone({
            state: 'ok',
            rows: snap.issues.map(({ description: _text, ...row }) => ({
              ...row,
              has_subtasks: false,
            })),
            parents: [],
            held_projects: [snap.projects[0].id],
          }),
        )
      board(snapshot)
      return () => {
        board = null
      }
    }
    return () => {}
  })
  network.mutation.mockImplementation((ref) =>
    getFunctionName(ref) === 'identity:claimMySeats' ? Promise.resolve(null) : new Promise(noop),
  )
  const store = await import('../store/planner')
  await store.initStore()
  // the rows are the Board's answer's models, and the scope's project is
  // named with the project cache, whose answer moves P.contextVersion once;
  // both land before a case counts renders
  store.P.nameProjects(
    'memo rows',
    snapshot.projects.map((p) => p.id),
  )
  store.P.watchBoard(SLOT, '{"board":"memo rows"}')
  await vi.waitFor(() => expect(models(store.P)).toHaveLength(snapshot.issues.length))
  await vi.waitFor(() =>
    expect(snapshot.projects.every((p) => store.P.projectState(p.id) !== 'loading')).toBe(true),
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  return {
    P: store.P,
    usePlannerVersion: (await import('../store/usePlannerVersion')).usePlannerVersion,
    TooltipProvider: (await import('../components/ui/tooltip')).TooltipProvider,
    BoardCard: (await import('./kanbanCards')).BoardCard,
    groupBoardCell: (await import('../lib/boardGroups')).groupBoardCell,
    TimelineRow: (await import('./roadmap/TimelineRow')).TimelineRow,
    SyncCard: (await import('./teamSync/SyncCard')).SyncCard,
    TeamOpening: (await import('./teamSync/TeamOpening')).TeamOpening,
    syncDay: (await import('../lib/teamSync')).syncDay,
  }
}
type Loaded = Awaited<ReturnType<typeof load>>

/* The mounted screen, for a render that no store change asks for. */
let Screen: () => ReactNode

/* Renders `view` again on every store change, as App does. */
async function mount(view: (loaded: Loaded) => ReactNode, prepare?: (snap: Snapshot) => void) {
  const loaded = await load(prepare)
  const { usePlannerVersion, TooltipProvider } = loaded
  Screen = function Screen() {
    usePlannerVersion()
    // the Board's answer and the rows it brings repaint on their own
    // channel, as the views hear it
    usePlannerVersion('views')
    return <TooltipProvider>{view(loaded)}</TooltipProvider>
  }
  await act(async () => root.render(<Screen />))
}

/* The tasks whose rows rendered when the screen rendered again after
   `change`, which changes what the page itself holds. */
async function rerenderedBy(change: () => void) {
  portraits.rendered = []
  change()
  await act(async () => root.render(<Screen />))
  return [...portraits.rendered].sort()
}

/* The tasks whose rows rendered while `change` was delivered. */
async function renderedBy(change: (snap: Snapshot) => void) {
  portraits.rendered = []
  change(snapshot)
  await act(async () => deliver(snapshot))
  return [...portraits.rendered].sort()
}

const rename = (id: string) => (snap: Snapshot) => {
  snap.issues.find((issue) => issue.id === id)!.title = `Renamed ${id}`
}
const renamePerson = (snap: Snapshot) => {
  snap.profiles[0].name = 'Someone else'
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // the reviewer prompt's popover measures its anchor
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

/* The Board's cards as Kanban renders them. */
const board = ({ P, BoardCard, groupBoardCell }: Loaded) =>
  groupBoardCell(models(P), P.boardTasksById()).map((group) => (
    <BoardCard
      key={group.key}
      group={group}
      place={() => null}
      onOpen={noop}
      onDragStart={noop}
      onDragEnd={noop}
      dragId={null}
      context={P.contextVersion}
      stale={group.issues
        .filter((it) => P.isStale(it))
        .map((it) => it.id)
        .join()}
    />
  ))

describe('memoized task rows', () => {
  it('render a Board card again only for the task that changed', async () => {
    await mount(board)
    expect(await renderedBy(rename('two'))).toEqual(['two'])
    expect(await renderedBy(() => {})).toEqual([])
    expect(await renderedBy(renamePerson)).toEqual(['one', 'three', 'two'])
  })

  it('render a Board card again once its task turns stale', async () => {
    // a minute before the tasks, last updated at AT, are 120 days old
    const stale = Date.parse(AT) + 120 * 86_400_000
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(stale - 60_000)
      await mount(board)
      vi.setSystemTime(stale + 60_000)
      // the next delivery renders every card whose task crossed the age
      expect(await renderedBy(rename('two'))).toEqual(['one', 'three', 'two'])
      expect(await renderedBy(rename('one'))).toEqual(['one'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('render a Roadmap row again only for the task that changed', async () => {
    // rows show their controls once the observer reports them near the view
    const observer = {
      setRoot: noop,
      observe: (_: Element, show: () => void) => {
        show()
        return noop
      },
      dispose: noop,
    }
    await mount(({ P, TimelineRow }) => {
      const proj = projectFacts(models(P)[0]?.project ?? 'p', P.homeOrg)
      return models(P).map((issue, n) => (
        <TimelineRow
          key={issue.uuid}
          row={{ kind: 'task', pid: proj.id, proj, issue }}
          top={n * 35}
          h={34}
          remH={0}
          open
          planning={false}
          revealing={false}
          fade={1}
          due={null}
          start={issue.start}
          end={issue.end}
          showProjection
          started={false}
          w0={0}
          w1={12}
          weekW={36}
          timelineW={468}
          hasSubHeads={false}
          context={P.contextVersion}
          observer={observer}
          guidesKey=""
          renderGuides={() => null}
          onToggle={noop}
          onScope={noop}
          onOpen={noop}
          onSchedule={noop}
          onCommit={noop}
          onEdgeReveal={noop}
        />
      ))
    })
    // hydrated rows show the portrait
    expect(new Set(portraits.rendered)).toEqual(new Set(TASKS))
    expect(await renderedBy(rename('three'))).toEqual(['three'])
    expect(await renderedBy(() => {})).toEqual([])
    expect(await renderedBy(renamePerson)).toEqual(['one', 'three', 'two'])
  })

  it("render a Roadmap track row's flags again only when its flags key changes", async () => {
    // what the Roadmap holds of My view's flags on the track, by key
    const page = { flagsKey: 'one flag', guidesKey: 'grid' }
    const drawn: string[] = []
    const observer = { setRoot: noop, observe: () => noop, dispose: noop }
    await mount(({ P, TimelineRow }) => {
      const proj = projectFacts(models(P)[0]?.project ?? 'p', P.homeOrg)
      return (
        <TimelineRow
          row={{ kind: 'track', pid: proj.id, proj }}
          top={0}
          h={40}
          remH={0}
          open
          planning={false}
          revealing={false}
          fade={1}
          due={null}
          start={null}
          end={null}
          showProjection
          started={false}
          w0={0}
          w1={12}
          weekW={36}
          timelineW={468}
          hasSubHeads={false}
          context={P.contextVersion}
          observer={observer}
          guidesKey={page.guidesKey}
          renderGuides={() => null}
          flagsKey={page.flagsKey}
          renderFlags={() => {
            drawn.push(page.flagsKey)
            return null
          }}
          onToggle={noop}
          onScope={noop}
          onOpen={noop}
          onSchedule={noop}
          onCommit={noop}
          onEdgeReveal={noop}
        />
      )
    })
    expect(drawn).toEqual(['one flag'])
    // a render of the page with the same keys skips the row
    await rerenderedBy(noop)
    expect(drawn).toEqual(['one flag'])
    // a renamed or moved flag of the track renders it again
    await rerenderedBy(() => {
      page.flagsKey = 'renamed'
    })
    expect(drawn).toEqual(['one flag', 'renamed'])
  })

  it('render a Team sync card again only for its task, its verdict and its blockers', async () => {
    // what the page holds besides the store, as TeamSync keeps it: the
    // agenda's verdicts and blockers by task, each blockers array the same
    // while its keys stay the same (views/teamSync/useSyncMeeting.ts)
    const page = {
      ticked: new Set<string>(),
      prompt: null as string | null,
      since: 0,
      now: Date.now(),
      frozen: null as string | null,
      verdicts: {} as Record<string, 'late' | 'behind' | 'unknown' | null>,
      blocked: { one: ['QN-2'] } as Record<string, readonly string[]>,
    }
    const none: readonly string[] = []
    await mount(({ P, SyncCard, syncDay }) => {
      // a new page context every render, as TeamSync builds it
      const ctx = {
        owner: P.CURRENT_USER,
        since: page.since,
        now: page.now,
        day: syncDay(page.now),
        mobile: false,
        reviewed: {
          has: (uuid: string) => page.ticked.has(uuid),
          mark: noop,
          toggle: noop,
          count: () => 0,
        },
        stamp: () => {},
        touched: () => {},
        prompt: page.prompt,
        setPrompt: noop,
        onOpenTask: noop,
        onShowTask: noop,
        cards: new Map(),
        recover: noop,
        focusNext: noop,
        frozen: page.frozen,
        editable: () => true,
      }
      return models(P).map((it) => (
        <SyncCard
          key={it.uuid}
          it={it}
          ctx={ctx}
          verdict={page.verdicts[it.uuid] ?? null}
          blockedBy={page.blocked[it.uuid] ?? none}
          context={P.contextVersion}
          lastComment={P.lastComments.get(it.uuid)}
          reviewed={ctx.reviewed.has(it.uuid)}
        />
      ))
    })
    const { P } = await import('../store/planner')
    const handle = (id: string) => models(P).find((it) => it.uuid === id)!.id
    // nothing changed: no card renders
    expect(await rerenderedBy(noop)).toEqual([])
    // a tick, and the reviewer prompt opening and closing, render that card
    expect(await rerenderedBy(() => page.ticked.add('two'))).toEqual(['two'])
    expect(await rerenderedBy(() => (page.prompt = handle('three')))).toEqual(['three'])
    expect(await rerenderedBy(() => (page.prompt = null))).toEqual(['three'])
    // another reading point or another day renders them all
    expect(await rerenderedBy(() => (page.since = 1))).toEqual(['one', 'three', 'two'])
    // the next calendar day, since 24 hours stays on the same date in the
    // first hour of the day summer time ends
    const tomorrow = new Date(page.now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const nextDay = tomorrow.getTime()
    expect(await rerenderedBy(() => (page.now = nextDay))).toEqual(['one', 'three', 'two'])
    expect(await renderedBy(rename('three'))).toEqual(['three'])
    expect(await renderedBy(() => {})).toEqual([])
    expect(document.querySelector('[data-sync-blocked]')?.textContent).toContain('QN-2')
    // the agenda's next answer no longer names the blocker: that card alone
    expect(await rerenderedBy(() => (page.blocked = { one: none }))).toEqual(['one'])
    expect(document.querySelector('[data-sync-blocked]')).toBeNull()
    // a verdict renders its card, and the banner draws it alone
    expect(await rerenderedBy(() => (page.verdicts = { two: 'unknown' }))).toEqual(['two'])
    expect(document.querySelector('[data-delay="unknown"]')).not.toBeNull()
    // a meeting that stops updating renders every card read-only
    expect(await rerenderedBy(() => (page.frozen = 'This meeting stopped updating.'))).toEqual([
      'one',
      'three',
      'two',
    ])
    expect(await renderedBy(renamePerson)).toEqual(['one', 'three', 'two'])
  })

  it('render a Needs an owner row again only for the task that changed', async () => {
    const unowned = (snap: Snapshot) => {
      // urgent enough to ask for an owner
      for (const issue of snap.issues) {
        delete issue.assignee_id
        issue.priority = 'high'
      }
    }
    await mount(({ P, TeamOpening, syncDay }) => {
      const now = Date.now()
      return (
        <TeamOpening
          rows={models(P)}
          tasks={models(P)}
          humans={[]}
          subIds={new Set(models(P).map((it) => it.project))}
          metaIds={new Set()}
          day={syncDay(now)}
          now={now}
          onOpenTask={noop}
          verdictOf={() => null}
          blockedOf={() => []}
          loadOf={() => ({ state: 'unknown' })}
        />
      )
    }, unowned)
    expect(document.querySelectorAll('[data-sync-needs-owner]')).toHaveLength(3)
    expect(await renderedBy(rename('two'))).toEqual(['two'])
    expect(await renderedBy(renamePerson)).toEqual(['one', 'three', 'two'])
  })
})
