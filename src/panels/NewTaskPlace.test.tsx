// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../components/ui/tooltip'
import { confirmCandidate, pressEnter } from '../lib/composition.setup'
import { type BoardArgs, boardStandIn } from '../store/boardStandIn.setup'
import { answerOverview } from '../store/overviewStandIn.setup'
import { plannerFixture, type Snapshot } from '../store/plannerFixture.setup'
import {
  answerProjectNav,
  isProjectNavRead,
  projectNavStandIn,
} from '../store/projectNavStandIn.setup'

/* The New task window (panels/Modals.tsx NewIssueModal) on the real store,
   which holds no project: it names the one sub-project its button named,
   under its project's name, offers no other, and creates the task there.
   Create waits for the project cache to answer that sub-project as one the
   person may write in, and stays off, with the reason under the place, for
   a top-level project, a read-only sub-project and one the cache does not
   find. Everyday values: one top-level project with three sub-projects. */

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
// whether the project cache's byIds reads go to onUpdate below, and the
// ids whose next such read fails, once each
let byIdsHere: boolean
let failByIds: Set<string>

beforeEach(() => {
  byIdsHere = false
  failByIds = new Set()
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Element.prototype.getAnimations = () => []
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  history.replaceState(null, '', '/')
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Plan, a top-level project the person leads, so they may add tasks to
    each of its sub-projects, Gamma, Alpha and Beta, none holding a task;
    with `writes` false they view Plan, and so its sub-projects, only. */
function world(writes = true): Snapshot {
  const snap = plannerFixture()
  const me = snap.profiles[0].id
  snap.profiles[0].org_role = 'user'
  const base = snap.projects[0]
  const sub = (id: string, name: string, num: number) => ({
    ...base,
    id,
    type: 'project' as const,
    key: id.toUpperCase().slice(0, 4),
    num,
    name,
    parent_id: 'plan',
    lead_id: undefined,
  })
  snap.projects = [
    {
      ...base,
      id: 'plan',
      type: 'meta',
      key: 'PLAN',
      num: 1,
      name: 'Plan',
      lead_id: writes ? me : undefined,
    },
    sub('gamma', 'Gamma', 2),
    sub('alpha', 'Alpha', 3),
    sub('beta', 'Beta', 4),
  ]
  snap.access = writes ? [] : [{ project_id: 'plan', profile_id: me, level: 'viewer' }]
  snap.issues = []
  return snap
}

/** Boots the real store on `snap` as the app boots, with the server's
    reads answered from it, and returns the store. */
async function boot(snap: Snapshot, path = '/app/testbed/board/p/1') {
  vi.resetModules()
  history.replaceState(null, '', path)
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') next(structuredClone(snap))
    else if (name === 'snapshot:threadComments') next({ comments: [], earlier: false })
    else if (name === 'tasks:board') next(boardStandIn(snap, args as BoardArgs))
    else if (name.startsWith('overview:')) answerOverview(snap, name, args, next, fail)
    else if (name === 'projectNav:byIds' && failByIds.size > 0) {
      const ids = (args as { ids: string[] }).ids
      if (ids.some((id) => failByIds.has(id))) {
        for (const id of ids) failByIds.delete(id)
        fail?.(new Error('the byIds read failed'))
      } else answerProjectNav(snap, name, args, next, fail)
    } else if (isProjectNavRead(name)) answerProjectNav(snap, name, args, next, fail)
    return () => {}
  })
  // a numbered project address resolves through projectNav.resolve
  network.query.mockImplementation(async (ref, args) =>
    getFunctionName(ref) === 'projectNav:resolve'
      ? projectNavStandIn(snap, 'projectNav:resolve', args)
      : null,
  )
  network.mutation.mockResolvedValue(null)
  const store = await import('../store/planner')
  // the double outlives the store, so each load says where its reads go
  double.live?.forceProjectNav(byIdsHere ? 'client' : null)
  await store.initStore()
  const { syncStatus } = await import('../lib/syncStatus')
  syncStatus.setSocket({ connected: true, everConnected: true })
  return store
}

/** Renders App on `snap`, at Plan's Board by default. */
async function app(snap: Snapshot) {
  await boot(snap)
  const { default: App } = await import('../App')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <App />
      </TooltipProvider>,
    ),
  )
}

/** Renders the New task window alone on sub-project `project`, as its
    button opens it, on `snap`, again on every store change as App does. */
async function windowOn(snap: Snapshot, project: string) {
  await boot(snap)
  const { NewIssueModal } = await import('./Modals')
  const { usePlannerVersion } = await import('../store/usePlannerVersion')
  const onCreate = vi.fn(() => true)
  function Host() {
    usePlannerVersion()
    return <NewIssueModal init={{ project }} onClose={vi.fn()} onCreate={onCreate} />
  }
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Host />
      </TooltipProvider>,
    ),
  )
  return onCreate
}

/** Waits for `find` to answer, inside act, so a repaint the store made in
    a frame of its own commits first. */
function waitFor<T>(find: () => T | null | undefined, what: string) {
  return vi.waitFor(
    async () => {
      await act(async () => {})
      const found = find()
      if (!found) throw new Error(`missing ${what}`)
      return found
    },
    { timeout: 10_000 },
  )
}
const buttonNamed = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  )
const titleField = () => document.querySelector<HTMLInputElement>('input[aria-label="Title"]')
const note = () => document.querySelector<HTMLElement>('[data-target-note]')

/** Types `text` into the Title field as React reads input. */
async function typeTitle(text: string) {
  const field = await waitFor(titleField, 'the Title field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('the New task window', { timeout: 30_000 }, () => {
  it('waits for Enter after IME confirmation to create a task', async () => {
    const onCreate = await windowOn(world(), 'beta')
    await typeTitle('けんさ')
    await waitFor(() => buttonNamed('Create')?.disabled === false || null, 'Create turned on')
    const field = await waitFor(titleField, 'the Title field')
    await confirmCandidate(field)
    expect(onCreate).not.toHaveBeenCalled()
    await typeTitle('検査する')
    await pressEnter(field)
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '検査する' }))
  })

  it("names the sub-project of the heading's + under its project, offers no other, and creates the task there", async () => {
    await app(world())
    // Plan's empty Board heads each of its sub-projects with a +
    const add = await waitFor(
      () => document.querySelector<HTMLElement>('[data-lane-add="beta"]'),
      "Beta's +",
    )
    await act(async () => add.click())
    const place = await waitFor(
      () => document.querySelector<HTMLElement>('[data-new-issue-place]'),
      'the place',
    )
    expect(place.textContent).toBe('Plan, Beta')
    expect(document.activeElement).toBe(titleField())
    // must fail for a window that still offers a choice
    expect(document.querySelector('[data-target-picker], [data-target-search], select')).toBeNull()
    await typeTitle('Write the notes')
    await waitFor(() => buttonNamed('Create')?.disabled === false || null, 'Create turned on')
    await act(async () => buttonNamed('Create')?.click())
    const create = await waitFor(
      () => network.mutation.mock.calls.find(([ref]) => getFunctionName(ref) === 'issues:create'),
      'the create',
    )
    expect(create[1]).toMatchObject({
      project_id: 'beta',
      title: 'Write the notes',
      status: 'backlog',
    })
  })

  it('keeps Create off and says why for a top-level project, a read-only sub-project and one the cache does not find', async () => {
    for (const [snap, project, state, sentence] of [
      [world(), 'plan', 'ok', "You can't add tasks to Plan."],
      [world(false), 'beta', 'ok', "You can't add tasks to Beta."],
      [world(), 'nowhere', 'gone', null],
    ] as const) {
      await windowOn(snap, project)
      await typeTitle('Write the notes')
      await waitFor(() => note()?.dataset.targetNote === state || null, `the ${state} note`)
      if (sentence) expect(note()?.textContent, project).toBe(sentence)
      expect(buttonNamed('Create')?.disabled, project).toBe(true)
      await act(async () => root.unmount())
      root = createRoot(container)
    }
  })

  it("says a failed read of its sub-project with Retry, keeping the title, and turns Create on once Retry's read answers", async () => {
    byIdsHere = true
    failByIds.add('beta')
    await windowOn(world(), 'beta')
    await typeTitle('Write the notes')
    await waitFor(() => note()?.dataset.targetNote === 'failed' || null, 'the failed note')
    expect(buttonNamed('Create')?.disabled).toBe(true)
    // must fail for a note whose Retry reads nothing again
    await act(async () => note()?.querySelector<HTMLElement>('[data-target-retry]')?.click())
    await waitFor(() => buttonNamed('Create')?.disabled === false || null, 'Create turned on')
    expect(note()).toBeNull()
    expect(titleField()?.value).toBe('Write the notes')
  })
})
