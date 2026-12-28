// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_QUERY } from '../lib/useMobile'
import type { Snapshot } from '../store/plannerFixture.setup'
import { NAV_UNCHECKED, projectNavStandIn } from '../store/projectNavStandIn.setup'
import { BOARD_TEST_TIMEOUT, loadBoard, taskRow } from './boardFixture.setup'

/* Where New task shows: only where the screen names the one sub-project a
   task goes in, and then on that sub-project. The desktop Board's status
   columns, a sub-project heading's +, the empty Board and Overview, the
   phone header and the phone Roadmap's schedule, on the real store over
   the views' stand-ins. Everyday values: a top-level project with one or
   three sub-projects. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
// the live double of the store that loaded last, whose project cache reads
// a case can leave to the client's onUpdate
const double = vi.hoisted(() => ({
  live: null as null | { forceProjectNav(force: 'client' | null): void },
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
// whether the layout is the phone's
let phone = false

beforeEach(() => {
  phone = false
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
    vi.fn((query: string) => ({
      matches: phone && query === MOBILE_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0),
  )
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Element.prototype.scrollTo = () => {}
  Element.prototype.getAnimations = () => []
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
  // the double outlives the store, so the next load answers its project
  // cache reads itself again
  double.live?.forceProjectNav(null)
})

/** A fresh root for the next load of a case that loads several times. */
async function remount() {
  await act(async () => root.unmount())
  root = createRoot(container)
}

/** Plan, a top-level project over `subs` sub-projects, One (the fixture's),
    Two and Three, each with a To Do task of medium priority unless `empty`.
    The person leads them all, or with `readOnly` views Plan, and so its
    sub-projects, only. */
const plan =
  (subs: 1 | 3, { empty = false, readOnly = false } = {}) =>
  (snap: Snapshot) => {
    const base = snap.projects[0]
    Object.assign(base, { id: 'one', parent_id: 'plan', name: 'One' })
    snap.projects.push(
      {
        ...base,
        id: 'plan',
        type: 'meta',
        key: 'PLAN',
        num: 2,
        name: 'Plan',
        parent_id: undefined,
      },
      ...(subs === 3
        ? [
            { ...base, id: 'two', key: 'TWO', num: 3, name: 'Two' },
            { ...base, id: 'three', key: 'THREE', num: 4, name: 'Three' },
          ]
        : []),
    )
    if (!empty)
      for (const [n, project] of ['one', 'two', 'three'].slice(0, subs).entries())
        snap.issues.push({ ...taskRow(snap, `t${n + 1}`, 'todo', n + 1), project_id: project })
    if (readOnly) {
      snap.profiles[0].org_role = 'user'
      for (const project of snap.projects) project.lead_id = undefined
      snap.access = [{ project_id: 'plan', profile_id: snap.profiles[0].id, level: 'viewer' }]
    }
  }

const statusAdds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-status-add]')].map((b) => b.dataset.statusAdd)
const headingAdds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-lane-add]')]
    .map((b) => b.dataset.laneAdd)
    .sort()
const message = () =>
  document.querySelector('[data-empty-state] [data-empty-state-title]')?.textContent ?? null
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  )
const click = (element: Element | null | undefined) =>
  act(async () => (element as HTMLElement | null)?.click())

describe("the desktop Board's New task", { timeout: BOARD_TEST_TIMEOUT }, () => {
  it("offers each status column's + over one sub-project once the answer names it, creating there in the column's status", async () => {
    for (const metaViz of ['swimlanes', 'assignees', 'pool']) {
      const board = await loadBoard(network, plan(1), { scope: 'plan', metaViz })
      board.server.hold = true
      await board.render(root)
      // must fail for a + that names a place before the answer says it
      expect(statusAdds(), metaViz).toEqual([])
      board.server.hold = false
      await board.answer()
      expect(statusAdds(), metaViz).toEqual(['backlog', 'todo', 'progress', 'review', 'done'])
      await click(document.querySelector('[data-status-add="todo"]'))
      expect(board.actions.newIssue, metaViz).toHaveBeenLastCalledWith({
        status: 'todo',
        project: 'one',
      })
      await remount()
    }
  })

  it('offers no status column + over several sub-projects, even where a filter leaves one lane, and a + on each sub-project heading in the layouts that head them', async () => {
    for (const [metaViz, heads] of [
      ['swimlanes', ['one', 'three', 'two']],
      ['sideboards', ['one', 'three', 'two']],
      ['pool', []],
      ['assignees', []],
    ] as const) {
      const board = await loadBoard(network, plan(3), { scope: 'plan', metaViz })
      await board.render(root)
      expect(document.querySelectorAll('[data-card]'), metaViz).toHaveLength(3)
      expect(statusAdds(), metaViz).toEqual([])
      expect(headingAdds(), metaViz).toEqual(heads)
      if (heads.length) {
        await click(document.querySelector('[data-lane-add="two"]'))
        expect(board.actions.newIssue, metaViz).toHaveBeenLastCalledWith({ project: 'two' })
      }
      await remount()
    }
    // One's task alone is high priority, so the filter leaves One's lane
    const board = await loadBoard(
      network,
      (snap) => {
        plan(3)(snap)
        snap.issues[0].priority = 'high'
      },
      { scope: 'plan', metaViz: 'swimlanes' },
    )
    await board.render(root)
    await board.filter({ priority: 'high' })
    await board.answer()
    expect(headingAdds()).toEqual(['one'])
    // must fail for a count taken from the lanes on screen
    expect(statusAdds()).toEqual([])
  })

  it('creates the first task in the open sub-project and chosen status even without an assignee lane', async () => {
    const board = await loadBoard(network, plan(3, { empty: true }), {
      scope: 'two',
      metaViz: 'assignees',
    })
    await board.render(root)
    expect(statusAdds()).toEqual(['backlog', 'todo', 'progress', 'review', 'done'])
    expect(document.querySelector('[data-lane]')).toBeNull()
    await click(document.querySelector('[data-status-add="review"]'))
    expect(board.actions.newIssue).toHaveBeenLastCalledWith({ project: 'two', status: 'review' })
  })

  it('offers New task on an empty project with one sub-project and heads every one of several where the layout heads them', async () => {
    const one = await loadBoard(network, plan(1, { empty: true }), { scope: 'plan' })
    await one.render(root)
    expect(message()).toBe('No tasks yet')
    await click(button('New task'))
    expect(one.actions.newIssue).toHaveBeenLastCalledWith({ project: 'one' })
    await remount()
    for (const metaViz of ['swimlanes', 'sideboards']) {
      await (await loadBoard(network, plan(3, { empty: true }), { scope: 'plan', metaViz })).render(
        root,
      )
      // must fail for the note in place of the headings
      expect(message(), metaViz).toBeNull()
      expect(headingAdds(), metaViz).toEqual(['one', 'three', 'two'])
      expect(statusAdds(), metaViz).toEqual([])
      await remount()
    }
    for (const metaViz of ['pool', 'assignees']) {
      await (await loadBoard(network, plan(3, { empty: true }), { scope: 'plan', metaViz })).render(
        root,
      )
      expect(message(), metaViz).toBe('No tasks yet')
      expect(document.querySelector('[data-empty-state]')?.textContent, metaViz).toContain(
        'Open a sub-project to add tasks.',
      )
      expect(button('New task'), metaViz).toBeUndefined()
      await remount()
    }
  })

  it('offers no New task, and points nowhere to add tasks, to a person who may only view the sub-projects', async () => {
    await (await loadBoard(network, plan(1, { readOnly: true }), { scope: 'plan' })).render(root)
    expect(document.querySelectorAll('[data-card]')).toHaveLength(1)
    expect(statusAdds()).toEqual([])
    expect(headingAdds()).toEqual([])
    await remount()
    await (
      await loadBoard(network, plan(1, { empty: true, readOnly: true }), { scope: 'plan' })
    ).render(root)
    expect(message()).toBe('No tasks yet')
    expect(button('New task')).toBeUndefined()
    await remount()
    await (
      await loadBoard(network, plan(3, { empty: true, readOnly: true }), { scope: 'two' })
    ).render(root)
    expect(document.querySelectorAll('[data-status-count]')).toHaveLength(5)
    expect(statusAdds()).toEqual([])
    expect(button('New task')).toBeUndefined()
    await remount()
    await (
      await loadBoard(network, plan(3, { empty: true, readOnly: true }), {
        scope: 'plan',
        metaViz: 'pool',
      })
    ).render(root)
    expect(message()).toBe('No tasks yet')
    // must fail for a hint that sends a viewer to add tasks
    expect(document.querySelector('[data-empty-state]')?.textContent).toBe('No tasks yet')
  })

  it('offers no New task in My view, whose lanes and boards name top-level projects', async () => {
    for (const metaViz of ['swimlanes', 'sideboards']) {
      await (await loadBoard(network, plan(3), { scope: 'mine', metaViz })).render(root)
      // Plan's heading shows, which the person may write in
      expect(document.querySelector('[data-lane-open="plan"]'), metaViz).not.toBeNull()
      expect(headingAdds(), metaViz).toEqual([])
      expect(statusAdds(), metaViz).toEqual([])
      await remount()
    }
  })
})

describe("the empty Overview's New task", { timeout: BOARD_TEST_TIMEOUT }, () => {
  /** Renders the Overview of Plan, loaded with `prepare`, its Needs
      attention read failing, after `before` has its way with the loaded
      Board's reads. */
  async function overview(
    prepare: (snap: Snapshot) => void,
    before: (board: Awaited<ReturnType<typeof loadBoard>>) => void = () => {},
  ) {
    const board = await loadBoard(network, prepare, { scope: 'plan' })
    before(board)
    board.server.overview.fail = new Error('the Needs attention read fails')
    board.server.overview.failing = (query) => query === 'needs'
    const { Overview } = await import('./Overview')
    const actions = {
      setScope: vi.fn(),
      setView: vi.fn(),
      showBoardOf: vi.fn(),
      openIssue: vi.fn(),
      newIssue: vi.fn(),
      newProject: vi.fn(),
      newMilestone: vi.fn(),
      editMilestone: vi.fn(),
    }
    await board.renderView(root, (info) => <Overview info={info} actions={actions} />)
    await board.answer()
    return actions
  }

  it('offers New task in a project of one sub-project, and lists several to open in its place from the summary alone', async () => {
    const one = await overview(plan(1, { empty: true }))
    expect(message()).toBe('No tasks yet')
    await click(button('New task'))
    expect(one.newIssue).toHaveBeenLastCalledWith({ project: 'one' })
    await remount()
    const several = await overview(plan(3, { empty: true }))
    expect(message()).toBe('No tasks yet')
    expect(document.querySelector('[data-empty-state]')?.textContent).toContain(
      'Open a sub-project to add tasks.',
    )
    expect(button('New task')).toBeUndefined()
    const choices = [...document.querySelectorAll<HTMLElement>('[data-ov-choice]')]
    expect(choices.map((c) => c.dataset.ovChoice).sort()).toEqual(['one', 'three', 'two'])
    await click(document.querySelector('[data-ov-choice="two"]'))
    expect(several.showBoardOf).toHaveBeenLastCalledWith('two')
    await remount()
    // a person who may only view them gets the list, with no word of adding
    await overview(plan(3, { empty: true, readOnly: true }))
    expect(message()).toBe('No tasks yet')
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-ov-choice]')]
        .map((c) => c.dataset.ovChoice)
        .sort(),
    ).toEqual(['one', 'three', 'two'])
    expect(document.querySelector('[data-empty-state]')?.textContent).not.toContain(
      'Open a sub-project to add tasks.',
    )
    await remount()
    // and of 26 sub-projects, the first 25 and where the rest are
    await overview((snap) => {
      plan(3, { empty: true, readOnly: true })(snap)
      const base = snap.projects[0]
      for (let n = 0; n < 23; n++)
        snap.projects.push({ ...base, id: `sub-${n}`, key: `S${n}`, num: 10 + n, name: `Sub ${n}` })
    })
    expect(document.querySelectorAll('[data-ov-choice]')).toHaveLength(25)
    const said = document.querySelector('[data-empty-state]')?.textContent ?? ''
    expect(said).toContain('The sidebar lists the rest.')
    expect(said).not.toContain('Open a sub-project to add tasks.')
  })

  it('says that listed sub-projects load, and that some could not be loaded, with Try again, until they are', async () => {
    // the project cache's reads wait while `held` gathers them, and its
    // check of Two is refused until `checked`
    let held: (() => void)[] | null = []
    let checked = false
    await overview(plan(3, { empty: true }), (board) => {
      const inner = network.onUpdate.getMockImplementation()
      network.onUpdate.mockImplementation((ref, args, next, fail) => {
        if (getFunctionName(ref) !== 'projectNav:byIds') return inner?.(ref, args, next, fail)
        const answer = () => {
          const read = projectNavStandIn(
            board.snapshot,
            'projectNav:byIds',
            args as { ids: string[] },
          )
          next(
            checked
              ? read
              : {
                  rows: read.rows.filter((row) => row.id !== 'two'),
                  unchecked: [...read.unchecked, 'two'],
                  message: NAV_UNCHECKED,
                },
          )
        }
        if (held) held.push(answer)
        else answer()
        return () => {}
      })
      double.live?.forceProjectNav('client')
    })
    const choices = () =>
      [...document.querySelectorAll<HTMLElement>('[data-ov-choice]')]
        .map((c) => c.dataset.ovChoice)
        .sort()
    const said = () => document.querySelector('[data-empty-state]')?.textContent ?? ''
    // must fail for an empty list that does not say it is on its way
    expect(choices()).toEqual([])
    expect(said()).toContain('Loading sub-projects…')
    const waiting = held
    held = null
    await act(async () => {
      for (const answer of waiting) answer()
    })
    await vi.waitFor(() => expect(choices()).toEqual(['one', 'three']))
    // must fail for a list that shows itself as complete
    expect(said()).toContain('Some sub-projects could not be loaded.')
    expect(said()).not.toContain('Loading sub-projects…')
    checked = true
    await click(button('Try again'))
    await vi.waitFor(() => expect(choices()).toEqual(['one', 'three', 'two']))
    expect(said()).not.toContain('could not be loaded')
    expect(button('Try again')).toBeUndefined()
  })
})

describe("the phone's New task", { timeout: BOARD_TEST_TIMEOUT }, () => {
  it("offers the header's New task for the one sub-project it names, where the person may write", async () => {
    for (const [what, prepare, scope, names] of [
      ['a sub-project', plan(3), 'two', 'two'],
      ['a project of one sub-project', plan(1), 'plan', 'one'],
      ['a project of several sub-projects', plan(3), 'plan', null],
      ['My view', plan(1), 'mine', null],
      ['a sub-project the person only views', plan(1, { readOnly: true }), 'plan', null],
    ] as const) {
      const board = await loadBoard(network, prepare, { scope })
      const { MobileHeader } = await import('../components/MobileWorkspace')
      const newIssue = vi.fn()
      await board.renderView(root, (info) => (
        <MobileHeader
          scope={info.id}
          view="overview"
          inboxOpen={false}
          projectsOpen={false}
          syncOpen={false}
          actions={{ newIssue }}
        />
      ))
      await board.answer()
      // the row New task sits in shows
      expect(document.querySelector('.mobile-context-actions'), what).not.toBeNull()
      const add = document.querySelector<HTMLElement>('[data-mobile-new-task]')
      expect(add?.dataset.mobileNewTask ?? null, what).toBe(names)
      if (names) {
        await click(add)
        expect(newIssue, what).toHaveBeenLastCalledWith({ project: names })
      }
      await remount()
    }
  })

  it('says on the empty task list where to add a task only to a person who may write there', async () => {
    phone = true
    for (const [subs, readOnly, says] of [
      [3, false, 'No tasks hereOpen a sub-project to add tasks.'],
      [3, true, 'No tasks here'],
      [1, false, 'No tasks hereCreate a task to get started.'],
      [1, true, 'No tasks here'],
    ] as const) {
      await (
        await loadBoard(network, plan(subs, { empty: true, readOnly }), {
          scope: 'plan',
          phone: true,
        })
      ).render(root)
      expect(document.querySelector('[data-empty-state]')?.textContent, `${subs} ${readOnly}`).toBe(
        says,
      )
      await remount()
    }
  })

  it("offers the Roadmap schedule's New task over one sub-project only", async () => {
    phone = true
    for (const [subs, names] of [
      [1, 'one'],
      [3, null],
    ] as const) {
      const board = await loadBoard(network, plan(subs), { scope: 'plan' })
      const { Roadmap } = await import('./Roadmap')
      const { WorkspaceShell } = await import('../components/WorkspaceShell')
      const newIssue = vi.fn()
      const actions = new Proxy({ newIssue } as Record<string, () => void>, {
        get: (target, name: string) => target[name] ?? (() => {}),
      }) as never
      await board.renderView(root, (info) => (
        <WorkspaceShell header={null}>
          <Roadmap
            info={info}
            filters={{
              mine: false,
              assignees: [],
              priority: null,
              stale: false,
              focus: false,
              search: '',
            }}
            actions={actions}
            filterControls={() => null}
            focusPlan={null}
            revealTask={null}
            onFocusConsumed={() => {}}
          />
        </WorkspaceShell>
      ))
      await board.answer()
      await click(button('Task schedule'))
      // the schedule shows
      expect(document.querySelector('.mobile-roadmap-task-list'), String(subs)).not.toBeNull()
      expect(button('New task') !== undefined, String(subs)).toBe(names !== null)
      if (names) {
        await click(button('New task'))
        expect(newIssue).toHaveBeenLastCalledWith({ project: names })
      }
      await remount()
    }
  })
})
