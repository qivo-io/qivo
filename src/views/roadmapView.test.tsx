// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, useLayoutEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DependencyAnswer, RoadmapAnswer } from '../../convex/lib/roadmap'
import { TODAY_WEEK, weekToISO } from '../lib/dates'
import type { UnsentScope } from '../lib/leaveGuard'
import { REVEAL_MS } from '../lib/reveal'
import { MOBILE_QUERY } from '../lib/useMobile'
import type { IssueFilters } from '../store/planner'
import type { Snapshot } from '../store/plannerFixture.setup'
import { answerRoadmap } from '../store/roadmapStandIn.setup'
import { Appearance } from './appearanceStandIn.setup'
import { BOARD_TEST_TIMEOUT, loadBoard, taskRow } from './boardFixture.setup'
import type { RoadmapRequest } from './Roadmap'

/* The Roadmap from the server's answer (roadmap/useRoadmapView.ts): the
   answer decides which tasks show, each as the store's shaped model of its
   row, as the store boots without the workspace's tasks; each state names
   itself on the root and says why where it shows no tasks, with the toolbar
   usable beside it; a pan keeps the bars marked refreshing; the headings
   read the answer's counts; the arrows and Auto-move read the dependency
   answer; a plan request waits for an answer that holds its task, and its
   planning panel reads the owner's load live; the phone's agenda and
   landscape timeline show the same answer. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
const double = vi.hoisted(() => ({
  live: null as ReturnType<typeof import('../store/guard/liveDouble.setup').liveOver> | null,
}))
vi.mock('../lib/convex', async () => {
  double.live = (await import('../store/guard/liveDouble.setup')).liveOver(network)
  return { convex: network, live: double.live }
})
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

let container: HTMLDivElement
let root: Root
// frames, run only when a test says so
let frames: (() => void)[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
  frames = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    frames.push(() => callback(performance.now())),
  )
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Element.prototype.scrollTo = () => {}
  // jsdom has no pointer capture, which a bar's drag takes
  Element.prototype.setPointerCapture = () => {}
  // each case opens on the default window, whatever an earlier one panned to
  localStorage.clear()
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  double.live?.forceProjectNav(null)
  vi.useRealTimers()
  container.remove()
  document.body.style.removeProperty('--app-scale')
  Reflect.deleteProperty(document, 'visibilityState')
  vi.unstubAllGlobals()
})

const ROW: IssueFilters = {
  mine: false,
  assignees: [],
  priority: null,
  stale: false,
  focus: false,
  search: '',
}

const rootEl = () => document.querySelector<HTMLElement>('[data-roadmap-root]')
const state = () => rootEl()?.dataset.roadmapState
const busy = () => rootEl()?.getAttribute('aria-busy') === 'true'
const click = (selector: string) =>
  act(async () => {
    const control = document.querySelector<HTMLElement>(selector)
    if (!control) throw new Error(`Missing ${selector}`)
    control.click()
  })
const title = () => document.querySelector('[data-empty-state-title]')?.textContent
const rows = () =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-roadmap-task-top] [data-roadmap-task-open]'),
  ].map((el) => el.dataset.roadmapTaskOpen)
const flush = async () => {
  while (frames.length) await act(async () => frames.shift()?.())
}
/* The store paints an answer that arrives while a painted write waits in
   a task of its own (store/planner.ts owe), so a case lets it run. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

/** The week `n` weeks from this one, as a stored day. */
const week = (n: number) => weekToISO(TODAY_WEEK + n)

/** A top-level project, Plan, over two sub-projects, One (the fixture's)
    and Two, with a task in each: one-1 of 2 hours, two-1 of 3, both
    scheduled this week and next, two-1 of high priority. */
const plan = (snap: Snapshot) => {
  const base = snap.projects[0]
  snap.projects.push({ ...base, id: 'plan', type: 'meta', key: 'PLAN', num: 2, name: 'Plan' })
  Object.assign(base, { parent_id: 'plan', name: 'One' })
  snap.projects.push({ ...base, id: 'two', key: 'TWO', num: 3, name: 'Two', parent_id: 'plan' })
  snap.issues.push({
    ...taskRow(snap, 'one-1', 'todo', 1),
    remaining_hours: 2,
    start_week: week(0),
    end_week: week(1),
  })
  snap.issues.push({
    ...taskRow(snap, 'two-1', 'todo', 2),
    project_id: 'two',
    priority: 'high',
    remaining_hours: 3,
    start_week: week(0),
    end_week: week(1),
  })
}

type Board = Awaited<ReturnType<typeof loadBoard>>

/** Renders the Roadmap of the board's scope with `filters` and the
    requests and actions given, and Hide Done in Roadmap as `hideDone`, on
    by default, or null while the account's appearance has not loaded. */
async function renderRoadmap(
  board: Board,
  {
    filters = ROW,
    focusPlan = null,
    revealTask = null,
    actions = {},
    hideDone,
    hideBacklog,
    retryPreferences,
    unsent = null,
  }: {
    filters?: IssueFilters
    focusPlan?: RoadmapRequest | null
    revealTask?: RoadmapRequest | null
    actions?: Record<string, (...args: unknown[]) => void>
    hideDone?: boolean | null
    hideBacklog?: boolean
    retryPreferences?: () => void
    unsent?: UnsentScope | null
  } = {},
) {
  const { Roadmap } = await import('./Roadmap')
  const { ViewFilters } = await import('../components/viewFilters')
  const { WorkspaceShell } = await import('../components/WorkspaceShell')
  const { UnsentScopeContext } = await import('../lib/leaveGuard')
  const appearance = await import('../lib/appearanceContext')
  const all = new Proxy(actions, {
    get: (target, name: string) => target[name] ?? (() => {}),
  }) as Parameters<typeof Roadmap>[0]['actions']
  // the shell holds the toolbar row the Roadmap's toolbar portals into
  await board.renderView(root, (info) => (
    <Appearance
      context={appearance}
      hide={hideDone}
      hideBacklog={hideBacklog}
      retryPreferences={retryPreferences}
    >
      <WorkspaceShell header={null}>
        <UnsentScopeContext.Provider value={unsent}>
          <Roadmap
            info={info}
            filters={filters}
            actions={all}
            filterControls={(phone, timeline) =>
              phone && (
                <ViewFilters
                  info={info}
                  filters={filters}
                  setFilters={() => {}}
                  hideSearch
                  hide={
                    timeline ? ['mine', 'stale', 'focus', 'priority'] : ['mine', 'stale', 'focus']
                  }
                />
              )
            }
            focusPlan={focusPlan}
            revealTask={revealTask}
            onFocusConsumed={consumedPlans}
          />
        </UnsentScopeContext.Provider>
      </WorkspaceShell>
    </Appearance>
  ))
}

/* The plan requests the Roadmap took, by nonce. */
let consumedPlans = vi.fn()

/** Drags the bar of task handle `id` by `weeks` weeks on the Roadmap's
    week width, and lets it go. */
async function dragBar(id: string, weeks: number) {
  const bar = document.querySelector<HTMLElement>(`[data-bar="${id}"]`)
  if (!bar) throw new Error(`no bar of ${id}`)
  // Team's strip shares the timeline's week width
  const weekW = Number.parseFloat(
    document
      .querySelector<HTMLElement>('[data-split-strip]')
      ?.style.getPropertyValue('--res-week') ?? '',
  )
  if (!(weekW > 0)) throw new Error('no week width')
  const pointer = (type: string, clientX: number) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1 })
  await act(async () => bar.dispatchEvent(pointer('pointerdown', 100)))
  await act(async () => bar.dispatchEvent(pointer('pointermove', 100 + weeks * weekW)))
  await act(async () => {
    bar.dispatchEvent(pointer('pointerup', 100 + weeks * weekW))
    bar.dispatchEvent(pointer('pointerout', 100 + weeks * weekW))
  })
}

/** The dates of every Roadmap change of task `uuid` sent since the
    network's mocks were cleared, oldest first. */
const datesSent = (uuid: string) =>
  network.mutation.mock.calls
    .filter(([ref]) => getFunctionName(ref) === 'roadmap:change')
    .flatMap(
      ([, args]) =>
        (args as { operations: { kind: string; id: string; patch: Record<string, unknown> }[] })
          .operations,
    )
    .filter((op) => op.kind === 'task' && op.id === uuid)
    .map((op) => op.patch)

/** The right edge of the bar of task `uuid` on the Roadmap, in pixels. */
function barEnd(board: Board, uuid: string): number {
  const id = board.P.viewTask('roadmap', uuid)?.id ?? uuid
  const bar = document.querySelector<HTMLElement>(`[data-bar="${id}"]`)
  if (!bar) throw new Error(`no bar of ${uuid}`)
  return Number.parseFloat(bar.style.left) + Number.parseFloat(bar.style.width)
}

/** A plan request for one-1 (QN-1), with nonce `n`, as App sends it. */
const planOne = (board: Board, n = 1): RoadmapRequest => ({
  id: 'QN-1',
  n,
  key: 'QN-1',
  uuid: 'one-1',
  project: board.snapshot.projects[0].id,
  start: TODAY_WEEK,
  end: TODAY_WEEK + 1,
})

const planCard = (id = 'QN-1') => document.querySelector<HTMLElement>(`[data-plan-card="${id}"]`)

/** plan, with one-1 unscheduled, 100 hours remaining and owned by Gina
    Ghost, a standard user of 25-hour weeks, whom the store does not hold
    as it holds nobody but the signed-in person, so her weekly hours
    arrive with her details (people.byIds). */
const ownedByGina = (snap: Snapshot) => {
  plan(snap)
  snap.profiles.push({
    ...snap.profiles[0],
    id: 'gina',
    auth_user_id: 'account-gina',
    name: 'Gina Ghost',
    initials: 'GG',
    org_role: 'user',
    plannable_hours: 25,
  })
  const one = snap.issues[0]
  Reflect.deleteProperty(one, 'start_week')
  Reflect.deleteProperty(one, 'end_week')
  one.remaining_hours = 100
  one.assignee_id = 'gina'
}

/** A second person of the organization. */
const OTHER = 'other-person'
const addOther = (snap: Snapshot) =>
  snap.profiles.push({
    ...snap.profiles[0],
    id: OTHER,
    auth_user_id: undefined,
    name: 'Other',
    initials: 'OT',
    org_role: 'user',
  })

/** The arguments of each tasks:roadmap subscription, newest last. */
const roadmapAsks = (board: Board) =>
  board.server.roadmap.asked
    .filter((sub) => sub.name === 'tasks:roadmap')
    .map((sub) => sub.args as { window: { from: string }; planned_task?: { id: string } })

describe('the Roadmap from its answer', { timeout: BOARD_TEST_TIMEOUT }, () => {
  it("shows the answer's tasks as the shaped models of its rows", async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    expect(state()).toBe('ok')
    expect(busy()).toBe(false)
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    // a task the answer leaves out does not show, though the server has it
    board.server.roadmap.edit = (name, answer) =>
      name === 'tasks:roadmap' && (answer as RoadmapAnswer).state === 'ok'
        ? {
            ...(answer as RoadmapAnswer & { state: 'ok' }),
            rows: (answer as RoadmapAnswer & { state: 'ok' }).rows.filter((r) => r.id !== 'two-1'),
          }
        : answer
    await board.answer()
    expect(rows()).toEqual(['QN-1'])
    // it asked once for this selection, filter row and window
    expect(roadmapAsks(board)).toHaveLength(1)
  })

  it('names each state on its root and says why, the toolbar usable beside each, no note naming the window', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    const cases: [force: string, state: string, title: string, hint: string][] = [
      [
        'over_ceiling',
        'over_ceiling',
        "This selection exceeds the Roadmap's 1,000-task limit.",
        'Choose a sub-project or narrow your filters.',
      ],
      [
        'over_budget',
        'over_budget',
        "This selection could not be loaded within the Roadmap's limits.",
        'Choose a sub-project or narrow your filters.',
      ],
      [
        'unavailable',
        'unavailable',
        'This Roadmap is not available',
        'Qivo cannot show this project here. Choose another project.',
      ],
      [
        'access_unchecked',
        'unavailable',
        'This Roadmap is not available',
        'Qivo could not check all of your access in time. Try again in a moment.',
      ],
    ]
    for (const [force, want, sentence, hint] of cases) {
      board.server.roadmap.force = [force as never]
      await renderRoadmap(board)
      await board.answer()
      expect(state(), force).toBe(want)
      expect(title(), force).toBe(sentence)
      expect(document.querySelector('[data-empty-state]')?.textContent, force).toContain(hint)
      // never part of a Roadmap, and never a shorter window as the way out
      expect(rows(), force).toEqual([])
      expect(document.querySelector('[data-empty-state]')?.textContent, force).not.toMatch(
        /window/i,
      )
      // the toolbar stays, its Auto-move with nothing to move
      expect(document.querySelector('[data-roadmap-toolbar]'), force).not.toBeNull()
      expect(
        document.querySelector<HTMLButtonElement>('[data-auto-correct]')?.disabled,
        force,
      ).toBe(true)
      await act(async () => root.render(null))
    }
    // the sub-projects to choose among come from the answer
    board.server.roadmap.force = ['over_ceiling']
    await renderRoadmap(board)
    await board.answer()
    const choices = [...document.querySelectorAll<HTMLElement>('[data-roadmap-choice]')].map(
      (el) => el.dataset.roadmapChoice,
    )
    expect(choices.sort()).toEqual([board.snapshot.projects[0].id, 'two'].sort())
  })

  it("lists the ceiling note's sub-projects in the sidebar's order, by name and then id", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        // One takes Two's name, so the id decides between them, and Apple's
        // name sorts first while its id sorts last
        snap.projects[0].name = 'Two'
        snap.projects.push({
          ...snap.projects[0],
          id: 'zz-apple',
          key: 'APL',
          num: 4,
          name: 'Apple',
        })
      },
      { scope: 'plan' },
    )
    const one = board.snapshot.projects[0].id
    // the tracks in neither the name order nor the id order
    board.server.roadmap.edit = (name, answer) =>
      name === 'tasks:roadmap' && (answer as RoadmapAnswer).state === 'over_ceiling'
        ? { ...(answer as RoadmapAnswer), projects: ['two', one, 'zz-apple'] }
        : answer
    board.server.roadmap.force = ['over_ceiling']
    await renderRoadmap(board)
    await board.answer()
    const choices = [...document.querySelectorAll<HTMLElement>('[data-roadmap-choice]')].map(
      (el) => el.dataset.roadmapChoice,
    )
    // must fail for the track order, the id order and localeCompare, which
    // keeps the two Twos in the track order
    expect(choices).toEqual(['zz-apple', one, 'two'])
  })

  it('narrows one sub-project by filters or Search, and says the read failed with Try again', async () => {
    const board = await loadBoard(network, plan, { scope: 'two' })
    const palette = vi.fn()
    board.server.roadmap.force = ['over_ceiling']
    await renderRoadmap(board)
    expect(document.querySelector('[data-empty-state]')?.textContent).toContain(
      'Narrow your filters.',
    )
    expect(document.querySelector('[data-roadmap-choice]')).toBeNull()
    board.server.roadmap.force = ['over_budget']
    await renderRoadmap(board, { actions: { openPalette: palette } })
    await board.answer()
    const search = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Search this sub-project',
    )
    await act(async () => search?.click())
    expect(palette).toHaveBeenCalledWith('two')
    // a failed read, and its Try again, which asks again
    board.server.roadmap.force = []
    board.server.roadmap.fail = new Error('down')
    await act(async () => root.render(null))
    await renderRoadmap(board)
    expect(state()).toBe('error')
    expect(title()).toBe('The Roadmap could not be loaded')
    const asked = roadmapAsks(board).length
    board.server.roadmap.fail = undefined
    const retry = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again',
    )
    await act(async () => retry?.click())
    expect(roadmapAsks(board).length).toBeGreaterThan(asked)
    expect(state()).toBe('ok')
    expect(rows()).toEqual(['QN-2'])
  })

  it('asks a text filter past its limit to shorten', async () => {
    const project = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(project, { filters: { ...ROW, search: 'x'.repeat(201) } })
    expect(state()).toBe('search_limit')
    expect(rows()).toEqual([])
  })

  it('says nothing is assigned only for a current answer of My view, and its narrowing hint', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        for (const t of snap.issues) t.assignee_id = undefined
      },
      { scope: 'mine' },
    )
    board.server.roadmap.hold = true
    await renderRoadmap(board, { filters: { ...ROW, mine: true } })
    expect(state()).toBe('loading')
    expect(document.body.textContent).not.toContain('Nothing assigned to you')
    expect(title()).toBe('Loading tasks…')
    await act(async () => {
      board.server.roadmap.hold = false
    })
    await board.answer()
    expect(state()).toBe('ok')
    expect(document.body.textContent).toContain('Nothing assigned to you')
    board.server.roadmap.force = ['over_ceiling']
    await board.answer()
    expect(document.body.textContent).not.toContain('Nothing assigned to you')
    expect(document.querySelector('[data-empty-state]')?.textContent).toContain(
      'Narrow your filters, such as Options → Priority or the text filter, or open a project.',
    )
  })

  it('keeps the bars on a pan, marked refreshing, and shows loading for a new filter', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    const forward = document.querySelector<HTMLElement>('[data-win="fwd"]')
    await act(async () => forward?.click())
    // the last window's answer, until the pan's answer arrives
    expect(state()).toBe('refreshing')
    expect(busy()).toBe(true)
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    const asks = roadmapAsks(board)
    expect(asks.at(-1)?.window.from).not.toBe(asks[0]?.window.from)
    await board.answer()
    expect(state()).toBe('ok')
    // another filter is another question: its frame, no bar of the last one
    await renderRoadmap(board, { filters: { ...ROW, priority: 'high' } })
    expect(state()).toBe('loading')
    expect(rows()).toEqual([])
    expect(document.querySelector('[data-no-match]')).toBeNull()
    await board.answer()
    expect(rows()).toEqual(['QN-2'])
  })

  it('keeps Options open while saving projection, Show Done and Show Backlog', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.saveUINow({ roadmapProjection: false })
    await renderRoadmap(board, { hideBacklog: false })
    const checked = (selector: string) =>
      document.querySelector(selector)?.getAttribute('aria-checked')
    await click('[data-roadmap-options]')
    expect(checked('[data-roadmap-projection]')).toBe('false')
    expect(checked('[data-roadmap-show-done]')).toBe('false')
    expect(checked('[data-roadmap-show-backlog]')).toBe('true')

    await click('[data-roadmap-projection]')
    expect(board.P.loadUI().roadmapProjection).toBe(true)
    network.mutation.mockClear().mockResolvedValue(null)
    await click('[data-roadmap-show-done]')
    expect(network.mutation).toHaveBeenCalledWith(expect.anything(), { roadmap_hide_done: false })
    await renderRoadmap(board, { hideDone: false, hideBacklog: false })
    expect(checked('[data-roadmap-show-done]')).toBe('true')
    await click('[data-roadmap-show-backlog]')
    expect(network.mutation).toHaveBeenCalledWith(expect.anything(), { roadmap_hide_backlog: true })
    await renderRoadmap(board, { hideDone: false })
    expect(checked('[data-roadmap-show-backlog]')).toBe('false')
    expect(checked('[data-roadmap-show-done]')).toBe('true')
  })

  it('retries failed preferences in Options before enabling the visibility switches', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    const retryPreferences = vi.fn()
    await renderRoadmap(board, { retryPreferences })
    await click('[data-roadmap-options]')
    const done = () => document.querySelector('[data-roadmap-show-done]')
    expect(done()?.getAttribute('aria-disabled')).toBe('true')
    const retry = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Try again',
    )
    if (!retry) throw new Error('No retry in Options')
    retry.focus()
    await act(async () => retry.click())
    expect(retryPreferences).toHaveBeenCalledOnce()
    await renderRoadmap(board, { hideDone: false })
    expect(done()?.getAttribute('aria-checked')).toBe('true')
    expect(done()?.hasAttribute('aria-disabled')).toBe(false)
    expect(document.activeElement).toBe(done())
  })

  it('keeps unsaved visibility choices through Priority and reopening Options', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    const done = '[data-roadmap-show-done]'
    const backlog = '[data-roadmap-show-backlog]'
    const pending = (selector: string) => {
      const row = document.querySelector(selector)
      expect(row?.getAttribute('aria-checked')).toBe('true')
      expect(row?.getAttribute('aria-disabled')).toBe('true')
    }
    const saves: { name: string; resolve: () => void }[] = []
    network.mutation.mockImplementation((ref) => {
      const name = getFunctionName(ref)
      if (name === 'prefs:save') return Promise.resolve(null)
      return new Promise<void>((resolve) => saves.push({ name, resolve }))
    })
    await click('[data-roadmap-options]')
    await click(done)
    await click(backlog)
    await click('[data-filter-prio-menu]')
    await click('[data-roadmap-options-back]')
    pending(done)
    pending(backlog)
    await click('[data-roadmap-options]')
    await click('[data-roadmap-options]')
    pending(done)
    pending(backlog)
    await click(done)
    await click(backlog)
    expect(saves.map((save) => save.name)).toEqual([
      'appearance:setRoadmapHideDone',
      'appearance:setRoadmapHideBacklog',
    ])
    await act(async () => saves[0].resolve())
    expect(document.querySelector(done)?.hasAttribute('aria-disabled')).toBe(false)
    pending(backlog)
    await act(async () => saves[1].resolve())
    expect(document.querySelector(backlog)?.hasAttribute('aria-disabled')).toBe(false)
  })

  const pastPlan = async (from: number, to: number, hours: number) => {
    const board = await loadBoard(network, (snap) => {
      snap.projects[0].track_delay = true
      snap.profiles[0].plannable_hours = 10
      snap.issues.push({
        ...taskRow(snap, 'past', 'progress', 1),
        start_week: week(-3),
        end_week: week(-1),
        remaining_hours: hours,
      })
    })
    board.P.saveUINow({
      roadmapWin: { start: { mode: 'weeks', value: from }, end: { mode: 'weeks', value: to } },
    })
    await renderRoadmap(board)
  }
  const arrow = (side: 'before' | 'after') =>
    document.querySelector<HTMLButtonElement>(
      `[data-roadmap-edge="QN-1"][data-edge-side="${side}"]`,
    )
  const shownWeeks = () =>
    [...document.querySelectorAll<HTMLElement>('[data-roadmap-header] [data-wkcell]')].map(
      (cell) => Number(cell.dataset.wkcell) - TODAY_WEEK,
    )

  it("joins this week's run-on to last week's plan and reveals either end of the bar", async () => {
    await pastPlan(0, 1, 5)
    expect(document.querySelector<HTMLElement>('[data-bar-tail="QN-1"]')?.dataset.barPaint).toBe(
      'behind',
    )
    expect(arrow('before')?.dataset).toMatchObject({ edgeKind: 'continuation', barPaint: 'past' })
    await act(async () => arrow('before')?.click())
    expect(shownWeeks()).toEqual([-3, -2])
    expect(arrow('after')?.getAttribute('aria-label')).toContain('this week')
    await act(async () => arrow('after')?.click())
    expect(shownWeeks()).toEqual([-1, 0])
  })

  it('joins both arrows to visible stripes and reveals the projected finish until hidden', async () => {
    await pastPlan(2, 3, 45)
    expect(document.querySelector('[data-bar-tail="QN-1"] .roadmap-bar-stripes')).not.toBeNull()
    expect(arrow('before')?.dataset.edgeKind).toBe('continuation')
    expect(arrow('after')?.getAttribute('aria-label')).toContain('Projected finish')
    await act(async () => {
      const right = arrow('after')
      right?.focus()
      right?.click()
    })
    expect(shownWeeks()).toEqual([3, 4])
    expect(document.activeElement).toBe(document.querySelector('[data-roadmap-task-open="QN-1"]'))
    await click('[data-roadmap-options]')
    await click('[data-roadmap-projection]')
    expect(arrow('before')?.dataset).toMatchObject({ edgeKind: 'outside', edgeFilled: 'false' })
    expect(arrow('before')?.getAttribute('aria-label')).toContain('2 weeks between')
    await act(async () => arrow('before')?.click())
    expect(shownWeeks()).toEqual([0, 1])
  })

  it('fills a detached arrow next to the projected finish and jumps to that week', async () => {
    await pastPlan(5, 6, 45)
    expect(arrow('before')?.dataset).toMatchObject({ edgeKind: 'outside', edgeFilled: 'true' })
    await act(async () => arrow('before')?.click())
    expect(shownWeeks()).toEqual([4, 5])
  })

  const revealLaunch = async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({
        ...taskRow(snap, 'launch', 'todo', 1),
        start_week: week(4),
        end_week: week(4),
      })
      for (let n = 2; n <= 65; n++) {
        const done = n > 30
        const date = week(done ? 3 : 0)
        snap.issues.push({
          ...taskRow(snap, `task-${n}`, done ? 'done' : 'todo', n),
          start_week: date,
          end_week: date,
        })
      }
    })
    board.P.saveUINow({
      roadmapWin: { start: { mode: 'weeks', value: 0 }, end: { mode: 'weeks', value: 1 } },
    })
    await renderRoadmap(board, { hideDone: false })
    expect(rows()).toHaveLength(30)
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await act(async () => {
      const right = arrow('after')
      right?.focus()
      right?.click()
    })
    expect(state()).toBe('refreshing')
    expect(document.activeElement?.getAttribute('data-roadmap-task-open')).toBe('QN-1')
    return board
  }

  it('keeps focus on the task after its edge arrow brings in earlier Done rows', async () => {
    const board = await revealLaunch()
    await board.answer()
    expect(rows()).toHaveLength(65)
    expect(document.activeElement?.getAttribute('data-roadmap-task-open')).toBe('QN-1')
  })

  it('leaves focus where it moved while the edge arrow waited for Done rows', async () => {
    const board = await revealLaunch()
    const forward = document.querySelector<HTMLElement>('[data-win="fwd"]')
    await act(async () => forward?.focus())
    await board.answer()
    expect(rows()).toHaveLength(65)
    expect(document.activeElement).toBe(forward)
  })

  it('keeps the reading position chosen while the new weeks load', async () => {
    const board = await revealLaunch()
    const pane = document.activeElement!.closest<HTMLElement>('[data-scroll]')!
    await act(async () => {
      pane.scrollTop = 350
      pane.dispatchEvent(new Event('scroll'))
    })
    await board.answer()
    expect(rows()).toHaveLength(65)
    expect(pane.scrollTop).toBe(350)
    expect(document.activeElement?.getAttribute('data-roadmap-task-open')).toBe('QN-1')
  })

  it('keeps the destination in view when a larger pane reduces the scroll offset', async () => {
    const board = await revealLaunch()
    const pane = document.activeElement!.closest<HTMLElement>('[data-scroll]')!
    await act(async () => {
      Object.defineProperty(pane, 'clientHeight', { value: 700 })
      pane.scrollTop = 391
      pane.dispatchEvent(new Event('scroll'))
    })
    await board.answer()
    expect(rows()).toHaveLength(65)
    expect(document.activeElement?.getAttribute('data-roadmap-task-open')).toBe('QN-1')
    const row = document.activeElement!.closest<HTMLElement>('[data-roadmap-task-top]')!
    const top = Number(row.dataset.roadmapTaskTop)
    expect(top).toBeGreaterThanOrEqual(pane.scrollTop)
    expect(top).toBeLessThan(pane.scrollTop + pane.clientHeight)
  })

  it('names a finished task Done on its bar and edge arrow when tracking delay', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.projects[0].track_delay = true
      snap.issues.push({
        ...taskRow(snap, 'finished', 'done', 1),
        start_week: week(-1),
        end_week: week(0),
      })
    })
    board.P.saveUINow({
      roadmapWin: { start: { mode: 'weeks', value: 0 }, end: { mode: 'weeks', value: 1 } },
    })
    await renderRoadmap(board, { hideDone: false })
    expect(document.querySelector('[data-bar="QN-1"]')?.getAttribute('aria-label')).toContain(
      ', Done',
    )
    expect(arrow('before')?.getAttribute('aria-label')).toContain(', Done.')
  })

  it("reads the headings' Remaining from the answer's tenths, and says counting or unknown, never zero", async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    const headings = () =>
      [...document.querySelectorAll<HTMLElement>('[data-track]')].map((el) => el.textContent ?? '')
    // the two sub-projects, as Plan's tracks, from the counts
    expect(headings().join(' ')).toContain('2h')
    expect(headings().join(' ')).toContain('3h')
    board.server.roadmap.force = ['counting']
    await board.answer()
    expect(document.querySelectorAll('[data-remaining="counting"]').length).toBe(2)
    expect(headings().join(' ')).not.toMatch(/\dh/)
    board.server.roadmap.force = ['remaining-budget']
    await board.answer()
    expect(document.querySelectorAll('[data-remaining="unknown"]').length).toBe(2)
    expect(headings().join(' ')).not.toMatch(/0h/)
    // a selected sub-project the counts do not name reads unknown, not 0
    board.server.roadmap.force = []
    board.server.roadmap.edit = (name, answer) => {
      const a = answer as RoadmapAnswer
      if (name !== 'tasks:roadmap' || a.state !== 'ok' || a.remaining.state !== 'ok') return a
      return { ...a, remaining: { state: 'ok', tenths: { two: 30 } } }
    }
    await board.answer()
    expect(document.querySelectorAll('[data-remaining="unknown"]').length).toBe(1)
    expect(headings().join(' ')).toContain('3h')
  })

  it('shows 9 then 9+ on Undo and keeps the exact count on hover while saving', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const counts = [9, 10]
    network.mutation.mockImplementation((ref) => {
      if (getFunctionName(ref) !== 'roadmap:change') return Promise.resolve(null)
      const count = counts.shift()
      return count === undefined ? new Promise(() => {}) : Promise.resolve({ count })
    })
    const undo = () => document.querySelector('[data-roadmap-undo]')
    expect(undo()?.textContent).toBe('Undo')
    await dragBar('QN-1', 1)
    expect(undo()?.textContent).toMatch(/^Undo\s*9$/)
    await dragBar('QN-2', 1)
    expect(undo()?.textContent).toMatch(/^Undo\s*9\+$/)
    expect(undo()?.getAttribute('aria-label')).toBe('Undo, 10 steps')
    expect(undo()?.matches(':disabled')).toBe(false)

    await dragBar('QN-1', -1)
    expect(undo()?.matches(':disabled')).toBe(true)
    await act(async () => {
      undo()?.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
      )
      await vi.advanceTimersByTimeAsync(400)
    })
    const hint = document.getElementById(undo()?.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe('Waiting for changes to save. 10 steps saved.')
  })

  it('draws an arrow only from the answer’s pairs and says why none shows while the links are not there', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    // a recording visit, as App opens one on the Roadmap
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    const arrows = () => document.querySelectorAll('svg[aria-hidden="true"] g').length
    expect(arrows()).toBe(1)
    expect(document.querySelector('[data-roadmap-deps]')).toBeNull()
    // Auto-move sees two-1 start before its blocker ends
    const move = document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    expect(move?.disabled).toBe(false)
    expect(move?.textContent).toContain('1')
    // the dependency read past its budget: no arrow, a line that says so,
    // and Auto-move unavailable with its reason
    board.server.roadmap.force = ['deps-budget']
    await board.answer()
    expect(arrows()).toBe(0)
    expect(document.querySelector('[data-roadmap-deps]')?.getAttribute('data-roadmap-deps')).toBe(
      'over_budget',
    )
    expect(document.querySelector<HTMLButtonElement>('[data-auto-correct]')?.disabled).toBe(true)
    // Auto-move's inputs past their size: the arrows stay, Auto-move says why
    board.server.roadmap.force = ['automove-budget']
    await board.answer()
    expect(arrows()).toBe(1)
    const unavailable = document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    expect(unavailable?.disabled).toBe(true)
    expect(unavailable?.dataset.autoMove).toBe('over_budget')
    // its tooltip says why
    const { autoMoveUnavailable } = await import('./roadmap/useRoadmapView')
    expect(
      autoMoveUnavailable({ state: 'ok', pairs: [], autoMove: { state: 'over_budget' } }),
    ).toBe(
      "Auto-move is unavailable because this selection's dependency chains are too long to read at once.",
    )
    expect(
      autoMoveUnavailable({
        state: 'ok',
        pairs: [],
        autoMove: {
          state: 'ok',
          inputs: { state: 'ok', tasks: [], pairs: [], editable_projects: [] },
        },
      }),
    ).toBeNull()
  })

  it("moves the answer's parts in one write with each task's shown dates as expected values", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    const move = document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    network.mutation.mockClear()
    await act(async () => move?.click())
    const writes = network.mutation.mock.calls.filter(
      ([ref]) => getFunctionName(ref) === 'roadmap:change',
    )
    expect(writes).toHaveLength(1)
    const [, args] = writes[0] as [unknown, { operations: Record<string, unknown>[] }]
    expect(args.operations).toEqual([
      {
        kind: 'task',
        id: 'two-1',
        patch: { start_week: week(2), end_week: week(2) },
        expected: { start_week: week(0), end_week: week(0) },
      },
    ])
    // the bar shows its new dates at once, and the next press waits for the
    // write
    const bar = document.querySelector<HTMLElement>('[data-bar="QN-2"]')
    expect(bar).not.toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-auto-correct]')?.disabled).toBe(true)
  })

  it('says Auto-move moved its tasks only once the save answers, and is off while undo history is cleared', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    const saves: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
    const sent: string[] = []
    network.mutation.mockImplementation((ref) => {
      const name = getFunctionName(ref)
      // the task writes, not the view's preference saves
      if (name !== 'prefs:save') sent.push(name)
      return name === 'roadmap:change'
        ? new Promise((resolve, reject) => saves.push({ resolve, reject }))
        : new Promise(() => {})
    })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    const move = () => document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    const toasts = () => vi.mocked(window.showToast).mock.calls.map(([text]) => String(text))
    const moved = () => toasts().filter((text) => text.startsWith('Moved'))
    // the visit's 24 hours end before the press: nothing is sent, the
    // store says so, and the button then says why and how to get it back
    const now = Date.now()
    const later = vi.spyOn(Date, 'now').mockReturnValue(now + 24 * 60 * 60 * 1000 + 1)
    await act(async () => move()?.click())
    // must fail for a fallback that sends each move as its own write
    expect(sent).toEqual([])
    expect(moved()).toEqual([])
    expect(toasts()).toEqual([
      'Roadmap undo history expired. Leave Roadmap and return to start a new history.',
    ])
    expect(move()?.disabled).toBe(true)
    expect(move()?.dataset.autoMove).toBe('no_history')
    later.mockRestore()
    // a new visit takes it again; a refused save claims no move
    await act(async () => {
      board.P.roadmapContext(false, false)
      board.P.roadmapContext(true, false)
    })
    expect(move()?.disabled).toBe(false)
    await act(async () => move()?.click())
    expect(sent).toEqual(['roadmap:change'])
    // must fail for a toast sent with the write
    expect(moved()).toEqual([])
    await act(async () => saves[0].reject(new ConvexError({ code: 'rule', message: 'too many' })))
    await vi.waitFor(() => expect(move()?.disabled).toBe(false))
    expect(moved()).toEqual([])
    // the store's toast says what refused it
    expect(toasts().at(-1)).toMatch(/too many/i)
    await act(async () => move()?.click())
    expect(saves).toHaveLength(2)
    expect(moved()).toEqual([])
    await act(async () => saves[1].resolve({ count: 1 }))
    expect(moved()).toEqual(['Moved 1 task after their blockers'])
  })

  it('says Auto-move waits, by name, while a write is on its way', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    // a recording visit, as App opens one on the Roadmap
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    const move = () => document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    expect(move()?.disabled).toBe(false)
    expect(move()?.dataset.autoMove).toBeUndefined()
    // another write, which never answers here, holds Auto-move's one move
    await act(async () => {
      void board.P.updateIssue('QN-1', { status: 'progress' })
    })
    expect(move()?.disabled).toBe(true)
    expect(move()?.dataset.autoMove).toBe('waiting')
  })

  it('solves again when a linked task moves to a project the reader may or may not edit, its dates unchanged', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    // the reader may edit One, where one-1 stays, and not Two
    const one = board.snapshot.projects[0].id
    board.server.roadmap.edit = (name, answer) => {
      const a = answer as DependencyAnswer
      return name === 'tasks:roadmapDependencies' && a.state === 'ok' && a.auto_move.state === 'ok'
        ? { ...a, auto_move: { ...a.auto_move, editable_projects: [one] } }
        : answer
    }
    // a recording visit, as App opens one on the Roadmap
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    const move = () => document.querySelector<HTMLButtonElement>('[data-auto-correct]')
    // two-1 starts before its blocker ends, in Two, so nothing moves
    expect(move()?.disabled).toBe(true)
    // someone moves two-1 to One, its dates, status and links as they were
    const two = board.snapshot.issues[1]
    two.project_id = one
    await board.answer()
    expect(move()?.disabled).toBe(false)
    expect(move()?.textContent).toContain('1')
    // and back to Two
    two.project_id = 'two'
    await board.answer()
    expect(move()?.disabled).toBe(true)
  })

  it('saves the weeks a task bar crossed as the desktop changed scale during a drag', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    network.mutation.mockClear()
    const bar = document.querySelector<HTMLElement>('[data-bar="QN-1"]')!
    const point = (type: string, clientX: number) =>
      act(async () =>
        bar.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId: 1 })),
      )
    const start = 500
    const end = start + 3 * 36
    document.body.style.setProperty('--app-scale', '0.8')
    await point('pointerdown', start * 0.8)
    document.body.style.setProperty('--app-scale', '0.9')
    await point('pointermove', end * 0.9)
    await point('pointerup', end * 0.9)
    expect(datesSent('one-1')).toEqual([{ start_week: week(3), end_week: week(4) }])
  })

  it("draws a group's bar over its subtask's saved move before the answer runs again", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push({ ...taskRow(snap, 'group', 'todo', 3) })
        snap.issues.push({
          ...taskRow(snap, 'sub-1', 'todo', 4),
          parent_id: 'group',
          start_week: week(0),
          end_week: week(1),
        })
        snap.issues.push({
          ...taskRow(snap, 'sub-2', 'todo', 5),
          parent_id: 'group',
          start_week: week(0),
          end_week: week(0),
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    await renderRoadmap(board)
    // the group's bar ends with its later subtask
    const before = barEnd(board, 'group')
    expect(before).toBe(barEnd(board, 'sub-1'))
    // the Roadmap's read answers nothing more while the move is saved
    board.server.roadmap.hold = true
    network.mutation.mockClear()
    await dragBar(board.P.viewTask('roadmap', 'sub-1')?.id ?? 'sub-1', 3)
    expect(datesSent('sub-1')).toEqual([{ start_week: week(3), end_week: week(4) }])
    // the subtask and its group end three weeks later, at once
    expect(barEnd(board, 'sub-1')).toBeGreaterThan(before)
    expect(barEnd(board, 'group')).toBe(barEnd(board, 'sub-1'))
  })

  it("marks a bar Delay unknown, in the neutral hue, where its owner's load cannot be read", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        // One and its top-level project track delays
        snap.projects[0].track_delay = true
        plan(snap)
        Object.assign(snap.issues[0], {
          status: 'progress',
          remaining_hours: 10,
          due_date: week(2),
        })
      },
      { scope: 'plan' },
    )
    await renderRoadmap(board)
    const bar = () => document.querySelector<HTMLElement>('[data-bar="QN-1"]')
    const tooltip = async () => {
      await act(async () => bar()?.focus())
      const text = document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? ''
      await act(async () => bar()?.blur())
      return text
    }
    // the owner's load reads: the bar is judged, never unknown
    expect(bar()?.dataset.barPaint).toBe('progress')
    expect(await tooltip()).not.toContain('Delay unknown')
    board.server.unavailable = [board.snapshot.profiles[0].id]
    await board.answer()
    expect(bar()?.dataset.barPaint).toBe('unknown')
    expect(await tooltip()).toContain('Delay unknown')
    expect(bar()?.getAttribute('aria-label')).toContain('Delay unknown')
  })

  it('opens a task only its answer brings by a reference the window reads from the server', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    const opened = vi.fn()
    await renderRoadmap(board, { actions: { openIssue: opened } })
    const row = document.querySelector<HTMLElement>('[data-roadmap-task-open="QN-1"]')
    await act(async () => row?.click())
    expect(opened).toHaveBeenCalledTimes(1)
    const [target] = opened.mock.calls[0] as [string]
    expect(target).not.toBe('QN-1')
    expect(target).toBe(board.P.openTarget('QN-1'))
  })

  it('asks for nothing while the page is hidden, and shows its last answer as refreshing on return', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    expect(board.server.roadmap.open.size).toBe(2)
    board.server.roadmap.hold = true
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(board.server.roadmap.open.size).toBe(0)
    expect(board.server.loads.size).toBe(0)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(state()).toBe('refreshing')
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    board.server.roadmap.hold = false
    await board.answer()
    expect(state()).toBe('ok')
  })
})

describe('Hide Backlog in Roadmap', { timeout: BOARD_TEST_TIMEOUT }, () => {
  it('keeps the no-match panel until matching Backlog tasks arrive', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({ ...taskRow(snap, 'later', 'backlog', 1), priority: 'high' })
    })
    const filters = { ...ROW, priority: 'high' as const }
    await renderRoadmap(board, { filters })
    const panel = () => document.querySelector('[data-no-match]')
    expect(panel()?.textContent).toContain('Nothing matches your filters')
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board, { filters, hideBacklog: false })
    expect(busy()).toBe(true)
    expect(panel()?.textContent).toContain('Nothing matches your filters')
    await renderRoadmap(board, { filters })
    expect(panel()?.textContent).toContain('Nothing matches your filters')
    await renderRoadmap(board, { filters, hideBacklog: false })
    await board.answer()
    expect(panel()).toBeNull()
    expect(rows()).toEqual(['QN-1'])
  })

  it('keeps the hidden Done note while refreshing Backlog', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({
        ...taskRow(snap, 'finished', 'done', 1),
        start_week: week(0),
        end_week: week(1),
      })
    })
    await renderRoadmap(board, { hideBacklog: false })
    expect(title()).toBe('Done tasks are hidden')
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board)
    expect(busy()).toBe(true)
    expect(title()).toBe('Done tasks are hidden')
    await board.answer()
    expect(title()).toBe('Done tasks are hidden')
  })

  it('keeps the no-project message in My view while refreshing Backlog', async () => {
    const board = await loadBoard(network, () => {}, { scope: 'mine' })
    board.snapshot.projects = []
    await board.deliver()
    await renderRoadmap(board)
    expect(title()).toBe('Nothing to schedule yet')
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board, { hideBacklog: false })
    expect(busy()).toBe(true)
    expect(title()).toBe('Nothing to schedule yet')
    expect(document.querySelector('[data-roadmap-panel]')).toBeNull()
    await board.answer()
    expect(title()).toBe('Nothing to schedule yet')
  })

  it('keeps other rows visible while showing or hiding Backlog, respecting Show Done', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues[0].status = 'backlog'
        snap.issues[1].status = 'done'
        snap.issues.push(taskRow(snap, 'one-2', 'todo', 3))
      },
      { scope: 'plan' },
    )
    await renderRoadmap(board)
    expect(rows()).toEqual(['QN-3'])
    expect(roadmapAsks(board).at(-1)).not.toHaveProperty('include_backlog')
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board, { hideBacklog: false })
    expect(rows()).toEqual(['QN-3'])
    expect(state()).toBe('refreshing')
    expect(busy()).toBe(true)
    expect(roadmapAsks(board).at(-1)).toMatchObject({ include_backlog: true })
    await board.answer()
    expect(state()).toBe('ok')
    expect(rows().sort()).toEqual(['QN-1', 'QN-3'])
    expect(document.querySelector('[data-bar="QN-1"]')?.getAttribute('aria-label')).toContain(
      ', Backlog',
    )
    await renderRoadmap(board, { hideBacklog: false, hideDone: false })
    expect(rows().sort()).toEqual(['QN-1', 'QN-2', 'QN-3'])
    await renderRoadmap(board, { hideDone: false })
    expect(rows().sort()).toEqual(['QN-2', 'QN-3'])
    expect(state()).toBe('refreshing')
    expect(busy()).toBe(true)
    expect(roadmapAsks(board).at(-1)).not.toHaveProperty('include_backlog')
    await board.answer()
    expect(state()).toBe('ok')
    expect(rows().sort()).toEqual(['QN-2', 'QN-3'])
  })

  it('explains a hidden Backlog jump from Team sync without moving the window', async () => {
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      Object.assign(snap.issues[0], { status: 'backlog', start_week: week(30), end_week: week(31) })
    })
    const revealTask = {
      ...planOne(board),
      status: 'backlog',
      done: false,
      start: TODAY_WEEK + 30,
      end: TODAY_WEEK + 31,
    }
    await renderRoadmap(board, { revealTask })
    await flush()
    expect(window.showToast).toHaveBeenCalledWith(
      expect.stringContaining('open Options and turn on Show Backlog'),
      'info',
    )
    expect(board.P.loadUI().roadmapWin).toBeUndefined()
    await renderRoadmap(board, { hideBacklog: false, revealTask: { ...revealTask, n: 2 } })
    await flush()
    expect(document.querySelector('[data-roadmap-revealed="QN-1"]')).not.toBeNull()
  })

  it('brings the starter bar of an undated Backlog task into a future window', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({ ...taskRow(snap, 'one-1', 'backlog', 1), assignee_id: undefined })
    })
    board.P.roadmapContext(true, false)
    board.P.saveUINow({
      roadmapWin: { start: { mode: 'weeks', value: 12 }, end: { mode: 'weeks', value: 18 } },
    })
    const focusPlan = { ...planOne(board), start: null, end: null, status: 'backlog' }
    await renderRoadmap(board, { hideBacklog: false, focusPlan })
    await flush()
    expect(datesSent('one-1')).toEqual([{ start_week: week(0), end_week: week(1) }])
    expect(document.querySelector('[data-bar="QN-1"]')).not.toBeNull()
    expect(document.querySelector('[data-roadmap-edge="QN-1"]')).toBeNull()
  })

  it('shows a Viewer an undated Backlog task without starting a session or assigning dates', async () => {
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      snap.profiles[0].org_role = 'viewer'
      snap.access.push({ project_id: 'plan', profile_id: snap.profiles[0].id, level: 'viewer' })
      snap.issues[0] = taskRow(snap, 'one-1', 'backlog', 1)
    })
    board.P.roadmapContext(true, false)
    const focusPlan = { ...planOne(board), start: null, end: null, status: 'backlog' }
    const clearFilters = vi.fn()
    await renderRoadmap(board, {
      hideBacklog: false,
      focusPlan,
      filters: { ...ROW, priority: 'medium' },
      actions: { clearFilters },
    })
    await flush()
    expect(board.P.levelOn(focusPlan.project)).toBe('viewer')
    expect(clearFilters).not.toHaveBeenCalled()
    expect(datesSent('one-1')).toEqual([])
    expect(planCard()).toBeNull()
    expect(document.querySelector('[data-roadmap-revealed="QN-1"]')).not.toBeNull()
  })

  it('waits for a filtered-out Backlog task and shows it to a Viewer only during the highlight', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.profiles[0].org_role = 'viewer'
        snap.access.push({ project_id: 'plan', profile_id: snap.profiles[0].id, level: 'viewer' })
        snap.issues[0] = taskRow(snap, 'one-1', 'backlog', 1)
      },
      { scope: 'plan' },
    )
    const filters = { ...ROW, priority: 'high' as const }
    const clearFilters = vi.fn()
    const options = { hideBacklog: false, filters, actions: { clearFilters } }
    await renderRoadmap(board, options)
    await flush()
    expect(rows()).toEqual(['QN-2'])
    const scroll = vi.fn()
    Element.prototype.scrollTo = scroll
    consumedPlans.mockClear()
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    const focusPlan = { ...planOne(board), start: null, end: null, status: 'backlog' }
    await renderRoadmap(board, { ...options, focusPlan })
    await flush()
    expect(consumedPlans).not.toHaveBeenCalled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    board.server.roadmap.hold = false
    await board.answer()
    await flush()
    expect(document.querySelector('[data-roadmap-revealed="QN-1"]')).not.toBeNull()
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    expect(consumedPlans).toHaveBeenCalledWith(focusPlan.n)
    expect(clearFilters).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTime(REVEAL_MS))
    await flush()
    expect(rows()).toEqual(['QN-2'])
    expect(datesSent('one-1')).toEqual([])
  })

  async function planWithViewerSibling(history: 'recording' | 'cleared' = 'recording') {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        const me = snap.profiles[0]
        me.org_role = 'user'
        for (const project of snap.projects.slice(1)) Reflect.deleteProperty(project, 'lead_id')
        snap.access.push({ project_id: 'plan', profile_id: me.id, level: 'viewer' })
        snap.issues[0].status = 'backlog'
        Object.assign(snap.issues[1], { status: 'backlog', assignee_id: undefined })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const unsent = createUnsentScope()
    const options = { hideBacklog: false, filters: { ...ROW, priority: 'high' as const }, unsent }
    network.mutation.mockImplementation((ref) => {
      if (getFunctionName(ref) === 'roadmap:change') return Promise.resolve({ count: 1 })
      if (getFunctionName(ref) === 'issues:update') return Promise.resolve()
      return new Promise(() => {})
    })
    if (history === 'cleared') {
      await renderRoadmap(board, { hideBacklog: false })
      await flush()
      await act(async () => {
        await board.P.updateIssue('QN-1', { remaining: 3 })
      })
      board.snapshot.issues[0].remaining_hours = 3
      await board.deliver()
      await settle()
      expect(board.P.roadmapUndo.disabled).toBe(true)
    }
    await renderRoadmap(board, { ...options, focusPlan: { ...planOne(board), status: 'backlog' } })
    await flush()
    expect(board.P.levelOn('two')).toBe('viewer')
    await dragBar('QN-1', 1)
    await settle()
    Object.assign(board.snapshot.issues[0], { start_week: week(1), end_week: week(1) })
    await board.deliver()
    await settle()
    expect(unsent.held()).toEqual(['planned dates for QN-1'])
    const focusPlan = {
      ...planOne(board, 2),
      id: 'QN-2',
      uuid: 'two-1',
      key: 'QN-2',
      project: 'two',
      status: 'backlog',
    }
    return { board, options, focusPlan, unsent }
  }

  it('keeps the active plan during a read-only highlight until its task becomes hidden Done', async () => {
    const { board, options, focusPlan, unsent } = await planWithViewerSibling()
    await renderRoadmap(board, { ...options, focusPlan })
    await board.answer()
    await settle()
    await flush()
    expect(document.querySelector('[data-roadmap-revealed="QN-2"]')).not.toBeNull()
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    expect(planCard()?.textContent).toContain('Task one-1')
    expect(unsent.held()).toEqual(['planned dates for QN-1'])
    expect(datesSent('two-1')).toEqual([])
    network.mutation.mockClear()
    board.snapshot.issues[0].status = 'done'
    await board.deliver()
    await settle()
    await flush()
    expect(document.querySelector('[data-roadmap-revealed="QN-2"]')).not.toBeNull()
    expect(rows()).toEqual(['QN-2'])
    expect(planCard()).toBeNull()
    expect(unsent.held()).toEqual([])
    expect(datesSent('one-1')).toEqual([])
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 is Done, and Done tasks are hidden on the Roadmap. Its dates stay as they were saved.',
      'info',
    )
  })

  async function discardAfterFailedHighlight(history: 'recording' | 'cleared') {
    const { board, options, focusPlan, unsent } = await planWithViewerSibling(history)
    const { closeOrAsk, currentQuestion, discardAndClose } = await import('../lib/discardQuestion')
    board.server.roadmap.fail = new Error('down')
    await renderRoadmap(board, { ...options, focusPlan })
    await settle()
    await flush()
    expect(state()).toBe('error')
    expect(rows()).toEqual([])
    network.mutation.mockClear()
    const leave = vi.fn()
    await act(async () => void closeOrAsk([unsent], leave))
    await settle()
    await settle()
    expect(leave).not.toHaveBeenCalled()
    const ask = currentQuestion()
    expect(ask?.what).toEqual(['planned dates for QN-1'])
    if (!ask) throw new Error('Missing planning question')
    await act(async () => discardAndClose(ask))
    await settle()
    expect(leave).toHaveBeenCalledOnce()
    return board
  }

  it('offers Discard for saved dates when a read-only highlight fails to load', async () => {
    await discardAfterFailedHighlight('recording')
    expect(network.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        operations: [
          {
            kind: 'task',
            id: 'one-1',
            patch: { start_week: week(0), end_week: week(1) },
            expected: { start_week: week(1), end_week: week(1) },
          },
        ],
      }),
    )
  })

  it('restores saved dates on Discard after an edit cleared Undo and a highlight failed', async () => {
    const board = await discardAfterFailedHighlight('cleared')
    expect(network.mutation).toHaveBeenCalledWith(expect.anything(), {
      org_id: board.snapshot.issues[0].org_id,
      id: 'one-1',
      patch: { start_week: week(0), end_week: week(1) },
      expected: { start_week: week(1), end_week: week(1) },
    })
    expect(getFunctionName(network.mutation.mock.calls[0][0])).toBe('issues:update')
  })

  it('ends planning when access changes to Viewer before the first auto-fit', async () => {
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      snap.issues[0] = { ...taskRow(snap, 'one-1', 'backlog', 1), remaining_hours: 100 }
    })
    board.P.roadmapContext(true, false)
    board.server.holdLoads = true
    const focusPlan = { ...planOne(board), start: null, end: null, status: 'backlog' }
    await renderRoadmap(board, { hideBacklog: false, focusPlan })
    await flush()
    expect(planCard()?.textContent).toContain('Loading…')
    const starter = { start_week: week(0), end_week: week(1) }
    expect(datesSent('one-1')).toEqual([starter])
    Object.assign(board.snapshot.issues[0], starter)
    const me = board.snapshot.profiles[0]
    me.org_role = 'viewer'
    board.snapshot.access.push({ project_id: 'plan', profile_id: me.id, level: 'viewer' })
    board.server.holdLoads = false
    await board.deliver()
    await settle()
    await flush()
    expect(board.P.levelOn(focusPlan.project)).toBe('viewer')
    expect(planCard()).toBeNull()
    expect(datesSent('one-1')).toEqual([starter])
    expect(window.showToast).toHaveBeenCalledWith(
      'You now have Viewer access to QN-1. Planning ended and its dates stay as they were saved.',
      'info',
    )
  })

  it('plans and drags a visible Backlog task, then ends planning without another write when hidden', async () => {
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      Object.assign(snap.issues[0], { status: 'backlog', assignee_id: undefined })
    })
    board.P.roadmapContext(true, false)
    const focusPlan = { ...planOne(board), status: 'backlog' }
    await renderRoadmap(board, { hideBacklog: false, focusPlan })
    await flush()
    expect(planCard()?.textContent).toContain('Task one-1')
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    expect(datesSent('one-1')).toEqual([{ start_week: week(1), end_week: week(2) }])
    await renderRoadmap(board)
    expect(planCard()).toBeNull()
    expect(rows()).not.toContain('QN-1')
    expect(datesSent('one-1')).toHaveLength(1)
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 is in Backlog, and Backlog tasks are hidden on the Roadmap. Its dates stay as they were saved.',
      'info',
    )
  })
})

describe('Hide Done in Roadmap', { timeout: BOARD_TEST_TIMEOUT }, () => {
  /** plan, with OTHER's Done one-2 this week (QN-3), a task one-3 (QN-4)
      whose one subtask one-4 (QN-5) is Done, and a task one-5 (QN-6) with a
      Done subtask one-6 (QN-7) and an open one, one-7 (QN-8). */
  const withDone = (snap: Snapshot) => {
    plan(snap)
    addOther(snap)
    const now = { start_week: week(0), end_week: week(0) }
    snap.issues.push(
      { ...taskRow(snap, 'one-2', 'done', 3), ...now, assignee_id: OTHER },
      { ...taskRow(snap, 'one-3', 'todo', 4) },
      { ...taskRow(snap, 'one-4', 'done', 5), ...now, parent_id: 'one-3' },
      { ...taskRow(snap, 'one-5', 'todo', 6) },
      { ...taskRow(snap, 'one-6', 'done', 7), ...now, parent_id: 'one-5' },
      { ...taskRow(snap, 'one-7', 'todo', 8), ...now, remaining_hours: 1, parent_id: 'one-5' },
    )
  }
  const team = () =>
    [...document.querySelectorAll<HTMLElement>('[data-res-row]')].map((el) => el.dataset.resRow)

  it('gives Done tasks no row until it is turned off, with Team the same either way', async () => {
    const board = await loadBoard(network, withDone, { scope: 'plan' })
    await renderRoadmap(board)
    expect(rows().sort()).toEqual(['QN-1', 'QN-2', 'QN-6', 'QN-8'])
    const hidden = team()
    expect(hidden).toContain(OTHER)
    await renderRoadmap(board, { hideDone: false })
    expect(rows().sort()).toEqual(['QN-1', 'QN-2', 'QN-3', 'QN-4', 'QN-5', 'QN-6', 'QN-7', 'QN-8'])
    expect(team()).toEqual(hidden)
    expect(document.querySelector('[data-roadmap-done-hidden]')).toBeNull()
  })

  it('shows its tasks as loading until the setting answers, never saying meanwhile that Done tasks are hidden', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        for (const task of snap.issues) task.status = 'done'
      },
      { scope: 'plan' },
    )
    await renderRoadmap(board, { hideDone: null })
    expect(state()).toBe('loading')
    expect(title()).toBe('Loading tasks…')
    expect(rows()).toEqual([])
    expect(document.querySelector('[data-roadmap-done-hidden]')).toBeNull()
    await renderRoadmap(board, { hideDone: false })
    expect(state()).toBe('ok')
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
  })

  it.each(['plan', 'reveal'] as const)(
    'keeps a %s request for a Done task until the setting answers, then shows the task with the setting off',
    async (kind) => {
      const board = await loadBoard(
        network,
        (snap) => {
          plan(snap)
          Object.assign(snap.issues[1], {
            status: 'done',
            start_week: week(30),
            end_week: week(31),
          })
        },
        { scope: 'plan' },
      )
      board.P.roadmapContext(true, false)
      consumedPlans = vi.fn()
      const request: RoadmapRequest = {
        id: 'QN-2',
        n: 1,
        key: 'QN-2',
        uuid: 'two-1',
        project: 'two',
        start: TODAY_WEEK + 30,
        end: TODAY_WEEK + 31,
        ...(kind === 'plan' ? { status: 'done' } : {}),
      }
      const asks = kind === 'plan' ? { focusPlan: request } : { revealTask: request }
      await renderRoadmap(board, { hideDone: null, ...asks })
      await board.answer()
      await flush()
      expect(window.showToast).not.toHaveBeenCalled()
      expect(consumedPlans).not.toHaveBeenCalled()
      await renderRoadmap(board, { hideDone: false, ...asks })
      await board.answer()
      await flush()
      expect(window.showToast).not.toHaveBeenCalled()
      if (kind === 'plan') expect(planCard('QN-2')).not.toBeNull()
      else expect(document.querySelector('[data-roadmap-revealed="QN-2"]')).not.toBeNull()
    },
  )

  it.each([
    ['on, which hides their Done task in One', true, 'one'],
    ['off, with their Done task in Two', false, 'two'],
  ] as const)(
    'dims no row for a Team person with no row shown, the setting %s and their open task in a collapsed Two, and fades the others once it shows',
    async (_, hideDone, doneIn) => {
      const board = await loadBoard(
        network,
        (snap) => {
          plan(snap)
          addOther(snap)
          const now = { start_week: week(0), end_week: week(0), assignee_id: OTHER }
          snap.issues.push(
            {
              ...taskRow(snap, 'other-done', 'done', 3),
              ...now,
              ...(doneIn === 'two' ? { project_id: 'two' } : {}),
            },
            { ...taskRow(snap, 'other-open', 'todo', 4), ...now, project_id: 'two' },
          )
        },
        { scope: 'plan' },
      )
      const fade = (id: string) =>
        document.querySelector<HTMLElement>(`[data-roadmap-task-open="${id}"]`)?.parentElement
          ?.style.opacity
      const fold = () => document.querySelector<HTMLElement>('[data-row-fold="two"]')
      await renderRoadmap(board, { hideDone })
      await act(async () => fold()?.click())
      expect(rows()).toEqual(['QN-1'])
      const other = () => document.querySelector<HTMLElement>(`[data-res-person="${OTHER}"]`)
      await act(async () => other()?.click())
      expect(other()?.getAttribute('aria-pressed')).toBe('true')
      expect(fade('QN-1')).toBe('1')
      await act(async () => fold()?.click())
      expect(fade('QN-4')).toBe('1')
      expect(fade('QN-1')).toBe('0.3')
    },
  )

  it('says Done tasks are hidden where they are all the Roadmap has, with Clear filters under a filter', async () => {
    const clearFilters = vi.fn()
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        for (const task of snap.issues) task.status = 'done'
      },
      { scope: 'plan' },
    )
    const note = () => document.querySelector('[data-roadmap-done-hidden]')
    await renderRoadmap(board, { actions: { clearFilters } })
    expect(rows()).toEqual([])
    expect(note()?.textContent).toContain('Done tasks are hidden')
    expect(note()?.textContent).toContain(
      'No other tasks are on this Roadmap. To show Done tasks, open Options and turn on Show Done.',
    )
    // the scope's headings stay above it
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-track]')].map((el) => el.textContent),
    ).toEqual(['One', 'Two'])
    expect(note()?.querySelector('button')).toBeNull()
    await renderRoadmap(board, { filters: { ...ROW, priority: 'high' }, actions: { clearFilters } })
    await board.answer()
    expect(note()?.textContent).toContain('No other tasks match your filters.')
    expect(note()?.textContent).toContain('open Options (shown as High) and turn on Show Done')
    expect(document.querySelector('[data-no-match]')).toBeNull()
    const clear = [...(note()?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Clear filters',
    )
    await act(async () => clear?.click())
    expect(clearFilters).toHaveBeenCalledTimes(1)
    await renderRoadmap(board, { hideDone: false })
    await board.answer()
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    expect(note()).toBeNull()
  })

  it('keeps under a filter the headings and milestone flags it would show with the setting off', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        // the only High task, two-1, is Done this week
        snap.issues[1].status = 'done'
        snap.milestones.push({
          id: 'gate',
          project_id: 'plan',
          name: 'Gate',
          week: week(1),
          created_at: snap.issues[0].created_at,
        })
      },
      { scope: 'mine' },
    )
    const filters = { ...ROW, mine: true, priority: 'high' as const }
    const headings = () =>
      [...document.querySelectorAll<HTMLElement>('[data-track], [data-subtrack]')].map(
        (el) => el.dataset.track ?? el.dataset.subtrack,
      )
    await renderRoadmap(board, { filters, hideDone: false })
    await board.answer()
    expect(rows()).toEqual(['QN-2'])
    const off = headings()
    expect(off).toEqual(['plan', 'two'])
    expect(document.querySelector('[data-msflag="gate"]')).not.toBeNull()
    await renderRoadmap(board, { filters })
    await board.answer()
    expect(rows()).toEqual([])
    expect(headings()).toEqual(off)
    expect(document.querySelector('[data-msflag="gate"]')).not.toBeNull()
    expect(document.querySelector('[data-roadmap-done-hidden]')?.textContent).toContain(
      'No other tasks match your filters.',
    )
  })

  it.each([
    ['Team sync, which says it is Done', 30, true],
    ['a source that does not say whether it is Done', 6, undefined],
  ] as const)(
    'says a jump from %s that its task is hidden, keeping the window',
    async (_, weeks, done) => {
      const board = await loadBoard(
        network,
        (snap) => {
          plan(snap)
          Object.assign(snap.issues[0], {
            status: 'done',
            start_week: week(weeks),
            end_week: week(weeks),
          })
        },
        { scope: 'plan' },
      )
      await renderRoadmap(board)
      const asked = roadmapAsks(board).length
      await renderRoadmap(board, {
        revealTask: {
          id: 'QN-1',
          n: 1,
          key: 'QN-1',
          uuid: 'one-1',
          start: TODAY_WEEK + weeks,
          end: TODAY_WEEK + weeks,
          ...(done === undefined ? {} : { done }),
        },
      })
      await board.answer()
      await flush()
      expect(window.showToast).toHaveBeenCalledWith(
        'QN-1 is Done, and Done tasks are hidden on the Roadmap. To show it, open Options and turn on Show Done.',
        'info',
      )
      expect(rows()).toEqual(['QN-2'])
      expect(document.querySelector('[data-roadmap-revealed]')).toBeNull()
      // no other window was asked for, nor saved
      expect(roadmapAsks(board)).toHaveLength(asked)
      expect(board.P.loadUI().roadmapWin).toBeUndefined()
    },
  )

  it('says Plan on roadmap for a Done task where to show it, keeping the window and the open session', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { status: 'done', start_week: week(30), end_week: week(31) })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    expect(planCard('QN-1')).not.toBeNull()
    const asked = roadmapAsks(board).length
    await renderRoadmap(board, {
      focusPlan: {
        id: 'QN-2',
        n: 2,
        key: 'QN-2',
        uuid: 'two-1',
        project: 'two',
        start: TODAY_WEEK + 30,
        end: TODAY_WEEK + 31,
        status: 'done',
      },
    })
    await board.answer()
    await flush()
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-2 is Done, and Done tasks are hidden on the Roadmap. To plan it, open Options and turn on Show Done.',
      'info',
    )
    expect(consumedPlans).toHaveBeenCalledWith(2)
    // no new window or planned task was asked for, and the session stays
    expect(roadmapAsks(board)).toHaveLength(asked)
    expect(planCard('QN-1')).not.toBeNull()
  })

  it('drops a plan request still waiting for its task when Plan on roadmap names a hidden Done task', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        // one-1 is unscheduled, and a High filter hides it; two-1 is Done
        Reflect.deleteProperty(snap.issues[0], 'start_week')
        Reflect.deleteProperty(snap.issues[0], 'end_week')
        Object.assign(snap.issues[1], { status: 'done', start_week: week(30), end_week: week(31) })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    const filters = { ...ROW, priority: 'high' as const }
    await renderRoadmap(board, { filters })
    network.mutation.mockClear()
    // the first request waits for an answer that holds one-1
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { filters, focusPlan: unscheduled })
    expect(roadmapAsks(board).at(-1)?.planned_task).toEqual({
      id: 'one-1',
      project_id: board.snapshot.projects[0].id,
    })
    await renderRoadmap(board, {
      filters,
      focusPlan: {
        id: 'QN-2',
        n: 2,
        key: 'QN-2',
        uuid: 'two-1',
        project: 'two',
        start: TODAY_WEEK + 30,
        end: TODAY_WEEK + 31,
        status: 'done',
      },
    })
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-2 is Done, and Done tasks are hidden on the Roadmap. To plan it, open Options (shown as High) and turn on Show Done.',
      'info',
    )
    // the read asks for one-1 no more, and an answer that holds it plans nothing
    expect(roadmapAsks(board).at(-1)?.planned_task).toBeUndefined()
    board.server.roadmap.hold = false
    await board.answer()
    await flush()
    expect(planCard()).toBeNull()
    expect(datesSent('one-1')).toEqual([])
  })

  it('ends a planning session once its task is Done, writing nothing more', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    expect(planCard()).not.toBeNull()
    network.mutation.mockClear()
    board.snapshot.issues[0].status = 'done'
    await board.answer()
    expect(planCard()).toBeNull()
    expect(rows()).toEqual(['QN-2'])
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 is Done, and Done tasks are hidden on the Roadmap. Its dates stay as they were saved.',
      'info',
    )
    expect(datesSent('one-1')).toEqual([])
  })

  it('fits no end for an unscheduled task that becomes Done as its owner’s load arrives', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        const one = snap.issues[0]
        Reflect.deleteProperty(one, 'start_week')
        Reflect.deleteProperty(one, 'end_week')
        one.remaining_hours = 100
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    board.server.holdLoads = true
    network.mutation.mockClear()
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled })
    await flush()
    expect(planCard()?.textContent).toContain('Loading…')
    const starter = { start_week: week(0), end_week: week(1) }
    expect(datesSent('one-1')).toEqual([starter])
    // the starter bar saved, and someone sets one-1 Done, which arrives with
    // the first load
    Object.assign(board.snapshot.issues[0], { ...starter, status: 'done' })
    board.server.holdLoads = false
    await board.deliver()
    await settle()
    await flush()
    expect(datesSent('one-1')).toEqual([starter])
    expect(planCard()).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 is Done, and Done tasks are hidden on the Roadmap. Its dates stay as they were saved.',
      'info',
    )
  })
})

describe('Plan on roadmap from the answer', { timeout: BOARD_TEST_TIMEOUT }, () => {
  it('keeps the planned task past the filter row, sent with its sub-project, and ends the session when it leaves', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const filters = { ...ROW, priority: 'high' }
    const request = {
      id: 'QN-1',
      n: 1,
      key: 'QN-1',
      uuid: 'one-1',
      project: board.snapshot.projects[0].id,
      start: TODAY_WEEK,
      end: TODAY_WEEK + 1,
    }
    await renderRoadmap(board, { filters, focusPlan: request })
    await flush()
    expect(roadmapAsks(board).at(-1)?.planned_task).toEqual({
      id: 'one-1',
      project_id: board.snapshot.projects[0].id,
    })
    expect(document.querySelector('[data-plan-card="QN-1"]')).not.toBeNull()
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    // an answer for the session's arguments that no longer holds it
    board.server.roadmap.edit = (name, answer) => {
      const a = answer as RoadmapAnswer
      return name === 'tasks:roadmap' && a.state === 'ok'
        ? { ...a, rows: a.rows.filter((r) => r.id !== 'one-1') }
        : a
    }
    await board.answer()
    expect(document.querySelector('[data-plan-card]')).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 left this roadmap. Its dates stay as they were saved.',
      'info',
    )
  })

  it('says not on the roadmap any more only once a current answer lacks the task, and why it cannot plan past a limit', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    consumedPlans = vi.fn()
    const consumed = consumedPlans
    const request = { id: 'QN-9', n: 1, key: 'QN-9', uuid: 'gone', project: 'two' }
    await renderRoadmap(board, { focusPlan: request })
    await flush()
    // the answer is on its way: no word yet
    expect(window.showToast).not.toHaveBeenCalled()
    expect(consumed).not.toHaveBeenCalled()
    await board.answer()
    await flush()
    expect(window.showToast).toHaveBeenCalledWith('QN-9 is not on the roadmap any more.', 'error')
    expect(consumed).toHaveBeenCalledWith(1)
    // a selection past the ceiling once the planned task joins it says why
    // it cannot plan there: a task the filters hide, which the answer on
    // screen does not hold
    const high = { ...ROW, priority: 'high' }
    await renderRoadmap(board, { filters: high })
    await board.answer()
    vi.mocked(window.showToast).mockClear()
    board.server.roadmap.force = ['over_ceiling']
    await renderRoadmap(board, {
      filters: high,
      focusPlan: {
        ...request,
        id: 'QN-1',
        n: 2,
        key: 'QN-1',
        uuid: 'one-1',
        project: board.snapshot.projects[0].id,
      },
    })
    await board.answer()
    await flush()
    expect(window.showToast).toHaveBeenCalledWith(
      "QN-1 can't be planned here. This selection exceeds the Roadmap's 1,000-task limit.",
      'error',
    )
    expect(document.querySelector('[data-plan-card]')).toBeNull()
  })

  it('lets the label and hint toggle auto-fit only once the owner’s hours are known', async () => {
    const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
    board.server.people.hold = true
    board.server.holdLoads = true
    await board.deliver()
    board.P.roadmapContext(true, false)
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled })
    await flush()
    const autoFit = () =>
      planCard()?.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Auto-fit"]')
    const clickText = (text: string) =>
      act(async () => {
        const target = [...(planCard()?.querySelectorAll<HTMLElement>('*') ?? [])].find(
          (el) => el.textContent === text,
        )
        if (!target) throw new Error(`Missing ${text}`)
        target.click()
      })
    expect(autoFit()?.disabled).toBe(true)
    await clickText('Loading the owner’s hours…')
    board.server.people.hold = false
    await board.answer()
    await settle()
    await flush()
    expect(autoFit()?.getAttribute('aria-checked')).toBe('true')
    await clickText('Auto-fit end to workload')
    expect(autoFit()?.getAttribute('aria-checked')).toBe('false')
    await clickText('Drag the end freely')
    expect(autoFit()?.getAttribute('aria-checked')).toBe('true')
  })

  it('says the workload is unavailable and pauses auto-fit, a drag sending its own dates', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    board.server.unavailable = [board.snapshot.profiles[0].id]
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    expect(planCard()?.textContent).toContain('Workload is unavailable. Auto-fit is paused.')
    // a move keeps the dragged dates: no fitted end without the load
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    expect(datesSent('one-1')).toEqual([{ start_week: week(1), end_week: week(2) }])
    // once the load reads, a move fits the end to the free time instead,
    // 2 hours in the first week
    board.server.unavailable = []
    await board.answer()
    await settle()
    expect(planCard()?.textContent).not.toContain('Workload is unavailable')
    await dragBar('QN-1', 2)
    expect(datesSent('one-1').at(-1)).toEqual({ start_week: week(3), end_week: week(3) })
  })

  it('keeps the dragged dates of a drop auto-fit finds no end for, and says so', async () => {
    // two-1, of the same owner, holds 99,999 hours this week and next, more
    // than ten years of their 32-hour weeks
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues[1].remaining_hours = 99_999
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await board.answer()
    await settle()
    await flush()
    expect(planCard()?.textContent).not.toContain('Auto-fit found no end')
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    expect(datesSent('one-1')).toEqual([{ start_week: week(1), end_week: week(2) }])
    expect(planCard()?.textContent).toContain(
      'Auto-fit found no end within its limits, so the end stays as it is',
    )
  })

  it('moves a Done task as dropped, into the past too, with auto-fit off', async () => {
    // one-1 is Done with 8 hours left as measured three weeks ago, when it
    // was planned
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[0], {
          status: 'done',
          remaining_hours: 8,
          remaining_set_at: `${week(-3)}T12:00:00.000Z`,
          start_week: week(-3),
          end_week: week(-3),
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    const request = { ...planOne(board), start: TODAY_WEEK - 3, end: TODAY_WEEK - 3 }
    await renderRoadmap(board, { focusPlan: request, hideDone: false })
    await board.answer()
    await settle()
    await flush()
    expect(planCard()?.textContent).toContain('Done, so auto-fit is off')
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    expect(datesSent('one-1')).toEqual([{ start_week: week(-2), end_week: week(-2) }])
  })

  it("places an unscheduled task's end once its owner's load first answers, and never again", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        const one = snap.issues[0]
        Reflect.deleteProperty(one, 'start_week')
        Reflect.deleteProperty(one, 'end_week')
        one.remaining_hours = 100
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    board.server.holdLoads = true
    network.mutation.mockClear()
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled })
    await flush()
    expect(planCard()).not.toBeNull()
    expect(planCard()?.textContent).toContain('Loading…')
    // the starter bar, this week and next, while the load is on its way
    const starter = { start_week: week(0), end_week: week(1) }
    expect(datesSent('one-1')).toEqual([starter])
    board.server.holdLoads = false
    await board.answer()
    await settle()
    await flush()
    // the first load fits the end once: 100 hours over 32-hour weeks, less
    // two-1's 1.5 hours a week, end in the fourth week
    expect(datesSent('one-1')).toEqual([starter, { end_week: week(3) }])
    // a later answer leaves the dates alone, though a fit to it would end
    // later: two-1 now takes 30 hours a week
    const two = board.snapshot.issues.find((t) => t.id === 'two-1')
    if (!two) throw new Error('no two-1')
    two.remaining_hours = 60
    await board.answer()
    await settle()
    await flush()
    expect(planCard()?.textContent).toMatch(/Two\s*60h/)
    expect(datesSent('one-1')).toHaveLength(2)
  })

  it.each(['load', 'hours'] as const)(
    "places an unscheduled task's end once its owner's load and weekly hours are both in, the %s last",
    async (last) => {
      // Gina, whom the store does not hold, owns one-1
      const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
      board.server.people.hold = last === 'hours'
      board.server.holdLoads = last === 'load'
      await board.deliver()
      board.P.roadmapContext(true, false)
      network.mutation.mockClear()
      const { start: _start, end: _end, ...unscheduled } = planOne(board)
      await renderRoadmap(board, { focusPlan: unscheduled })
      await flush()
      await settle()
      await flush()
      // only the starter bar while one of the two is on its way
      const starter = { start_week: week(0), end_week: week(1) }
      expect(datesSent('one-1')).toEqual([starter])
      if (last === 'hours') {
        expect(board.P.person('gina')?.state).toBe('loading')
        expect(planCard()?.textContent).toContain('Loading the owner’s hours…')
        expect(planCard()?.textContent).not.toContain('Capacity unknown')
      }
      board.server.people.hold = false
      board.server.holdLoads = false
      await board.answer()
      await settle()
      await flush()
      // 100 hours over Gina's 25-hour weeks end in the fourth week
      expect(datesSent('one-1')).toEqual([starter, { end_week: week(3) }])
    },
  )

  it.each(['error', 'gone'] as const)(
    "spends an unscheduled task's first fit once its owner's read answers %s, so their hours arriving later leave the dropped dates",
    async (answer) => {
      // Gina, whom the store does not hold, owns one-1, and her read
      // fails or leaves her out, so the panel says auto-fit is off
      const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
      board.server.people.force = answer
      await board.deliver()
      board.P.roadmapContext(true, false)
      network.mutation.mockClear()
      const { start: _start, end: _end, ...unscheduled } = planOne(board)
      await renderRoadmap(board, { focusPlan: unscheduled })
      await flush()
      await settle()
      await flush()
      const starter = { start_week: week(0), end_week: week(1) }
      expect(board.P.person('gina')?.state).toBe(answer === 'error' ? 'failed' : 'gone')
      expect(planCard()?.textContent).toContain('Capacity unknown, so auto-fit is off')
      // the drop keeps the dates the person chose, with no hours to fit
      await dragBar('QN-1', 1)
      const dropped = { start_week: week(1), end_week: week(2) }
      expect(datesSent('one-1')).toEqual([starter, dropped])
      // her details arrive with her 25-hour weeks, and the dates stay
      board.server.people.force = null
      await board.answer()
      await settle()
      await flush()
      expect(board.P.person('gina')?.state).toBe('ok')
      expect(planCard()?.textContent).not.toContain('Capacity unknown')
      expect(datesSent('one-1')).toEqual([starter, dropped])
    },
  )

  it.each(['answers', 'fails'] as const)(
    'waits for the details of an owner a picker named while they load, and fits the end or spends the first fit as their read %s',
    async (outcome) => {
      // a picker named Gina before the plan, so she shows by name while her
      // details load
      const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
      board.server.people.hold = true
      await board.deliver()
      const org = board.snapshot.issues[0].org_id
      await act(async () =>
        board.P.takePeople(org, [
          {
            id: 'gina',
            name: 'Gina Ghost',
            org_role: 'user',
            kind: 'person',
            active: true,
            pending: false,
          },
        ]),
      )
      board.P.roadmapContext(true, false)
      network.mutation.mockClear()
      const { start: _start, end: _end, ...unscheduled } = planOne(board)
      await renderRoadmap(board, { focusPlan: unscheduled })
      await flush()
      await settle()
      await flush()
      // her read is on its way, so the panel says her hours are loading and
      // the first fit waits with the starter bar
      const starter = { start_week: week(0), end_week: week(1) }
      expect(board.P.person('gina')).toMatchObject({ state: 'ok', nameOnly: true, reading: true })
      expect(planCard()?.textContent).toContain('Loading the owner’s hours…')
      expect(datesSent('one-1')).toEqual([starter])
      board.server.people.hold = false
      if (outcome === 'answers') {
        // her details arrive with her 25-hour weeks, and the first fit ends
        // 100 hours in the fourth week
        await board.answer()
        await settle()
        await flush()
        expect(board.P.person('gina')).toMatchObject({ state: 'ok', nameOnly: false })
        expect(datesSent('one-1')).toEqual([starter, { end_week: week(3) }])
        return
      }
      // it fails, so her name stays, the panel says auto-fit is off and the
      // drop keeps the dates the person chose
      board.server.people.force = 'error'
      await board.answer()
      await settle()
      await flush()
      expect(board.P.person('gina')).toMatchObject({ state: 'ok', nameOnly: true, reading: false })
      expect(planCard()?.textContent).toContain('Capacity unknown, so auto-fit is off')
      await dragBar('QN-1', 1)
      const dropped = { start_week: week(1), end_week: week(2) }
      expect(datesSent('one-1')).toEqual([starter, dropped])
      // her details arrive with her 25-hour weeks, and the dates stay
      board.server.people.force = null
      await board.answer()
      await settle()
      await flush()
      expect(board.P.person('gina')).toMatchObject({ state: 'ok', nameOnly: false })
      expect(planCard()?.textContent).not.toContain('Capacity unknown')
      expect(datesSent('one-1')).toEqual([starter, dropped])
    },
  )

  it("spends the first fit once its owner's read fails while their load is on its way, so neither their details nor the load move the dropped dates", async () => {
    const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
    board.server.people.force = 'error'
    board.server.holdLoads = true
    await board.deliver()
    board.P.roadmapContext(true, false)
    network.mutation.mockClear()
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled })
    await flush()
    await settle()
    await flush()
    const starter = { start_week: week(0), end_week: week(1) }
    expect(board.P.person('gina')?.state).toBe('failed')
    expect(planCard()?.textContent).toContain('Capacity unknown, so auto-fit is off')
    await dragBar('QN-1', 1)
    const dropped = { start_week: week(1), end_week: week(2) }
    expect(datesSent('one-1')).toEqual([starter, dropped])
    // her details arrive with her 25-hour weeks while the load is held
    board.server.people.force = null
    await board.answerPeople()
    await settle()
    await flush()
    expect(board.P.person('gina')?.state).toBe('ok')
    expect(planCard()?.textContent).toContain('Loading…')
    // then the load, and the dates stay
    board.server.holdLoads = false
    await board.answer()
    await settle()
    await flush()
    expect(planCard()?.textContent).not.toContain('Loading…')
    expect(datesSent('one-1')).toEqual([starter, dropped])
  })

  it('places no task that left the roadmap as its first load arrives, and ends the session', async () => {
    // One's Roadmap
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      const one = snap.issues[0]
      Reflect.deleteProperty(one, 'start_week')
      Reflect.deleteProperty(one, 'end_week')
      one.remaining_hours = 100
    })
    board.P.roadmapContext(true, false)
    board.server.holdLoads = true
    network.mutation.mockClear()
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled })
    await flush()
    expect(planCard()?.textContent).toContain('Loading…')
    const starter = { start_week: week(0), end_week: week(1) }
    expect(datesSent('one-1')).toEqual([starter])
    // another person moves one-1 to Two, out of One's Roadmap, and the
    // answer that drops it arrives with the first load
    const one = board.snapshot.issues.find((t) => t.id === 'one-1')
    if (!one) throw new Error('no one-1')
    one.project_id = 'two'
    board.server.holdLoads = false
    await board.deliver()
    // the session's read then names one-1 in Two, whose answer leaves it out
    // as well, so a few of the store's tasks run
    for (let turn = 0; turn < 3; turn++) await settle()
    await flush()
    // no fitted end went to the task that left
    expect(datesSent('one-1')).toEqual([starter])
    expect(
      network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'issues:update'),
    ).toEqual([])
    expect(planCard()).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith(
      'QN-1 left this roadmap. Its dates stay as they were saved.',
      'info',
    )
  })

  it("follows the owner's work elsewhere while the session stays", async () => {
    // One's Roadmap, which does not show two-1 in Two
    const board = await loadBoard(network, plan)
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    const consumed = consumedPlans
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    expect(rows()).toEqual(['QN-1'])
    expect(planCard()?.textContent).toMatch(/Two\s*3h/)
    // two-1 gains hours elsewhere, and its owner's load answers again
    const two = board.snapshot.issues.find((t) => t.id === 'two-1')
    if (!two) throw new Error('no two-1')
    two.remaining_hours = 7
    await board.answer()
    expect(planCard()?.textContent).toMatch(/Two\s*7h/)
    expect(planCard()?.textContent).not.toMatch(/Two\s*3h/)
    // the same session: one request taken
    expect(consumed).toHaveBeenCalledTimes(1)
  })

  it("says a guest's panel counts only the projects they can see, for another person's task", async () => {
    const board = await loadBoard(network, (snap) => {
      plan(snap)
      addOther(snap)
      const me = snap.profiles[0]
      me.org_role = 'guest'
      snap.access.push({ project_id: snap.projects[0].id, profile_id: me.id, level: 'user' })
      snap.issues.push({
        ...taskRow(snap, 'theirs', 'todo', 3),
        assignee_id: OTHER,
        remaining_hours: 4,
        start_week: week(0),
        end_week: week(1),
      })
    })
    // the guest's store names the tasks by uuid
    const handle = (uuid: string) => board.P.viewTask('roadmap', uuid)?.id ?? uuid
    await renderRoadmap(board, {
      focusPlan: { ...planOne(board), id: 'QN-3', key: 'QN-3', uuid: 'theirs' },
    })
    await flush()
    expect(planCard(handle('theirs'))).not.toBeNull()
    expect(planCard(handle('theirs'))?.querySelector('[data-plan-own-only]')?.textContent).toBe(
      'Counts only projects you can see.',
    )
    // the guest's own task: their own load is whole
    await renderRoadmap(board, { focusPlan: planOne(board, 2) })
    await flush()
    expect(planCard(handle('one-1'))).not.toBeNull()
    expect(planCard(handle('one-1'))?.querySelector('[data-plan-own-only]')).toBeNull()
  })

  it('takes a plan request that arrives as an earlier one resolves, and drops neither', async () => {
    // one-1 and one-3 pass no filter: only a request sends them with the read
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push({
          ...taskRow(snap, 'one-3', 'todo', 3),
          start_week: week(0),
          end_week: week(0),
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    const consumed = consumedPlans
    const { Roadmap } = await import('./Roadmap')
    const { WorkspaceShell } = await import('../components/WorkspaceShell')
    const actions = new Proxy({}, { get: () => () => {} }) as Parameters<
      typeof Roadmap
    >[0]['actions']
    let ask: (request: RoadmapRequest) => void = () => {}
    function Host({ info }: { info: Parameters<typeof Roadmap>[0]['info'] }) {
      const [request, setRequest] = useState<RoadmapRequest | null>(null)
      useLayoutEffect(() => {
        ask = setRequest
      }, [])
      return (
        <WorkspaceShell header={null}>
          <Roadmap
            info={info}
            filters={{ ...ROW, priority: 'high' }}
            actions={actions}
            filterControls={() => null}
            focusPlan={request}
            onFocusConsumed={consumed}
          />
        </WorkspaceShell>
      )
    }
    await board.renderView(root, (info) => <Host info={info} />)
    expect(rows()).toEqual(['QN-2'])
    // the first request waits for the read that carries its task
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await act(async () => ask(planOne(board)))
    expect(planCard()).toBeNull()
    // that read answers in the same render as a second request arrives
    const second = {
      ...planOne(board, 2),
      id: 'QN-3',
      key: 'QN-3',
      uuid: 'one-3',
      end: TODAY_WEEK,
    }
    await act(async () => {
      flushSync(() => {
        ask(second)
        for (const sub of board.server.roadmap.open)
          sub.next(
            structuredClone(
              answerRoadmap(board.snapshot, sub.name, sub.args, {
                sees: (id) => board.P.canSee(id),
                canEdit: (id) => board.P.canWrite(id),
              }),
            ),
          )
      })
    })
    // the second request is the one that plans, once its read answers
    board.server.roadmap.hold = false
    await board.answer()
    await flush()
    expect(planCard('QN-3')).not.toBeNull()
    expect(planCard('QN-1')).toBeNull()
    expect(consumed).toHaveBeenCalledWith(2)
  })

  it("switches an open session to a task the filters hide, which the read then names, and keeps the first one's saved dates", async () => {
    // one-1 and one-3 pass no filter, so only a session or a request
    // sends them with the read
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push({
          ...taskRow(snap, 'one-3', 'todo', 3),
          remaining_hours: 2,
          start_week: week(0),
          end_week: week(0),
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    const filters = { ...ROW, priority: 'high' }
    await renderRoadmap(board, { filters, focusPlan: planOne(board) })
    await flush()
    expect(planCard('QN-1')).not.toBeNull()
    expect(rows().sort()).toEqual(['QN-1', 'QN-2'])
    // the session moves one-1 a week later, its end fitted to its 2 hours
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    const saved = datesSent('one-1')
    expect(saved).toEqual([{ start_week: week(1) }])
    // Plan on roadmap for one-3 while the session is open
    await renderRoadmap(board, {
      filters,
      focusPlan: { ...planOne(board, 2), id: 'QN-3', key: 'QN-3', uuid: 'one-3', end: TODAY_WEEK },
    })
    await board.answer()
    await settle()
    await flush()
    // the read names one-3, and the session is one-3's
    expect(roadmapAsks(board).at(-1)?.planned_task).toEqual({
      id: 'one-3',
      project_id: board.snapshot.projects[0].id,
    })
    expect(planCard('QN-3')).not.toBeNull()
    expect(planCard('QN-1')).toBeNull()
    expect(rows().sort()).toEqual(['QN-2', 'QN-3'])
    // one-1 keeps the dates its session saved, as nothing restores them,
    // and no sentence says a task left or is not on the roadmap
    expect(datesSent('one-1')).toEqual(saved)
    expect(window.showToast).not.toHaveBeenCalled()
    expect(consumedPlans).toHaveBeenCalledWith(2)
  })

  it('asks about the planned dates only while the task has the weeks its session sent', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await board.answer()
    await settle()
    await flush()
    // another person moves QN-1 two weeks later while the session sends nothing
    Object.assign(board.snapshot.issues[0], { start_week: week(2), end_week: week(2) })
    await board.deliver()
    await settle()
    expect(planCard()?.textContent).toContain(board.P.fmtDate(board.P.weekToDate(TODAY_WEEK + 2)))
    expect(page.held()).toEqual([])
    // auto-fit switched off and on finds the end the task has, which is no
    // change of the session's
    network.mutation.mockClear()
    const autoFit = () => planCard()?.querySelector<HTMLElement>('[role="switch"]')
    await act(async () => autoFit()?.click())
    await act(async () => autoFit()?.click())
    await settle()
    expect(autoFit()?.getAttribute('aria-checked')).toBe('true')
    expect(datesSent('one-1')).toEqual([])
    expect(page.held()).toEqual([])
    // the session's own move, whose end auto-fit sets in its first week,
    // accepted by the server and delivered
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.resolve({ count: 1 })
        : new Promise(() => {}),
    )
    await dragBar('QN-1', 2)
    await settle()
    expect(datesSent('one-1')).toEqual([{ start_week: week(4), end_week: week(4) }])
    Object.assign(board.snapshot.issues[0], { start_week: week(4), end_week: week(4) })
    await board.deliver()
    await settle()
    expect(page.held()).toEqual(['planned dates for QN-1'])
    // another day of that week, as a guest whose weeks start on another day
    // stores, shows in the same week and is other dates all the same
    const nextDay = new Date(Date.parse(`${week(4)}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10)
    Object.assign(board.snapshot.issues[0], { start_week: nextDay, end_week: nextDay })
    await board.deliver()
    await settle()
    expect(page.held()).toEqual([])
  })

  it('still asks about the dates its session saved after a later move of the session is refused', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await flush()
    // the server accepts the first move, and its answer brings the dates
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.resolve({ count: 1 })
        : new Promise(() => {}),
    )
    await dragBar('QN-1', 1)
    await settle()
    const [saved] = datesSent('one-1')
    Object.assign(board.snapshot.issues[0], saved)
    await board.deliver()
    await settle()
    expect(page.held()).toEqual(['planned dates for QN-1'])
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.reject(new ConvexError({ code: 'rule', message: 'Refused here' }))
        : new Promise(() => {}),
    )
    await dragBar('QN-1', 2)
    await settle()
    expect(datesSent('one-1')).toHaveLength(1)
    expect(board.snapshot.issues[0]).toMatchObject(saved)
    expect(page.held()).toEqual(['planned dates for QN-1'])
  })

  it('still asks about a saved move after its own move back to the first dates is refused', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await flush()
    // auto-fit off, so a move keeps the task's length and a move back
    // gives the first dates
    await act(async () => planCard()?.querySelector<HTMLElement>('[role="switch"]')?.click())
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.resolve({ count: 1 })
        : new Promise(() => {}),
    )
    await dragBar('QN-1', 1)
    await settle()
    expect(datesSent('one-1')).toEqual([{ start_week: week(1), end_week: week(2) }])
    Object.assign(board.snapshot.issues[0], datesSent('one-1').at(-1))
    await board.deliver()
    await settle()
    expect(page.held()).toEqual(['planned dates for QN-1'])
    // the move back shows the first dates while the server has not answered
    let refuse: (fault: unknown) => void = () => {}
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? new Promise((_, reject) => {
            refuse = reject
          })
        : new Promise(() => {}),
    )
    await dragBar('QN-1', -1)
    await settle()
    expect(page.held()).toEqual([])
    await act(async () => refuse(new ConvexError({ code: 'rule', message: 'Refused here' })))
    await settle()
    expect(page.held()).toEqual(['planned dates for QN-1'])
  })

  it('takes dates another person set for theirs, also when the session set the same ones earlier', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await flush()
    network.mutation.mockClear()
    // the server accepts each move, its answer counting the visit's changes
    let changes = 0
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.resolve({ count: ++changes })
        : new Promise(() => {}),
    )
    const one = board.snapshot.issues[0]
    /** Moves QN-1 a week on and delivers the dates the server then holds. */
    const move = async () => {
      await dragBar('QN-1', 1)
      await settle()
      Object.assign(one, datesSent('one-1').at(-1))
      await board.deliver()
      await settle()
    }
    await move()
    const first = { start_week: one.start_week, end_week: one.end_week }
    expect(first).toEqual({ start_week: week(1), end_week: week(1) })
    await move()
    expect(one).toMatchObject({ start_week: week(2), end_week: week(2) })
    expect(changes).toBe(2)
    expect(page.held()).toEqual(['planned dates for QN-1'])
    // another person moves it back to the week the session left
    Object.assign(one, first)
    await board.deliver()
    await settle()
    expect(page.held()).toEqual([])
    // the session goes on from there and moves it a week on again
    await move()
    const again = { start_week: one.start_week, end_week: one.end_week }
    expect(again).toEqual({ start_week: week(2), end_week: week(2) })
    expect(page.held()).toEqual(['planned dates for QN-1'])
    // another person puts it back where the session went on from, and then
    // where the session had moved it: theirs both times
    Object.assign(one, first)
    await board.deliver()
    await settle()
    expect(page.held()).toEqual([])
    Object.assign(one, again)
    await board.deliver()
    await settle()
    expect(page.held()).toEqual([])
  })

  it('leaves the dates another person set when Cancel ends a session that set none', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await board.answer()
    await settle()
    await flush()
    Object.assign(board.snapshot.issues[0], { start_week: week(2), end_week: week(2) })
    await board.deliver()
    await settle()
    network.mutation.mockClear()
    const cancel = [...(planCard()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel',
    )
    await act(async () => cancel?.click())
    await settle()
    expect(planCard()).toBeNull()
    expect(datesSent('one-1')).toEqual([])
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it("goes back to the dates another person set, not to the session's first ones, after a move of its own", async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await board.answer()
    await settle()
    await flush()
    const theirs = { start_week: week(2), end_week: week(2) }
    Object.assign(board.snapshot.issues[0], theirs)
    await board.deliver()
    await settle()
    network.mutation.mockClear()
    await dragBar('QN-1', 2)
    expect(datesSent('one-1')).toEqual([{ start_week: week(4), end_week: week(4) }])
    expect(page.held()).toEqual(['planned dates for QN-1'])
    network.mutation.mockClear()
    const cancel = [...(planCard()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel',
    )
    await act(async () => cancel?.click())
    await settle()
    expect(datesSent('one-1')).toEqual([theirs])
  })

  it('restores nothing once another person changed one of the dates the session set', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.resolve({ count: 1 })
        : new Promise(() => {}),
    )
    await dragBar('QN-1', 1)
    await settle()
    const [saved] = datesSent('one-1')
    // the session's end is the original one, and another person moves it
    expect(saved).toEqual({ start_week: week(1) })
    Object.assign(board.snapshot.issues[0], { start_week: week(1), end_week: week(3) })
    await board.deliver()
    await settle()
    network.mutation.mockClear()
    const cancel = [...(planCard()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel',
    )
    await act(async () => cancel?.click())
    await settle()
    expect(datesSent('one-1')).toEqual([])
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it("counts Auto-move's dates for the planned task as its session's", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { start_week: week(0), end_week: week(0) })
        snap.links.push({
          id: 'link-1',
          source_id: 'one-1',
          target_id: 'two-1',
          type: 'blocks',
          pair_key: 'one-1:two-1',
          created_at: '2026-09-01T08:00:00.000Z',
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const page = createUnsentScope()
    const two = board.snapshot.issues[1]
    await renderRoadmap(board, {
      unsent: page,
      focusPlan: {
        ...planOne(board),
        id: 'QN-2',
        key: 'QN-2',
        uuid: two.id,
        project: two.project_id,
        end: TODAY_WEEK,
      },
    })
    await flush()
    expect(planCard('QN-2')).not.toBeNull()
    expect(page.held()).toEqual([])
    network.mutation.mockClear()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-auto-correct]')?.click())
    await settle()
    expect(datesSent(two.id)).toEqual([{ start_week: week(2), end_week: week(2) }])
    expect(page.held()).toEqual(['planned dates for QN-2'])
  })

  it('closes the question about planned dates that another person then moves, keeping the session', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const { closeOrAsk, currentQuestion } = await import('../lib/discardQuestion')
    const page = createUnsentScope()
    await renderRoadmap(board, { focusPlan: planOne(board), unsent: page })
    await flush()
    await dragBar('QN-1', 1)
    const go = vi.fn()
    await act(async () => void closeOrAsk([page], go))
    await settle()
    await settle()
    expect(currentQuestion()?.what).toEqual(['planned dates for QN-1'])
    Object.assign(board.snapshot.issues[0], { start_week: week(5), end_week: week(5) })
    await board.deliver()
    await settle()
    expect(currentQuestion()).toBeNull()
    expect(go).not.toHaveBeenCalled()
    expect(planCard('QN-1')).not.toBeNull()
    expect(page.held()).toEqual([])
  })

  it('closes a question about other text of the page once a session begins with a starter bar', async () => {
    const board = await loadBoard(network, ownedByGina, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const { closeOrAsk, currentQuestion } = await import('../lib/discardQuestion')
    const page = createUnsentScope()
    const release = page.hold('note')
    await renderRoadmap(board, { unsent: page })
    await flush()
    const go = vi.fn()
    await act(async () => void closeOrAsk([page], go))
    await settle()
    await settle()
    expect(currentQuestion()?.what).toEqual(['note'])
    // the plan request starts its session, whose starter bar the question
    // does not name
    const { start: _start, end: _end, ...unscheduled } = planOne(board)
    await renderRoadmap(board, { focusPlan: unscheduled, unsent: page })
    await flush()
    await settle()
    expect(page.held()).toEqual(['note', 'planned dates for QN-1'])
    expect(currentQuestion()).toBeNull()
    expect(go).not.toHaveBeenCalled()
    release()
  })

  it('closes the question about the page once a plan request it waited for starts its session', async () => {
    // one-3 passes no filter, so only its plan request sends it with the read
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push({
          ...taskRow(snap, 'one-3', 'todo', 3),
          remaining_hours: 2,
          start_week: week(0),
          end_week: week(0),
        })
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    const { createUnsentScope } = await import('../lib/leaveGuard')
    const { closeOrAsk, currentQuestion } = await import('../lib/discardQuestion')
    const page = createUnsentScope()
    const filters = { ...ROW, priority: 'high' }
    await renderRoadmap(board, { filters, focusPlan: planOne(board), unsent: page })
    await flush()
    network.mutation.mockClear()
    await dragBar('QN-1', 1)
    const saved = datesSent('one-1')
    expect(page.held()).toEqual(['planned dates for QN-1'])
    // Plan on roadmap for one-3, whose answer is on its way, and a move off
    // the page, which asks about QN-1 meanwhile
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board, {
      filters,
      unsent: page,
      focusPlan: { ...planOne(board, 2), id: 'QN-3', key: 'QN-3', uuid: 'one-3', end: TODAY_WEEK },
    })
    const go = vi.fn()
    await act(async () => void closeOrAsk([page], go))
    await settle()
    await settle()
    expect(currentQuestion()?.what).toEqual(['planned dates for QN-1'])
    board.server.roadmap.hold = false
    await board.answer()
    await settle()
    await flush()
    expect(planCard('QN-3')).not.toBeNull()
    expect(currentQuestion()).toBeNull()
    expect(go).not.toHaveBeenCalled()
    expect(datesSent('one-1')).toEqual(saved)
  })

  it('restores a saved move on Cancel while project access reloads', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    await dragBar('QN-1', 1)
    expect(datesSent('one-1')).toEqual([{ start_week: week(1) }])
    Object.assign(board.snapshot.issues[0], { start_week: week(1) })
    await board.deliver()
    await settle()
    await act(async () => double.live?.forceProjectNav({ byIdsLoading: true }))
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value })
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    }
    expect(board.P.projectState(board.snapshot.projects[0].id)).toBe('loading')
    network.mutation.mockClear()
    const cancel = [...(planCard()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel',
    )
    await act(async () => cancel?.click())
    await settle()
    expect(planCard()).toBeNull()
    expect(datesSent('one-1')).toEqual([{ start_week: week(0) }])
  })

  it('says so when Cancel cannot restore the dates from before the changes', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    await dragBar('QN-1', 1)
    network.mutation.mockClear()
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'roadmap:change'
        ? Promise.reject(new ConvexError({ code: 'rule', message: 'Refused here' }))
        : new Promise(() => {}),
    )
    const cancel = [...(planCard()?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel',
    )
    await act(async () => cancel?.click())
    await settle()
    expect(datesSent('one-1')).toEqual([{ start_week: week(0) }])
    expect(window.showToast).toHaveBeenCalledWith(
      'Qivo could not restore the dates QN-1 had before your changes, so its dates stay as they were saved.',
      'error',
    )
  })

  it('says a Done task without dates has nothing to plan, starting no session and keeping the open one', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push(taskRow(snap, 'one-3', 'done', 3))
      },
      { scope: 'plan' },
    )
    board.P.roadmapContext(true, false)
    consumedPlans = vi.fn()
    const one = board.snapshot.projects[0].id
    await renderRoadmap(board, { focusPlan: planOne(board) })
    await flush()
    expect(planCard('QN-1')).not.toBeNull()
    // Plan on roadmap from a window that showed one-3 Done without dates,
    // which the Roadmap's read never holds
    await renderRoadmap(board, {
      focusPlan: {
        id: 'QN-3',
        n: 2,
        key: 'QN-3',
        uuid: 'one-3',
        project: one,
        start: null,
        end: null,
        status: 'done',
      },
    })
    await board.answer()
    await settle()
    await flush()
    expect(window.showToast).toHaveBeenCalledWith(
      "QN-3 can't be planned. A Done task without dates has nothing to plan on the Roadmap.",
      'error',
    )
    expect(window.showToast).toHaveBeenCalledTimes(1)
    expect(planCard('QN-3')).toBeNull()
    expect(consumedPlans).toHaveBeenCalledWith(2)
    // the open session stays, and the read names its task again
    expect(planCard('QN-1')).not.toBeNull()
    expect(roadmapAsks(board).at(-1)?.planned_task).toEqual({ id: 'one-1', project_id: one })
  })

  it('pans to a Done task outside the window, then shows it, with Hide Done in Roadmap off', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[0], { status: 'done', start_week: week(30), end_week: week(31) })
      },
      { scope: 'plan' },
    )
    await renderRoadmap(board, { hideDone: false })
    expect(rows()).toEqual(['QN-2'])
    await renderRoadmap(board, {
      hideDone: false,
      revealTask: {
        id: 'QN-1',
        n: 1,
        key: 'QN-1',
        uuid: 'one-1',
        start: TODAY_WEEK + 30,
        end: TODAY_WEEK + 31,
      },
    })
    await board.answer()
    await flush()
    expect(rows()).toContain('QN-1')
    expect(document.querySelector('[data-roadmap-revealed="QN-1"]')).not.toBeNull()
    expect(window.showToast).not.toHaveBeenCalled()
  })
})

describe('the phone over the answer', { timeout: BOARD_TEST_TIMEOUT }, () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        get matches() {
          return query === MOBILE_QUERY || (query === '(max-width: 760px)' && innerWidth <= 760)
        },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
  })

  it('keeps the timeline upright above 760px and turns it on a narrow portrait screen', async () => {
    vi.stubGlobal('innerWidth', 761)
    vi.stubGlobal('innerHeight', 1024)
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    const open = document.querySelector<HTMLButtonElement>('.mobile-roadmap-open-timeline button')
    await act(async () => open?.click())
    const timeline = () => document.querySelector<HTMLElement>('[data-roadmap-landscape]')
    expect(timeline()?.style.width).toBe('761px')
    expect(timeline()?.style.transform).toBe('none')
    vi.stubGlobal('innerWidth', 760)
    await act(async () => window.dispatchEvent(new Event('resize')))
    expect(timeline()?.style.width).toBe('1024px')
    expect(timeline()?.style.transform).toContain('rotate(90deg)')
  })

  it('fills a scaled desktop with the open timeline and keeps its menu by the button', async () => {
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('innerHeight', 844)
    const board = await loadBoard(network, plan, { scope: 'plan' })
    await renderRoadmap(board)
    const open = document.querySelector<HTMLButtonElement>('.mobile-roadmap-open-timeline button')
    await act(async () => open?.click())
    vi.stubGlobal('innerWidth', 1120)
    vi.stubGlobal('innerHeight', 640)
    document.body.style.setProperty('--app-scale', '0.8')
    await act(async () => window.dispatchEvent(new Event('resize')))
    const timeline = document.querySelector<HTMLElement>('[data-roadmap-landscape]')!
    const button = timeline.querySelector<HTMLButtonElement>('[data-win="menu"]')!
    button.getBoundingClientRect = () => new DOMRect(360, 120, 80, 32)
    await act(async () => button.click())
    const pop = timeline.querySelector<HTMLElement>('[data-floating-surface]')!
    expect([timeline.style.width, timeline.style.height, pop.style.left, pop.style.top]).toEqual([
      '1400px',
      '800px',
      '378px',
      '200px',
    ])
  })

  it('keeps Priority on Back and clears it with All priorities in phone Options', async () => {
    const board = await loadBoard(network, plan, { scope: 'mine' })
    const setPriorityFilter = vi.fn()
    await renderRoadmap(board, {
      filters: { ...ROW, mine: true, priority: 'high' },
      actions: { setPriorityFilter },
    })
    await click('.mobile-roadmap-open-timeline button')
    await click('.mobile-roadmap-timeline-tools summary')
    await click('[data-roadmap-options]')
    await click('[data-filter-prio-menu]')
    await click('[data-roadmap-options-back]')
    expect(setPriorityFilter).not.toHaveBeenCalled()
    expect(document.querySelector('[data-filter-prio-menu]')?.textContent).toContain('High')
    await click('[data-filter-prio-menu]')
    await click('[data-filter-anyprio]')
    expect(setPriorityFilter).toHaveBeenCalledWith(null)
    const options = document.querySelector('[data-roadmap-options]')
    expect(options?.getAttribute('aria-expanded')).toBe('false')
  })

  it('names the visible priority button when the phone agenda still exceeds the limit', async () => {
    const board = await loadBoard(network, plan, { scope: 'mine' })
    board.server.roadmap.force = ['over_ceiling']
    await renderRoadmap(board, { filters: { ...ROW, mine: true, priority: 'high' } })
    expect(document.querySelector('[data-empty-state]')?.textContent).toContain('Filters → High')
    await click('.mobile-roadmap-tools summary')
    expect(document.querySelector('details[open] [data-filter-prio-menu]')?.textContent).toContain(
      'High',
    )
  })

  it('keeps focus on Priority as a phone filter brings the Roadmap under the limit', async () => {
    const board = await loadBoard(network, plan, { scope: 'mine' })
    board.server.roadmap.force = ['over_ceiling']
    const filters = { ...ROW, mine: true }
    await renderRoadmap(board, { filters })
    const summary = document.querySelector<HTMLElement>('.mobile-roadmap-tools summary')!
    await act(async () => summary.click())
    const priority = document.querySelector<HTMLButtonElement>('[data-filter-prio-menu]')!
    priority.focus()
    expect(document.activeElement).toBe(priority)
    board.server.roadmap.force = []
    board.server.roadmap.hold = (name) => name === 'tasks:roadmap'
    await renderRoadmap(board, { filters: { ...filters, priority: 'high' } })
    expect(state()).toBe('loading')
    expect(document.activeElement).toBe(priority)
    await board.answer()
    await flush()
    expect(state()).toBe('ok')
    expect(document.activeElement).toBe(priority)
    expect(priority.textContent).toContain('High')
    expect(document.querySelector('[data-roadmap-row="QN-2"]')?.textContent).toContain('Task two-1')
  })

  it("lists the answer's tasks with Planned and Unplanned, says why past the ceiling, and turns to the same timeline", async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues.push(taskRow(snap, 'one-2', 'backlog', 3))
      },
      { scope: 'mine' },
    )
    await renderRoadmap(board, { filters: { ...ROW, mine: true } })
    const schedule = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Task schedule',
    )
    await act(async () => schedule?.click())
    const agenda = () =>
      [...document.querySelectorAll<HTMLElement>('.mobile-roadmap-task-list [data-roadmap-row]')]
        .map((el) => el.dataset.roadmapRow)
        .sort()
    expect(agenda()).toEqual(['QN-1', 'QN-2'])
    await renderRoadmap(board, { filters: { ...ROW, mine: true }, hideBacklog: false })
    expect(agenda()).toEqual(['QN-1', 'QN-2', 'QN-3'])
    const show = async (value: string) => {
      const select = document.querySelector<HTMLSelectElement>('#mobile-roadmap-task-state')
      if (!select) throw new Error('no task choice')
      select.value = value
      await act(async () => select.dispatchEvent(new Event('change', { bubbles: true })))
    }
    await show('planned')
    expect(agenda()).toEqual(['QN-1', 'QN-2'])
    await show('unplanned')
    expect(agenda()).toEqual(['QN-3'])
    await show('all')
    // the answer decides: a task it leaves out is not on the agenda
    board.server.roadmap.edit = (name, answer) => {
      const a = answer as RoadmapAnswer
      return name === 'tasks:roadmap' && a.state === 'ok'
        ? { ...a, rows: a.rows.filter((r) => r.id !== 'two-1') }
        : a
    }
    await board.answer()
    expect(agenda()).toEqual(['QN-1', 'QN-3'])
    // past the ceiling: the note in place of the schedule, with the phone's hint
    board.server.roadmap.force = ['over_ceiling']
    await board.answer()
    expect(agenda()).toEqual([])
    expect(document.querySelector('[data-empty-state]')?.textContent).toContain(
      'Narrow your filters, such as Filters → Priority, or open a project.',
    )
    const filters = document.querySelector<HTMLElement>('.mobile-roadmap-tools summary')
    await act(async () => filters?.click())
    expect(document.querySelector('details[open] [data-filter-prio-menu]')).not.toBeNull()
    // the landscape timeline over the same answer
    board.server.roadmap.force = []
    await board.answer()
    expect(agenda()).toEqual(['QN-1', 'QN-3'])
    const open = document.querySelector<HTMLButtonElement>('.mobile-roadmap-open-timeline button')
    await act(async () => open?.click())
    const landscape = document.querySelector('[data-roadmap-landscape]')
    expect(landscape).not.toBeNull()
    expect(
      [
        ...(landscape?.querySelectorAll<HTMLElement>(
          '[data-roadmap-task-top] [data-roadmap-task-open]',
        ) ?? []),
      ]
        .map((el) => el.dataset.roadmapTaskOpen)
        .sort(),
    ).toEqual(['QN-1', 'QN-3'])
    board.server.roadmap.force = ['over_ceiling']
    await board.answer()
    expect(landscape?.querySelector('[data-empty-state]')?.textContent).toContain(
      'Filters & planning → Options → Priority',
    )
  })

  it('offers Clear filters where a filter leaves only Done tasks in the Task schedule', async () => {
    // the only High task, two-1, is Done this week, and one-1 is open
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        snap.issues[1].status = 'done'
      },
      { scope: 'plan' },
    )
    const clearFilters = vi.fn()
    const note = () => document.querySelector('[data-roadmap-done-hidden]')
    const clear = () =>
      [...(note()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Clear filters')
    await renderRoadmap(board, {
      filters: { ...ROW, priority: 'high' },
      actions: { clearFilters },
    })
    const schedule = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Task schedule',
    )
    await act(async () => schedule?.click())
    expect(note()?.textContent).toContain('no other tasks match your filters')
    await act(async () => clear()?.click())
    expect(clearFilters).toHaveBeenCalledTimes(1)
    // with no filter on and every task Done, there is nothing to clear
    board.snapshot.issues[0].status = 'done'
    await renderRoadmap(board, { actions: { clearFilters } })
    await board.answer()
    expect(note()?.textContent).toContain('Done tasks are hidden.')
    expect(clear()).toBeUndefined()
  })
})
