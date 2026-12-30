// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { TODAY_WEEK, weekToISO } from '../lib/dates'
import type { IssueFilters } from '../store/planner'
import type { Snapshot } from '../store/plannerFixture.setup'
import { BOARD_TEST_TIMEOUT, loadBoard, taskRow } from './boardFixture.setup'
import type { RoadmapRequest } from './Roadmap'

/* Team utilization under the Roadmap (views/Resources.tsx): its people are
   the owners of the Roadmap's shown tasks, and each person's hours come
   from the owner-load cache (planning.ownerLoads) reconciled with the rows
   on screen, never with a stopped read's kept rows but for a task the
   person's own write still waits on. A person whose load is on its way
   shows "…", one whose load could not be read or is past a guest's cap
   shows unknown, and neither ever shows a figure that reads as free time.
   The store boots without the workspace's tasks, as the app does. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network, {
    taskWindow: 'client',
  }),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

let container: HTMLDivElement
let root: Root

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
  vi.stubGlobal('requestAnimationFrame', () => 0)
  // jsdom has no pointer capture, which a bar's drag takes
  Element.prototype.setPointerCapture = () => {}
  localStorage.clear()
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

const ROW: IssueFilters = {
  mine: false,
  assignees: [],
  priority: null,
  stale: false,
  focus: false,
  search: '',
}
const week = (n: number) => weekToISO(TODAY_WEEK + n)

/** A top-level project, Plan, over One (the fixture's) and Two. The
    fixture's person has 2 hours in One and 3 in Two, each over this week and
    next, and a paused task in Two next week with no hours. */
const plan = (snap: Snapshot) => {
  const base = snap.projects[0]
  snap.projects.push({ ...base, id: 'plan', type: 'meta', key: 'PLAN', num: 2, name: 'Plan' })
  Object.assign(base, { parent_id: 'plan', name: 'One' })
  snap.projects.push({ ...base, id: 'two', key: 'TWO', num: 3, name: 'Two', parent_id: 'plan' })
  const dated = { start_week: week(0), end_week: week(1) }
  snap.issues.push({ ...taskRow(snap, 'one-1', 'todo', 1), remaining_hours: 2, ...dated })
  snap.issues.push({
    ...taskRow(snap, 'two-1', 'todo', 2),
    project_id: 'two',
    remaining_hours: 3,
    ...dated,
  })
  snap.issues.push({
    ...taskRow(snap, 'two-2', 'todo', 3),
    project_id: 'two',
    paused: true,
    start_week: week(1),
    end_week: week(1),
  })
}

type Board = Awaited<ReturnType<typeof loadBoard>>

/** A second person of the organization, `kind` a person or an agent. */
const OTHER = 'other-person'
const other = (snap: Snapshot, kind: 'person' | 'agent' = 'person') =>
  snap.profiles.push({
    ...snap.profiles[0],
    id: OTHER,
    auth_user_id: undefined,
    name: kind === 'agent' ? 'Agent' : 'Other',
    initials: 'OT',
    org_role: 'user',
    kind,
  })

/** One task each for the fixture's person (mine, QN-1) and OTHER
    (theirs, QN-2), 4 hours this week alone. */
const twoPeople =
  (kind: 'person' | 'agent' = 'person') =>
  (snap: Snapshot) => {
    other(snap, kind)
    const dated = { remaining_hours: 4, start_week: week(0), end_week: week(0) }
    snap.issues.push({ ...taskRow(snap, 'mine', 'todo', 1), ...dated })
    snap.issues.push({ ...taskRow(snap, 'theirs', 'todo', 2), assignee_id: OTHER, ...dated })
  }

/** Renders the Roadmap of the board's scope with `filters`, planning the
    task `focusPlan` names. */
async function renderRoadmap(
  board: Board,
  {
    filters = ROW,
    focusPlan = null,
  }: { filters?: IssueFilters; focusPlan?: RoadmapRequest | null } = {},
) {
  const { Roadmap } = await import('./Roadmap')
  await board.renderView(root, (info) => (
    <Roadmap
      info={info}
      filters={filters}
      actions={new Proxy({}, { get: () => () => {} }) as never}
      filterControls={() => null}
      focusPlan={focusPlan}
    />
  ))
}

/** The cells of person `id`'s row, by week. */
const cells = (id: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-res-row="${id}"] [data-load-box]`)].map(
    (el) => ({
      week: Number(el.dataset.loadBox),
      hours: el.dataset.loadHours,
      pct: el.dataset.loadPct,
      paused: el.dataset.loadPaused !== undefined,
      line: el.querySelector('.rs-load-line') !== null,
      unknown: el.dataset.loadUnknown !== undefined,
      waiting: el.dataset.loadWaiting !== undefined,
      text: el.textContent ?? '',
      label: el.closest('button')?.getAttribute('aria-label') ?? '',
    }),
  )

describe('Team utilization from the owner loads', { timeout: BOARD_TEST_TIMEOUT }, () => {
  it.each([
    ['en', '1 hour/week', '32 hours/week'],
    ['sv', '1 timme/vecka', '32 timmar/vecka'],
    ['nb', '1 time/uke', '32 timer/uke'],
  ])('uses the right weekly capacity unit in %s', async (locale, one, many) => {
    const board = await loadBoard(network, (snap) => {
      twoPeople()(snap)
      snap.profiles[0].plannable_hours = 1
    })
    const { createAppI18n } = await import('../i18n')
    const { setAppI18n } = await import('../i18n/active')
    setAppI18n(await createAppI18n([locale]))
    onTestFinished(() => setAppI18n(undefined))
    await renderRoadmap(board)
    expect(container.querySelector('[data-res-plannable="1"]')?.textContent).toBe(one)
    board.snapshot.profiles[0].plannable_hours = 32
    await board.deliver()
    await renderRoadmap(board)
    expect(container.querySelector('[data-res-plannable="32"]')?.textContent).toBe(many)
  })

  it("spreads each person's hours from their load, with the paused weeks, and This project by project", async () => {
    const board = await loadBoard(network, plan, { scope: 'two' })
    const me = board.snapshot.profiles[0].id
    await renderRoadmap(board)
    const now = cells(me)
    const thisWeek = now.find((c) => c.week === TODAY_WEEK)
    const nextWeek = now.find((c) => c.week === TODAY_WEEK + 1)
    // All projects: One's 1 h a week from the cache's span, which the
    // Roadmap of Two does not show, and Two's 1.5 h from its row
    expect(thisWeek?.hours).toBe('2.5')
    const capacity = Number(
      document
        .querySelector(`[data-res-row="${me}"] [data-res-plannable]`)
        ?.getAttribute('data-res-plannable'),
    )
    const pct = String(Math.round((2.5 / capacity) * 100))
    expect(thisWeek?.pct).toBe(pct)
    expect(thisWeek?.text).toBe(`${pct}%`)
    // the paused task's week wears the mark and says so, with no hours
    expect(nextWeek?.paused).toBe(true)
    expect(nextWeek?.label).toContain('includes paused work')
    expect(thisWeek?.paused).toBe(false)
    // This project keeps Two's work alone, by each span's project
    const scope = document.querySelector<HTMLElement>('[data-strip-scope] button:nth-child(2)')
    await act(async () => scope?.click())
    expect(cells(me).find((c) => c.week === TODAY_WEEK)?.hours).toBe('1.5')
    expect(cells(me).find((c) => c.week === TODAY_WEEK + 1)?.paused).toBe(true)
  })

  it('shows "…" while a load is on its way and unknown where it cannot be read, never a figure', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    const me = board.snapshot.profiles[0].id
    board.server.holdLoads = true
    await renderRoadmap(board)
    const waiting = cells(me)
    expect(waiting.length).toBeGreaterThan(0)
    for (const cell of waiting) {
      expect(cell.waiting).toBe(true)
      expect(cell.text).toBe('…')
      expect(cell.label).toContain('Loading workload')
      expect(cell.pct).toBeUndefined()
    }
    // past the reader's bounds: unknown, with no percentage, hours, heat
    // or paused mark; a version that showed 0% fails here
    board.server.holdLoads = false
    board.server.unavailable = [me]
    await board.answer()
    const unknown = cells(me)
    for (const cell of unknown) {
      expect(cell.unknown).toBe(true)
      expect(cell.text).toBe('unknown')
      expect(cell.text).not.toMatch(/\d/)
      expect(cell.hours).toBeUndefined()
      expect(cell.pct).toBeUndefined()
      expect(cell.paused).toBe(false)
      expect(cell.label).toContain('workload unknown')
    }
    // and a readable load shows its figures again
    board.server.unavailable = []
    await board.answer()
    expect(cells(me).find((c) => c.week === TODAY_WEEK)?.text).toMatch(/^\d+%$/)
  })

  it('reads unknown, never a figure, where the owner-load call failed', async () => {
    const board = await loadBoard(network, plan, { scope: 'plan' })
    const me = board.snapshot.profiles[0].id
    board.server.failLoads = new Error('down')
    await renderRoadmap(board)
    const failed = cells(me)
    expect(failed.length).toBeGreaterThan(0)
    for (const cell of failed) {
      expect(cell.unknown).toBe(true)
      expect(cell.waiting).toBe(false)
      expect(cell.text).toBe('unknown')
      expect(cell.hours).toBeUndefined()
      expect(cell.pct).toBeUndefined()
      expect(cell.label).toContain('workload unknown')
    }
  })

  it("moves only the dragged task's weeks while its bar is dragged", async () => {
    const board = await loadBoard(network, twoPeople())
    const me = board.snapshot.profiles[0].id
    await renderRoadmap(board)
    const hoursOf = (id: string) =>
      Object.fromEntries(cells(id).map((c) => [c.week, Number(c.hours)]))
    const mine = hoursOf(me)
    const theirs = hoursOf(OTHER)
    expect(mine[TODAY_WEEK]).toBe(4)
    expect(mine[TODAY_WEEK + 1]).toBe(0)
    expect(theirs[TODAY_WEEK]).toBe(4)
    // drag the person's own bar one week later, and hold it there
    const handle = board.P.viewTask('roadmap', 'mine')?.id
    const bar = document.querySelector<HTMLElement>(`[data-bar="${handle}"]`)
    if (!bar) throw new Error('no bar')
    const weekW = Number.parseFloat(
      document
        .querySelector<HTMLElement>('[data-split-strip]')
        ?.style.getPropertyValue('--res-week') ?? '',
    )
    expect(weekW).toBeGreaterThan(0)
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1 })
    await act(async () => bar.dispatchEvent(pointer('pointerdown', 100)))
    await act(async () => bar.dispatchEvent(pointer('pointermove', 100 + weekW)))
    // the dragged task's two weeks change, and nothing else of anyone's
    const dragged = hoursOf(me)
    expect(dragged[TODAY_WEEK]).toBe(0)
    expect(dragged[TODAY_WEEK + 1]).toBe(4)
    for (const week of Object.keys(mine).map(Number))
      if (week !== TODAY_WEEK && week !== TODAY_WEEK + 1) expect(dragged[week]).toBe(mine[week])
    expect(hoursOf(OTHER)).toEqual(theirs)
  })

  it('keeps an owner the workspace does not hold, loading and then named, with hours and no percentage while their capacity is unknown', async () => {
    // the store repaints the faces an answer brings in the next frame
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0))
    const board = await loadBoard(network, twoPeople())
    // the store holds nobody but the signed-in person, and Other's face is
    // held back
    board.server.people.hold = true
    await board.deliver()
    await renderRoadmap(board)
    await act(async () => await new Promise((r) => setTimeout(r, 40)))
    const row = () => document.querySelector<HTMLElement>(`[data-res-row="${OTHER}"]`)
    // listed, never dropped, named as loading, with a plain square
    expect(row()).not.toBeNull()
    expect(row()?.querySelector('.rs-person-name')?.textContent).toBe('Loading…')
    expect(row()?.querySelector('[data-avatar-state="loading"]')).not.toBeNull()
    // capacity unknown: hours with no percentage, no over-capacity tone
    const week = cells(OTHER).find((c) => c.week === TODAY_WEEK)
    expect(week?.hours).toBe('4')
    expect(week?.pct).toBeUndefined()
    expect(week?.text).toBe('4 h')
    expect(week?.label).toContain('Capacity unknown')
    expect(row()?.querySelector('[data-tone="over"], [data-tone="near"]')).toBeNull()
    expect(row()?.dataset.resCapacityUnknown).toBe('true')
    // the answer names them and gives their hours, so the percentage shows
    board.server.people.hold = false
    await board.answer()
    await act(async () => await new Promise((r) => setTimeout(r, 40)))
    expect(row()?.querySelector('.rs-person-name')?.textContent).toBe('Other')
    const named = cells(OTHER).find((c) => c.week === TODAY_WEEK)
    expect(named?.pct).toBeDefined()
    expect(named?.label).not.toContain('Capacity unknown')
  })

  it("shows an agent's hours, not a percentage", async () => {
    const board = await loadBoard(network, twoPeople('agent'))
    await renderRoadmap(board)
    const agent = cells(OTHER)
    const thisWeek = agent.find((c) => c.week === TODAY_WEEK)
    expect(thisWeek?.text).toBe('4 h')
    expect(thisWeek?.hours).toBe('4')
    expect(thisWeek?.pct).toBeUndefined()
    for (const cell of agent) expect(cell.text).not.toContain('%')
    // the person beside it reads a percentage of their week
    expect(cells(board.snapshot.profiles[0].id).find((c) => c.week === TODAY_WEEK)?.text).toMatch(
      /^\d+%$/,
    )
  })

  it('leaves only a week without load blank, and shows paused work as a line even with no figure', async () => {
    // the store repaints the faces an answer brings in the next frame
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0))
    // a person and an agent, each with 4 hours this week and a paused task
    // two weeks on
    const board = await loadBoard(network, (snap) => {
      other(snap, 'agent')
      const now = { remaining_hours: 4, start_week: week(0), end_week: week(0) }
      const paused = { paused: true, start_week: week(2), end_week: week(2) }
      const slight = { remaining_hours: 0.08, start_week: week(3), end_week: week(4) }
      snap.issues.push({ ...taskRow(snap, 'mine', 'todo', 1), ...now })
      snap.issues.push({ ...taskRow(snap, 'mine-slight', 'todo', 5), ...slight })
      snap.issues.push({ ...taskRow(snap, 'mine-paused', 'todo', 2), ...paused })
      snap.issues.push({ ...taskRow(snap, 'theirs', 'todo', 3), assignee_id: OTHER, ...now })
      snap.issues.push({
        ...taskRow(snap, 'theirs-paused', 'todo', 4),
        assignee_id: OTHER,
        ...paused,
      })
    })
    await renderRoadmap(board)
    await act(async () => await new Promise((r) => setTimeout(r, 40)))
    expect(document.querySelector(`[data-res-row="${OTHER}"] .rs-person-name`)?.textContent).toBe(
      'Agent',
    )
    const at = (id: string, n: number) => {
      const cell = cells(id).find((c) => c.week === TODAY_WEEK + n)
      if (!cell) throw new Error(`no week ${n} for ${id}`)
      return { text: cell.text, line: cell.line, label: cell.label }
    }
    const me = board.snapshot.profiles[0].id
    expect(at(me, 0)).toMatchObject({ text: expect.stringMatching(/^\d+%$/), line: true })
    expect(at(me, 1)).toMatchObject({ text: '', line: false, label: expect.stringMatching(/0%$/) })
    expect(at(me, 2)).toMatchObject({ text: '', line: true })
    // 0.04 of 32 hours is work, though it rounds to 0% and to 0 hours
    expect(at(me, 3)).toMatchObject({
      text: '0%',
      line: true,
      label: expect.stringMatching(/, under 0\.1 \/ \d+ h, 0%$/),
    })
    // an agent's hours stand alone, and its paused week keeps its line too
    expect(at(OTHER, 0)).toMatchObject({ text: '4 h', line: false })
    expect(at(OTHER, 1)).toMatchObject({
      text: '',
      line: false,
      label: expect.stringMatching(/0 h$/),
    })
    expect(at(OTHER, 2)).toMatchObject({ text: '', line: true })
  })

  it("reads a guest's people one call each, the 50 with the most rows, and the rest as unknown", async () => {
    // 51 people with work on the Roadmap; the last owns one row, every
    // other two
    const board = await loadBoard(network, (snap) => {
      snap.profiles[0].org_role = 'guest'
      const base = snap.profiles[0]
      // a guest sees the project they hold a grant on
      snap.access.push({ project_id: snap.projects[0].id, profile_id: base.id, level: 'user' })
      let num = 0
      for (let i = 1; i <= 51; i++) {
        const id = `person-${String(i).padStart(2, '0')}`
        snap.profiles.push({
          ...base,
          id,
          auth_user_id: undefined,
          name: `Person ${i}`,
          org_role: 'user',
        })
        for (let n = 0; n < (i === 51 ? 1 : 2); n++)
          snap.issues.push({
            ...taskRow(snap, `${id}-${n}`, 'todo', ++num),
            assignee_id: id,
            remaining_hours: 4,
            start_week: week(0),
            end_week: week(0),
          })
      }
    })
    await renderRoadmap(board)
    const calls = [...board.server.loads].map((call) => call.args.owner_ids)
    // one owner a call, at most GUEST_CALLS of them
    expect(calls.every((owners) => owners.length === 1)).toBe(true)
    expect(calls.length).toBe(50)
    const last = cells('person-51')
    expect(last.length).toBeGreaterThan(0)
    for (const cell of last) {
      expect(cell.unknown).toBe(true)
      expect(cell.text).not.toMatch(/\d/)
    }
    expect(cells('person-01').find((c) => c.week === TODAY_WEEK)?.unknown).toBe(false)
  })

  it("counts a task only a stopped Board holds at its owner's load now, and not once it is Done", async () => {
    // two-1, of high priority, this week alone, which the Roadmap's filter
    // leaves out
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { priority: 'high', start_week: week(0), end_week: week(0) })
      },
      { scope: 'plan' },
    )
    const me = board.snapshot.profiles[0].id
    // the Board's answer holds two-1 at 3 hours; the Roadmap takes its
    // place, which stops the Board's read and keeps its rows
    await board.render(root)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(board.card('two-1')).not.toBeNull()
    board.P.roadmapContext(true, false)
    await renderRoadmap(board, {
      filters: { ...ROW, priority: 'medium' },
      focusPlan: {
        id: 'QN-1',
        n: 1,
        key: 'QN-1',
        uuid: 'one-1',
        project: board.snapshot.projects[0].id,
        start: TODAY_WEEK,
        end: TODAY_WEEK + 1,
      },
    })
    await act(async () => {})
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(3)
    expect(board.P.viewTask('roadmap', 'two-1')).toBeUndefined()
    const thisWeek = () => cells(me).find((c) => c.week === TODAY_WEEK)?.hours
    const panel = () => document.querySelector('[data-plan-card]')?.textContent ?? ''
    expect(thisWeek()).toBe('4')
    expect(panel()).toMatch(/Two\s*3h/)
    // someone gives two-1 28 hours, and its owner's load answers so, while
    // the stopped Board's row still says 3
    const two = board.snapshot.issues[1]
    two.remaining_hours = 28
    await board.answer()
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(3)
    expect(thisWeek()).toBe('29')
    expect(panel()).toMatch(/Two\s*28h/)
    // and once it is Done its load has no span of it, so it counts no more
    two.status = 'done'
    await board.answer()
    expect(thisWeek()).toBe('1')
    expect(panel()).not.toMatch(/Two\s*\d/)
  })

  it("counts a stopped Board's row of a task at the hours the person's own write gives it until the write is answered", async () => {
    // two-1, of high priority, this week alone, which the Roadmap's filter
    // leaves out
    const board = await loadBoard(
      network,
      (snap) => {
        plan(snap)
        Object.assign(snap.issues[1], { priority: 'high', start_week: week(0), end_week: week(0) })
      },
      { scope: 'plan' },
    )
    const me = board.snapshot.profiles[0].id
    const org = board.snapshot.orgs[0].id
    const two = board.snapshot.issues[1]
    await board.render(root)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(3)
    // its window over the Board shows it from the window's own read
    let windowRead: ((value: unknown) => void) | null = null
    const inner = network.onUpdate.getMockImplementation()
    network.onUpdate.mockImplementation((ref, args, next, fail) => {
      if (getFunctionName(ref) !== 'taskWindow:task') return inner?.(ref, args, next, fail)
      windowRead = next
      return () => {}
    })
    /** Delivers the window's own answer of two-1 as the server holds it. */
    const windowShows = () =>
      act(async () => {
        windowRead?.({
          state: 'ok',
          task: { ...two, description: '' },
          level: 'lead',
          labels: [],
          follow: null,
          parent: null,
          subtasks: { rows: [], complete: true },
        })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    await act(async () => board.P.watchComments('two-1', org))
    await windowShows()
    const handle = board.P.taskDetail('two-1')?.view?.id
    if (!handle) throw new Error('the window shows no two-1 from its answer')
    // its Remaining goes from 3 to 28 hours, and the server's answer waits
    let answerWrite: (value: unknown) => void = () => {}
    const writes = network.mutation.getMockImplementation()
    network.mutation.mockImplementation((ref, ...rest) =>
      getFunctionName(ref) === 'issues:update'
        ? new Promise((resolve) => {
            answerWrite = resolve
          })
        : writes?.(ref, ...rest),
    )
    await act(async () => {
      void board.P.updateIssue(handle, { remaining: 28 })
    })
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(28)
    // the Roadmap takes the Board's place behind the window, which stops the
    // Board's read and keeps its rows
    await act(async () => board.P.roadmapContext(true, true))
    await renderRoadmap(board, {
      filters: { ...ROW, priority: 'medium' },
      focusPlan: {
        id: 'QN-1',
        n: 1,
        key: 'QN-1',
        uuid: 'one-1',
        project: board.snapshot.projects[0].id,
        start: TODAY_WEEK,
        end: TODAY_WEEK + 1,
      },
    })
    // the store paints an answer that arrives while a painted write waits in
    // a task of its own (store/planner.ts owe), and the Roadmap's answer
    // asks for the owners' loads, so a step lets a few such tasks run
    const settle = async () => {
      for (let turn = 0; turn < 3; turn++)
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    }
    await settle()
    expect(board.P.viewTask('roadmap', 'two-1')).toBeUndefined()
    const thisWeek = () => cells(me).find((c) => c.week === TODAY_WEEK)?.hours
    const panel = () => document.querySelector('[data-plan-card]')?.textContent ?? ''
    // two-1 once in the person's work, at the hours the store holds for it
    const twoOne = () =>
      (board.P.ownerItems(org, me) ?? []).filter((i) => i.uuid === 'two-1').map((i) => i.remaining)
    // the stopped Board's row carries the waiting write, so this week holds
    // one-1's 1 hour and two-1's 28, where the cache's span still says 3
    expect(thisWeek()).toBe('29')
    expect(panel()).toMatch(/Two\s*28h/)
    expect(twoOne()).toEqual([28])
    // the server saved it, and the cache's span says so before the answer,
    // yet the hours count once
    two.remaining_hours = 28
    await board.answer()
    await settle()
    expect(thisWeek()).toBe('29')
    expect(twoOne()).toEqual([28])
    /** Answers the waiting write, and answers whether a write still waits
        and two-1's hours in the person's work the moment it settles, before
        anything renders again. */
    const answered = async () => {
      let seen: { busy: boolean; hours: number[] } | null = null
      await act(async () => {
        answerWrite(null)
        for (let tick = 0; tick < 20 && board.P.roadmapUndo.busy; tick++) await Promise.resolve()
        seen = { busy: board.P.roadmapUndo.busy, hours: twoOne() }
      })
      return seen
    }
    // once the answer lands, the Board's row keeps its paint until the Board
    // reads again, and the cache's span alone counts
    expect(await answered()).toEqual({ busy: false, hours: [28] })
    await settle()
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(28)
    expect(twoOne()).toEqual([28])
    expect(thisWeek()).toBe('29')
    // so someone else's change counts at once, past the Board's painted row
    two.remaining_hours = 10
    await board.answer()
    await settle()
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(28)
    expect(thisWeek()).toBe('11')
    expect(panel()).toMatch(/Two\s*10h/)
    expect(twoOne()).toEqual([10])
    // a write sent while the Board's read is stopped counts at once too
    await windowShows()
    await act(async () => {
      void board.P.updateIssue(handle, { remaining: 20 })
    })
    expect(board.P.viewTask('board:desktop', 'two-1')?.remaining).toBe(20)
    expect(thisWeek()).toBe('21')
    expect(twoOne()).toEqual([20])
    // its answer ends the stand-in in the same task, with nothing delivered
    // since the write went, so two-1 counts once, from the cache's span, which
    // here has not heard of the write yet
    two.remaining_hours = 20
    expect(await answered()).toEqual({ busy: false, hours: [10] })
    await board.answer()
    await settle()
    expect(thisWeek()).toBe('21')
    expect(twoOne()).toEqual([20])
  })
})
