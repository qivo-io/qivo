// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REVEAL_MS } from '../lib/reveal'
import { refParts } from '../lib/taskReference'
import type { Snapshot } from '../store/plannerFixture.setup'
import { BOARD_TEST_TIMEOUT, loadBoard, taskRow } from './boardFixture.setup'

/** The handle the Board names task `uuid` of the server's data by
    (P.handleNow). */
const handleOf = (
  board: {
    P: { handleNow(uuid: string, org: string, num: number): string }
    snapshot: { issues: { id: string; org_id: string; num: number }[] }
  },
  uuid: string,
) => {
  const row = board.snapshot.issues.find((t) => t.id === uuid)
  return row ? board.P.handleNow(row.id, row.org_id, row.num) : ''
}

/* A jump to the Board (Team sync, the Inbox, the task crumb, search)
   scrolls the task's card into the middle of the Board and rings it for a
   moment, mounting the card first when its cell still waits to mount it,
   also a card only the Board's answer brings, in a session that never
   asked for every task. */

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

let container: HTMLDivElement
let root: Root
// frames and slices, which the tests run themselves
let queue: (() => void)[]
let scrolled: ReturnType<typeof vi.fn>
// the task whose card the layout puts far down the Board
let far = ''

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
  queue = []
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1: { onmessage: (() => void) | null; close: () => void } = {
        onmessage: null,
        close: () => {},
      }
      port2 = { postMessage: () => queue.push(() => this.port1.onmessage?.()) }
    },
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    queue.push(() => callback(performance.now())),
  )
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('innerHeight', 400)
  // jsdom lays nothing out: the far card sits 5,000px down an 800px pane
  scrolled = vi.fn()
  // jsdom has no element scrollTo
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrolled })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(20_000)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const holds =
      !!far && (this.dataset.card === far || !!this.querySelector(`[data-card="${far}"]`))
    // the panes that scroll, the Board's and the phone list's, stay put
    const top = holds && !this.matches('[data-scroll], .mobile-task-list') ? 5000 : 0
    return { top, bottom: top + 100, left: 0, right: 200, height: 100, width: 200 } as DOMRect
  })
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.style.removeProperty('--app-scale')
  far = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
  vi.unstubAllGlobals()
})

/** Runs the queued frames and slices, until `done` or none are left. */
const run = async (done = () => false) => {
  while (queue.length && !done()) await act(async () => queue.shift()?.())
}
const card = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)

/* Plan, a parent project, over `count` sub-projects of 100 To Do tasks
   each: one swimlane per sub-project, and more cards than the Board mounts
   at once. Task 100 × n is the last card of lane n. */
const lanesOf = (count: number) => (snap: Snapshot) => {
  const base = snap.projects[0]
  snap.projects.push({ ...base, id: 'plan', type: 'meta', key: 'PLAN', num: 2, name: 'Plan' })
  for (let lane = 1; lane <= count; lane++) {
    const id = lane === 1 ? base.id : `sub${lane}`
    if (lane === 1) Object.assign(base, { parent_id: 'plan', name: 'Lane 01' })
    else
      snap.projects.push({
        ...base,
        id,
        key: `L${lane}`,
        num: lane + 2,
        name: `Lane ${String(lane).padStart(2, '0')}`,
        parent_id: 'plan',
      })
    for (let n = 1; n <= 100; n++) {
      const num = (lane - 1) * 100 + n
      snap.issues.push({ ...taskRow(snap, `t${num}`, 'todo', num), project_id: id })
    }
  }
}
/* Ten lanes; task 900 is the last card of lane 9. */
const lanes = lanesOf(10)

describe('a jump to the Board', { timeout: BOARD_TEST_TIMEOUT * 2 }, () => {
  it('centres an offscreen card in both directions on a scaled desktop', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push(taskRow(snap, 'target', 'todo', 1))
    })
    await board.render(root)
    const id = handleOf(board, 'target')
    const pane = container.querySelector<HTMLElement>('[data-scroll]')!
    const target = card(id)!.closest<HTMLElement>('.board-card')!
    document.body.style.setProperty('--app-scale', '0.8')
    vi.spyOn(pane, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(pane, 'scrollWidth', 'get').mockReturnValue(2000)
    pane.getBoundingClientRect = () => new DOMRect(200, 80, 800, 640)
    target.getBoundingClientRect = () => new DOMRect(1080, 880, 160, 80)
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    expect(scrolled).toHaveBeenCalledWith({ left: 700, top: 650, behavior: 'smooth' })
  })

  it('scrolls a Team sync jump to task 900 in lane 9 into view and rings its card', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan' })
    await board.render(root)
    const id = handleOf(board, 't900')
    expect(card(id)).toBeNull()
    far = id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await board.reveal(id)
    // the reveal's two frames, before the rest of the Board mounts
    await run(() => scrolled.mock.calls.length > 0)
    const target = card(id)?.closest('.board-card')
    expect(target?.hasAttribute('data-board-revealed')).toBe(true)
    // 5,000px down, put in the middle of the 800px pane, at once as it is far
    expect(scrolled).toHaveBeenCalledWith({ top: 5000 + 50 - 400, left: 0, behavior: 'instant' })
    expect(document.querySelector('[data-scroll]')?.getAttribute('data-board-mount')).toBe(
      'pending',
    )
    await act(async () => vi.advanceTimersByTime(REVEAL_MS))
    expect(target?.hasAttribute('data-board-revealed')).toBe(false)
  })

  it('keeps the ring while a task window makes the Board inert', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan' })
    await board.render(root)
    const id = handleOf(board, 't900')
    far = id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // the task window opens over the Board with the jump
    container.setAttribute('inert', '')
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    const target = card(id)?.closest('.board-card')
    await act(async () => vi.advanceTimersByTime(REVEAL_MS * 2))
    expect(target?.hasAttribute('data-board-revealed')).toBe(true)
    // closed: the ring shows for its time, then goes
    await act(async () => container.removeAttribute('inert'))
    await act(async () => vi.advanceTimersByTime(REVEAL_MS - 100))
    expect(target?.hasAttribute('data-board-revealed')).toBe(true)
    await act(async () => vi.advanceTimersByTime(200))
    expect(target?.hasAttribute('data-board-revealed')).toBe(false)
  })

  it('does not hold the ring for another task window opened after the first closed', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan' })
    await board.render(root)
    const id = handleOf(board, 't900')
    far = id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    container.setAttribute('inert', '')
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    const target = card(id)?.closest('.board-card')
    await act(async () => container.removeAttribute('inert'))
    // another task's window opens a moment later
    await act(async () => vi.advanceTimersByTime(500))
    await act(async () => container.setAttribute('inert', ''))
    await act(async () => vi.advanceTimersByTime(REVEAL_MS))
    expect(target?.hasAttribute('data-board-revealed')).toBe(false)
  })

  it('does not hold a ring that starts at once for a task window opened after it', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan', phone: true })
    await board.render(root)
    const id = handleOf(board, 't900')
    far = id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // the crumb closed the window and reveals the row
    await board.reveal(id, true)
    await run(() => scrolled.mock.calls.length > 0)
    expect(card(id)?.hasAttribute('data-board-revealed')).toBe(true)
    // another task's window opens a moment later
    await act(async () => vi.advanceTimersByTime(500))
    await act(async () => container.setAttribute('inert', ''))
    await act(async () => vi.advanceTimersByTime(REVEAL_MS))
    expect(document.querySelector('[data-board-revealed]')).toBeNull()
  })

  it("rings the task's new card when a change in its window moved it", async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan' })
    await board.render(root)
    const id = handleOf(board, 't900')
    far = id
    container.setAttribute('inert', '')
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    const first = card(id)?.closest('.board-card')
    expect(first?.hasAttribute('data-board-revealed')).toBe(true)
    // the window moves the task to In Progress, a card in another cell
    const row = board.snapshot.issues.find((issue) => issue.id === 't900')
    if (!row) throw new Error('missing the task')
    row.status = 'progress'
    await board.deliver()
    await act(async () => container.removeAttribute('inert'))
    const moved = card(id)?.closest('.board-card')
    expect(moved).not.toBe(first)
    expect(moved?.closest('[data-status]')?.getAttribute('data-status')).toBe('progress')
    expect(moved?.hasAttribute('data-board-revealed')).toBe(true)
    // and the Board scrolls to it
    expect(scrolled.mock.calls.at(-1)?.[0]).toMatchObject({ behavior: 'instant' })
    expect(scrolled.mock.calls.length).toBeGreaterThan(1)
  })

  it('reveals the parent heading from a project link without a confirmed number', async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push(taskRow(snap, 'other', 'todo', 1), taskRow(snap, 'parent', 'todo', 2), {
        ...taskRow(snap, 'child', 'todo', 3),
        parent_id: 'parent',
      })
    })
    await board.render(root)
    const pending = board.P.openTask('parent', board.snapshot.orgs[0].id, null)
    await board.reveal(pending)
    await run()
    const heading = document.querySelector('[data-parent-heading="QN-2"]')
    expect(heading?.closest('.board-card')?.hasAttribute('data-board-revealed')).toBe(true)
    expect(card('QN-1')?.closest('.board-card')?.hasAttribute('data-board-revealed')).toBe(false)
  })

  it('reveals the saved task on the phone when the project link had no confirmed number', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        snap.issues.push(taskRow(snap, 'other', 'todo', 1), taskRow(snap, 'new', 'todo', 2))
      },
      { phone: true },
    )
    await board.render(root)
    await board.reveal(board.P.openTask('new', board.snapshot.orgs[0].id, null), true)
    await run()
    expect(card('QN-2')?.hasAttribute('data-board-revealed')).toBe(true)
    expect(card('QN-1')?.hasAttribute('data-board-revealed')).toBe(false)
  })

  it('keeps the phone highlight on a new task when another task takes its number', async () => {
    const board = await loadBoard(
      network,
      (snap) => {
        snap.orgs[0].next_issue_num = 3
      },
      { phone: true },
    )
    await board.render(root)
    const { snapshot, P } = board
    let created: string | undefined
    await act(async () => {
      const open = P.addIssue({ project: snapshot.projects[0].id, title: 'Build the mast' })
      created = refParts(open)?.uuid
    })
    if (!created) throw new Error('Missing new task ID')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await board.reveal(P.openTask(created, snapshot.orgs[0].id, null), true)
    await run()
    expect(card('QN-4')?.hasAttribute('data-board-revealed')).toBe(true)
    snapshot.issues.push(taskRow(snapshot, 'other', 'backlog', 4))
    await board.answer()
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(card('QN-4')?.textContent).toContain('Task other')
    expect(card('QN-4')?.hasAttribute('data-board-revealed')).toBe(false)
    expect(document.querySelector('[data-board-revealed]')?.textContent).toContain('Build the mast')
  })

  it('rings the row on the phone task list', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan', phone: true })
    await board.render(root)
    const id = handleOf(board, 't900')
    far = id
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    expect(card(id)?.hasAttribute('data-board-revealed')).toBe(true)
    expect(scrolled).toHaveBeenCalledWith({ top: 5000 + 50 - 400, left: 0, behavior: 'instant' })
  })

  it("scrolls a near card smoothly and rings only the subtask's card inside its parent's", async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push(
        taskRow(snap, 'parent', 'todo', 1),
        { ...taskRow(snap, 'a', 'todo', 2), parent_id: 'parent' },
        { ...taskRow(snap, 'b', 'todo', 3), parent_id: 'parent' },
      )
    })
    await board.render(root)
    const id = handleOf(board, 'b')
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    const ringed = document.querySelectorAll('[data-board-revealed]')
    expect(ringed).toHaveLength(1)
    expect(ringed[0]).toBe(card(id)?.closest('[data-child-row]'))
    expect(scrolled).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'smooth' })
  })

  it('rings the card of a task picked in Search that only the answer brings, with no ask', async () => {
    // three lanes of 100 open tasks, within the design size of a project
    const board = await loadBoard(network, lanesOf(3), { scope: 'plan' })
    await board.render(root)
    const row = board.snapshot.issues.find((issue) => issue.id === 't300')
    if (!row) throw new Error('missing the task')
    // Search opens a task the workspace does not hold by a reference, and
    // App reveals the handle the Board's card carries
    const opened = board.P.openTask(row.id, row.org_id, row.num)
    const id = board.P.handleOfOpen(opened)
    expect(id).not.toBe(opened)
    far = id
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await board.reveal(id)
    await run(() => scrolled.mock.calls.length > 0)
    expect(card(id)?.closest('.board-card')?.hasAttribute('data-board-revealed')).toBe(true)
    expect(scrolled).toHaveBeenCalledWith({ top: 5000 + 50 - 400, left: 0, behavior: 'instant' })
  })

  it('shows nothing for a task a filter hides', async () => {
    const board = await loadBoard(network, lanes, { scope: 'plan' })
    await board.render(root)
    const id = handleOf(board, 't900')
    await board.search('Task t1')
    await board.reveal(id)
    await run()
    expect(card(id)).toBeNull()
    expect(scrolled).not.toHaveBeenCalled()
    expect(document.querySelector('[data-board-revealed]')).toBeNull()
  })
})
