// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { MEMBER_WORDS } from '../../components/pickerWords'
import { TooltipProvider } from '../../components/ui/tooltip'
import { confirmCandidate, pressEnter } from '../../lib/composition.setup'
import { CONFIRM_IGNORE_MS } from '../../lib/useConfirmArm'
import { peopleSettingsServer } from '../../store/peopleSettingsStandIn.setup'
import { plannerFixture, type Snapshot } from '../../store/plannerFixture.setup'
import {
  type ForcedTeamSettings,
  isTeamSettingsRead,
  teamSettingsServer,
} from '../../store/teamSettingsStandIn.setup'

/* Settings › Teams, a team's page and its Add member picker on the real
   store, their reads answered by the team settings stand-in
   (store/teamSettingsStandIn.setup.ts) over a workspace the test holds as
   the server's, which it can change and answer again as Convex reruns the
   open reads. The store loads its own copy, which a test can leave a team
   or a person out of, as the store will once it stops holding the whole
   roster. I am the admin of Testbed Labs. Crew has Leo, a Viewer with an
   old leader row and an agent with one; Bench has nobody. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../../lib/convex', async () => ({
  convex: network,
  live: (await import('../../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

const NOW = '2026-09-14T08:00:00.000Z'

type Pending = {
  name: string
  args: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (e: unknown) => void
}

let P: typeof import('../../store/planner')['P']
let pages: typeof import('./TeamSettings')
let shell: typeof import('../Settings')
let version: typeof import('../../store/usePlannerVersion')
/* The caps of the page the test loaded, which a test lowers. */
let caps: typeof import('../../lib/accessCaps')['TEAM_CAPS']
let requests: Pending[]
let toast: ReturnType<typeof vi.fn<(message: string, tone?: string) => void>>
let container: HTMLDivElement
let root: Root
/* What the server holds, the states it is asked to force, its reads, and
   the way to publish the store's workspace. */
let server: {
  snap: Snapshot
  force: ForcedTeamSettings
  reads: ReturnType<typeof teamSettingsServer>
  people: ReturnType<typeof peopleSettingsServer>
  publish: (snap: Snapshot) => void
}
/* The one-shot reads of the team pages the page sent, by name and
   arguments. */
let queries: { name: string; args: Record<string, unknown> }[]
/* The removal previews the page asked for, each with its arguments. */
let previews: unknown[] = []
/* Every function the app read or watched over the client, by name, which
   a test empties once the store has loaded. The store's workspace parts
   come from the one workspace:whole watch the double holds
   (store/guard/liveDouble.setup.ts), so a name here is a read of its own. */
let opened: string[]

const org = () => server.snap.orgs[0].id
const me = () => server.snap.profiles[0].id

/** A person of my organization. */
const person = (
  snap: Snapshot,
  id: string,
  name: string,
  over: Partial<Snapshot['profiles'][number]> = {},
) =>
  snap.profiles.push({
    ...snap.profiles[0],
    id,
    auth_user_id: `account-${id}`,
    name,
    org_role: 'user',
    plannable_hours: 40,
    ...over,
  })

/** A team of my organization. */
const team = (snap: Snapshot, id: string, name: string) =>
  snap.teams.push({
    id,
    org_id: snap.orgs[0].id,
    name,
    track_delay_default: false,
    created_at: NOW,
  })

/** Loads the store from the fixture, which `shape` changes first; the store
    gets `leave` of a copy, so it can hold less than the server. */
async function load(shape?: (snap: Snapshot) => void, leave?: (snap: Snapshot) => void) {
  vi.resetModules()
  const snap = plannerFixture()
  person(snap, 'leo', 'Leo Berg')
  person(snap, 'vic', 'Vic Viewer', { org_role: 'viewer' })
  person(snap, 'bot', 'Relay', {
    kind: 'agent',
    auth_user_id: undefined,
    plannable_hours: undefined,
  })
  person(snap, 'gus', 'Gus Guest', { org_role: 'guest' })
  person(snap, 'off', 'Oli Off', { active: false })
  person(snap, 'inv', 'Ina Invited', { auth_user_id: undefined })
  team(snap, 'crew', 'Crew')
  team(snap, 'bench', 'Bench')
  snap.teamMembers.push(
    { team_id: 'crew', profile_id: 'leo', is_leader: false },
    { team_id: 'crew', profile_id: 'vic', is_leader: true },
    { team_id: 'crew', profile_id: 'bot', is_leader: true },
  )
  shape?.(snap)
  requests = []
  queries = []
  previews = []
  opened = []
  const reads = teamSettingsServer(
    () => server.snap,
    () => server.force,
  )
  const people = peopleSettingsServer(() => server.snap)
  server = { snap, force: {}, reads, people, publish: () => {} }
  const held = structuredClone(snap)
  leave?.(held)
  network.query.mockImplementation(async (ref, args) => {
    const name = getFunctionName(ref)
    opened.push(name)
    if (name.startsWith('teams:')) queries.push({ name, args })
    if (isTeamSettingsRead(name)) return await reads.query(name, args)
    if (name === 'accessRemovals:preview') {
      previews.push(args)
      return removalAnswer()
    }
    return null
  })
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    opened.push(name)
    if (isTeamSettingsRead(name)) return reads.watch(name, args, next, fail)
    if (name === 'people:byIds') return people.watch(name, args, next, fail)
    if (name === 'workspace:whole') {
      server.publish = (value) => next(structuredClone(value))
      next(structuredClone(held))
    } else next(null)
    return () => {}
  })
  network.mutation.mockImplementation((ref, args) => {
    const name = getFunctionName(ref)
    if (name === 'identity:claimMySeats') return Promise.resolve(null)
    return new Promise((resolve, reject) => requests.push({ name, args, resolve, reject }))
  })
  const store = await import('../../store/planner')
  P = store.P
  await store.initStore()
  pages = await import('./TeamSettings')
  shell = await import('../Settings')
  version = await import('../../store/usePlannerVersion')
  caps = (await import('../../lib/accessCaps')).TEAM_CAPS
}

/* A removal preview in which nobody loses sight of a task, so the removal
   goes at once without a window. */
const removalAnswer = () => ({
  state: 'ok',
  pending: true,
  leave_only: false,
  people: [],
  tasks: 0,
  items: [],
  items_total: 0,
  hidden: 0,
  projects: [],
  keep: { targets: [], changers: [], allowed: true, refusal: null, offered: true, permitted: true },
  reassign: { allowed: true, refusal: null, permitted: true },
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
const rerun = async () => {
  await act(async () => {
    server.reads.rerun()
    server.people.rerun()
    if (server.people.open().length) {
      const painted = new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (vi.isFakeTimers()) vi.advanceTimersToNextFrame()
      await painted
    }
  })
  await settle()
}
/** Waits out the search delay (250 ms) and the read it sends. */
const rest = async () => {
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
  await settle()
}

beforeEach(() => {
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
  toast = vi.fn<(message: string, tone?: string) => void>()
  window.showToast = toast
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(document, 'visibilityState')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  network.mutation.mockReset()
  network.query.mockReset()
  network.onUpdate.mockReset()
})

/* Renders `page` on the live store, as Settings does. */
async function show(page: () => React.ReactNode) {
  function Live() {
    version.usePlannerVersion()
    return page()
  }
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Live />
      </TooltipProvider>,
    ),
  )
  await settle()
}
const teamsPage = () => show(() => <pages.OrgTeamsPage setPage={vi.fn()} />)
const teamPage = (id = 'crew') => show(() => <pages.TeamPage teamId={id} setPage={vi.fn()} />)

const find = <E extends Element = HTMLElement>(selector: string) => {
  const el = document.querySelector<E>(selector)
  if (!el) throw new Error(`no ${selector}`)
  return el
}
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  )
const click = async (el: Element | null | undefined) => {
  if (!(el instanceof HTMLElement)) throw new Error('nothing to click')
  await act(async () => el.click())
  await settle()
}
async function type(field: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function answer(name: string, outcome: 'accept' | 'refuse') {
  const request = requests.find((r) => r.name === name)
  if (!request) throw new Error(`${name} was not sent`)
  requests = requests.filter((r) => r !== request)
  await act(async () => {
    if (outcome === 'accept') request.resolve(null)
    else request.reject(new ConvexError({ code: 'rule', message: 'the server said no' }))
  })
  await settle()
}
async function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await settle()
}
const open = (name: string) => server.reads.open().filter((r) => r.name === name)
const teamRows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-team-row]')].map((row) => ({
    id: row.dataset.teamRow,
    name: row.querySelector('[data-team-open]')?.textContent,
    count: row.querySelector('[data-team-count]')?.textContent,
  }))
const memberIds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-settings-team-member]')].map(
    (row) => row.dataset.settingsTeamMember,
  )
const teamsEnd = () => document.querySelector('[data-teams-end]')?.textContent ?? ''
const membersEnd = () => document.querySelector('[data-team-members-end]')?.textContent ?? ''
const deleteOf = (id: string) =>
  find<HTMLButtonElement>(`[data-team-row="${id}"] [data-team-delete]`)

/* ----------------------------------------------------- Settings › Teams */

describe('Settings › Teams', () => {
  it("lists the server's teams with its counts, in its key order, and reads nothing else", async () => {
    await load((snap) => team(snap, 'emile', 'Émile crew'))
    opened = []
    server.force = { counts: { bench: null } }
    await teamsPage()
    expect(teamRows()).toEqual([
      { id: 'bench', name: 'Bench', count: 'Not counted yet' },
      // the agent counts, as team_counts counts it
      { id: 'crew', name: 'Crew', count: '3 members' },
      // the server's byte order puts É after every ASCII letter
      { id: 'emile', name: 'Émile crew', count: '0 members' },
    ])
    expect(server.reads.open()).toEqual([{ name: 'teams:settingsPage', args: { org_id: org() } }])
    expect([...new Set(opened)]).toEqual(['teams:settingsPage'])
    expect(find('[data-org-teams]').dataset.teamsState).toBe('ok')
    expect(teamsEnd()).toBe('')
    // a count of one member
    server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id === 'leo')
    await rerun()
    expect(teamRows()[1].count).toBe('1 member')
  })

  it('searches the whole list once typing rests, and says no team matches only at a real end', async () => {
    await load()
    await teamsPage()
    const box = find<HTMLInputElement>('[data-teams-search]')
    await type(box, 'crew')
    expect(teamRows().map((r) => r.id)).toEqual(['bench', 'crew'])
    await rest()
    expect(open('teams:settingsPage').map((r) => r.args)).toEqual([
      { org_id: org(), search: 'crew' },
    ])
    expect(teamRows().map((r) => r.id)).toEqual(['crew'])
    await type(box, 'nothing like it')
    await rest()
    expect(teamsEnd()).toBe('No teams match.')
    // a stopped batch is never a real end
    server.force = { stop: 1 }
    await type(box, 'zzz')
    await rest()
    expect(teamsEnd()).toContain(
      'Qivo checked part of the list and found no matches there. Load more continues.',
    )
    expect(teamsEnd()).not.toContain('No teams match.')
  })

  it('loads more, keeps the loaded batches live and asks for a search at the cap', async () => {
    await load((snap) => {
      for (let i = 0; i < 4; i++) team(snap, `t${i}`, `Team ${i}`)
    })
    // a live list gathers at most caps.teams / 25 batches, two here
    server.force = { batch: 2 }
    caps.teams = 50
    await teamsPage()
    expect(teamRows()).toHaveLength(2)
    await click(document.querySelector('[data-teams-more]'))
    expect(teamRows()).toHaveLength(4)
    // the first batch is pinned, the second is open
    expect(open('teams:settingsPage').map((r) => Object.keys(r.args).sort())).toEqual([
      ['org_id', 'through'],
      ['after', 'org_id'],
    ])
    expect(teamsEnd()).toBe('Search to find more teams.')
  })

  it('says loading, not ready, refused and failed apart, with Retry', async () => {
    await load()
    server.reads.hold(true)
    await teamsPage()
    expect(teamsEnd()).toBe('Loading teams…')
    expect(find('[data-org-teams]').getAttribute('aria-busy')).toBe('true')
    server.reads.hold(false)
    server.force = { notReady: true }
    await rerun()
    expect(teamsEnd()).toBe('The team list is not ready yet. Try again in a few minutes.')
    server.force = { refused: true }
    await rerun()
    expect(teamsEnd()).toBe('Only organization admins and team leaders can open the team settings.')
    server.force = { fail: ['settingsPage'] }
    await rerun()
    expect(teamsEnd()).toContain("Couldn't load teams.")
    server.force = {}
    await click(button('Retry', find('[data-org-teams]')))
    expect(teamRows()).toHaveLength(2)
  })

  it("turns Delete off for the organization's last team from the server's count, not the rows on screen", async () => {
    await load()
    await teamsPage()
    expect(deleteOf('crew').disabled).toBe(false)
    // a search shows one row of the two teams
    await type(find<HTMLInputElement>('[data-teams-search]'), 'crew')
    await rest()
    expect(teamRows()).toHaveLength(1)
    expect(deleteOf('crew').disabled).toBe(false)
    server.snap.teams = server.snap.teams.filter((t) => t.id !== 'bench')
    await rerun()
    expect(deleteOf('crew').disabled).toBe(true)
    expect(deleteOf('crew').getAttribute('aria-label')).toBe(
      "The last team can't be deleted. Create another team first.",
    )
  })

  it('hides a team whose deletion is on its way, and turns the last one left off at once', async () => {
    await load()
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await teamsPage()
    await click(deleteOf('crew'))
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await click(deleteOf('crew'))
    expect(requests.map((r) => r.name)).toEqual(['teams:deleteDeep'])
    expect(teamRows().map((r) => r.id)).toEqual(['bench'])
    expect(deleteOf('bench').disabled).toBe(true)
    // a refusal brings it back
    await answer('teams:deleteDeep', 'refuse')
    expect(teamRows().map((r) => r.id)).toEqual(['bench', 'crew'])
    expect(deleteOf('bench').disabled).toBe(false)
  })

  it('counts a deletion on its way that a search hides, so the last team left keeps Delete off', async () => {
    await load()
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await teamsPage()
    await click(deleteOf('crew'))
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await click(deleteOf('crew'))
    expect(requests.map((r) => r.name)).toEqual(['teams:deleteDeep'])
    // the search's batch holds Bench alone, and the server still counts Crew
    await type(find<HTMLInputElement>('[data-teams-search]'), 'bench')
    await rest()
    expect(open('teams:settingsPage').map((r) => r.args)).toEqual([
      { org_id: org(), search: 'bench' },
    ])
    expect(teamRows().map((r) => r.id)).toEqual(['bench'])
    expect(deleteOf('bench').disabled).toBe(true)
    // a refusal brings Crew back, and Bench's Delete with it
    await answer('teams:deleteDeep', 'refuse')
    expect(deleteOf('bench').disabled).toBe(false)
  })

  it('waits for Enter after IME confirmation to create a team', async () => {
    await load()
    await teamsPage()
    const field = find<HTMLInputElement>('input[placeholder="New team name"]')
    await type(field, 'けんきゅう')
    await confirmCandidate(field)
    expect(requests).toHaveLength(0)
    await type(field, '研究班')
    await pressEnter(field)
    expect(requests).toMatchObject([{ name: 'teams:create', args: { name: '研究班' } }])
  })

  it('keeps a team created here past the loaded rows as Added until a batch holds it, and never shows a pending or refused one', async () => {
    await load()
    server.force = { batch: 1 }
    await teamsPage()
    const field = find<HTMLInputElement>('input[placeholder="New team name"]')
    await type(field, 'Field crew')
    await click(button('Add team'))
    const created = requests.find((r) => r.name === 'teams:create')?.args.id as string
    expect(document.querySelector('[data-team-kept]')).toBeNull()
    expect(teamRows().map((r) => r.name)).toEqual(['Bench'])
    // the server holds it now, past the one loaded batch, and delivers it
    // to the workspace before the create's answer
    team(server.snap, created, 'Field crew')
    await rerun()
    await act(async () =>
      server.publish({ ...server.snap, delivered_at: '2026-09-15T09:00:00.000Z' }),
    )
    await answer('teams:create', 'accept')
    expect(teamRows()).toEqual([
      { id: created, name: 'Field crew', count: 'Added' },
      { id: 'bench', name: 'Bench', count: '0 members' },
    ])
    await click(document.querySelector('[data-teams-more]'))
    await click(document.querySelector('[data-teams-more]'))
    expect(document.querySelector('[data-team-kept]')).toBeNull()
    expect(teamRows().map((r) => r.name)).toEqual(['Bench', 'Crew', 'Field crew'])
    // a refused create never shows
    await type(field, 'Other crew')
    await click(button('Add team'))
    await answer('teams:create', 'refuse')
    expect(document.body.textContent).not.toContain('Other crew')
  })

  it('drops a created team the server no longer holds once the list passed its place', async () => {
    await load()
    server.force = { batch: 1 }
    await teamsPage()
    await type(find<HTMLInputElement>('input[placeholder="New team name"]'), 'Aaa crew')
    await click(button('Add team'))
    const created = requests.find((r) => r.name === 'teams:create')?.args.id as string
    // the workspace delivers the team, but the server's list never holds it,
    // as when someone deleted it meanwhile
    const delivered = structuredClone(server.snap)
    team(delivered, created, 'Aaa crew')
    await act(async () =>
      server.publish({ ...delivered, delivered_at: '2026-09-15T09:00:00.000Z' }),
    )
    await answer('teams:create', 'accept')
    // the first batch reached Bench, past the place of Aaa crew
    expect(document.querySelector('[data-team-kept]')).toBeNull()
    expect(teamRows().map((r) => r.name)).toEqual(['Bench'])
  })

  it('drops a created team past the loaded rows once its own read says someone deleted it', async () => {
    await load()
    server.force = { batch: 1 }
    await teamsPage()
    await type(find<HTMLInputElement>('input[placeholder="New team name"]'), 'Zed crew')
    await click(button('Add team'))
    const created = requests.find((r) => r.name === 'teams:create')?.args.id as string
    team(server.snap, created, 'Zed crew')
    await rerun()
    await answer('teams:create', 'accept')
    await rerun()
    // Zed crew sorts past the one loaded batch, so the list cannot tell
    expect(teamRows()[0]).toEqual({ id: created, name: 'Zed crew', count: 'Added' })
    expect(open('teams:get').map((r) => r.args.id)).toEqual([created])
    // someone deletes it elsewhere, and the kept row's read answers so
    server.snap.teams = server.snap.teams.filter((t) => t.id !== created)
    await rerun()
    expect(document.querySelector('[data-team-kept]')).toBeNull()
    expect(teamRows().map((r) => r.name)).toEqual(['Bench'])
    expect(open('teams:get')).toEqual([])
  })

  it('keeps a team created while the tab is hidden as Added until a batch after the return holds it', async () => {
    await load()
    // a batch holds two teams, so the list of Bench and Crew has ended
    server.force = { batch: 2 }
    await teamsPage()
    expect(teamRows().map((r) => r.id)).toEqual(['bench', 'crew'])
    expect(teamsEnd()).toBe('')
    await type(find<HTMLInputElement>('input[placeholder="New team name"]'), 'Field crew')
    await click(button('Add team'))
    const created = requests.find((r) => r.name === 'teams:create')?.args.id as string
    // the server creates the team while the tab is hidden, which keeps the
    // ended list from before the create
    await setVisibility('hidden')
    team(server.snap, created, 'Field crew')
    await act(async () =>
      server.publish({ ...server.snap, delivered_at: '2026-09-15T09:00:00.000Z' }),
    )
    await answer('teams:create', 'accept')
    const kept = [
      { id: created, name: 'Field crew', count: 'Added' },
      { id: 'bench', name: 'Bench', count: '0 members' },
      { id: 'crew', name: 'Crew', count: '3 members' },
    ]
    expect(teamRows()).toEqual(kept)
    // back on the tab, the list reads again. Until that read answers, the
    // ended list it shows is from before the create, both in the first
    // render after the return and while it refreshes, so it tells nothing.
    server.reads.hold(true)
    await setVisibility('visible')
    expect(teamRows()).toEqual(kept)
    server.reads.hold(false)
    await rerun()
    // the new first batch ends at Crew, before Field crew's place
    expect(open('teams:settingsPage')).toHaveLength(1)
    expect(teamRows()).toEqual(kept)
    await click(document.querySelector('[data-teams-more]'))
    expect(document.querySelector('[data-team-kept]')).toBeNull()
    expect(teamRows().map((r) => r.name)).toEqual(['Bench', 'Crew', 'Field crew'])
  })

  it("lists a leader's teams with the non-admin description, and reads nothing for a seat that leads none", async () => {
    await load((snap) => {
      snap.profiles[0].org_role = 'user'
      snap.teamMembers.push({ team_id: 'bench', profile_id: snap.profiles[0].id, is_leader: true })
    }, undefined)
    await teamsPage()
    expect(teamRows().map((r) => r.id)).toEqual(['bench'])
    expect(document.body.textContent).toContain(
      'Teams you lead. Only organization admins can create or delete teams.',
    )
    expect(document.querySelector('[data-team-delete]')).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    await load((snap) => {
      snap.profiles[0].org_role = 'user'
    })
    await teamsPage()
    expect(server.reads.open()).toEqual([])
    expect(document.body.textContent).toContain('You lead no team yet.')
  })

  it('stops its reads while the tab is hidden and reads again on return', async () => {
    await load()
    await teamsPage()
    await setVisibility('hidden')
    expect(server.reads.open()).toEqual([])
    expect(teamRows()).toHaveLength(2)
    team(server.snap, 'later', 'Later crew')
    await setVisibility('visible')
    expect(open('teams:settingsPage')).toHaveLength(1)
    expect(teamRows().map((r) => r.id)).toContain('later')
  })
})

/* ------------------------------------------------------ a team's page */

describe("a team's page", () => {
  const leader = (id: string) =>
    find<HTMLButtonElement>(
      `[data-settings-team-member="${id}"] [data-team-leader-toggle] [role="checkbox"]`,
    )

  it('waits for the server, then shows its name, count and members, and reads no task', async () => {
    await load()
    opened = []
    server.reads.hold(true)
    await teamPage()
    expect(document.body.textContent).toContain('Loading the team…')
    expect(document.querySelector('[data-settings-team-member]')).toBeNull()
    server.reads.hold(false)
    await rerun()
    expect(find<HTMLInputElement>('input[aria-label="Team name"]').value).toBe('Crew')
    expect(find('[data-team-member-count]').textContent).toBe('3 members')
    expect(memberIds()).toEqual(['leo', 'bot', 'vic'])
    expect(
      server.reads
        .open()
        .map((r) => r.name)
        .sort(),
    ).toEqual(['teams:get', 'teams:members'])
    expect(queries.map((q) => q.name)).toEqual([])
    // the page read nothing else, no task among it, but its members'
    // faces, as the store holds nobody but the signed-in person
    expect([...new Set(opened)].sort()).toEqual(['people:byIds', 'teams:get', 'teams:members'])
  })

  it('says it could not load the team with Try again, and that a gone team is no longer available', async () => {
    await load()
    server.force = { fail: ['get'] }
    await teamPage()
    expect(document.body.textContent).toContain("Couldn't load this team.")
    server.force = {}
    await click(button('Try again'))
    expect(find<HTMLInputElement>('input[aria-label="Team name"]').value).toBe('Crew')
    // a failure after an answer keeps it, with the writes off
    server.force = { fail: ['get'] }
    await rerun()
    expect(find('[data-team-settings-failed]').textContent).toContain("Couldn't refresh this team.")
    expect(find<HTMLInputElement>('input[aria-label="Team name"]').readOnly).toBe(true)
    expect(
      find<HTMLButtonElement>('[data-settings-team-member="leo"] [data-team-member-remove]')
        .disabled,
    ).toBe(true)
    // the hours still save, as the line says, since the server checks each save
    expect(find('[data-team-settings-failed]').textContent).toContain('Hours still save.')
    const hours = find<HTMLInputElement>('[data-plannable-for="leo"]')
    await act(async () => hours.focus())
    await type(hours, '30')
    await act(async () => hours.blur())
    await settle()
    expect(requests.map((r) => r.name)).toEqual(['profiles:setPlannableHours'])
    await answer('profiles:setPlannableHours', 'accept')
    server.force = { unavailable: true }
    await rerun()
    expect(find('[data-team-settings-state]').dataset.teamSettingsState).toBe('unavailable')
  })

  it('renames, sets a leader, adds and removes a member and deletes a team the store does not hold, each with what the page showed', async () => {
    await load(undefined, (held) => {
      held.teams = held.teams.filter((t) => t.id !== 'crew')
      held.teamMembers = held.teamMembers.filter((m) => m.team_id !== 'crew')
    })
    await teamPage()
    const org = server.snap.orgs[0].id
    // nothing waits for the store
    expect(document.querySelector('[data-team-waiting], [data-team-member-waiting]')).toBeNull()
    const name = find<HTMLInputElement>('input[aria-label="Team name"]')
    expect(name.value).toBe('Crew')
    expect(name.disabled).toBe(false)
    await act(async () => name.focus())
    await type(name, 'Field crew')
    await act(async () => name.blur())
    await settle()
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:update',
      args: { org_id: org, id: 'crew', patch: { name: 'Field crew' }, expected: { name: 'Crew' } },
    })
    await answer('teams:update', 'accept')
    // the Leader box decides from what the row showed
    expect(leader('leo').disabled).toBe(false)
    await click(leader('leo'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:setLeader',
      args: {
        org_id: org,
        team_id: 'crew',
        profile_id: 'leo',
        is_leader: true,
        expected_recipient: null,
      },
    })
    await answer('teams:setLeader', 'accept')
    // Add member sends to the page's organization
    await click(find('[data-team-member-picker]'))
    await click(document.querySelector('[data-team-member-choice="off"]'))
    await click(find('[data-team-member-add]'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:addMember',
      args: { org_id: org, team_id: 'crew', profile_id: 'off', expected_recipient: null },
    })
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Saving…',
    )
    // a refused add takes the kept row away, with no store to tell it
    await answer('teams:addMember', 'refuse')
    expect(document.querySelector('[data-settings-team-member="off"]')).toBeNull()
    // Remove asks the preview of the change in the page's organization,
    // named as the row showed them
    const remove = () =>
      find<HTMLButtonElement>('[data-settings-team-member="leo"] [data-team-member-remove]')
    expect(remove().disabled).toBe(false)
    await click(remove())
    // the second press counts past the confirm's ignore time
    await act(async () => await new Promise((r) => setTimeout(r, 550)))
    await click(remove())
    await settle()
    expect(previews.at(-1)).toMatchObject({
      org_id: org,
      change: { team_id: 'crew', user_id: 'leo' },
    })
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:removeMember',
      args: { org_id: org, team_id: 'crew', profile_id: 'leo' },
    })
    await act(async () => root.unmount())
    root = createRoot(container)
    await teamsPage()
    expect(deleteOf('crew').disabled).toBe(false)
    expect(document.querySelector('[data-team-waiting]')).toBeNull()
  })

  it("shows the store's hours for the signed-in person, and everyone else's from the answer", async () => {
    let me = ''
    await load(
      (snap) => {
        me = snap.profiles[0].id
        snap.teamMembers.push({ team_id: 'crew', profile_id: me, is_leader: false })
      },
      (held) => {
        // the store's own profile, as after this session saved 32 hours
        held.profiles[0].plannable_hours = 32
      },
    )
    await teamPage()
    expect(find<HTMLInputElement>(`[data-plannable-for="${me}"]`).value).toBe('32')
    // the store holds nobody else: Leo and Vic show as the answer has them
    expect(find<HTMLInputElement>('[data-plannable-for="leo"]').value).toBe('40')
    expect(find('[data-settings-team-member="vic"] [data-viewer-chip]').textContent).toContain(
      'Viewer',
    )
    // the agent shows from the answer, and nothing waits for the store
    const bot = find('[data-settings-team-member="bot"]')
    expect(bot.hasAttribute('data-team-member-waiting')).toBe(false)
    expect(bot.textContent).toContain('Relay')
    expect(bot.querySelector('[data-plannable-unbounded]')).not.toBeNull()
  })

  it('keeps the invitation picked for Add and checks the roster recipient for Leader', async () => {
    await load()
    const invited = server.snap.profiles.find((p) => p.id === 'inv')
    if (!invited) throw new Error('missing invitation')
    invited.invitation_revision = 'first'
    await teamPage()
    await click(find('[data-team-member-picker]'))
    await click(find('[data-team-member-choice="inv"]'))
    invited.invitation_revision = 'second'
    invited.name = 'Zara Invited'
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: false })
    server.force = { batch: 1 }
    await rerun()
    expect(memberIds()).toEqual(['leo'])
    await click(find('[data-team-member-add]'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:addMember',
      args: { profile_id: 'inv', expected_recipient: 'first' },
    })
    expect(find('[data-settings-team-member="inv"] [data-team-member-kept]').textContent).toBe(
      'Saving…',
    )
    await answer('teams:addMember', 'refuse')
    expect(memberIds()).toEqual(['leo'])
    expect(find<HTMLButtonElement>('[data-team-member-add]').disabled).toBe(true)
    server.force = {}
    await rerun()
    await act(async () => leader('inv').dispatchEvent(new Event('pointerdown', { bubbles: true })))
    invited.invitation_revision = 'third'
    await rerun()
    await click(leader('inv'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:setLeader',
      args: { profile_id: 'inv', is_leader: true, expected_recipient: 'second' },
    })
  })

  it('keeps the same recipient when reversing a Leader change while its answer is pending', async () => {
    await load((snap) => {
      snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: false })
    })
    await teamPage()
    await click(leader('inv'))
    const invited = server.snap.profiles.find((p) => p.id === 'inv')
    if (!invited) throw new Error('missing invitation')
    invited.invitation_revision = 'second'
    await rerun()
    await click(leader('inv'))
    expect(requests.map((r) => r.args)).toMatchObject([
      { profile_id: 'inv', is_leader: true, expected_recipient: null },
      { profile_id: 'inv', is_leader: false, expected_recipient: null },
    ])
  })

  it('locks Leader for a Viewer and an agent, and shows a change at once while it is on its way', async () => {
    await load()
    await teamPage()
    // a Viewer never leads; an agent's old leader row can still be cleared
    expect(leader('vic').disabled).toBe(true)
    expect(leader('vic').getAttribute('aria-checked')).toBe('true')
    expect(leader('bot').disabled).toBe(false)
    expect(leader('leo').getAttribute('aria-checked')).toBe('false')
    await click(leader('leo'))
    expect(requests.map((r) => r.name)).toEqual(['teams:setLeader'])
    expect(leader('leo').getAttribute('aria-checked')).toBe('true')
    // a refusal shows the answer's again, as the store holds no one else's
    // membership to take back
    await answer('teams:setLeader', 'refuse')
    expect(leader('leo').getAttribute('aria-checked')).toBe('false')
    // an accepted change shows from the answer, which holds it first
    await click(leader('leo'))
    const crewLeo = server.snap.teamMembers.find(
      (m) => m.team_id === 'crew' && m.profile_id === 'leo',
    )
    if (crewLeo) crewLeo.is_leader = true
    await rerun()
    await answer('teams:setLeader', 'accept')
    expect(leader('leo').getAttribute('aria-checked')).toBe('true')
  })

  it('sends a Leader box turned back before the first answer, so the server and the box end unticked', async () => {
    await load()
    await teamPage()
    const crewLeo = () =>
      server.snap.teamMembers.find((m) => m.team_id === 'crew' && m.profile_id === 'leo')
    await click(leader('leo'))
    await click(leader('leo'))
    expect(leader('leo').getAttribute('aria-checked')).toBe('false')
    expect(requests.map((r) => [r.name, r.args.is_leader])).toEqual([
      ['teams:setLeader', true],
      ['teams:setLeader', false],
    ])
    // the server takes both in order; the box shows the newest choice while
    // the second waits, and then the members read
    const leads = (on: boolean) => {
      const member = crewLeo()
      if (member) member.is_leader = on
    }
    leads(true)
    await rerun()
    await answer('teams:setLeader', 'accept')
    expect(leader('leo').getAttribute('aria-checked')).toBe('false')
    leads(false)
    await rerun()
    await answer('teams:setLeader', 'accept')
    expect(crewLeo()?.is_leader).toBe(false)
    expect(leader('leo').getAttribute('aria-checked')).toBe('false')
  })

  it('searches the members on the server and loads more, and says no member matches only at a real end', async () => {
    await load((snap) => {
      for (let i = 0; i < 3; i++) {
        person(snap, `p${i}`, `Person ${i}`)
        snap.teamMembers.push({ team_id: 'crew', profile_id: `p${i}`, is_leader: false })
      }
    })
    server.force = { batch: 2 }
    await teamPage()
    expect(memberIds()).toEqual(['leo', 'p0'])
    await click(document.querySelector('[data-team-members-more]'))
    expect(memberIds()).toEqual(['leo', 'p0', 'p1', 'p2'])
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'person 2')
    await rest()
    expect(memberIds()).toEqual(['p2'])
    expect(open('teams:members').map((r) => r.args)).toEqual([
      { org_id: org(), team_id: 'crew', search: 'person 2' },
    ])
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'nobody')
    await rest()
    expect(membersEnd()).toBe('No members match.')
    expect(document.querySelector('[data-team-members-none]')).toBeNull()
  })

  it('says No members yet only at the real end of a team with nobody', async () => {
    await load()
    server.force = { fail: ['members'] }
    await teamPage('bench')
    expect(membersEnd()).toContain("Couldn't load members.")
    expect(document.querySelector('[data-team-members-none]')).toBeNull()
    server.force = { notReady: true }
    await click(button('Retry', find('[data-team-members]')))
    expect(membersEnd()).toBe('The member list is not ready yet. Try again in a few minutes.')
    expect(document.querySelector('[data-team-members-none]')).toBeNull()
    server.force = {}
    await rerun()
    expect(find('[data-team-members-none]').textContent).toBe('No members yet.')
    expect(find('[data-team-member-count]').textContent).toBe('0 members')
  })

  it('keeps unsaved hours through a search without showing a leader as a non-leader', async () => {
    await load((snap) => {
      snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: true })
    })
    await teamPage()
    expect(leader('inv').getAttribute('aria-checked')).toBe('true')
    const hours = () => find<HTMLInputElement>('[data-plannable-for="inv"]')
    const field = hours()
    await act(async () => field.focus())
    await type(field, '30')
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'relay')
    await rest()
    expect(memberIds()).toEqual(['inv', 'bot'])
    // the same field, so its draft and focus stay
    expect(hours()).toBe(field)
    expect(field.value).toBe('30')
    expect(document.activeElement).toBe(field)
    const row = find('[data-settings-team-member="inv"]')
    expect(row.querySelector('[data-team-member-kept]')?.textContent).toBe('Not in this list')
    expect(row.querySelector('[data-team-leader-toggle]')).toBeNull()
    expect(row.querySelector('[data-team-member-remove]:enabled')).toBeNull()
    await act(async () => field.blur())
    await settle()
    expect(requests.map((r) => r.name)).toEqual(['profiles:setPlannableHours'])
    // the row waits for the server's answer, which no delivery brings, as
    // the store holds nobody but the signed-in person
    expect(memberIds()).toEqual(['inv', 'bot'])
    await answer('profiles:setPlannableHours', 'accept')
    expect(memberIds()).toEqual(['bot'])
  })

  function restoreTimers() {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  }

  async function leadCrew() {
    await load((snap) => {
      snap.profiles[0].org_role = 'user'
      snap.teamMembers.push({ team_id: 'crew', profile_id: snap.profiles[0].id, is_leader: true })
    })
    const { DiscardPrompt } = await import('../../components/DiscardPrompt')
    await show(() => (
      <>
        <pages.TeamPage teamId="crew" setPage={vi.fn()} />
        <DiscardPrompt />
      </>
    ))
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
      ],
    })
    onTestFinished(restoreTimers)
  }

  const advance = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_IGNORE_MS + 1)
    })
  }

  const teamName = () => find<HTMLInputElement>('input[aria-label="Team name"]')
  const hours = (id: string) => find<HTMLInputElement>(`[data-plannable-for="${id}"]`)
  const removeMe = () => find(`[data-settings-team-member="${me()}"] [data-team-member-remove]`)

  it('keeps the name and hours read-only until my last demotion is answered, even outside the search', async () => {
    await leadCrew()
    await click(leader('leo'))
    expect(teamName().readOnly).toBe(false)
    expect(hours(me()).readOnly).toBe(false)
    await answer('teams:setLeader', 'refuse')
    await click(leader(me()))
    expect(teamName().readOnly).toBe(true)
    expect(hours(me()).readOnly).toBe(true)
    await click(leader(me()))
    await click(leader(me()))
    expect(requests.map((r) => r.args.is_leader)).toEqual([false, true, false])
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'leo')
    await advance()
    expect(memberIds()).toEqual(['leo'])
    await answer('teams:setLeader', 'refuse')
    await answer('teams:setLeader', 'refuse')
    expect(hours('leo').readOnly).toBe(true)
    expect(teamName().readOnly).toBe(true)
    await answer('teams:setLeader', 'refuse')
    expect(hours('leo').readOnly).toBe(false)
    expect(teamName().readOnly).toBe(false)
  })

  it('keeps the name and hours read-only through my removal check and immediate write', async () => {
    await leadCrew()
    let finish!: () => void
    network.query.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(removalAnswer())
      }),
    )
    await click(removeMe())
    expect(teamName().readOnly).toBe(false)
    await advance()
    await click(removeMe())
    expect(removeMe().getAttribute('aria-busy')).toBe('true')
    expect(teamName().readOnly).toBe(true)
    expect(hours(me()).readOnly).toBe(true)
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'leo')
    await advance()
    expect(memberIds()).toEqual(['leo'])
    expect(hours('leo').readOnly).toBe(true)
    await act(async () => finish())
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:removeMember',
      args: { profile_id: me(), team_id: 'crew' },
    })
    expect(teamName().readOnly).toBe(true)
    expect(hours('leo').readOnly).toBe(true)
    await answer('teams:removeMember', 'refuse')
    expect(teamName().readOnly).toBe(false)
    expect(hours('leo').readOnly).toBe(false)
  })

  it('allows edits again when I cancel my removal in the task window', async () => {
    await leadCrew()
    network.query.mockResolvedValueOnce({
      ...removalAnswer(),
      people: [{ id: me(), name: server.snap.profiles[0].name, kind: 'person', org_role: 'user' }],
      tasks: 1,
      hidden: 1,
    })
    await click(removeMe())
    await advance()
    await click(removeMe())
    expect(find('[data-access-removal]').textContent).toContain('1 task')
    expect(teamName().readOnly).toBe(true)
    expect(hours('leo').readOnly).toBe(true)
    await click(button('Cancel'))
    expect(requests).toEqual([])
    expect(teamName().readOnly).toBe(false)
    expect(hours('leo').readOnly).toBe(false)
  })

  it('asks before I give up leadership with my unsaved hours held outside the search', async () => {
    await leadCrew()
    const field = find<HTMLInputElement>(`[data-plannable-for="${me()}"]`)
    await act(async () => field.focus())
    await type(field, '0')
    await act(async () => field.blur())
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'relay')
    await advance()
    expect(memberIds()).toEqual([me(), 'bot'])
    await click(leader(me()))
    await advance()
    expect(requests).toEqual([])
    expect(find('[data-discard-prompt]').textContent).toContain('plannable hours')
    await click(find('[data-discard-keep]'))
    expect(field.value).toBe('0')
    expect(leader(me()).getAttribute('aria-checked')).toBe('true')
    await click(leader(me()))
    await advance()
    await click(find('[data-discard-confirm]'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:setLeader',
      args: { profile_id: me(), is_leader: false },
    })
    expect(memberIds()).toEqual(['bot'])
  })

  it('checks for another member’s hours conflict when I confirm my own removal', async () => {
    await leadCrew()
    const field = find<HTMLInputElement>('[data-plannable-for="leo"]')
    await act(async () => field.focus())
    await type(field, '30')
    const leo = server.snap.profiles.find((p) => p.id === 'leo')
    if (!leo) throw new Error('missing member')
    leo.plannable_hours = 36
    await rerun()
    await act(async () => field.blur())
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'planner')
    await advance()
    expect(memberIds()).toEqual(['leo', me()])
    const remove = find(`[data-settings-team-member="${me()}"] [data-team-member-remove]`)
    await click(remove)
    await advance()
    await click(remove)
    await advance()
    expect(previews).toEqual([])
    expect(requests).toEqual([])
    await click(find('[data-discard-keep]'))
    expect(field.value).toBe('30')
    expect(find('[data-draft-conflict]').textContent).toContain('Changed elsewhere to “36”.')
    await click(find('[data-draft-use-saved]'))
    await click(remove)
    await advance()
    await click(remove)
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:removeMember',
      args: { profile_id: me(), team_id: 'crew' },
    })
  })

  it.each(['my hours', 'another member’s hours', 'the team name'])(
    'waits for a save of %s before letting me give up leadership',
    async (edit) => {
      await leadCrew()
      const rename = edit === 'the team name'
      const field = find<HTMLInputElement>(
        rename
          ? 'input[aria-label="Team name"]'
          : `[data-plannable-for="${edit === 'my hours' ? me() : 'leo'}"]`,
      )
      await act(async () => field.focus())
      await type(field, rename ? 'Field crew' : '30')
      await act(async () => field.blur())
      await click(leader(me()))
      const save = rename ? 'teams:update' : 'profiles:setPlannableHours'
      expect(requests.map((r) => r.name)).toEqual([save])
      expect(toast).toHaveBeenLastCalledWith(
        rename
          ? 'Wait for the team name to save, then try again.'
          : 'Wait for plannable hours to save, then try again.',
        'info',
      )
      await answer(save, 'accept')
      await click(leader(me()))
      expect(requests.at(-1)).toMatchObject({
        name: 'teams:setLeader',
        args: { profile_id: me(), is_leader: false },
      })
    },
  )

  it('keeps my reviewed recipient for Leader and a removal confirmed across a search', async () => {
    await load((snap) => {
      snap.profiles[0].invitation_revision = 'claimed'
      snap.teamMembers.push({ team_id: 'crew', profile_id: snap.profiles[0].id, is_leader: true })
    })
    await teamPage()
    const field = find<HTMLInputElement>(`[data-plannable-for="${me()}"]`)
    await type(field, '0')
    const remove = find<HTMLButtonElement>(
      `[data-settings-team-member="${me()}"] [data-team-member-remove]`,
    )
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      await click(remove)
      await type(find<HTMLInputElement>('[data-team-members-search]'), 'relay')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CONFIRM_IGNORE_MS + 1)
      })
      expect(memberIds()).toEqual([me(), 'bot'])
      expect(leader(me()).getAttribute('aria-checked')).toBe('true')
      await click(leader(me()))
      expect(field.readOnly).toBe(false)
      expect(teamName().readOnly).toBe(false)
      expect(requests.at(-1)).toMatchObject({
        name: 'teams:setLeader',
        args: { profile_id: me(), is_leader: false, expected_recipient: 'claimed' },
      })
      await answer('teams:setLeader', 'refuse')
      await click(remove)
      expect(previews.at(-1)).toMatchObject({
        change: { user_id: me(), expected_recipient: 'claimed' },
      })
      expect(requests.at(-1)).toMatchObject({
        name: 'teams:removeMember',
        args: { profile_id: me(), expected_recipient: 'claimed' },
      })
      expect(field.readOnly).toBe(false)
      expect(teamName().readOnly).toBe(false)
      await answer('teams:removeMember', 'refuse')
      expect(field.value).toBe('0')
      expect(leader(me()).getAttribute('aria-checked')).toBe('true')
    } finally {
      restoreTimers()
    }
  })

  it.each(['refuse', 'accept'] as const)(
    'keeps the focused hours conflict while removing a member and after the answer (%s)',
    async (outcome) => {
      await load()
      await teamPage()
      const field = find<HTMLInputElement>('[data-plannable-for="leo"]')
      await act(async () => field.focus())
      await type(field, '30')
      const leo = server.snap.profiles.find((p) => p.id === 'leo')
      if (!leo) throw new Error('missing member')
      leo.plannable_hours = 36
      await rerun()
      const row = find('[data-settings-team-member="leo"]')
      const remove = find<HTMLButtonElement>(
        '[data-settings-team-member="leo"] [data-team-member-remove]',
      )
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      try {
        await click(remove)
        await vi.advanceTimersByTimeAsync(CONFIRM_IGNORE_MS + 1)
        await click(remove)
      } finally {
        restoreTimers()
      }
      expect(requests.at(-1)?.name).toBe('teams:removeMember')
      expect(document.activeElement).toBe(field)
      expect(row.querySelector('[data-team-leader-toggle]')).toBeNull()
      expect(remove.disabled).toBe(true)
      if (outcome === 'accept') {
        server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'leo')
        await rerun()
      }
      await answer('teams:removeMember', outcome)
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('30')
      expect(row.querySelector('[data-draft-conflict]')?.textContent).toContain(
        'Changed elsewhere to “36”.',
      )
      expect(remove.disabled).toBe(outcome === 'accept')
      await click(find('[data-draft-use-saved]'))
      expect(memberIds().includes('leo')).toBe(outcome === 'refuse')
    },
  )

  it('keeps a row whose hours save waits through a search, and shows the refused hours and the conflict in it', async () => {
    await load()
    await teamPage()
    const field = find<HTMLInputElement>('[data-plannable-for="leo"]')
    await act(async () => field.focus())
    await type(field, '30')
    await act(async () => field.blur())
    await settle()
    expect(requests.map((r) => r.name)).toEqual(['profiles:setPlannableHours'])
    // the search starts while the save waits, its paint reading as saved
    await type(find<HTMLInputElement>('[data-team-members-search]'), 'relay')
    await rest()
    expect(memberIds()).toEqual(['leo', 'bot'])
    expect(find('[data-settings-team-member="leo"] [data-team-member-kept]').textContent).toBe(
      'Not in this list',
    )
    // someone else set 36 first, so the server refuses the save over it
    const leo = server.snap.profiles.find((p) => p.id === 'leo')
    if (leo) leo.plannable_hours = 36
    await act(async () =>
      server.publish({ ...server.snap, delivered_at: '2026-09-15T09:00:00.000Z' }),
    )
    const request = requests.find((r) => r.name === 'profiles:setPlannableHours')
    await act(async () =>
      request?.reject(
        new ConvexError({
          code: 'conflict',
          reason: 'field_changed',
          message: 'plannable_hours changed since you read it',
          changes: [{ record: 'profile', id: 'leo', field: 'plannable_hours', by: null, at: NOW }],
        }),
      ),
    )
    await settle()
    // the same field holds the typed hours; the page cannot tell the value
    // the server keeps until a read holds Leo again, as the store holds
    // nobody but the signed-in person
    expect(memberIds()).toEqual(['leo', 'bot'])
    expect(find<HTMLInputElement>('[data-plannable-for="leo"]')).toBe(field)
    expect(field.value).toBe('30')
    expect(
      document.querySelector('[data-settings-team-member="leo"] [data-draft-conflict]'),
    ).toBeNull()
    // the search goes, and the list's answer brings the value the server keeps
    await type(find<HTMLInputElement>('[data-team-members-search]'), '')
    await rest()
    expect(find<HTMLInputElement>('[data-plannable-for="leo"]')).toBe(field)
    expect(field.value).toBe('30')
    expect(find('[data-settings-team-member="leo"] [data-draft-conflict]').textContent).toContain(
      'Changed elsewhere to “36”.',
    )
    // Use saved lets the draft go
    await click(find('[data-settings-team-member="leo"] [data-draft-use-saved]'))
    expect(field.value).toBe('36')
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
  })

  it('keeps a member added here as Added until a batch holds them, and offers only who may join', async () => {
    await load()
    await teamPage()
    // nothing is read until the picker opens
    expect(queries).toEqual([])
    await click(find('[data-team-member-picker]'))
    expect(queries.map((q) => q.name)).toEqual(['teams:addable'])
    const offered = [...document.querySelectorAll<HTMLElement>('[data-team-member-choice]')].map(
      (c) => [
        c.dataset.teamMemberChoice,
        c.querySelector('.truncate')?.textContent,
        c.querySelector('.ml-auto')?.textContent ?? null,
      ],
    )
    expect(offered).toEqual([
      ['inv', 'Ina Invited', 'Invited'],
      ['off', 'Oli Off', 'Inactive'],
      [me(), 'Planner', null],
    ])
    await click(document.querySelector('[data-team-member-choice="off"]'))
    expect(document.querySelector('[data-team-member-choices]')).toBeNull()
    expect(find('[data-team-member-picker]').textContent).toContain('Oli Off')
    // the list shows one member a batch, so Oli sorts past what it loaded
    server.force = { batch: 1 }
    await rerun()
    expect(memberIds()).toEqual(['leo'])
    await click(find('[data-team-member-add]'))
    expect(requests.map((r) => [r.name, r.args.profile_id])).toEqual([['teams:addMember', 'off']])
    expect(find('[data-team-member-picker]').textContent).toContain('Add member…')
    expect(memberIds()).toEqual(['off', 'leo'])
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Saving…',
    )
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await rerun()
    await answer('teams:addMember', 'accept')
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Added',
    )
    expect(memberIds()).toEqual(['off', 'leo'])
    await click(document.querySelector('[data-team-members-more]'))
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
    expect(memberIds()).toEqual(['leo', 'off'])
  })

  it('drops a member added here past the loaded batch once their removal goes through, with no store to tell it', async () => {
    await load(undefined, (held) => {
      held.teams = held.teams.filter((t) => t.id !== 'crew')
      held.teamMembers = held.teamMembers.filter((m) => m.team_id !== 'crew')
    })
    await teamPage()
    await click(find('[data-team-member-picker]'))
    await click(document.querySelector('[data-team-member-choice="off"]'))
    // the list shows one member a batch, so Oli sorts past what it loaded
    server.force = { batch: 1 }
    await rerun()
    expect(memberIds()).toEqual(['leo'])
    await click(find('[data-team-member-add]'))
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await answer('teams:addMember', 'accept')
    await rerun()
    expect(memberIds()).toEqual(['off', 'leo'])
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Added',
    )
    const remove = () =>
      find<HTMLButtonElement>('[data-settings-team-member="off"] [data-team-member-remove]')
    await click(remove())
    // the second press counts past the confirm's ignore time
    await act(async () => await new Promise((r) => setTimeout(r, CONFIRM_IGNORE_MS + 50)))
    await click(remove())
    await settle()
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:removeMember',
      args: { team_id: 'crew', profile_id: 'off' },
    })
    expect(memberIds()).toEqual(['leo'])
    // the server removes her and accepts; the list has still not reached
    // her place, and the kept row does not come back
    server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'off')
    await answer('teams:removeMember', 'accept')
    await rerun()
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
    expect(memberIds()).toEqual(['leo'])
  })

  it('keeps a member as Saving… until the full list includes them or the server answers', async () => {
    await load()
    await teamPage()
    // Crew fits one batch, so its list has ended
    expect(memberIds()).toEqual(['leo', 'bot', 'vic'])
    const add = async (id: string) => {
      await click(find('[data-team-member-picker]'))
      await click(document.querySelector(`[data-team-member-choice="${id}"]`))
      await click(find('[data-team-member-add]'))
    }
    await add('off')
    expect(requests.map((r) => [r.name, r.args.profile_id])).toEqual([['teams:addMember', 'off']])
    // the ended list's answer is from before the add, so it tells nothing
    expect(memberIds()).toEqual(['off', 'leo', 'bot', 'vic'])
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Saving…',
    )
    // the server reruns the list with the membership before it answers the add
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await rerun()
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
    expect(memberIds()).toEqual(['leo', 'off', 'bot', 'vic'])
    await answer('teams:addMember', 'accept')
    expect(memberIds()).toEqual(['leo', 'off', 'bot', 'vic'])
    // once the server added Ina, the ended list tells that it no longer
    // holds her, as when someone removed her meanwhile
    await add('inv')
    expect(memberIds()).toEqual(['inv', 'leo', 'off', 'bot', 'vic'])
    await answer('teams:addMember', 'accept')
    expect(memberIds()).toEqual(['leo', 'off', 'bot', 'vic'])
  })

  it('keeps a member added again while their first add waits, since the second sends nothing', async () => {
    await load()
    await teamPage()
    const add = async () => {
      await click(find('[data-team-member-picker]'))
      await click(document.querySelector('[data-team-member-choice="off"]'))
      await click(find('[data-team-member-add]'))
    }
    await add()
    // the picker asks the server, which has not added Oli yet, so it offers
    // her again, and the page sends nothing
    await add()
    expect(requests.map((r) => [r.name, r.args.profile_id])).toEqual([['teams:addMember', 'off']])
    expect(memberIds()).toEqual(['off', 'leo', 'bot', 'vic'])
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Saving…',
    )
    // the server reruns the list with the membership, then answers the add
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await rerun()
    await answer('teams:addMember', 'accept')
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
    expect(memberIds()).toEqual(['leo', 'off', 'bot', 'vic'])
  })

  it('retries an add after a removal and drops Added when the server refuses it', async () => {
    await load()
    await teamPage()
    // the lists show one person a batch, so Oli sorts past the members the
    // page loaded, and the picker finds her by a search
    const add = async () => {
      await click(find('[data-team-member-picker]'))
      await type(find<HTMLInputElement>('[data-team-member-picker-search]'), 'oli')
      await rest()
      await click(document.querySelector('[data-team-member-choice="off"]'))
      await click(find('[data-team-member-add]'))
    }
    server.force = { batch: 1 }
    await rerun()
    expect(memberIds()).toEqual(['leo'])
    await add()
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await rerun()
    await answer('teams:addMember', 'accept')
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Added',
    )
    // another admin removes Oli, and the picker offers her again
    server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'off')
    await rerun()
    await add()
    expect(requests.map((r) => [r.name, r.args.profile_id])).toEqual([['teams:addMember', 'off']])
    await answer('teams:addMember', 'refuse')
    expect(memberIds()).toEqual(['leo'])
  })

  it.each(['before', 'after'])(
    'does not restore Added when the invitation changed %s the repeat pick and the add failed',
    async (when) => {
      await load()
      const invited = server.snap.profiles.find((p) => p.id === 'inv')
      if (!invited) throw new Error('missing invitation')
      invited.name = 'Nina Invited'
      invited.invitation_revision = 'first'
      server.force = { batch: 1 }
      await teamPage()
      const add = async () => {
        await click(find('[data-team-member-picker]'))
        await click(find('[data-team-member-choice="inv"]'))
        await click(find('[data-team-member-add]'))
      }
      await add()
      server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: false })
      await rerun()
      await answer('teams:addMember', 'accept')
      expect(find('[data-settings-team-member="inv"] [data-team-member-kept]').textContent).toBe(
        'Added',
      )
      server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'inv')
      if (when === 'before') {
        invited.invitation_revision = 'second'
        invited.auth_user_id = 'account-inv'
      }
      await rerun()
      await click(find('[data-team-member-picker]'))
      await click(find('[data-team-member-choice="inv"]'))
      invited.invitation_revision = 'second'
      await click(find('[data-team-member-add]'))
      expect(requests.at(-1)?.args).toMatchObject({
        profile_id: 'inv',
        expected_recipient: when === 'before' ? 'second' : 'first',
      })
      await answer('teams:addMember', 'refuse')
      expect(memberIds()).toEqual(['leo'])
      await add()
      server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: false })
      await rerun()
      await answer('teams:addMember', 'accept')
      expect(find('[data-settings-team-member="inv"] [data-team-member-kept]').textContent).toBe(
        'Added',
      )
    },
  )

  it('keeps unsaved hours with the current person after removal and a refused add', async () => {
    await load((snap) => {
      snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: true })
    })
    const invited = server.snap.profiles.find((p) => p.id === 'inv')
    if (!invited) throw new Error('missing invitation')
    await teamPage()
    const row = () => find('[data-settings-team-member="inv"]')
    const field = find<HTMLInputElement>('[data-plannable-for="inv"]')
    await act(async () => field.focus())
    await type(field, '0')
    await act(async () => field.blur())
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await act(async () => field.focus())
    server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'inv')
    await rerun()
    expect(document.activeElement).toBe(field)
    expect(
      document.querySelector('[data-settings-team-member="inv"] [data-team-leader-toggle]'),
    ).toBeNull()
    expect(row().querySelector('[data-team-member-remove]:enabled')).toBeNull()
    invited.invitation_revision = 'second'
    invited.name = 'Elle Park'
    invited.org_role = 'viewer'
    await rerun()
    expect(row().textContent).toContain('Elle Park, Viewer')
    expect(field.getAttribute('aria-label')).toContain('Elle Park')
    expect(document.activeElement).toBe(field)
    await act(async () => field.blur())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await type(find<HTMLInputElement>('[data-team-members-search]'), 'leo')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
    } finally {
      restoreTimers()
    }
    expect(memberIds()).toEqual(['inv', 'leo'])
    await click(find('[data-team-member-picker]'))
    await click(find('[data-team-member-choice="inv"]'))
    invited.invitation_revision = 'third'
    invited.name = 'Sarah Park'
    invited.org_role = 'user'
    await rerun()
    await click(find('[data-team-member-add]'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:addMember',
      args: { profile_id: 'inv', expected_recipient: 'second' },
    })
    expect(row().textContent).toContain('Sarah Park')
    await answer('teams:addMember', 'refuse')
    expect(row().textContent).toContain('Sarah Park')
    expect(row().querySelector('[data-viewer-chip]')).toBeNull()
    expect(row().querySelector('[data-team-member-kept]')?.textContent).toBe('Not in this list')
    expect(
      document.querySelector('[data-settings-team-member="inv"] [data-team-leader-toggle]'),
    ).toBeNull()
    expect(row().querySelector('[data-team-member-remove]:enabled')).toBeNull()
    expect(find('[data-plannable-for="inv"]')).toBe(field)
    expect(field.value).toBe('0')
    expect(field.getAttribute('aria-invalid')).toBe('true')
  })

  it('shows the new recipient when adding a member again with unsaved hours', async () => {
    await load((snap) => {
      snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: true })
    })
    await teamPage()
    expect(leader('inv').getAttribute('aria-checked')).toBe('true')
    const field = find<HTMLInputElement>('[data-plannable-for="inv"]')
    await act(async () => field.focus())
    await type(field, '0')
    await act(async () => field.blur())
    await settle()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    const invited = server.snap.profiles.find((p) => p.id === 'inv')
    if (!invited) throw new Error('missing invitation')
    server.snap.teamMembers = server.snap.teamMembers.filter((m) => m.profile_id !== 'inv')
    invited.invitation_revision = 'second'
    invited.name = 'Nina Invited'
    invited.org_role = 'viewer'
    server.force = { batch: 1 }
    await rerun()
    await click(find('[data-team-member-picker]'))
    await click(find('[data-team-member-choice="inv"]'))
    await click(find('[data-team-member-add]'))
    expect(
      document.querySelector('[data-settings-team-member="inv"] [data-team-leader-toggle]'),
    ).toBeNull()
    expect(find('[data-settings-team-member="inv"] [data-viewer-chip]').textContent).toContain(
      'Viewer',
    )
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'inv', is_leader: false })
    await rerun()
    await answer('teams:addMember', 'accept')
    expect(find('[data-settings-team-member="inv"]').textContent).toContain('Nina Invited')
    expect(find<HTMLInputElement>('[data-plannable-for="inv"]').value).toBe('0')
    expect(
      document.querySelector('[data-settings-team-member="inv"] [data-team-leader-toggle]'),
    ).toBeNull()
    invited.org_role = 'user'
    server.force = {}
    await rerun()
    await click(leader('inv'))
    expect(requests.at(-1)).toMatchObject({
      name: 'teams:setLeader',
      args: { profile_id: 'inv', expected_recipient: 'second' },
    })
  })

  it('keeps an added member while the page is hidden, since the answers it holds are from before the add', async () => {
    await load()
    await teamPage()
    await click(find('[data-team-member-picker]'))
    await click(document.querySelector('[data-team-member-choice="off"]'))
    await click(find('[data-team-member-add]'))
    await setVisibility('hidden')
    server.snap.teamMembers.push({ team_id: 'crew', profile_id: 'off', is_leader: false })
    await answer('teams:addMember', 'accept')
    expect(memberIds()).toEqual(['off', 'leo', 'bot', 'vic'])
    // back on the page, the list reads again. Until that read answers, the
    // ended list it shows is from before the add, both in the first render
    // after the return and while it refreshes, so it tells nothing.
    server.reads.hold(true)
    await setVisibility('visible')
    expect(memberIds()).toEqual(['off', 'leo', 'bot', 'vic'])
    expect(find('[data-settings-team-member="off"] [data-team-member-kept]').textContent).toBe(
      'Added',
    )
    server.reads.hold(false)
    await rerun()
    expect(document.querySelector('[data-team-member-kept]')).toBeNull()
    expect(memberIds()).toEqual(['leo', 'off', 'bot', 'vic'])
  })
})

/* -------------------------------------------------------- Add member */

describe('Add member', () => {
  const choices = () =>
    [...document.querySelectorAll<HTMLElement>('[data-team-member-choice]')].map(
      (c) => c.dataset.teamMemberChoice,
    )
  const picker = () => find('[data-team-member-choices]')

  it('keeps the chosen person by id and name through a search, Load more and the popover closing', async () => {
    await load((snap) => {
      for (let i = 0; i < 4; i++) person(snap, `p${i}`, `Person ${i}`)
    })
    server.force = { batch: 2 }
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(choices()).toEqual(['inv', 'off'])
    await click(document.querySelector('[data-team-member-choice="off"]'))
    await click(find('[data-team-member-picker]'))
    await click(document.querySelector('[data-picker-more]'))
    expect(choices()).toEqual(['inv', 'off', 'p0', 'p1'])
    await type(find<HTMLInputElement>('[data-team-member-picker-search]'), 'person 3')
    await rest()
    expect(choices()).toEqual(['p3'])
    expect(queries.at(-1)?.args).toEqual({ org_id: org(), team_id: 'crew', search: 'person 3' })
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    await settle()
    expect(find('[data-team-member-picker]').dataset.teamMemberTarget).toBe('off')
    expect(find('[data-team-member-picker]').textContent).toContain('Oli Off')
  })

  it('says why it lists nobody: refused, not ready, failed with Try again, stopped and the cap', async () => {
    await load()
    server.force = { refused: true }
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(picker().textContent).toContain(
      'Requires an organization admin or a leader of this team.',
    )
    expect(picker().textContent).not.toContain('Nobody else can join this team.')
    await act(async () => root.unmount())
    root = createRoot(container)
    server.force = { notReady: true }
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(picker().textContent).toContain("People can't be listed yet.")
    await act(async () => root.unmount())
    root = createRoot(container)
    server.force = { fail: ['addable'] }
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(picker().textContent).toContain("Couldn't load people.")
    server.force = { stop: 1 }
    await click(button('Try again', picker()))
    expect(picker().textContent).toContain('Showing the people found so far.')
    expect(picker().textContent).not.toContain('No people match.')
    await act(async () => root.unmount())
    root = createRoot(container)
    server.force = { batch: 1 }
    caps.choices = 1
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(picker().textContent).toContain('Search to narrow the list.')
    await act(async () => root.unmount())
    root = createRoot(container)
    server.force = { unavailable: true }
    await teamPage()
    expect(document.body.textContent).toContain('This team is no longer available.')
    // the picker says a team that went is gone, never that a project is
    expect(MEMBER_WORDS.held({ state: 'unavailable' })).toBe('This team is no longer available.')
  })

  it('says nobody else can join only at the real end of a team everyone is in', async () => {
    await load((snap) => {
      for (const p of snap.profiles)
        if (p.org_role !== 'guest' && !['leo', 'vic', 'bot'].includes(p.id))
          snap.teamMembers.push({ team_id: 'crew', profile_id: p.id, is_leader: false })
    })
    await teamPage()
    await click(find('[data-team-member-picker]'))
    expect(choices()).toEqual([])
    expect(picker().textContent).toContain('Nobody else can join this team.')
  })
})

/* ------------------------------------------------------ the Settings shell */

describe('the Settings shell', () => {
  async function openSettings(page: string) {
    const reset = vi.fn()
    function Live() {
      version.usePlannerVersion()
      return (
        <shell.SettingsScreen
          page={page}
          setPage={vi.fn()}
          resetPage={reset}
          onExit={vi.fn()}
          onNewProject={vi.fn()}
          onNewSubProject={vi.fn()}
          onOpenArchivedTasks={vi.fn()}
        />
      )
    }
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Live />
        </TooltipProvider>,
      ),
    )
    await settle()
    return reset
  }

  it("opens a team's page the store does not hold from the server's answer, and moves on when the answer refuses it", async () => {
    await load(undefined, (held) => {
      held.teams = held.teams.filter((t) => t.id !== 'crew')
      held.teamMembers = held.teamMembers.filter((m) => m.team_id !== 'crew')
    })
    let reset = await openSettings('team:crew')
    expect(reset).not.toHaveBeenCalled()
    expect(find('[data-settings-page="team:crew"] h1').textContent).toBe('Crew')
    expect(memberIds()).toEqual(['leo', 'bot', 'vic'])
    // loading and a failure move nothing
    await act(async () => root.unmount())
    root = createRoot(container)
    server.reads.hold(true)
    reset = await openSettings('team:crew')
    expect(reset).not.toHaveBeenCalled()
    server.reads.hold(false)
    server.force = { fail: ['get'] }
    await rerun()
    expect(reset).not.toHaveBeenCalled()
    server.force = { unavailable: true }
    await rerun()
    expect(reset).toHaveBeenCalledWith('preferences')
  })

  it('moves on from a team whose answer does not let the caller manage it', async () => {
    await load((snap) => {
      snap.profiles[0].org_role = 'user'
      snap.teamMembers.push({ team_id: 'bench', profile_id: snap.profiles[0].id, is_leader: true })
    })
    const reset = await openSettings('team:crew')
    expect(reset).toHaveBeenCalledWith('preferences')
  })
})

/* ------------------------------------------------------------ the store */

describe('the store', () => {
  it('answers null for a picker read that failed, and creates a team with the id it is given', async () => {
    await load()
    network.query.mockRejectedValueOnce(new Error('offline'))
    expect(await P.teamMemberChoices({ org_id: org(), team_id: 'crew' }, '', null)).toBeNull()
    expect(
      await P.teamMemberChoices({ org_id: org(), team_id: 'crew' }, 'leo', null),
    ).toMatchObject({ state: 'ready', rows: [] })
    void P.addTeam('Field crew', '11111111-1111-4111-8111-111111111111')
    void P.addTeam('Other crew')
    const sent = requests.filter((r) => r.name === 'teams:create').map((r) => r.args)
    expect(sent[0]).toMatchObject({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Field crew',
    })
    expect(sent[1].id).toMatch(/^[0-9a-f-]{36}$/)
    // the store paints no team: it holds only the signed-in person's own,
    // and the page keeps a made team's row itself
    expect(P.teamById('11111111-1111-4111-8111-111111111111')).toBeUndefined()
  })
})
