// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { getFunctionName, makeFunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { NO_PASSWORD_LOGIN } from '../../../convex/lib/email'
import { CHOSEN_TEAM_GONE, LIMITS } from '../../../convex/lib/limits'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import { TooltipProvider } from '../../components/ui/tooltip'
import { confirmCandidate, pressEnter } from '../../lib/composition.setup'
import { limitSentence, sentence } from '../../lib/fieldLimits'
import type { InviteDeliveryRow } from '../../lib/inviteDeliveries'
import { WHOLE } from '../../store/guard/liveDouble.setup'
import {
  type ForcedPeopleSettings,
  isPeopleSettingsRead,
  peopleSettingsServer,
  type StandInKey,
} from '../../store/peopleSettingsStandIn.setup'
import { plannerFixture, type Snapshot } from '../../store/plannerFixture.setup'
import { isTeamSettingsRead, teamSettingsServer } from '../../store/teamSettingsStandIn.setup'

/* Organization > Users on the real store, its people read from the server
   a page at a time (people.settingsPage), which the people stand-in
   answers from the workspace the server holds (`snap`): the list and its
   ends, the rows kept through a search or a page move, the last-admin lock
   from the server's count, an agent's key lines and key panel read once
   (tokens.agentKeys), guests, invitation labels, the phone's user page and
   Settings' check of it, adding a person and editing an invitation's
   address. The fixture admin (me, Planner) manages Atlas, a Standard user
   agent, and Anna, invited at a Unicode domain. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
const invitationAccess = vi.fn()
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

type Profile = Snapshot['profiles'][number]
type Pending = {
  name: string
  args: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (e: unknown) => void
}

// Imported after resetModules, so they share the store's module instances.
let pages: {
  users: typeof import('./UsersSettings')
  controls: typeof import('./UserControls')
  invites: typeof import('../../lib/inviteDeliveries')
  person: typeof import('./usePersonSettings')
  settings: typeof import('../Settings')
  version: typeof import('../../store/usePlannerVersion')
}
let store: typeof import('../../store/planner')
let safety: typeof import('../../lib/updateSafety')
let snap: Snapshot
let me: Profile
let server: ReturnType<typeof peopleSettingsServer>
let teamReads: ReturnType<typeof teamSettingsServer>
let force: ForcedPeopleSettings
let extra: {
  keys: StandInKey[]
  deliveries: InviteDeliveryRow[]
  methods: Map<string, SignInMethod>
}
let pending: Pending[]
let publish: (value: Snapshot) => void
let publishDomains: (domains: { domain: string; method: 'microsoft' | 'google' }[]) => void
let container: HTMLDivElement
let root: Root

/* A profile of the fixture's organization like me, a standard user with a
   login unless `over` says otherwise. */
const person = (id: string, name: string, over: Partial<Profile> = {}): Profile => ({
  ...me,
  id,
  name,
  org_role: 'user',
  auth_user_id: `account-${id}`,
  email: `${id}@example.test`,
  ...over,
})

/* `count` people named "Person 00" and on, which sort after Anna and Atlas
   and before Planner (me). */
const people = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => {
    const n = String(from + i).padStart(2, '0')
    return person(`p${n}`, `Person ${n}`)
  })

/* A key of `agent` as the server lists it. */
const keyOf = (agent: string, n: number, over: Partial<StandInKey> = {}): StandInKey => ({
  id: `${agent}-key-${n}`,
  agentId: agent,
  name: `Key ${n}`,
  prefix: `qva_00${n}...abcd${n}`,
  createdAt: `2026-10-0${n}T08:00:00.000Z`,
  lastUsedAt: null,
  revokedAt: null,
  ...over,
})

/* Loads the store over the fixture, with `build` adding to the workspace
   the server and the store both hold. */
async function load(build: (s: Snapshot) => void = () => {}) {
  vi.resetModules()
  snap = plannerFixture()
  me = snap.profiles[0]
  snap.profiles.push(
    person('atlas', 'Atlas', { kind: 'agent', auth_user_id: undefined, email: undefined }),
    person('anna', 'Anna Berg', { auth_user_id: undefined, email: 'anna@xn--bcher-kva.de' }),
  )
  build(snap)
  force = {}
  extra = { keys: [], deliveries: [], methods: new Map() }
  pending = []
  server = peopleSettingsServer(
    () => snap,
    () => force,
    () => extra,
  )
  teamReads = teamSettingsServer(() => snap)
  invitationAccess.mockReset().mockResolvedValue(null)
  network.query.mockImplementation((ref, args) => {
    const name = getFunctionName(ref)
    if (name === 'profiles:invitationAccess') return invitationAccess(args)
    if (isPeopleSettingsRead(name)) return server.query(name, args)
    if (isTeamSettingsRead(name)) return teamReads.query(name, args)
    return Promise.resolve([])
  })
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    if (name === 'signIn:domains') {
      publishDomains = next
      next([{ domain: 'company.test', method: 'microsoft' }])
      return () => {}
    }
    if (isPeopleSettingsRead(name)) return server.watch(name, args, next, fail)
    if (name === 'billing:status') {
      next({ writable: true })
      return () => {}
    }
    if (name === WHOLE) publish = next
    next(structuredClone(snap))
    return () => {}
  })
  network.mutation.mockImplementation((ref, args) => {
    const name = getFunctionName(ref)
    if (name === 'identity:claimMySeats') return Promise.resolve(null)
    if (name === 'tokens:createAgentKey') {
      extra.keys.push({
        id: args.id,
        agentId: args.agent_id,
        name: args.name,
        prefix: args.key_prefix,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        revokedAt: null,
      })
      return Promise.resolve({ id: args.id })
    }
    if (name === 'tokens:revokeAgentKey') {
      const key = extra.keys.find((k) => k.id === args.id)
      if (key) key.revokedAt = new Date().toISOString()
      return Promise.resolve(true)
    }
    if (name === 'tokens:deleteAgentKey') {
      extra.keys = extra.keys.filter((k) => k.id !== args.id)
      return Promise.resolve(true)
    }
    return new Promise((resolve, reject) => pending.push({ name, args, resolve, reject }))
  })
  store = await import('../../store/planner')
  await store.initStore()
  pages = {
    users: await import('./UsersSettings'),
    controls: await import('./UserControls'),
    invites: await import('../../lib/inviteDeliveries'),
    person: await import('./usePersonSettings'),
    settings: await import('../Settings'),
    version: await import('../../store/usePlannerVersion'),
  }
  safety = await import('../../lib/updateSafety')
}

const narrowScreen = (narrow: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: narrow, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  narrowScreen(false)
  window.showToast = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  // a test that timed out inside a pause leaves the fake timers on
  vi.useRealTimers()
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(document, 'visibilityState')
  vi.unstubAllGlobals()
  network.mutation.mockReset()
  network.query.mockReset()
  network.onUpdate.mockReset()
})

/* Re-renders on every store change, as the app's shell does. */
function Live({ page }: { page: () => React.ReactNode }) {
  pages.version.usePlannerVersion()
  return <>{page()}</>
}

/* Lets the reads, the key hashing and the calls settle. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
}
/* Lets a search rest past its 250 ms and settle. */
const rest = async () => {
  await act(async () => await new Promise((r) => setTimeout(r, 300)))
  await settle()
}

async function render(page: () => React.ReactNode) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Live page={page} />
      </TooltipProvider>,
    ),
  )
  await settle()
}

/* Renders the Users page. */
const show = () => render(() => <pages.users.OrgUsersPage setPage={vi.fn()} />)

async function invitationServer(email: string, canCreateProjects = false) {
  const { as, newT, plantSeat, withOrg } = await import('../../../convex/tests/helpers.setup')
  const t = newT()
  const { admin, org } = await withOrg(t)
  const seat = await plantSeat(t, {
    org_id: org.id,
    email,
    can_create_projects: canCreateProjects || undefined,
  })
  const caller = as(t, admin)
  return async (...writes: Pending[]) => {
    for (const { name, args } of writes) {
      await caller.mutation(makeFunctionReference<'mutation'>(name), {
        ...args,
        org_id: org.id,
        id: seat.id,
      })
    }
    const saved = await t.run((ctx) => ctx.db.get(seat._id))
    if (!saved) throw new Error('Missing invitation')
    return saved
  }
}

function find<T extends Element = HTMLElement>(selector: string, within: ParentNode = container) {
  const element = within.querySelector<T>(selector)
  if (!element) throw new Error(`Missing ${selector}`)
  return element
}
const has = (selector: string) => container.querySelector(selector) !== null
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)]
const pageRows = () => all('[data-org-users] [data-users-page-row]').map((r) => r.dataset.userRow)
const keptRows = () =>
  all('[data-org-users] [data-user-kept]').map((r) => [r.dataset.userRow, r.dataset.userKept])
const end = () => find('[data-users-end]')
const keyLine = (id: string) => find(`[data-agent-keyline="${id}"]`).textContent
const nameField = () => find<HTMLInputElement>('[data-agent-keys="atlas"] input')
const newKey = () => find<HTMLButtonElement>('[data-new-agent-key="atlas"]')
const createCalls = () =>
  network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'tokens:createAgentKey')
const keyReads = () =>
  network.query.mock.calls
    .filter(([ref]) => getFunctionName(ref) === 'tokens:agentKeys')
    .map(([, args]) => args.agent_ids as string[])
const opened = (name: string) => server.open().filter((r) => r.name === name)

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/* Pastes `text` into `input` and answers whether the page took the paste
   over; the browser inserts it otherwise, which jsdom does not. */
async function paste(input: HTMLInputElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (format: string) => (format === 'text/plain' ? text : '') },
  })
  await act(async () => input.dispatchEvent(event))
  return event.defaultPrevented
}
/* Presses `element` as a pointer does in a browser, focus moving to it
   first and then the click. */
async function click(element: HTMLElement) {
  await act(async () => {
    element.focus()
    element.click()
  })
  await settle()
}
/* Types `text` in the search box, which takes focus first, as a person's
   typing gives it, and lets the search rest. */
const search = async (text: string) => {
  const box = find<HTMLInputElement>('[data-users-search]')
  await act(async () => box.focus())
  await type(box, text)
  await rest()
}

/* Renders the Users page, recording Atlas's key line at every commit,
   also one an effect replaces before a browser would paint it, beside
   whether Zeta Bot's row was on screen. */
async function showRecorded() {
  const seen: { line: string | null; zbot: boolean }[] = []
  const record = () =>
    seen.push({
      line: container.querySelector('[data-agent-keyline="atlas"]')?.textContent ?? null,
      zbot: has('[data-user-row="zbot"]'),
    })
  await render(() => (
    <Profiler id="users" onRender={record}>
      <pages.users.OrgUsersPage setPage={vi.fn()} />
    </Profiler>
  ))
  return seen
}

/* Holds every tokens.agentKeys read from now on. The answer it returns
   lets them answer from the server as it stands then, and settles. */
function holdKeyReads() {
  const real = network.query.getMockImplementation()
  if (!real) throw new Error('No query answers')
  const held: (() => void)[] = []
  network.query.mockImplementation((ref, args) =>
    getFunctionName(ref) === 'tokens:agentKeys'
      ? new Promise((resolve) => held.push(() => resolve(real(ref, args))))
      : real(ref, args),
  )
  return async () => {
    network.query.mockImplementation(real)
    await act(async () => {
      for (const answer of held) answer()
    })
    await settle()
  }
}

/* Renders the Users page and opens Atlas's keys. */
async function openKeys() {
  await show()
  await click(find('[data-user-row="atlas"] button[aria-label="Manage this agent\'s keys"]'))
}

const sentNames = () => network.mutation.mock.calls.map(([ref]) => getFunctionName(ref))

/* Settings on page `initial`, as the app's shell holds it, telling `reset`
   where Settings' check sends it. */
function Screen({ initial, reset = vi.fn() }: { initial: string; reset?: (page: string) => void }) {
  const [page, setPage] = useState(initial)
  return (
    <pages.settings.SettingsScreen
      page={page}
      setPage={setPage}
      resetPage={(next) => {
        reset(next)
        setPage(next)
      }}
      onExit={vi.fn()}
      onNewProject={vi.fn()}
      onNewSubProject={vi.fn()}
      onOpenArchivedTasks={vi.fn()}
    />
  )
}

/* --------------------------------------------------------------- the list */

describe('the list', () => {
  it('reads one page at a time with Previous and Next, people before guests, rows shown from the answer', async () => {
    await load((s) => {
      s.profiles.push(...people(30), person('gail', 'Gail Guest', { org_role: 'guest' }))
    })
    await show()
    // one live read of the first page, its arguments in a fixed key order
    expect(opened('people:settingsPage').map((r) => Object.keys(r.args))).toEqual([['org_id']])
    expect(pageRows()).toHaveLength(25)
    expect(pageRows().slice(0, 3)).toEqual(['anna', 'atlas', 'p00'])
    expect(has('[data-org-guests]')).toBe(false)
    expect(find('[data-org-users]').dataset.usersState).toBe('ok')
    // a rename in this session shows at once, before the server holds it:
    // the field keeps what it sent, as the store holds nobody else
    const renamed = find<HTMLInputElement>('input[data-user-name="p00"]')
    await act(async () => renamed.focus())
    await type(renamed, 'Paula Renamed')
    await act(async () => renamed.blur())
    await settle()
    expect(pending.map((p) => p.name)).toContain('profiles:update')
    expect(find<HTMLInputElement>('input[data-user-name="p00"]').value).toBe('Paula Renamed')
    await act(async () => pending.find((p) => p.name === 'profiles:update')?.resolve(null))
    await settle()

    const next = find<HTMLButtonElement>('[data-users-next]')
    next.focus()
    await click(next)
    expect(pageRows()).toEqual(['p23', 'p24', 'p25', 'p26', 'p27', 'p28', 'p29', me.id, 'gail'])
    expect(find('[data-org-guests]').textContent).toContain('Guests')
    expect(find('[data-org-guests]').textContent).toContain(
      'Guest hours apply within this organization.',
    )
    expect(has('[data-guest-row]')).toBe(true)
    // focus moves to the first row's name field
    expect(document.activeElement).toBe(find('input[data-user-name="p23"]'))
    expect(opened('people:settingsPage').map((r) => Object.keys(r.args))).toEqual([
      ['org_id', 'after'],
    ])
    await click(find('[data-users-previous]'))
    expect(pageRows()).toHaveLength(25)
    expect(has('[data-users-previous]')).toBe(false)
  })

  it('searches names and addresses on the server once typing rests, from the first page', async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    await click(find('[data-users-next]'))
    await type(find<HTMLInputElement>('[data-users-search]'), 'p05@example')
    // nothing goes to the server before the typing rests
    expect(opened('people:settingsPage').map((r) => r.args.search)).toEqual([undefined])
    await rest()
    expect(opened('people:settingsPage').map((r) => r.args)).toEqual([
      { org_id: snap.orgs[0].id, search: 'p05@example' },
    ])
    expect(pageRows()).toEqual(['p05'])
    await search('nobody here')
    expect(end().textContent).toBe('No people match.')
    expect(end().dataset.usersEnd).toBe('none')
    // Escape clears a typed search first
    await act(async () =>
      find('[data-users-search]').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    )
    await rest()
    expect(pageRows()).toHaveLength(25)
  })

  it('says every end of the page, and never no match where a page stopped or failed', async () => {
    await load((s) => s.profiles.push(...people(30)))
    force = { notReady: true }
    await show()
    expect(end().textContent).toBe('The user list is not ready yet. Try again in a few minutes.')
    expect(pageRows()).toEqual([])
    force = { stop: 3 }
    await act(async () => server.rerun())
    await search('nobody here')
    expect(end().textContent).toContain(
      'Qivo checked part of the list and found nothing there yet. Next continues.',
    )
    expect(end().textContent).not.toContain('No people match.')
    await search('')
    expect(end().textContent).toContain('Qivo checked part of the list. Next continues.')
    force = { fail: ['settingsPage'] }
    await act(async () => server.rerun())
    expect(end().textContent).toContain("Couldn't load people.")
    expect(end().getAttribute('role')).toBe('alert')
    force = {}
    await click(find('[data-users-end] [data-page-retry]'))
    expect(pageRows()).toHaveLength(25)
    // a search past the limit keeps the last page and says why
    await type(find<HTMLInputElement>('[data-users-search]'), 'x'.repeat(LIMITS.search.max + 1))
    expect(end().textContent).toBe(limitSentence(LIMITS.search))
  })

  it('writes a person the store does not hold from the answer, each control once with what the row showed', async () => {
    await load()
    await show()
    // the server holds a person the store does not
    snap.profiles.push(person('aaron', 'Aaron Unheld', { plannable_hours: 30 }))
    await act(async () => server.rerun())
    await settle()
    const org = snap.orgs[0].id
    const row = find('[data-user-row="aaron"]')
    expect(pageRows()[0]).toBe('aaron')
    // the face comes from people.byIds, never Unassigned, and nothing waits
    expect(opened('people:byIds').some((r) => (r.args.ids as string[]).includes('aaron'))).toBe(
      true,
    )
    await act(async () => await new Promise((r) => setTimeout(r, 40)))
    expect(row.querySelector('[data-avatar="aaron"]')?.getAttribute('aria-label')).toBe(
      'Aaron Unheld',
    )
    expect(row.querySelector('[aria-label="Unassigned"]')).toBeNull()
    expect(row.querySelector('[data-user-waiting]')).toBeNull()
    expect(container.textContent).not.toContain('Loading this person…')
    // the name
    const name = find<HTMLInputElement>('input[data-user-name="aaron"]')
    await act(async () => name.focus())
    await type(name, 'Aaron Renamed')
    await act(async () => name.blur())
    await settle()
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: {
        org_id: org,
        id: 'aaron',
        patch: { name: 'Aaron Renamed' },
        expected: { name: 'Aaron Unheld' },
      },
    })
    // the hours
    const hours = find<HTMLInputElement>('[data-plannable-for="aaron"]')
    await act(async () => hours.focus())
    await type(hours, '28')
    await act(async () => hours.blur())
    await settle()
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:setPlannableHours',
      args: { org_id: org, profile_id: 'aaron', hours: 28, expected: { plannable_hours: 30 } },
    })
    // the role
    const role = find<HTMLSelectElement>('[data-user-role="aaron"]')
    expect(role.disabled).toBe(false)
    await act(async () => {
      role.value = 'viewer'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: {
        org_id: org,
        id: 'aaron',
        patch: { org_role: 'viewer' },
        expected: { org_role: 'user' },
      },
    })
    // Remove: the row hides while the removal is on its way, and a refusal
    // brings it back, with no store paint to tell it
    const remove = () =>
      find<HTMLButtonElement>(
        '[data-user-row="aaron"] button[aria-label^="Remove from the organization"], [data-user-row="aaron"] button[aria-label="Click again to confirm removal"]',
      )
    expect(remove().disabled).toBe(false)
    await click(remove())
    // the second press counts past the confirm's ignore time
    await act(async () => await new Promise((r) => setTimeout(r, 550)))
    await click(remove())
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:remove',
      args: { org_id: org, id: 'aaron' },
    })
    expect(has('[data-user-row="aaron"]')).toBe(false)
    await act(async () =>
      pending.at(-1)?.reject(new ConvexError({ code: 'rule', message: 'the server said no' })),
    )
    await settle()
    expect(has('[data-user-row="aaron"]')).toBe(true)
  })

  it("sends a row's invitation, project right and address for a person the store does not hold", async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    await show()
    // the server holds a pending person the store does not, whose
    // invitation email the hourly cap held back
    snap.profiles.push(person('abby', 'Abby Unheld', { auth_user_id: undefined }))
    extra.deliveries.push({
      profile_id: 'abby',
      email: 'abby@example.test',
      state: 'held',
      since: new Date().toISOString(),
      free_at: null,
    })
    await act(async () => server.rerun())
    await settle()
    const org = snap.orgs[0].id
    expect(opened('invites:deliveries').at(-1)?.args.profile_ids).toContain('abby')
    const again = find<HTMLButtonElement>('[data-invite-again="abby"]')
    expect(again.disabled).toBe(false)
    expect(again.hasAttribute('data-user-waiting')).toBe(false)
    await click(again)
    expect(pending.at(-1)).toMatchObject({
      name: 'invites:sendAgain',
      args: { org_id: org, profile_id: 'abby', expected_email: 'abby@example.test' },
    })
    const right = find<HTMLButtonElement>('[data-can-create-projects="abby"]')
    expect(right.disabled).toBe(false)
    await click(right)
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: {
        org_id: org,
        id: 'abby',
        patch: { can_create_projects: true },
        expected: { can_create_projects: false },
      },
    })
    // the address of an invitation takes a change, with the address shown
    // as its expected value
    const address = find<HTMLInputElement>('input[data-user-email="abby"]')
    await act(async () => address.focus())
    await type(address, 'abby.new@example.test')
    await act(async () => address.blur())
    await settle()
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: {
        org_id: org,
        id: 'abby',
        patch: { email: 'abby.new@example.test' },
        expected: { email: 'abby@example.test' },
      },
    })
  })

  it('sends a project right turned back before the first answer, so the server and the box end unticked', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
      s.profiles.push(person('abby', 'Abby Unheld'))
    })
    await show()
    const abby = () => snap.profiles.find((p) => p.id === 'abby')
    const box = () => find<HTMLButtonElement>('[data-can-create-projects="abby"]')
    const updates = () => pending.filter((p) => p.name === 'profiles:update')
    expect(box().getAttribute('aria-checked')).toBe('false')
    await click(box())
    expect(box().getAttribute('aria-checked')).toBe('true')
    // turned back before the server answered the first click
    await click(box())
    expect(box().getAttribute('aria-checked')).toBe('false')
    expect(updates().map((p) => p.args)).toMatchObject([
      {
        id: 'abby',
        patch: { can_create_projects: true },
        expected: { can_create_projects: false },
      },
      {
        id: 'abby',
        patch: { can_create_projects: false },
        expected: { can_create_projects: true },
      },
    ])
    // the server takes both in order; the box shows the newest choice
    // while the second waits, and then the page's read
    const [first, second] = updates()
    Object.assign(abby() ?? {}, { can_create_projects: true })
    await act(async () => server.rerun())
    await act(async () => first.resolve(null))
    await settle()
    expect(box().getAttribute('aria-checked')).toBe('false')
    Object.assign(abby() ?? {}, { can_create_projects: undefined })
    await act(async () => server.rerun())
    await act(async () => second.resolve(null))
    await settle()
    expect(abby()?.can_create_projects).toBeUndefined()
    expect(box().getAttribute('aria-checked')).toBe('false')
  })

  it('reads nothing while the tab is hidden, and reads again on return', async () => {
    await load()
    await show()
    expect(opened('people:settingsPage')).toHaveLength(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(opened('people:settingsPage')).toHaveLength(0)
    expect(pageRows()).toHaveLength(3)
    const reads = keyReads().length
    server.hold(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(opened('people:settingsPage')).toHaveLength(1)
    expect(find('[data-org-users]').dataset.usersState).toBe('refreshing')
    server.hold(false)
    await act(async () => server.rerun())
    await settle()
    expect(find('[data-org-users]').dataset.usersState).toBe('ok')
    // the return reads the key lines again, once
    expect(keyReads().length).toBe(reads + 1)
  })

  it('opens on the page it was left on, read again', async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    await click(find('[data-users-next]'))
    await act(async () => root.render(null))
    expect(opened('people:settingsPage')).toHaveLength(0)
    await show()
    expect(pageRows()[0]).toBe('p23')
    expect(opened('people:settingsPage')[0].args).toHaveProperty('after')
  })
})

/* ------------------------------------------------------------ kept rows */

describe('kept rows', () => {
  it('keeps a person added here, Added, until a page holds them, and drops one the server refused', async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    await type(find<HTMLInputElement>('input[aria-label="New person name"]'), 'Zed New')
    await type(find<HTMLInputElement>('[data-add-email]'), 'zed@example.test')
    await click(find('[data-add-user]'))
    const create = pending.find((p) => p.name === 'profiles:create')
    const id = String(create?.args.id)
    expect(keptRows()).toEqual([[id, 'added']])
    expect(find(`[data-user-row="${id}"] [data-kept-note]`).textContent).toBe('Added')
    // the server holds them on the second page; the first does not
    snap.profiles.push(person(id, 'Zed New'))
    await act(async () => server.rerun())
    expect(keptRows()).toEqual([[id, 'added']])
    // the next add waits for this one's answer
    expect(find<HTMLButtonElement>('[data-add-user]').disabled).toBe(true)
    await act(async () => create?.resolve(null))
    await settle()
    expect(keptRows()).toEqual([[id, 'added']])
    await click(find('[data-users-next]'))
    expect(pageRows()).toContain(id)
    expect(keptRows()).toEqual([])
    // once a page has held them, they are no longer kept elsewhere
    await click(find('[data-users-previous]'))
    expect(keptRows()).toEqual([])

    await type(find<HTMLInputElement>('input[aria-label="New person name"]'), 'Yan Refused')
    await type(find<HTMLInputElement>('[data-add-email]'), 'yan@example.test')
    await click(find('[data-add-user]'))
    const refused = pending.filter((p) => p.name === 'profiles:create').at(-1)
    expect(keptRows()).toEqual([[String(refused?.args.id), 'added']])
    await act(async () =>
      refused?.reject(new ConvexError({ code: 'rule', message: 'that address has a seat' })),
    )
    await settle()
    expect(keptRows()).toEqual([])
  })

  it("shows a kept added person's accepted role and deactivation, so the change back goes out", async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    await type(find<HTMLInputElement>('input[aria-label="New person name"]'), 'Zed New')
    await type(find<HTMLInputElement>('[data-add-email]'), 'zed@example.test')
    await click(find('[data-add-user]'))
    const create = pending.find((p) => p.name === 'profiles:create')
    const id = String(create?.args.id)
    // the server holds them past the first page
    snap.profiles.push(person(id, 'Zed New', { auth_user_id: undefined }))
    await act(async () => server.rerun())
    await act(async () => create?.resolve(null))
    await settle()
    expect(keptRows()).toEqual([[id, 'added']])
    const zed = () => snap.profiles.find((p) => p.id === id)
    const role = () => find<HTMLSelectElement>(`[data-user-role="${id}"]`)
    const choose = async (value: string) => {
      await act(async () => {
        role().value = value
        role().dispatchEvent(new Event('change', { bubbles: true }))
      })
      await settle()
    }
    /* The server stores the write, then answers it. */
    const accept = async (change: Partial<Profile>) => {
      const write = pending.at(-1)
      Object.assign(zed() ?? {}, change)
      await act(async () => server.rerun())
      await act(async () => write?.resolve(null))
      await settle()
    }
    await choose('viewer')
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: { id, patch: { org_role: 'viewer' }, expected: { org_role: 'user' } },
    })
    await accept({ org_role: 'viewer' })
    // the kept row shows what the server accepted, which no page holds
    expect(keptRows()).toEqual([[id, 'added']])
    expect(role().value).toBe('viewer')
    expect(has(`[data-user-row="${id}"] [data-viewer-chip]`)).toBe(true)
    // the change back goes out, from the role the row shows
    await choose('user')
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: { id, patch: { org_role: 'user' }, expected: { org_role: 'viewer' } },
    })
    await accept({ org_role: 'user' })
    expect(role().value).toBe('user')
    // a deactivation the server accepted shows, and the reactivation goes out
    await choose('inactive')
    expect(pending.at(-1)).toMatchObject({ name: 'profiles:deactivate', args: { id } })
    await accept({ active: false })
    expect(role().value).toBe('inactive')
    await choose('user')
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: { id, patch: { active: true }, expected: { active: false } },
    })
  })

  it('keeps a kept row inactive when a role change follows its deactivation before either answers', async () => {
    await load((s) => s.profiles.push(...people(30)))
    const apply = await invitationServer('zed@example.test')
    await show()
    await type(find<HTMLInputElement>('input[aria-label="New person name"]'), 'Zed New')
    await type(find<HTMLInputElement>('[data-add-email]'), 'zed@example.test')
    await click(find('[data-add-user]'))
    const create = pending.find((p) => p.name === 'profiles:create')
    const id = String(create?.args.id)
    // the server holds them past the first page
    snap.profiles.push(person(id, 'Zed New', { auth_user_id: undefined }))
    await act(async () => server.rerun())
    await act(async () => create?.resolve(null))
    await settle()
    expect(keptRows()).toEqual([[id, 'added']])
    const role = () => find<HTMLSelectElement>(`[data-user-role="${id}"]`)
    const choose = async (value: string) => {
      await act(async () => {
        role().value = value
        role().dispatchEvent(new Event('change', { bubbles: true }))
      })
      await settle()
    }
    await choose('inactive')
    const deactivation = pending[1]
    expect(deactivation).toMatchObject({ name: 'profiles:deactivate', args: { id } })
    // the row still shows them active, so the role goes out alone
    await choose('viewer')
    const update = pending[2]
    expect(update).toMatchObject({ name: 'profiles:update', args: { id } })
    expect(update.args.patch).toEqual({ org_role: 'viewer' })
    const saved = await act(() => apply(deactivation, update))
    expect(saved).toMatchObject({ active: false, org_role: 'viewer' })
    expect(update.args.expected_invitation).toMatchObject({ active: false })
    Object.assign(snap.profiles.find((p) => p.id === id) ?? {}, {
      active: saved.active,
      org_role: saved.org_role,
    })
    await act(async () => server.rerun())
    await act(async () => deactivation.resolve(null))
    await act(async () => update.resolve(null))
    await settle()
    // the kept row shows what the server holds, an inactive Viewer
    expect(keptRows()).toEqual([[id, 'added']])
    expect(role().value).toBe('inactive')
    expect(has(`[data-user-row="${id}"] [data-viewer-chip]`)).toBe(true)
    // so the next role change sends the reactivation with it
    await choose('user')
    expect(pending.at(-1)).toMatchObject({ name: 'profiles:update', args: { id } })
    expect(pending.at(-1)?.args).toMatchObject({
      patch: { org_role: 'user', active: true },
      expected: { org_role: 'viewer', active: false },
    })
  })

  it('keeps a drafted name, address and hours through a search and a page move, and lets them go once settled', async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    const over = 'x'.repeat(LIMITS.personName.max + 1)
    // a name over the limit and hours out of range stay typed when their
    // field loses focus, refused
    const name = find<HTMLInputElement>('input[data-user-name="p00"]')
    await act(async () => name.focus())
    await type(name, over)
    const hours = find<HTMLInputElement>('[data-plannable-for="p01"]')
    await act(async () => hours.focus())
    await type(hours, '500')
    // an address changed elsewhere while it is typed waits for Use saved or
    // Keep mine
    const email = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => email.focus())
    await type(email, 'anna.new@example.test')
    const anna = snap.profiles.find((p) => p.id === 'anna')
    if (anna) anna.email = 'anna.other@example.test'
    // the page's read reruns with it, as the store holds nobody else
    await act(async () => server.rerun())
    await search('planner')
    expect(pageRows()).toEqual([me.id])
    expect(keptRows().sort()).toEqual(
      [
        ['anna', 'kept'],
        ['p00', 'kept'],
        ['p01', 'kept'],
      ].sort(),
    )
    // the same fields, with their text
    expect(find<HTMLInputElement>('input[data-user-name="p00"]')).toBe(name)
    expect(name.value).toBe(over)
    expect(find<HTMLInputElement>('input[data-user-email="anna"]').value).toBe(
      'anna.new@example.test',
    )
    expect(find<HTMLInputElement>('[data-plannable-for="p01"]').value).toBe('500')
    expect(find('[data-user-row="p00"] [data-kept-note]').textContent).toBe('Not on this page')
    expect(sentNames()).not.toContain('profiles:update')
    await search('')
    expect(keptRows()).toEqual([])
    await click(find('[data-users-next]'))
    expect(find<HTMLInputElement>('input[data-user-name="p00"]').value).toBe(over)
    // a kept row stays while its field holds focus, also as its text passes
    // through the saved name
    const kept = find<HTMLInputElement>('input[data-user-name="p00"]')
    await act(async () => kept.focus())
    await type(kept, 'Person 00')
    expect(keptRows().map(([id]) => id)).toContain('p00')
    await type(kept, over)
    // Escape puts the saved name back, and the row is no longer kept
    await act(async () =>
      find('input[data-user-name="p00"]').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    )
    // the field's open tooltip takes the press and sends it on (passEscapeOn)
    await vi.waitFor(() => expect(keptRows().map(([id]) => id)).not.toContain('p00'))
    expect(
      keptRows()
        .map(([id]) => id)
        .sort(),
    ).toEqual(['anna', 'p01'])
  })

  it('keeps a row whose rename or address waits for the server through a search, and brings a refused one back in it', async () => {
    await load((s) => s.profiles.push(...people(30)))
    await show()
    const name = find<HTMLInputElement>('input[data-user-name="p00"]')
    await act(async () => name.focus())
    await type(name, 'Paula New')
    const email = find<HTMLInputElement>('input[data-user-email="anna"]')
    // focus moves on, so the rename saves on its way out, and the address
    // as the search box takes focus
    await act(async () => email.focus())
    await type(email, 'anna.new@example.test')
    await search('planner')
    const sent = (id: string) =>
      pending.find((p) => p.name === 'profiles:update' && p.args.id === id)
    expect(sent('p00')?.args).toMatchObject({ patch: { name: 'Paula New' } })
    expect(sent('anna')?.args.patch).toEqual({ email: 'anna.new@example.test' })
    // both read as saved, but the rows wait for the server's answers
    expect(pageRows()).toEqual([me.id])
    expect(keptRows().sort()).toEqual(
      [
        ['anna', 'kept'],
        ['p00', 'kept'],
      ].sort(),
    )
    // the server takes the address, and Anna's row goes
    await act(async () => sent('anna')?.resolve(null))
    await settle()
    expect(keptRows()).toEqual([['p00', 'kept']])
    // someone else renamed Person 00 first, so the server refuses the rename
    const p00 = snap.profiles.find((p) => p.id === 'p00')
    if (p00) p00.name = 'Paula Other'
    await act(async () => publish(structuredClone(snap)))
    await act(async () =>
      sent('p00')?.reject(
        new ConvexError({
          code: 'conflict',
          reason: 'field_changed',
          message: 'name changed since you read it',
          changes: [
            { record: 'profile', id: 'p00', field: 'name', by: null, at: new Date().toISOString() },
          ],
        }),
      ),
    )
    await settle()
    // the same field holds the typed name; the page cannot tell the name
    // the server keeps until a page holds Person 00 again, as the store
    // holds nobody but the signed-in person
    expect(keptRows()).toEqual([['p00', 'kept']])
    expect(find<HTMLInputElement>('input[data-user-name="p00"]')).toBe(name)
    expect(name.value).toBe('Paula New')
    expect(document.querySelector('[data-user-row="p00"] [data-draft-conflict]')).toBeNull()
    // the search goes, and the page's answer brings the name the server keeps
    await search('')
    expect(find<HTMLInputElement>('input[data-user-name="p00"]')).toBe(name)
    expect(name.value).toBe('Paula New')
    expect(find('[data-user-row="p00"] [data-draft-conflict]').textContent).toContain(
      'Changed elsewhere to “Paula Other”.',
    )
    // Use saved lets the draft go
    await click(find('[data-user-row="p00"] [data-draft-use-saved]'))
    expect(name.value).toBe('Paula Other')
    await act(async () => find<HTMLInputElement>('[data-users-search]').focus())
    expect(keptRows()).toEqual([])
    expect(pending.filter((p) => p.name === 'profiles:update')).toHaveLength(2)
  })

  it("keeps the open key panel's row and its fresh secret through a page move", async () => {
    await load((s) => s.profiles.push(...people(30)))
    await openKeys()
    await type(nameField(), 'CI runner')
    await click(newKey())
    const secret = find('[data-agent-keys="atlas"] [data-fresh-key]').textContent
    expect(secret).toMatch(/qva_[0-9a-f]{48}/)
    await click(find('[data-users-next]'))
    expect(keptRows()).toEqual([['atlas', 'kept']])
    expect(find('[data-agent-keys="atlas"] [data-fresh-key]').textContent).toBe(secret)
  })

  it.each(['user', 'guest'] as const)(
    'requires two new presses to remove a corrected %s invitation',
    async (org_role) => {
      await load((s) => {
        s.profiles.push(person('lee', 'Lee Park', { org_role, auth_user_id: undefined }))
      })
      await show()
      const lee = snap.profiles.find((p) => p.id === 'lee')
      if (!lee) throw new Error('Missing invitation')
      const remove = find<HTMLButtonElement>('[data-user-row="lee"] button[aria-label^="Remove"]')
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      await act(async () => remove.click())
      expect(remove.textContent).toContain('Delete?')
      lee.email = 'lee.park@example.test'
      await act(async () => server.rerun())
      vi.advanceTimersByTime(1000)
      await act(async () => remove.click())
      expect(pending).toHaveLength(0)
      expect(remove.textContent).toContain('Delete?')
      vi.advanceTimersByTime(1000)
      await act(async () => remove.click())
      expect(pending).toMatchObject([
        {
          name: 'profiles:remove',
          args: { id: 'lee', expected_invitation_email: 'lee.park@example.test' },
        },
      ])
    },
  )

  it('disarms removal when an invitation is claimed at the same address', async () => {
    await load()
    await show()
    const anna = snap.profiles.find((p) => p.id === 'anna')
    if (!anna) throw new Error('Missing invitation')
    const remove = find<HTMLButtonElement>('[data-user-row="anna"] button[aria-label^="Remove"]')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    await act(async () => remove.click())
    anna.auth_user_id = 'joined'
    await act(async () => server.rerun())
    vi.advanceTimersByTime(1000)
    await act(async () => remove.click())
    expect(pending).toHaveLength(0)
    expect(remove.textContent).toContain('Delete?')
    vi.advanceTimersByTime(1000)
    await act(async () => remove.click())
    expect(pending[0].args).toEqual({ org_id: anna.org_id, id: 'anna' })
  })

  it.each(['user', 'guest'] as const)(
    'hides a removed %s and restores the row on refusal without losing keyboard focus',
    async (org_role) => {
      await load((s) => {
        s.profiles.push(person('lee', 'Lee Park', { org_role }))
      })
      await show()
      const remove = find<HTMLButtonElement>('[data-user-row="lee"] button[aria-label^="Remove"]')
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      await act(async () => remove.focus())
      await act(async () => remove.click())
      expect(document.activeElement).toBe(remove)
      vi.advanceTimersByTime(1000)
      await act(async () => remove.click())
      expect(has('[data-user-row="lee"]')).toBe(false)
      expect(document.activeElement).toBe(find('[data-users-search]'))
      expect(pending[0]).toMatchObject({ name: 'profiles:remove', args: { id: 'lee' } })
      const next = find<HTMLInputElement>('[data-user-name="anna"]')
      await act(async () => next.focus())
      await act(async () =>
        pending[0].reject(new ConvexError({ code: 'rule', message: 'Cannot remove Lee' })),
      )
      expect(has('[data-user-row="lee"]')).toBe(true)
      expect(document.activeElement).toBe(next)
    },
  )
})

/* ------------------------------------------------------- the last admin */

describe('the last-admin lock', () => {
  it("locks the only admin's role from the server's count, also while it is unknown", async () => {
    // a second admin, switched off, on the first page; me on the second
    await load((s) =>
      s.profiles.push(
        ...people(30),
        person('zadmin', 'Aaron Admin', { org_role: 'admin', active: false }),
      ),
    )
    await show()
    const role = () => find<HTMLSelectElement>(`[data-user-role="${me.id}"]`)
    await click(find('[data-users-next]'))
    expect(role().disabled).toBe(true)
    // a second active admin on no page on screen frees it
    const second = snap.profiles.find((p) => p.id === 'zadmin')
    if (second) second.active = true
    await act(async () => server.rerun())
    expect(role().disabled).toBe(false)
    // a page that failed holds no count, so the lock comes back
    force = { fail: ['settingsPage'] }
    await act(async () => server.rerun())
    expect(role().disabled).toBe(true)
    force = { admins: 2 }
    await click(find('[data-users-end] [data-page-retry]'))
    expect(role().disabled).toBe(false)
    force = { admins: 1 }
    await act(async () => server.rerun())
    expect(role().disabled).toBe(true)
  })
})

/* ------------------------------------------------ key lines and the panel */

describe('key lines and the key panel', () => {
  it('distinguishes revoking a key from cancelling in Hindi', async () => {
    await load()
    extra.keys.push(keyOf('atlas', 1))
    const { createAppI18n } = await import('../../i18n')
    const { setAppI18n } = await import('../../i18n/active')
    setAppI18n(await createAppI18n(['hi']))
    await show()
    await click(find('[data-user-row="atlas"] [data-agent-keys-toggle]'))
    const revoke = find('[data-agent-keys="atlas"] [data-credential-action="revoke"]')
    expect.soft(revoke.textContent).toBe('कुंजी रद्द करें')
    expect.soft(revoke.getAttribute('aria-label')).toBe('“Key 1” नाम की कुंजी रद्द करें')
    await click(revoke)
    const dialog = find('[data-modal-shell]', document)
    const cancel = find('[data-modal-cancel]', dialog)
    expect.soft(dialog.textContent).toContain('“Key 1” का ऐक्सेस रद्द करें?')
    expect.soft(find('[data-modal-submit]', dialog).textContent).toBe('ऐक्सेस रद्द करें')
    expect(cancel.textContent).toBe('रद्द करें')
    await click(cancel)
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(sentNames()).not.toContain('tokens:revokeAgentKey')
  })

  it('names the key and warns about subscriptions before revoking only the confirmed key', async () => {
    await load()
    extra.keys.push(keyOf('atlas', 1), keyOf('atlas', 2))
    await openKeys()
    const revoke = find('[data-agent-keys="atlas"] [aria-label="Revoke Key 1"]')
    const dialog = () => find('[data-modal-shell]', document)
    const action = (label: string) => {
      const button = [...dialog().querySelectorAll('button')].find((b) => b.textContent === label)
      if (!button) throw new Error(`Missing ${label}`)
      return button
    }
    expect(revoke.textContent).toBe('Revoke')
    await click(revoke)
    expect(dialog().textContent).toContain('Revoke Key 1?')
    expect(dialog().textContent).toContain('qva_001...abcd1')
    expect(dialog().textContent).toContain('Any linked task event subscriptions will also end.')
    const release = holdKeyReads()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await release()
    await click(action('Cancel'))
    await settle()
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(sentNames()).not.toContain('tokens:revokeAgentKey')
    const refreshed = find('[data-agent-keys="atlas"] [aria-label="Revoke Key 1"]')
    expect(document.activeElement).toBe(refreshed)
    await click(refreshed)
    await click(action('Revoke'))
    await settle()
    expect(sentNames().filter((name) => name === 'tokens:revokeAgentKey')).toHaveLength(1)
    expect(find('[data-agent-keys="atlas"]').textContent).toContain('Key 1revoked')
    expect(keyLine('atlas')).toBe('qva_002...abcd2')
    expect(document.activeElement).toBe(nameField())
  })

  it('disarms deletion when opening Revoke and drops a confirmation another admin settled', async () => {
    await load()
    extra.keys.push(keyOf('atlas', 1, { revokedAt: '2026-10-09T08:00:00.000Z' }), keyOf('atlas', 2))
    await openKeys()
    await click(find('[aria-label="Delete this revoked key"]'))
    expect(has('[aria-label="Confirm key deletion"]')).toBe(true)
    await click(find('[aria-label="Revoke Key 2"]'))
    expect(find('[data-modal-shell]', document).textContent).toContain('Revoke Key 2?')
    expect(has('[aria-label="Delete this revoked key"]')).toBe(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    extra.keys[1].revokedAt = '2026-10-09T10:00:00.000Z'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(find('[data-agent-keys="atlas"]').textContent).toContain('Key 2revoked')
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(document.activeElement).toBe(nameField())
    expect(sentNames()).not.toContain('tokens:revokeAgentKey')
  })

  it('reads the lines once for the agents on screen, again after a page move and a key write, never subscribed', async () => {
    await load((s) =>
      s.profiles.push(
        ...people(30),
        person('zbot', 'Zeta Bot', { kind: 'agent', auth_user_id: undefined, email: undefined }),
      ),
    )
    extra.keys.push(keyOf('atlas', 1), keyOf('atlas', 2), keyOf('atlas', 3))
    await show()
    expect(keyReads()).toEqual([['atlas']])
    expect(keyLine('atlas')).toBe('qva_003...abcd3, +2 more')
    await click(find('[data-users-next]'))
    expect(keyReads()).toEqual([['atlas'], ['zbot']])
    expect(keyLine('zbot')).toBe('no key, cannot sign in')
    await click(find('[data-users-previous]'))
    expect(keyReads()).toHaveLength(3)
    await openKeys()
    const before = keyReads().length
    await type(nameField(), 'Deploy')
    await click(newKey())
    // the panel reads again, and the page's lines
    expect(keyReads().length).toBeGreaterThanOrEqual(before + 2)
    expect(keyLine('atlas')).toMatch(/, \+3 more$/)
    const reads = network.onUpdate.mock.calls.map(([ref]) => getFunctionName(ref))
    expect(reads).not.toContain('tokens:agentKeys')
    expect(reads).not.toContain('tokens:listAgentKeys')
  })

  it('reads the same agents again after a page without agents, and on the phone after the tab hid', async () => {
    await load((s) => s.profiles.push(...people(30)))
    extra.keys.push(keyOf('atlas', 1))
    await show()
    expect(keyLine('atlas')).toBe('qva_001...abcd1')
    // the second page holds no agent
    await click(find('[data-users-next]'))
    expect(has('[data-agent-keyline]')).toBe(false)
    // meanwhile another admin revokes Atlas's key
    extra.keys[0].revokedAt = '2026-10-09T08:00:00.000Z'
    await click(find('[data-users-previous]'))
    expect(keyReads()).toEqual([['atlas'], ['atlas']])
    expect(keyLine('atlas')).toBe('no key, cannot sign in')

    await load()
    network.query.mockClear()
    extra.keys.push(keyOf('atlas', 1))
    narrowScreen(true)
    await render(() => <Screen initial="user:atlas" />)
    expect(keyLine('atlas')).toBe('qva_001...abcd1')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    // another admin creates a key while the tab is hidden
    extra.keys.push(keyOf('atlas', 2))
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(keyReads()).toEqual([['atlas'], ['atlas']])
    expect(keyLine('atlas')).toBe('qva_002...abcd2, +1 more')
  })

  it('says Checking keys while the same agents are read again, after a page without agents and when the tab shows again, never the line before', async () => {
    await load((s) => s.profiles.push(...people(30)))
    const seen = await showRecorded()
    expect(keyLine('atlas')).toBe('no key, cannot sign in')
    // the second page holds no agent
    await click(find('[data-users-next]'))
    expect(has('[data-agent-keyline]')).toBe(false)
    // meanwhile another admin creates Atlas's first key
    extra.keys.push(keyOf('atlas', 1))
    let release = holdKeyReads()
    seen.length = 0
    await click(find('[data-users-previous]'))
    expect(keyLine('atlas')).toBe('Checking keys…')
    // in every commit since, also before an effect ran
    expect(new Set(seen.map((s) => s.line).filter((line) => line !== null))).toEqual(
      new Set(['Checking keys…']),
    )
    await release()
    expect(keyLine('atlas')).toBe('qva_001...abcd1')

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    // another admin creates a second key while the tab is hidden
    extra.keys.push(keyOf('atlas', 2))
    release = holdKeyReads()
    seen.length = 0
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(keyLine('atlas')).toBe('Checking keys…')
    expect(seen.map((s) => s.line)).not.toContain('qva_001...abcd1')
    await release()
    expect(keyLine('atlas')).toBe('qva_002...abcd2, +1 more')
    expect(keyReads()).toEqual([['atlas'], ['atlas'], ['atlas']])
  })

  it("says Checking keys on a kept agent's line from the first frame of a page move until the new read answers", async () => {
    await load((s) =>
      s.profiles.push(
        ...people(30),
        person('zbot', 'Zeta Bot', { kind: 'agent', auth_user_id: undefined, email: undefined }),
      ),
    )
    extra.keys.push(keyOf('atlas', 1))
    const seen = await showRecorded()
    await click(find('[data-user-row="atlas"] button[aria-label="Manage this agent\'s keys"]'))
    expect(keyLine('atlas')).toBe('qva_001...abcd1')
    // meanwhile another admin revokes Atlas's key
    extra.keys[0].revokedAt = '2026-10-09T08:00:00.000Z'
    const release = holdKeyReads()
    await click(find('[data-users-next]'))
    // the page holds Zeta Bot, and Atlas stays with its panel open
    expect(keptRows()).toEqual([['atlas', 'kept']])
    const moved = seen.filter((s) => s.zbot).map((s) => s.line)
    expect(moved.length).toBeGreaterThan(0)
    expect(new Set(moved)).toEqual(new Set(['Checking keys…']))
    await release()
    expect(keyReads().at(-1)).toEqual(['atlas', 'zbot'])
    expect(keyLine('atlas')).toBe('no key, cannot sign in')
    expect(keyLine('zbot')).toBe('no key, cannot sign in')
  })

  it('says it is checking, that it could not check, and no key only from a complete answer', async () => {
    await load()
    let answer: (value: unknown) => void = () => {}
    network.query.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await show()
    expect(keyLine('atlas')).toBe('Checking keys…')
    await act(async () => answer({ agents: [{ agent_id: 'atlas', keys: [], more: false }] }))
    expect(keyLine('atlas')).toBe('no key, cannot sign in')

    /* Atlas's line for `keys` with the stand-in's states `forced`. */
    const lineFor = async (keys: StandInKey[], forced: ForcedPeopleSettings) => {
      await load()
      extra.keys.push(...keys)
      force = forced
      await show()
      return keyLine('atlas')
    }
    const revoked = { revokedAt: '2026-10-09T08:00:00.000Z' }
    expect(await lineFor([keyOf('atlas', 1)], { fail: ['agentKeys'] })).toBe("Couldn't check keys.")
    // the newest two hold one active key, and more lie past them
    expect(
      await lineFor([keyOf('atlas', 1), keyOf('atlas', 2), keyOf('atlas', 3, revoked)], {
        keysMost: 2,
      }),
    ).toBe('qva_002...abcd2, and maybe more')
    expect(
      await lineFor([keyOf('atlas', 1), keyOf('atlas', 2), keyOf('atlas', 3)], { keysMost: 2 }),
    ).toBe('qva_003...abcd3, +1 or more')
    // a revoked newest key and more past it is not "no key"
    expect(await lineFor([keyOf('atlas', 1), keyOf('atlas', 2, revoked)], { keysMost: 1 })).toBe(
      'No active key among the newest 50.',
    )
    expect(await lineFor([keyOf('atlas', 1, revoked)], {})).toBe('no key, cannot sign in')
  })

  it('reads 26 agents on screen in two calls', async () => {
    await load((s) =>
      s.profiles.push(
        ...Array.from({ length: 30 }, (_, i) =>
          person(`a${String(i).padStart(2, '0')}`, `Agent ${String(i).padStart(2, '0')}`, {
            kind: 'agent',
            auth_user_id: undefined,
            email: undefined,
          }),
        ),
      ),
    )
    await show()
    await click(find('[data-users-next]'))
    await click(find('[data-user-row="a27"] button[aria-label="Manage this agent\'s keys"]'))
    await click(find('[data-users-previous]'))
    const last = keyReads().slice(-2)
    expect(last.map((ids) => ids.length).sort()).toEqual([1, 25])
    expect(new Set(last.flat()).size).toBe(26)
    expect(keyLine('a27')).not.toBe("Couldn't check keys.")
  })

  it('reads an open panel again when the tab shows again, keeping its typed name and fresh secret', async () => {
    await load()
    extra.keys.push(keyOf('atlas', 1))
    await openKeys()
    await type(nameField(), 'CI runner')
    await click(newKey())
    const secret = find('[data-agent-keys="atlas"] [data-fresh-key]').textContent
    await type(nameField(), 'Next key')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    // another admin revokes Key 1 while the tab is hidden
    extra.keys[0].revokedAt = '2026-10-09T08:00:00.000Z'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    const panel = find('[data-agent-keys="atlas"]')
    expect(panel.textContent).toContain('Key 1revoked')
    // the key line agrees, the new key alone active
    expect(keyLine('atlas')).toMatch(/^qva_[0-9a-f]{3}\.\.\.[0-9a-f]{5}$/)
    expect(find('[data-agent-keys="atlas"] [data-fresh-key]').textContent).toBe(secret)
    expect(nameField().value).toBe('Next key')
  })

  it('opens the panel on its own read, with Retry, the newest 50 and an agent that left', async () => {
    await load()
    force = { fail: ['agentKeys'] }
    await openKeys()
    expect(find('[data-agent-keys="atlas"]').textContent).toContain("Couldn't load keys.")
    force = {}
    extra.keys.push(keyOf('atlas', 1), keyOf('atlas', 2))
    await click(find('[data-agent-keys-retry]'))
    expect(find('[data-agent-keys="atlas"]').dataset.agentKeysState).toBe('ok')
    expect(find('[data-agent-keys="atlas"]').textContent).toContain('Key 2')
    expect(has('[data-agent-keys-more]')).toBe(false)
    force = { keysMost: 1 }
    await type(nameField(), 'Third')
    await click(newKey())
    expect(find('[data-agent-keys-more]').textContent).toBe(
      'Showing the newest 50 keys. Organization › API access lists every key of this agent.',
    )
    // the server no longer holds Atlas as an agent of the organization
    snap.profiles = snap.profiles.filter((p) => p.id !== 'atlas')
    await type(nameField(), 'Fourth')
    await click(newKey())
    expect(find('[data-agent-keys="atlas"]').textContent).toContain(
      'This agent is no longer in the organization.',
    )
    expect(newKey().disabled).toBe(true)
  })
})

/* --------------------------------------------------------------- guests */

describe('guests', () => {
  it("names a guest's first projects, says when there are more, and no shared projects only when there are none", async () => {
    await load((s) => {
      const project = s.projects[0]
      const second = { ...project, id: 'second', name: 'Second project', key: 'SEC', num: 2 }
      const archived = {
        ...project,
        id: 'old',
        name: 'Old project',
        key: 'OLD',
        num: 3,
        archived_at: '2026-10-01T08:00:00.000Z',
      }
      s.projects.push(second, archived)
      s.profiles.push(
        person('gail', 'Gail Guest', { org_role: 'guest' }),
        person('gus', 'Gus Guest', { org_role: 'guest' }),
        person('gwen', 'Gwen Guest', { org_role: 'guest' }),
      )
      s.access.push(
        { project_id: project.id, profile_id: 'gail', level: 'user' },
        { project_id: 'second', profile_id: 'gail', level: 'viewer' },
        { project_id: 'old', profile_id: 'gwen', level: 'viewer' },
        { project_id: 'second', profile_id: 'gwen', level: 'viewer' },
      )
    })
    await show()
    const line = (id: string) => find(`[data-user-row="${id}"] [data-guest-projects]`).textContent
    expect(line('gail')).toBe('Task creation fixture (user), Second project (viewer)')
    expect(line('gus')).toBe('no shared projects')
    expect(line('gwen')).toBe('Second project (viewer)')
    force = { guestShown: 1 }
    await act(async () => server.rerun())
    expect(line('gail')).toBe('Task creation fixture (user), and more')
    expect(line('gwen')).toBe('Projects not listed here.')
    expect(line('gus')).toBe('no shared projects')
  })
})

/* ---------------------------------------------------------- invitations */

describe('invitation labels', () => {
  it('only offers a guest a resend for the address shown on the row', async () => {
    await load((s) =>
      s.profiles.push(person('gail', 'Gail Guest', { org_role: 'guest', auth_user_id: undefined })),
    )
    extra.deliveries.push({
      profile_id: 'gail',
      email: 'other@example.test',
      state: 'unsent',
      since: '2026-10-01T10:00:00.000Z',
      free_at: null,
    })
    await show()
    expect(has('[data-invite-again="gail"]')).toBe(false)
    expect(find('[data-invite-for="gail"]').textContent).toBe("couldn't check invitation")
    extra.deliveries[0].email = 'gail@example.test'
    await act(async () => server.rerun())
    await click(find('[data-invite-again="gail"]'))
    expect(pending[0]).toMatchObject({
      name: 'invites:sendAgain',
      args: { profile_id: 'gail', expected_email: 'gail@example.test' },
    })
  })

  it('reads one invitation row per pending seat on screen, in one read', async () => {
    await load()
    extra.deliveries.push({
      profile_id: 'anna',
      email: 'anna@xn--bcher-kva.de',
      state: 'held',
      since: new Date().toISOString(),
      free_at: null,
    })
    await show()
    expect(opened('invites:deliveries').map((r) => r.args)).toEqual([
      { org_id: snap.orgs[0].id, profile_ids: ['anna'] },
    ])
    expect(find('[data-invite-for="anna"]').textContent).toBe('invitation not sent')
    expect(has('[data-invite-again="anna"]')).toBe(true)
  })

  it('reads 101 pending seats on screen in two live reads, as one call names at most 100', async () => {
    let seats: Profile[] = []
    await load((s) => {
      seats = Array.from({ length: 101 }, (_, i) =>
        person(`i${String(i).padStart(3, '0')}`, `Invited ${i}`, { auth_user_id: undefined }),
      )
      s.profiles.push(...seats)
    })
    for (const seat of [seats[0], seats[100]])
      extra.deliveries.push({
        profile_id: seat.id,
        email: seat.email ?? '',
        state: 'held',
        since: new Date().toISOString(),
        free_at: null,
      })
    /* The labels of the 101 seats, read as a page reads its pending rows. */
    function Labels() {
      const reads = pages.invites.useInviteDeliveries(
        store.P.homeOrg,
        seats.map((seat) => seat.id),
      )
      return (
        <pages.invites.InviteRows.Provider value={reads}>
          {seats.map((seat) => (
            <pages.controls.InviteLabel
              key={seat.id}
              user={{ id: seat.id, orgId: store.P.homeOrg, email: seat.email }}
            />
          ))}
        </pages.invites.InviteRows.Provider>
      )
    }
    await render(() => <Labels />)
    const label = (seat: Profile) => find(`[data-invite-for="${seat.id}"]`).textContent
    expect(
      opened('invites:deliveries').map((r) => (r.args.profile_ids as string[]).length),
    ).toEqual([100, 1])
    expect([label(seats[0]), label(seats[50]), label(seats[100])]).toEqual([
      'invitation not sent',
      'Invited',
      'invitation not sent',
    ])
    // each read is live, so a send that went out since shows
    extra.deliveries[1].state = 'sent'
    await act(async () => server.rerun())
    expect(label(seats[100])).toBe('Invited')
  })

  it("says it couldn't check a pending seat's invitation while its read fails, with Try again, never invited", async () => {
    await load()
    extra.deliveries.push({
      profile_id: 'anna',
      email: 'anna@xn--bcher-kva.de',
      state: 'held',
      since: new Date().toISOString(),
      free_at: null,
    })
    force = { fail: ['deliveries'] }
    await show()
    const label = () => find('[data-invite-for="anna"]')
    expect(label().textContent).toBe("couldn't check invitation")
    expect(label().dataset.inviteState).toBe('unchecked')
    expect(has('[data-invite-again="anna"]')).toBe(false)
    expect(find('[data-invites-failed]').textContent).toBe(
      "Couldn't check invitation emails.Try again",
    )
    force = {}
    await click(find('[data-invites-retry]'))
    expect(has('[data-invites-failed]')).toBe(false)
    expect(label().textContent).toBe('invitation not sent')
  })

  it("reads no invitation row for a pending person on the phone's list, whose row shows no label, and reads a pending guest's", async () => {
    await load()
    force = { fail: ['deliveries'] }
    narrowScreen(true)
    await render(() => <Screen initial="org-users" reset={vi.fn()} />)
    expect(find('[data-settings-open-user="anna"]').textContent).toContain('anna@')
    expect(opened('invites:deliveries')).toEqual([])
    expect(has('[data-invites-failed]')).toBe(false)

    // a guest's row shows its label on the phone too, so its failed read says so
    await load((s) =>
      s.profiles.push(person('gail', 'Gail Guest', { org_role: 'guest', auth_user_id: undefined })),
    )
    force = { fail: ['deliveries'] }
    narrowScreen(true)
    await render(() => <Screen key="guest" initial="org-users" reset={vi.fn()} />)
    expect(opened('invites:deliveries').map((r) => r.args.profile_ids)).toEqual([['gail']])
    expect(find('[data-invite-for="gail"]').textContent).toBe("couldn't check invitation")
    expect(has('[data-invites-failed]')).toBe(true)
  })
})

/* ------------------------------------------------ the phone and the shell */

describe("the phone's user page and Settings' check", () => {
  it('names the role in the phone list and shows Inactive instead when access is off', async () => {
    await load((s) =>
      s.profiles.push(
        person('vic', 'Vic Hansen', { org_role: 'viewer' }),
        person('olivia', 'Olivia Lowe', { active: false }),
      ),
    )
    narrowScreen(true)
    await render(() => <Screen initial="org-users" reset={vi.fn()} />)
    const row = (id: string) => find(`[data-settings-open-user="${id}"]`).textContent
    expect(row(me.id)).toContain(' · Org admin')
    expect(row('atlas')).toContain('Agent · Standard user')
    expect(row('vic')).toContain(' · Viewer')
    expect(row('olivia')).toContain(' · Inactive')
  })

  it('opens a person on no loaded page from people.get, and goes back to the page it came from', async () => {
    await load((s) => s.profiles.push(...people(30)))
    narrowScreen(true)
    const reset = vi.fn()
    await render(() => <Screen initial="org-users" reset={reset} />)
    await click(find('[data-users-next]'))
    await click(find('[data-settings-open-user="p29"]'))
    expect(opened('people:get').map((r) => r.args)).toEqual([
      { org_id: snap.orgs[0].id, id: 'p29' },
    ])
    expect(find('[data-settings-user-detail]').dataset.settingsUserDetail).toBe('p29')
    expect(find('[data-settings-user-detail] h1').textContent).toBe('Person 29')
    expect(find<HTMLSelectElement>('[data-user-role="p29"]').disabled).toBe(false)
    await click(find('button[aria-label="Back to Users"]'))
    expect(pageRows()[0]).toBe('p23')
    expect(reset).not.toHaveBeenCalled()
  })

  it('says a failed read beside the person it kept, with Try again, and keeps the writes off until one answers', async () => {
    await load()
    narrowScreen(true)
    const reset = vi.fn()
    await render(() => <Screen initial="user:anna" reset={reset} />)
    const role = () => find<HTMLSelectElement>('[data-user-role="anna"]')
    expect(role().disabled).toBe(false)
    force = { fail: ['get'] }
    await act(async () => server.rerun())
    await settle()
    expect(find('[data-settings-user-detail] [role="alert"]').textContent).toBe(
      "Couldn't refresh this person.Try again",
    )
    expect(role().disabled).toBe(true)
    expect(reset).not.toHaveBeenCalled()
    force = {}
    await click(find('[data-person-retry]'))
    expect(has('[data-person-failed]')).toBe(false)
    expect(role().disabled).toBe(false)
  })

  it("keeps a guest's writes off on the phone's user page while its read fails, and on once one answers", async () => {
    await load((s) => s.profiles.push(person('gail', 'Gail Guest', { org_role: 'guest' })))
    narrowScreen(true)
    // the guest's page as the Users page draws it, without Settings' check,
    // which sends a guest back to the list once a read answers
    function GuestPage() {
      const read = pages.person.usePersonSettings('gail')
      return <pages.users.OrgUsersPage narrow person={read} setPage={vi.fn()} />
    }
    await render(() => <GuestPage />)
    const hours = () => find<HTMLInputElement>('[data-plannable-for="gail"]')
    const remove = () => {
      const button = [...find('[data-user-row="gail"]').querySelectorAll('button')].at(-1)
      if (!button) throw new Error("no Remove on Gail's row")
      return button
    }
    expect(hours().disabled).toBe(false)
    expect(remove().disabled).toBe(false)
    force = { fail: ['get'] }
    await act(async () => server.rerun())
    await settle()
    expect(find('[data-settings-user-detail] [role="alert"]').textContent).toBe(
      "Couldn't refresh this person.Try again",
    )
    expect(hours().disabled).toBe(true)
    expect(remove().disabled).toBe(true)
    force = {}
    await click(find('[data-person-retry]'))
    expect(hours().disabled).toBe(false)
    expect(remove().disabled).toBe(false)
  })

  it("reads no keys for the phone's list, which shows no key line, and an agent's on its page", async () => {
    await load()
    extra.keys.push(keyOf('atlas', 1))
    narrowScreen(true)
    await render(() => <Screen initial="org-users" reset={vi.fn()} />)
    expect(find('[data-settings-open-user="atlas"]').textContent).toContain('Agent')
    expect(has('[data-agent-keyline]')).toBe(false)
    expect(keyReads()).toEqual([])
    await click(find('[data-settings-open-user="atlas"]'))
    expect(keyReads()).toEqual([['atlas']])
    expect(keyLine('atlas')).toBe('qva_001...abcd1')
  })

  it("reads an agent's keys and a pending person's invitation from the answer while the store does not hold them", async () => {
    await load()
    // the server holds them, the store not yet
    snap.profiles.push(
      person('zed', 'Zed Unheld', { kind: 'agent', auth_user_id: undefined, email: undefined }),
      person('abby', 'Abby Unheld', { auth_user_id: undefined }),
    )
    extra.keys.push(keyOf('zed', 1))
    extra.deliveries.push({
      profile_id: 'abby',
      email: 'abby@example.test',
      state: 'held',
      since: new Date().toISOString(),
      free_at: null,
    })
    narrowScreen(true)
    await render(() => <Screen key="zed" initial="user:zed" reset={vi.fn()} />)
    expect(store.P.user('zed')).toBeUndefined()
    expect(keyReads()).toEqual([['zed']])
    expect(keyLine('zed')).toBe('qva_001...abcd1')
    await render(() => <Screen key="abby" initial="user:abby" reset={vi.fn()} />)
    expect(store.P.user('abby')).toBeUndefined()
    expect(opened('invites:deliveries').map((r) => r.args.profile_ids)).toEqual([['abby']])
    expect(find('[data-invite-for="abby"]').textContent).toBe('invitation not sent')
  })

  it('sends an unknown person and a guest back to Users, a non-admin to Preferences, and moves nothing while loading or failed', async () => {
    await load((s) => s.profiles.push(person('gail', 'Gail Guest', { org_role: 'guest' })))
    narrowScreen(true)
    const reset = vi.fn()
    await render(() => <Screen key="nobody" initial="user:nobody" reset={reset} />)
    expect(reset).toHaveBeenLastCalledWith('org-users')
    await render(() => <Screen key="gail" initial="user:gail" reset={reset} />)
    expect(reset).toHaveBeenLastCalledWith('org-users')

    reset.mockClear()
    server.hold(true)
    await render(() => <Screen key="anna" initial="user:anna" reset={reset} />)
    expect(find('[data-person-loading]').textContent).toBe('Loading this person…')
    expect(reset).not.toHaveBeenCalled()
    server.hold(false)
    force = { fail: ['get'] }
    await act(async () => server.rerun())
    await settle()
    expect(container.textContent).toContain("Couldn't load this person.")
    expect(reset).not.toHaveBeenCalled()
    force = {}
    await click(find('[data-person-retry]'))
    expect(find('[data-settings-user-detail] h1').textContent).toBe('Anna Berg')

    await load((s) => {
      s.profiles[0].org_role = 'user'
    })
    narrowScreen(true)
    const watched = network.onUpdate.mock.calls.length
    const away = vi.fn()
    await render(() => <Screen key="away" initial="user:anna" reset={away} />)
    expect(away).toHaveBeenLastCalledWith('preferences')
    // a seat that is not an admin reads nothing of people
    expect(
      network.onUpdate.mock.calls.slice(watched).map(([ref]) => getFunctionName(ref)),
    ).not.toContain('people:get')
  })
})

describe('the picture editor', () => {
  const showPhonePictures = async (initial: string) => {
    narrowScreen(true)
    await render(() => <Screen initial={initial} />)
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  }
  const trigger = '[aria-label="Change Atlas’s picture"]'
  const picture = () => find(`${trigger} img`).getAttribute('src')
  const preview = () => find('[role="dialog"] img', document).getAttribute('src')
  const pictureButton = (label: string) => {
    const buttons = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
    const button = [...buttons].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
    )
    if (!button) throw new Error(`Missing ${label}`)
    return button
  }
  const press = (label: string) => click(pictureButton(label))
  const failBilling = async () => {
    const billing = network.onUpdate.mock.calls.find(
      ([ref]) => getFunctionName(ref) === 'billing:status',
    )
    await act(async () => billing![3](new Error('Offline')))
  }

  it('keeps an unsaved robot when the desktop row becomes a phone link and returns focus to the link', async () => {
    await load()
    await show()
    await click(find(trigger))
    await press('Choose Baron')
    await render(() => <pages.users.OrgUsersPage narrow setPage={vi.fn()} />)
    const link = find('[data-settings-open-user="atlas"]')
    expect(preview()).toBe('/agent-portraits/20.webp')
    await press('Cancel')
    expect(document.activeElement).toBe(link)
  })

  it('previews a file returned by the phone chooser while refreshing and waits to save it', async () => {
    await load()
    vi.stubGlobal('createImageBitmap', async () => ({ width: 96, height: 96 }))
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return { drawImage: vi.fn() }
        }
        async convertToBlob() {
          return new Blob(['fresh pixels'], { type: 'image/webp' })
        }
      },
    )
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = () => 'blob:atlas'
        static override revokeObjectURL = vi.fn()
      },
    )
    await showPhonePictures('user:atlas')
    await click(find(trigger))
    await press('Upload image')
    const upload = pictureButton('Upload image')
    const input = find<HTMLInputElement>('[role="dialog"] input[type="file"]', document)
    server.hold(true)
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value })
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    }
    expect(find('[data-settings-user-detail]').dataset.personState).toBe('refreshing')
    Object.defineProperty(input, 'files', {
      value: [new File(['photo'], 'atlas.jpg', { type: 'image/jpeg' })],
    })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(preview()).toBe('blob:atlas')
    expect(input.disabled).toBe(false)
    expect(document.activeElement).toBe(upload)
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    await act(async () => find('[role="dialog"] img', document).dispatchEvent(new Event('load')))
    await press('Save')
    expect(sentNames()).not.toContain('files:avatarUploadUrl')
    server.hold(false)
    await act(async () => server.rerun())
    expect(preview()).toBe('blob:atlas')
    expect(pictureButton('Save').disabled).toBe(false)
    await press('Save')
    const uploadRequest = pending.at(-1)!
    expect(uploadRequest).toMatchObject({
      name: 'files:avatarUploadUrl',
      args: { agent_org_id: me.org_id, profile_id: 'atlas' },
    })
    await act(async () => uploadRequest.reject(new Error('Offline')))
    expect(preview()).toBe('blob:atlas')
  })

  it('retries failed person and billing reads in the phone picker without losing the choice or focus', async () => {
    await load()
    await showPhonePictures('user:atlas')
    await click(find(trigger))
    await press('Choose Baron')
    const chosen = pictureButton('Choose Baron')
    force = { fail: ['get'] }
    await act(async () => server.rerun())
    const modal = find('[role="dialog"]', document)
    expect(find('[role="alert"]', modal).textContent).toContain('Retry')
    expect(modal.textContent).not.toContain('paused')
    expect(document.activeElement).toBe(chosen)
    await failBilling()
    await press('Save')
    expect(sentNames()).not.toContain('files:setAgentPicture')
    force = {}
    server.hold(true)
    await press('Retry')
    expect(modal.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.matches(':disabled')).toBe(false)
    expect(modal.querySelector('[role="alert"]')).toBeNull()
    await press('Save')
    expect(sentNames()).not.toContain('files:setAgentPicture')
    server.hold(false)
    await act(async () => server.rerun())
    expect(preview()).toBe('/agent-portraits/20.webp')
    await press('Save')
    expect(pending.at(-1)).toMatchObject({
      name: 'files:setAgentPicture',
      args: { agent_id: 'atlas', picture: 20 },
    })
    await act(async () => pending.at(-1)?.resolve(null))
  })

  it('keeps focus in the picker when an access failure disables the focused Save button', async () => {
    await load()
    await show()
    await click(find(trigger))
    await press('Choose Baron')
    await act(async () => pictureButton('Save').focus())
    await failBilling()
    expect(pictureButton('Save').disabled).toBe(true)
    expect(find('[role="dialog"]', document).contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.matches(':disabled')).toBe(false)
    await press('Retry')
    expect(pictureButton('Save').disabled).toBe(false)
    expect(preview()).toBe('/agent-portraits/20.webp')
  })

  it('keeps the opening version during a concurrent picture change and restores the sample on reset', async () => {
    await load()
    const atlasSample = '/agent-portraits/21.webp'
    const atlas = snap.profiles.find((p) => p.id === 'atlas')!
    atlas.sample_avatar = 'atlas'
    atlas.agent_picture_version = 'first'
    await show()
    const openingVersion = store.P.agentPicture('atlas')!.picture_version
    expect(openingVersion).not.toBe('first')
    expect(picture()).toBe(atlasSample)
    await click(find(trigger))
    expect(preview()).toBe(atlasSample)
    expect(pictureButton('Choose Pearl').getAttribute('aria-pressed')).toBe('true')
    await press('Choose Orbit')
    atlas.agent_portrait = 1
    atlas.agent_picture_version = 'second'
    await act(async () => server.rerun())
    await settle()
    expect(picture()).toBe('/agent-portraits/01.webp')
    expect(preview()).toBe('/agent-portraits/03.webp')
    await press('Save')
    const write = pending.at(-1)!
    expect(write).toMatchObject({
      name: 'files:setAgentPicture',
      args: { org_id: me.org_id, agent_id: 'atlas', expected_version: openingVersion, picture: 3 },
    })
    const message = 'This agent’s picture changed. Reload the page and try again.'
    await act(async () => write.reject(new ConvexError({ code: 'conflict', message })))
    expect(find('[role="dialog"] [role="alert"]', document).textContent).toBe(message)
    await press('Cancel')
    await click(find(trigger))
    expect(preview()).toBe('/agent-portraits/01.webp')
    expect(pictureButton('Choose Gizmo').getAttribute('aria-pressed')).toBe('true')
    await press('Use default')
    expect(preview()).toBe(atlasSample)
    expect(pictureButton('Choose Pearl').getAttribute('aria-pressed')).toBe('true')
    await press('Save')
    const reset = pending.at(-1)!
    expect(reset.args).toEqual({
      org_id: me.org_id,
      agent_id: 'atlas',
      expected_version: 'second',
      picture: null,
    })
    atlas.agent_portrait = undefined
    atlas.agent_picture_version = 'third'
    await act(async () => {
      server.rerun()
      reset.resolve(null)
    })
    await settle()
    expect(picture()).toBe(atlasSample)
    expect(document.activeElement).toBe(find(trigger))
  })

  it('opens the agent picker from phone details only while the row is current and edits are allowed', async () => {
    await load()
    await showPhonePictures('org-users')
    const row = find('[data-settings-open-user="atlas"]')
    const robot = find('img', row).getAttribute('src')
    expect(robot).toMatch(/^\/agent-portraits\//)
    await click(row)
    expect(picture()).toBe(robot)
    force = { fail: ['get'] }
    await act(async () => server.rerun())
    expect(has(trigger)).toBe(false)
    force = {}
    await click(find('[data-person-retry]'))
    await click(find(trigger))
    expect(preview()).toBe(robot)
    await press('Choose Orbit')
    const status = network.onUpdate.mock.calls.find(
      ([ref]) => getFunctionName(ref) === 'billing:status',
    )
    await act(async () => status?.[2]({ writable: false }))
    expect(has(trigger)).toBe(false)
    expect(find('[role="dialog"] [role="alert"]', document).textContent).toContain('paused')
    await press('Save')
    expect(sentNames()).not.toContain('files:setAgentPicture')
  })

  it('offers the picture menu for a person whose picture the page knows, never for one known by name only', async () => {
    await load()
    const { AvatarPicker } = await import('./ProfileControls')
    const org = snap.orgs[0].id
    const known = {
      state: 'ok' as const,
      id: 'zed',
      org,
      name: 'Zed Unheld',
      initials: 'ZU',
      color: '#335577',
      picture: null,
      avatar: 'storage-zed',
      sample: false,
      kind: 'person' as const,
      orgRole: 'user' as const,
      active: true,
      pending: false,
      nameOnly: false,
      reading: false,
      plannableHours: 32,
    }
    // a face gets the menu
    await render(() => <AvatarPicker person={known} />)
    expect(has('[data-avatar-pick="zed"]')).toBe(true)
    // a picker's name does not tell the picture, so there is no menu
    await render(() => (
      <AvatarPicker
        person={{ ...known, avatar: null, color: '', nameOnly: true, plannableHours: undefined }}
      />
    ))
    expect(has('[data-avatar-pick="zed"]')).toBe(false)
    expect(has('[data-avatar="zed"]')).toBe(true)
  })
})

/* ------------------------------------------------------------ the store */

describe('P.agentKeys', () => {
  it('reads in calls of at most 25 ids, answers null when one fails, and sends a revoke to the organization it read', async () => {
    await load()
    const org = snap.orgs[0].id
    network.query.mockClear()
    const ids = Array.from({ length: 26 }, (_, i) => `x${i}`)
    // ids that name no agent are left out, a definite answer
    expect(await store.P.agentKeys(org, ids)).toEqual({ agents: [] })
    expect(keyReads().map((list) => list.length)).toEqual([25, 1])
    force = { fail: ['agentKeys'] }
    expect(await store.P.agentKeys(org, ['atlas'])).toBeNull()
    force = {}
    // a key of an agent of another organization, which the store does not hold
    network.query.mockImplementationOnce(async () => ({
      agents: [{ agent_id: 'far', keys: [keyOf('far', 1)], more: false }],
    }))
    expect((await store.P.agentKeys('other-org', ['far']))?.agents).toHaveLength(1)
    expect(await store.P.revokeAgentKey('far-key-1')).toBe(true)
    expect(
      network.mutation.mock.calls.find(
        ([ref]) => getFunctionName(ref) === 'tokens:revokeAgentKey',
      )?.[1],
    ).toEqual({ org_id: 'other-org', id: 'far-key-1' })
  })
})

/* -------------------------------------------------------------- New key */

describe('New key', () => {
  it('waits for Enter after IME confirmation to issue an agent key', async () => {
    await load()
    await openKeys()
    await type(nameField(), 'びるど')
    await confirmCandidate(nameField())
    await settle()
    expect(createCalls()).toHaveLength(0)
    await type(nameField(), 'ビルド用')
    await pressEnter(nameField())
    await settle()
    expect(createCalls().map(([, args]) => args.name)).toEqual(['ビルド用'])
  })

  it('creates a key and shows its secret once', async () => {
    await load()
    await openKeys()
    // a pasted name over the cap stays whole, and New key waits for it
    await type(nameField(), 'k'.repeat(81))
    expect(nameField().value).toHaveLength(81)
    expect(newKey().disabled).toBe(true)
    await type(nameField(), 'CI runner')
    await click(newKey())

    expect(createCalls()).toHaveLength(1)
    const args = createCalls()[0][1]
    expect(args).toMatchObject({ org_id: snap.orgs[0].id, agent_id: 'atlas', name: 'CI runner' })
    const secret =
      find('[data-agent-keys="atlas"] [data-fresh-key]').textContent?.match(
        /qva_[0-9a-f]{48}/,
      )?.[0] ?? ''
    expect(secret).toMatch(/^qva_[0-9a-f]{48}$/)
    // the shape convex/tokens.ts requires
    expect(args.key_prefix).toMatch(/^qva_[0-9a-f]{3}\.\.\.[0-9a-f]{5}$/)
    expect(args.key_prefix).toBe(`${secret.slice(0, 7)}...${secret.slice(-5)}`)
    // the server only ever sees the SHA-256 of the secret
    expect(args.key_hash).toBe(createHash('sha256').update(secret).digest('hex'))
    expect(args.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(nameField().value).toBe('')
    expect(newKey().disabled).toBe(false)
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('recovers when the browser cannot hash the secret', async () => {
    await load()
    // crypto.subtle is missing outside a secure context, such as plain http
    const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValue(new Error('insecure'))
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => {
      digest.mockRestore()
      quiet.mockRestore()
    })
    await openKeys()
    expect(safety.isUpdateBlocked()).toBe(false)

    // an empty name mints "Key"; the panel stays open and holds no lease
    await click(newKey())
    expect(createCalls()).toHaveLength(0)
    expect(window.showToast).toHaveBeenCalledWith("Couldn't create that key", 'error')
    expect(newKey().disabled).toBe(false)
    expect(safety.isUpdateBlocked()).toBe(false)

    // a typed name stays for a retry
    await type(nameField(), 'CI runner')
    await click(newKey())
    expect(createCalls()).toHaveLength(0)
    expect(window.showToast).toHaveBeenCalledTimes(2)
    expect(newKey().disabled).toBe(false)
    expect(nameField().value).toBe('CI runner')
  })
})

const dialog = () => find('[role="alertdialog"]', document)
const action = (label: string) => {
  const button = [...dialog().querySelectorAll('button')].find((b) => b.textContent === label)
  if (!button) throw new Error(`Missing ${label}`)
  return button
}

async function choose(field: HTMLSelectElement, value: SignInMethod | 'viewer' | 'inactive') {
  await act(async () => {
    field.focus()
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('individual sign-in', () => {
  const method = (name: string) =>
    find<HTMLSelectElement>(`[aria-label="Sign-in method for ${name}"]`)

  it('keeps focus in the row while a direct invitation save waits or fails', async () => {
    await load()
    await show()
    const field = method('Anna Berg')
    const name = find<HTMLInputElement>('input[data-user-name="anna"]')
    await choose(field, 'microsoft')
    expect(field.disabled).toBe(true)
    expect(document.activeElement).toBe(name)
    await act(async () =>
      pending[0].reject(new ConvexError({ code: 'rule', message: 'Invitation changed' })),
    )
    expect(field.disabled).toBe(false)
    expect(document.activeElement).toBe(name)
    await choose(field, 'google')
    const search = find<HTMLInputElement>('[data-users-search]')
    await act(async () => search.focus())
    await act(async () => pending[1].resolve(null))
    expect(document.activeElement).toBe(search)
  })

  it('keeps focus in a guest row when the domain locks the focused method', async () => {
    await load((s) =>
      s.profiles.push(person('lee', 'Lee Park', { org_role: 'guest', auth_user_id: undefined })),
    )
    await show()
    const field = method('Lee Park')
    await act(async () => field.focus())
    await act(async () => publishDomains([{ domain: 'example.test', method: 'google' }]))
    expect(field.disabled).toBe(true)
    expect(document.activeElement).toBe(find('[data-plannable-for="lee"]'))
  })

  it('blocks an invitation confirmation if the guest has since joined with the same method', async () => {
    const guest = { org_role: 'guest', auth_user_id: undefined } as const
    await load((s) => s.profiles.push(person('lee', 'Lee Park', guest)))
    extra.methods.set('lee', 'microsoft')
    await show()
    const field = method('Lee Park')
    await choose(field, 'any')
    expect(pending).toHaveLength(0)
    expect(dialog().textContent).toContain('lee@example.test')
    await click(action('Cancel'))
    expect(field.value).toBe('microsoft')
    await choose(field, 'any')
    const lee = snap.profiles.find((p) => p.id === 'lee')
    if (!lee) throw new Error('Missing guest')
    lee.auth_user_id = 'joined'
    await act(async () => server.rerun())
    expect(action('Allow any method').disabled).toBe(true)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
  })

  it('warns before allowing passwords, shows a refusal and locks the new domain requirement', async () => {
    await load((s) => s.profiles.push(person('ina', 'Ina Berg')))
    extra.methods.set('ina', 'google')
    await show()
    const field = method('Ina Berg')
    expect(field.value).toBe('google')
    await choose(field, 'any')
    expect(dialog().textContent).toContain('ina@example.test')
    expect(dialog().textContent).toContain('password')
    await click(action('Cancel'))
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('google')
    expect(pending).toHaveLength(0)
    await choose(field, 'any')
    await click(action('Allow any method'))
    expect(pending).toMatchObject([
      {
        name: 'signIn:setIndividual',
        args: { org_id: me.org_id, profile_id: 'ina', method: 'any', expected: 'google' },
      },
    ])
    const message = 'A domain requirement now applies.'
    await act(async () => pending[0].reject(new ConvexError({ code: 'rule', message })))
    expect(find('[role="alert"]', dialog()).textContent).toBe(message)
    expect(field.value).toBe('google')
    await act(async () => publishDomains([{ domain: 'example.test', method: 'microsoft' }]))
    expect(action('Allow any method').disabled).toBe(true)
    await click(action('Cancel'))
    expect(field.value).toBe('microsoft')
    expect(field.disabled).toBe(true)
    expect(find('[data-user-row="ina"]').contains(document.activeElement)).toBe(true)
  })

  it('blocks stale confirmations and warns before switching a guest’s work account', async () => {
    await load((s) => s.profiles.push(person('lee', 'Lee Park', { org_role: 'guest' })))
    await show()
    expect(has('[aria-label="Sign-in method for Atlas"]')).toBe(false)
    const field = method('Lee Park')
    await choose(field, 'microsoft')
    extra.methods.set('lee', 'google')
    await act(async () => server.rerun())
    expect(action('Require Microsoft').disabled).toBe(true)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
    expect(field.value).toBe('google')
    await choose(field, 'microsoft')
    expect(dialog().textContent).toContain('personal tokens')
    expect(dialog().textContent).toContain('personal agent keys')
    expect(dialog().textContent).toContain('assistant')
    await click(action('Require Microsoft'))
    expect(pending).toMatchObject([
      {
        name: 'signIn:setIndividual',
        args: { org_id: me.org_id, profile_id: 'lee', method: 'microsoft', expected: 'google' },
      },
    ])
    extra.methods.set('lee', 'microsoft')
    await act(async () => server.rerun())
    await act(async () => pending[0].resolve(null))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(field.value).toBe('microsoft')
  })

  it('asks the admin to prove their new work account with the issued ticket before switching', async () => {
    await load(() => {
      me.email = 'planner@example.test'
    })
    extra.methods.set(me.id, 'microsoft')
    const { WorkSignInContext } = await import('../../lib/workSignIn')
    const start = vi.fn()
    await render(() => (
      <WorkSignInContext.Provider value={{ required: false, start }}>
        <pages.users.OrgUsersPage setPage={vi.fn()} />
      </WorkSignInContext.Provider>
    ))
    const field = method('Planner')
    expect(field.value).toBe('microsoft')
    await choose(field, 'google')
    expect(pending).toHaveLength(0)
    await click(action('Sign in with Google'))
    expect(pending).toMatchObject([
      {
        name: 'signIn:setIndividual',
        args: { org_id: me.org_id, profile_id: me.id, method: 'google', expected: 'microsoft' },
      },
    ])
    expect(start).not.toHaveBeenCalled()
    await act(async () => pending[0].resolve({ ticket: 'verify-me' }))
    expect(start).toHaveBeenCalledExactlyOnceWith('google', 'verify-me')
    expect(field.value).toBe('microsoft')
  })
})

/* ----------------------------------------------------------- Add person */

describe('Add person', () => {
  const nameInput = () => find<HTMLInputElement>('input[aria-label="New person name"]')
  const addButton = () => find<HTMLButtonElement>('[data-add-user]')

  it('waits for Enter after IME confirmation to invite a person', async () => {
    await load()
    await show()
    const email = find<HTMLInputElement>('[data-add-email]')
    await type(email, 'ito@example.test')
    await type(nameInput(), 'いとう')
    await confirmCandidate(nameInput())
    await confirmCandidate(email)
    expect(sentNames()).not.toContain('profiles:create')
    await type(nameInput(), '伊藤 葵')
    await pressEnter(nameInput())
    const created = pending.filter((request) => request.name === 'profiles:create')
    expect(created).toMatchObject([{ args: { name: '伊藤 葵', email: 'ito@example.test' } }])
  })

  it('locks the domain choice and lets an admin correct a newly invited person’s own method', async () => {
    await load()
    await show()
    const email = find<HTMLInputElement>('[data-add-email]')
    await type(nameInput(), 'Ina Berg')
    await type(email, 'ina@COMPANY.test')
    const method = find<HTMLSelectElement>('[aria-label="New person sign-in method"]')
    expect(method.value).toBe('microsoft')
    expect(method.disabled).toBe(true)
    await type(email, 'ina@example.test')
    expect(method.value).toBe('any')
    expect(method.disabled).toBe(false)
    await act(async () => {
      method.value = 'google'
      method.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(addButton())
    const create = pending.find((p) => p.name === 'profiles:create')
    expect(create?.args).toMatchObject({ email: 'ina@example.test', sign_in_method: 'google' })
    const invited = person(String(create?.args.id), 'Ina Berg', {
      auth_user_id: undefined,
      email: 'ina@example.test',
    })
    extra.methods.set(invited.id, 'google')
    snap.profiles.push(invited)
    await act(async () => server.rerun())
    await act(async () => create?.resolve(null))
    expect(method.value).toBe('any')
    const edit = find<HTMLSelectElement>('[aria-label="Sign-in method for Ina Berg"]')
    expect(edit.value).toBe('google')
    await act(async () => {
      edit.value = 'any'
      edit.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(sentNames()).not.toContain('profiles:update')
    expect(dialog().textContent).toContain('new invitation')
    expect(dialog().textContent).toContain('password')
    await click(action('Allow any method'))
    expect(pending.at(-1)).toMatchObject({
      name: 'profiles:update',
      args: {
        id: create?.args.id,
        patch: { sign_in_method: 'any' },
        expected: { sign_in_method: 'google' },
        expected_invitation: {
          email: 'ina@example.test',
          org_role: 'user',
          sign_in_method: 'google',
        },
      },
    })
    extra.methods.delete(invited.id)
    await act(async () => server.rerun())
    await act(async () => pending.at(-1)?.resolve(null))
    expect(edit.value).toBe('any')
  })

  it('counts a name as the server stores it, with whitespace runs collapsed', async () => {
    await load()
    await show()
    // 81 characters typed, 80 once the double space is one
    await type(nameInput(), `${'a'.repeat(40)}  ${'b'.repeat(39)}`)
    await type(find<HTMLInputElement>('[data-add-email]'), 'bo@example.com')
    expect(nameInput().getAttribute('aria-invalid')).toBeNull()
    expect(addButton().disabled).toBe(false)
    await click(addButton())
    const create = network.mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref) === 'profiles:create',
    )
    expect(create?.[1]).toMatchObject({ name: `${'a'.repeat(40)} ${'b'.repeat(39)}` })
    // one more character is over the cap however it is spaced
    await type(nameInput(), `${'a'.repeat(40)}  ${'b'.repeat(40)}`)
    expect(nameInput().getAttribute('aria-invalid')).toBe('true')
    expect(addButton().disabled).toBe(true)
  })

  it('keeps a next person typed while the create waits, and clears what still holds the added one', async () => {
    await load()
    await show()
    const email = () => find<HTMLInputElement>('[data-add-email]')
    const role = () => find<HTMLSelectElement>('[data-add-role]')
    await type(nameInput(), 'Alice Added')
    await type(email(), 'alice@example.test')
    await act(async () => {
      role().value = 'viewer'
      role().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(addButton())
    const creates = () => pending.filter((p) => p.name === 'profiles:create')
    expect(creates().map((p) => p.args.name)).toEqual(['Alice Added'])
    // the next person, typed while Alice's create waits, with the same role
    await type(nameInput(), 'Bob Next')
    await type(email(), 'bob@example.test')
    await act(async () => creates()[0].resolve(null))
    await settle()
    expect(nameInput().value).toBe('Bob Next')
    expect(email().value).toBe('bob@example.test')
    expect(role().value).toBe('viewer')
    // with nothing typed since, the form clears and the role goes back
    await click(addButton())
    expect(creates().map((p) => p.args.name)).toEqual(['Alice Added', 'Bob Next'])
    await act(async () => creates()[1].resolve(null))
    await settle()
    expect(nameInput().value).toBe('')
    expect(email().value).toBe('')
    expect(role().value).toBe('user')
    // a name typed on clears the address the added person still held
    await type(nameInput(), 'Cleo Third')
    await type(email(), 'cleo@example.test')
    await click(addButton())
    await type(nameInput(), 'Dan Fourth')
    await act(async () => creates()[2].resolve(null))
    await settle()
    expect(nameInput().value).toBe('Dan Fourth')
    expect(email().value).toBe('')
  })

  it('says why an address longer than the server stores cannot be added', async () => {
    await load()
    await show()
    await type(nameInput(), 'Bo Lind')
    const email = find<HTMLInputElement>('[data-add-email]')
    await type(email, `${'a'.repeat(250)}@b.io`)
    expect(addButton().disabled).toBe(true)
    expect(email.getAttribute('aria-invalid')).toBe('true')
    // the field's tooltip, which shows on focus as on hover
    await act(async () => email.focus())
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      limitSentence(LIMITS.email),
    )
  })

  it('says under the row why an address a password login cannot use is refused', async () => {
    await load()
    await show()
    await type(nameInput(), 'Jørn Hansen')
    const email = find<HTMLInputElement>('[data-add-email]')
    // Runs `typing` and then lets 600 ms pass, longer than the 500 ms the
    // note waits for typing to pause. Timeouts run on fake time from the
    // first keystroke to the end of the pause, so it takes no real time, and
    // the clock stays real as in the rest of this file. Going back to real
    // time drops any timeout still pending, so none may be.
    const pauseAfter = async (typing: () => Promise<void>) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        await typing()
        await act(async () => {
          await vi.advanceTimersByTimeAsync(600)
        })
        expect(vi.getTimerCount(), 'timeouts pending after the pause').toBe(0)
      } finally {
        vi.useRealTimers()
      }
    }
    // an address on its way to .com is refused at bo@example.c for a moment
    await pauseAfter(async () => {
      await type(email, 'bo@example.c')
      await type(email, 'bo@example.com')
    })
    expect(document.querySelector('[data-add-email-refusal]')).toBeNull()
    await pauseAfter(async () => {
      await type(email, 'jørn@example.no')
      expect(addButton().disabled).toBe(true)
      // the reason waits until typing pauses
      expect(document.querySelector('[data-add-email-refusal]')).toBeNull()
    })
    const note = find('[data-add-email-refusal]')
    expect(note.textContent).toBe(sentence(NO_PASSWORD_LOGIN))
    expect(note.textContent).toMatch(
      /^This address cannot get a password login\..*Use another address\.$/,
    )
    expect(email.getAttribute('aria-describedby')).toBe(note.id)
    expect(note.parentElement?.getAttribute('aria-live')).toBe('polite')
    // editing a refused address keeps the note in place, without a pause
    await type(email, 'jørn.hansen@example.no')
    expect(find('[data-add-email-refusal]')).toBe(note)
    await type(email, 'jorn@example.no')
    expect(document.querySelector('[data-add-email-refusal]')).toBeNull()
    expect(addButton().disabled).toBe(false)
    // without the note the field keeps its tooltip's description
    await act(async () => email.focus())
    const tooltip = document.querySelector('[role="tooltip"]')
    expect(tooltip?.textContent).toBe('The email address they will use to sign in')
    expect(email.getAttribute('aria-describedby')).toBe(tooltip?.id)
  })

  it('splits a pasted name and address across the two fields, filling the other one only when empty', async () => {
    await load()
    await show()
    const email = () => find<HTMLInputElement>('[data-add-email]')
    const outlook = 'Mattias Lindén Müller <mattias.linden.muller@example.com>'
    expect(await paste(email(), outlook)).toBe(true)
    expect([nameInput().value, email().value]).toEqual([
      'Mattias Lindén Müller',
      'mattias.linden.muller@example.com',
    ])
    // a typed name stays, and the email field still takes the address alone
    await type(nameInput(), 'Mattias Müller')
    expect(await paste(email(), '"Müller, Mattias" <mm@example.com>')).toBe(true)
    expect([nameInput().value, email().value]).toEqual(['Mattias Müller', 'mm@example.com'])
    // into the name field, the name replaces the selection like a paste of
    // the name alone, and the typed address stays
    await type(nameInput(), 'Name Müller')
    await act(async () => nameInput().setSelectionRange(0, 4))
    expect(await paste(nameInput(), 'Mattias <mattias@example.com>')).toBe(true)
    expect([nameInput().value, email().value]).toEqual(['Mattias Müller', 'mm@example.com'])
    expect([nameInput().selectionStart, nameInput().selectionEnd]).toEqual([7, 7])
    // with both empty, a paste into the name field fills both
    await type(nameInput(), '')
    await type(email(), '')
    expect(await paste(nameInput(), outlook)).toBe(true)
    expect([nameInput().value, email().value]).toEqual([
      'Mattias Lindén Müller',
      'mattias.linden.muller@example.com',
    ])
    // a plain address and a list of recipients are the browser's to paste
    expect(await paste(email(), 'bo@example.com')).toBe(false)
    expect(await paste(email(), 'Anna <anna@example.com>, Bo <bo@example.com>')).toBe(false)
    expect(await paste(nameInput(), 'bo@example.com')).toBe(false)
    expect([nameInput().value, email().value]).toEqual([
      'Mattias Lindén Müller',
      'mattias.linden.muller@example.com',
    ])
  })
})

describe('Add person: weekly hours and teams', () => {
  const nameInput = () =>
    find<HTMLInputElement>(
      'input[aria-label="New person name"], input[aria-label="New agent name"]',
    )
  const email = () => find<HTMLInputElement>('[data-add-email]')
  const hours = () => find<HTMLInputElement>('[data-add-hours]')
  const addButton = () => find<HTMLButtonElement>('[data-add-user]')
  const teams = () => find<HTMLButtonElement>('[data-add-teams]')
  /* A checkbox of the open Teams list, which is outside the page's root. */
  const option = (id: string, hook = 'data-add-team-option') => {
    const box = document.querySelector<HTMLElement>(`[${hook}="${id}"]`)
    if (!box) throw new Error(`Missing team ${id}`)
    return box
  }
  const options = () =>
    [...document.querySelectorAll<HTMLElement>('[data-add-team-option]')].map(
      (box) => box.dataset.addTeamOption,
    )
  const creates = () => pending.filter((p) => p.name === 'profiles:create')
  /* Teams of the fixture's organization, team-0 and on, with these names. */
  const withTeams = (names: readonly string[]) => (s: Snapshot) => {
    for (const [i, name] of names.entries())
      s.teams.push({
        id: `team-${i}`,
        org_id: s.orgs[0].id,
        name,
        track_delay_default: true,
        created_at: '2026-01-01T00:00:00.000Z',
      })
  }
  const chooseTeams = async (...ids: string[]) => {
    await click(teams())
    for (const id of ids) await click(option(id))
    await click(teams())
  }

  it('separates Chinese team names and the projects shared with a guest', async () => {
    await load((s) => {
      withTeams(['设计', '销售'])(s)
      const project = s.projects[0]
      project.name = '网站'
      s.projects.push({ ...project, id: 'second', name: '手册', key: 'SEC', num: 2 })
      s.profiles.push(person('gail', 'Gail Guest', { org_role: 'guest' }))
      s.access.push(
        { project_id: project.id, profile_id: 'gail', level: 'user' },
        { project_id: 'second', profile_id: 'gail', level: 'viewer' },
      )
    })
    const { createAppI18n } = await import('../../i18n')
    const { setAppI18n } = await import('../../i18n/active')
    setAppI18n(await createAppI18n(['zh-Hans']))
    await show()
    await chooseTeams('team-0', 'team-1')
    expect.soft(teams().getAttribute('aria-label')).toBe('2 个团队：设计和销售')
    expect(find('[data-guest-projects]').textContent).toBe('网站（用户）和手册（查看者）')
  })

  it('moves Teams above the button after the phone layout shifts on resize', async () => {
    await load(withTeams(['Design', 'Web', 'Sales', 'Support', 'UX', 'QA', 'Finance', 'Ops', 'IT']))
    await show()
    vi.stubGlobal('innerHeight', 595)
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(595)
    const position = vi.spyOn(teams(), 'getBoundingClientRect')
    position.mockReturnValue(new DOMRect(33, 108, 244, 44))
    onTestFinished(() => {
      position.mockRestore()
      height.mockRestore()
    })
    await click(teams())
    expect(options()).toHaveLength(9)
    const popup = option('team-8').closest('[data-side]')
    expect(popup?.getAttribute('data-side')).toBe('bottom')

    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    height.mockReturnValue(960)
    vi.stubGlobal('innerHeight', 960)
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
      position.mockReturnValue(new DOMRect(33, 547, 244, 44))
      vi.advanceTimersToNextFrame()
    })
    expect(popup?.getAttribute('data-side')).toBe('top')
  })

  it('places Teams relative to the visible area when WebKit pans for the keyboard', async () => {
    await load(withTeams(['Design', 'Platform']))
    await show()
    vi.stubGlobal('CSS', {
      ...globalThis.CSS,
      supports: (property: string) => property === '-webkit-backdrop-filter',
    })
    vi.stubGlobal(
      'visualViewport',
      Object.assign(new EventTarget(), { offsetTop: 180, offsetLeft: 0, height: 400, width: 390 }),
    )
    const position = vi.spyOn(teams(), 'getBoundingClientRect')
    position.mockReturnValue(new DOMRect(33, 260, 244, 44))
    onTestFinished(() => {
      position.mockRestore()
    })
    await click(teams())
    expect(option('team-1').closest('[data-side]')?.getAttribute('data-side')).toBe('top')
  })

  it('keeps Teams on the same side during a scroll until it runs out of room', async () => {
    await load(withTeams(['Design', 'Platform', 'Support']))
    await show()
    vi.stubGlobal('innerHeight', 800)
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
    const button = vi.spyOn(teams(), 'getBoundingClientRect')
    onTestFinished(() => {
      height.mockRestore()
      button.mockRestore()
    })
    button.mockReturnValue(new DOMRect(80, 440, 220, 32))
    await click(teams())
    const popup = find('[data-slot="popover-content"]', document)
    const bounds = vi.spyOn(popup, 'getBoundingClientRect')
    onTestFinished(() => {
      bounds.mockRestore()
    })
    let resized: (() => void) | undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private notify: () => void) {}
        observe(element: Element) {
          if (element === popup) resized = this.notify
        }
        disconnect() {
          resized = undefined
        }
      },
    )
    bounds.mockReturnValue(new DOMRect(80, 284, 280, 150))
    expect(popup.dataset.side).toBe('top')
    const scrollTo = async (top: number) => {
      button.mockReturnValue(new DOMRect(80, top, 220, 32))
      await act(async () => container.dispatchEvent(new Event('scroll')))
    }
    await scrollTo(360)
    expect(popup.dataset.side).toBe('top')
    await scrollTo(120)
    expect(popup.dataset.side).toBe('bottom')
    await scrollTo(570)
    expect(popup.dataset.side).toBe('bottom')
    bounds.mockReturnValue(new DOMRect(80, 608, 280, 180))
    await act(async () => resized?.())
    expect(popup.dataset.side).toBe('top')
  })

  it('sends the typed hours and the chosen teams in the one create, shows the hours on the added row, and resets both after it', async () => {
    await load(withTeams(['Design', 'Platform', 'Sales']))
    await show()
    expect([hours().value, teams().textContent]).toEqual(['40', 'Select teams'])
    expect(teams().getAttribute('aria-label')).toBe('Select teams: none chosen')
    await type(nameInput(), 'Mattias Lindén Müller')
    await type(email(), 'mattias@example.test')
    await type(hours(), '20')
    await chooseTeams('team-0', 'team-2')
    expect(teams().textContent).toBe('2 teams')
    // the name holds the words, so voice control finds the button by them
    expect(teams().getAttribute('aria-label')).toBe('2 teams: Design, Sales')
    await click(addButton())
    expect(creates()).toHaveLength(1)
    const args = creates()[0].args
    expect(args).toMatchObject({ plannable_hours: 20, teams: ['team-0', 'team-2'] })
    expect(find<HTMLInputElement>(`[data-plannable-for="${args.id}"]`).value).toBe('20')
    await act(async () => creates()[0].resolve(null))
    await settle()
    expect([nameInput().value, email().value, hours().value, teams().textContent]).toEqual([
      '',
      '',
      '40',
      'Select teams',
    ])
  })

  it('keeps Add disabled while the hours are not a whole number from 1 to 168, and puts the default back in an emptied field', async () => {
    await load()
    await show()
    await type(nameInput(), 'Bo Lind')
    await type(email(), 'bo@example.test')
    for (const typed of ['0', '169', '20.5']) {
      await type(hours(), typed)
      expect(addButton().disabled, typed).toBe(true)
      expect(hours().getAttribute('aria-invalid'), typed).toBe('true')
      const why = document.getElementById(hours().getAttribute('aria-describedby') ?? '')
      expect(why?.textContent, typed).toBe(limitSentence(LIMITS.plannableHours))
    }
    // leaving the field says why, as the hours field of a row does
    await act(async () => {
      hours().focus()
      hours().blur()
    })
    expect(window.showToast).toHaveBeenLastCalledWith(limitSentence(LIMITS.plannableHours), 'error')
    await type(hours(), '168')
    expect(addButton().disabled).toBe(false)
    expect(hours().getAttribute('aria-invalid')).toBeNull()
    await type(hours(), '')
    await act(async () => {
      hours().focus()
      hours().blur()
    })
    expect(hours().value).toBe('40')
    await click(addButton())
    expect(creates()[0].args).not.toHaveProperty('plannable_hours')
  })

  it('takes text the hours field cannot read for invalid hours, and keeps it through a blur', async () => {
    await load()
    await show()
    await type(nameInput(), 'Bo Lind')
    await type(email(), 'bo@example.test')
    await act(async () => hours().focus())
    // an entry such as 2e: the browser marks it badInput and its value ''
    Object.defineProperty(hours(), 'validity', { configurable: true, value: { badInput: true } })
    await type(hours(), '')
    expect(addButton().disabled).toBe(true)
    expect(hours().getAttribute('aria-invalid')).toBe('true')
    await act(async () => hours().blur())
    expect(window.showToast).toHaveBeenLastCalledWith(limitSentence(LIMITS.plannableHours), 'error')
    // the default would replace the typed text
    expect(hours().value).toBe('')
    Reflect.deleteProperty(hours(), 'validity')
    await type(hours(), '20')
    expect(addButton().disabled).toBe(false)
  })

  it('says nothing of invalid hours when the admin switches to Agent', async () => {
    await load()
    await show()
    await act(async () => hours().focus())
    await type(hours(), '0')
    const agent = all('button').find((b) => b.textContent === 'Agent')
    if (!agent) throw new Error('Missing Agent')
    await act(async () => agent.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    await click(agent)
    expect(find('[data-add-unbounded]').textContent).toBe('no weekly limit')
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('sends an agent its teams and no hours, with the teams kept through the switch from Person', async () => {
    await load(withTeams(['Design', 'Platform']))
    await show()
    await type(hours(), '20')
    await chooseTeams('team-1')
    const agent = all('button').find((b) => b.textContent === 'Agent')
    if (!agent) throw new Error('Missing Agent')
    await click(agent)
    expect(teams().textContent).toBe('Platform')
    expect(has('[data-add-hours]')).toBe(false)
    expect(find('[data-add-unbounded]').textContent).toBe('no weekly limit')
    await type(nameInput(), 'Release Bot')
    await click(addButton())
    const args = creates()[0].args
    expect(args).toMatchObject({ kind: 'agent', teams: ['team-1'] })
    expect(args).not.toHaveProperty('plannable_hours')
  })

  it('keeps the chosen teams through a search, another refusal and a change while the create waits, and clears them when the server says a chosen team is gone', async () => {
    await load(withTeams(['Design', 'Platform', 'Sales']))
    await show()
    await type(nameInput(), 'Bo Lind')
    await type(email(), 'bo@example.test')
    await click(teams())
    await click(option('team-0'))
    await click(option('team-1'))
    const search = find<HTMLInputElement>('[data-add-teams-search]', document)
    await type(search, 'plat')
    await rest()
    expect(options()).toEqual(['team-1'])
    await type(search, '')
    await rest()
    expect(options()).toEqual(['team-0', 'team-1', 'team-2'])
    await click(teams())
    expect(teams().textContent).toBe('2 teams')
    const refuse = async (message: string) => {
      await act(async () =>
        creates()
          .at(-1)
          ?.reject(new ConvexError({ code: 'rule', message })),
      )
      await settle()
    }
    await click(addButton())
    await refuse('bo@example.test already has a seat in this organization')
    expect([nameInput().value, teams().textContent]).toEqual(['Bo Lind', '2 teams'])
    // a team the admin checks while the create waits stays chosen
    await click(addButton())
    await chooseTeams('team-2')
    await refuse(CHOSEN_TEAM_GONE)
    expect(teams().textContent).toBe('3 teams')
    await click(addButton())
    await refuse(CHOSEN_TEAM_GONE)
    expect(window.showToast).toHaveBeenLastCalledWith(
      'A team you chose no longer exists. Choose the teams again.',
      'error',
    )
    expect([nameInput().value, teams().textContent]).toEqual(['Bo Lind', 'Select teams'])
    expect(creates()).toHaveLength(3)
  })

  it('lists 50 teams 25 at a time, and keeps a team of the second batch in view under Selected', async () => {
    await load(
      withTeams(Array.from({ length: 50 }, (_, i) => `Team ${String(i).padStart(2, '0')}`)),
    )
    await show()
    await click(teams())
    expect(options()).toHaveLength(25)
    await click(find('[data-add-teams-more]', document))
    expect(options()).toHaveLength(50)
    await click(option('team-40'))
    await click(teams())
    expect(teams().textContent).toBe('Team 40')
    await click(teams())
    expect(options()).toHaveLength(25)
    expect(option('team-40', 'data-add-team-selected').getAttribute('aria-checked')).toBe('true')
  })
})

describe("An invitation's address", () => {
  const rule = { domain: 'xn--bcher-kva.de', method: 'google' } as const
  const edit = async (submit = false, email = 'anna@example.test') => {
    const field = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => field.focus())
    await type(field, email)
    if (submit) {
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      await act(async () => field.dispatchEvent(enter))
      expect(enter.defaultPrevented).toBe(true)
    } else await act(async () => field.blur())
    return field
  }
  const choice = () => find<HTMLSelectElement>('select', dialog())
  const invitation = () => {
    const anna = snap.profiles.find((p) => p.id === 'anna')
    if (!anna) throw new Error('Missing invitation')
    return anna
  }
  const refuse = async () => {
    await act(async () =>
      pending.at(-1)?.reject(new ConvexError({ code: 'rule', message: 'Address in use' })),
    )
  }
  const retry = async (field: HTMLInputElement) => {
    await act(async () => {
      field.focus()
      field.blur()
    })
  }

  it('blocks removal until a rejected address edit is resolved and requires a fresh press', async () => {
    await load()
    await show()
    const remove = find<HTMLButtonElement>('[data-user-row="anna"] button[aria-label^="Remove"]')
    await click(remove)
    const field = await edit()
    expect(remove.disabled).toBe(true)
    await refuse()
    expect(field.value).toBe('anna@example.test')
    expect(remove.disabled).toBe(true)
    await act(async () => field.focus())
    await type(field, '')
    await act(async () => field.blur())
    expect(field.value).toBe('anna@xn--bcher-kva.de')
    expect(remove.disabled).toBe(false)
    expect(remove.textContent).not.toContain('Delete?')
  })

  it('only transfers existing access to the corrected address after confirmation', async () => {
    await load()
    invitationAccess.mockResolvedValue('membership')
    await show()
    expect(invitationAccess).not.toHaveBeenCalled()
    const field = await edit(true, 'Anna@COMPANY.test')
    expect(pending).toHaveLength(0)
    expect(invitationAccess).toHaveBeenCalledWith({
      org_id: store.P.homeOrg,
      profile_id: 'anna',
      email: 'anna@xn--bcher-kva.de',
      new_email: 'anna@company.test',
    })
    expect(dialog().textContent).toContain('anna@xn--bcher-kva.de')
    expect(dialog().textContent).toContain('anna@company.test')
    expect(dialog().textContent).toMatch(/project or team access/i)
    expect(dialog().textContent).toContain('Deleted items')
    expect(dialog().textContent).toContain('Guests cannot join teams')
    await click(action('Cancel'))
    expect(field.value).toBe('anna@xn--bcher-kva.de')
    expect(document.activeElement).toBe(field)
    expect(pending).toHaveLength(0)
    await edit(false, 'anna@company.test')
    await click(action('Transfer access'))
    expect(pending).toMatchObject([
      {
        name: 'profiles:update',
        args: {
          patch: { email: 'anna@company.test' },
          expected_invitation: { new_domain_method: 'microsoft' },
          access_confirmation: 'membership',
        },
      },
    ])
    expect(pending[0].args.patch).toEqual({ email: 'anna@company.test' })
  })

  it('does not promise email for an inactive invitation at either confirmation', async () => {
    await load(() => {
      invitation().active = false
    })
    invitationAccess.mockResolvedValue('projects')
    await show()
    await act(async () => publishDomains([rule]))
    await edit()
    expect(dialog().textContent).toContain('Google Workspace')
    expect(dialog().textContent).toContain('won’t send an invitation while this user is Inactive')
    await click(action('Require Google'))
    expect(dialog().textContent).toContain('Transfer access?')
    expect(dialog().textContent).not.toContain('new invitation')
    expect(pending).toHaveLength(0)
  })

  it('confirms both allowing any method and transferring existing access', async () => {
    await load()
    invitationAccess.mockResolvedValue('projects')
    await show()
    await act(async () => publishDomains([rule]))
    await edit()
    await choose(choice(), 'any')
    await click(action('Allow any method'))
    expect(pending).toHaveLength(0)
    expect(dialog().textContent).toContain('anna@xn--bcher-kva.de')
    expect(dialog().textContent).toContain('anna@example.test')
    expect(document.activeElement).toBe(action('Cancel'))
    await click(action('Transfer access'))
    expect(pending).toMatchObject([
      {
        args: {
          patch: { email: 'anna@example.test', sign_in_method: 'any' },
          expected: { sign_in_method: 'google' },
          access_confirmation: 'projects',
        },
      },
    ])
    expect(invitationAccess).toHaveBeenCalledTimes(1)
  })

  it('requires fresh confirmation after a refused transfer', async () => {
    await load()
    invitationAccess.mockResolvedValueOnce('first').mockResolvedValueOnce('changed')
    await show()
    const field = await edit()
    await click(action('Transfer access'))
    await act(async () =>
      pending[0].reject(new ConvexError({ code: 'rule', message: 'Access changed' })),
    )
    expect(field.value).toBe('anna@example.test')
    expect(invitationAccess).toHaveBeenCalledTimes(1)
    await retry(field)
    expect(pending).toHaveLength(1)
    await click(action('Transfer access'))
    expect(pending.map((p) => p.args.access_confirmation)).toEqual(['first', 'changed'])
  })

  it('ignores a late access check after editing and saves only the new draft without access', async () => {
    await load()
    let answer!: (result: string) => void
    invitationAccess.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await show()
    const field = await edit()
    expect(pending).toHaveLength(0)
    await act(async () => field.focus())
    await type(field, 'corrected@example.test')
    await act(async () => answer('stale'))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(field)
    await act(async () => field.blur())
    expect(pending).toMatchObject([{ args: { patch: { email: 'corrected@example.test' } } }])
    expect(pending[0].args).not.toHaveProperty('access_confirmation')
  })

  it('keeps the draft on an access check failure and stops on a conflicting address', async () => {
    await load()
    let answer!: (result: null) => void
    invitationAccess
      .mockRejectedValueOnce(new Error('Offline'))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await show()
    const field = await edit()
    expect(pending).toHaveLength(0)
    expect(field.value).toBe('anna@example.test')
    expect(window.showToast).toHaveBeenCalledWith(expect.stringMatching(/check.*access/i), 'error')
    expect(document.activeElement).toBe(field)
    await retry(field)
    invitation().email = 'elsewhere@example.test'
    await act(async () => server.rerun())
    await act(async () => answer(null))
    expect(find('[data-user-row="anna"]').textContent).toContain('elsewhere@example.test')
    expect(pending).toHaveLength(0)
  })

  it.each([false, true])(
    'saves Viewer with a project creation change pending (reversed: %s)',
    async (reverse) => {
      await load((s) => {
        s.orgs[0].project_creators = 'selected'
      })
      await show()
      const box = find('[data-can-create-projects="anna"]')
      await click(box)
      if (reverse) {
        await click(box)
        invitation().can_create_projects = true
        await act(async () => server.rerun())
        await act(async () => pending[0].resolve(null))
      }
      await choose(find('[data-user-role="anna"]'), 'viewer')
      const apply = await invitationServer('anna@xn--bcher-kva.de')
      const saved = await apply(...pending)
      expect(saved).toMatchObject({ org_role: 'viewer', active: true })
      expect(saved.can_create_projects).toBeUndefined()
      expect(pending.at(-1)?.args.expected_invitation).toMatchObject({
        can_create_projects: !reverse,
      })
    },
  )

  it('keeps checking a refused address against other changes while deactivation saves', async () => {
    await load()
    await show()
    await edit(false, 'taken@example.test')
    await refuse()
    await choose(find('[data-user-role="anna"]'), 'inactive')
    invitation().active = false
    invitation().can_create_projects = true
    await act(async () => server.rerun())
    await act(async () => pending[1].resolve(null))
    const field = await edit(false, 'corrected@example.test')
    expect(pending).toHaveLength(2)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    await retry(field)
    expect(pending[2].args.expected_invitation).toMatchObject({
      active: false,
      can_create_projects: true,
    })
  })

  it('saves the first correction after revoking project creation and deactivating a refused invitation', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    invitation().can_create_projects = true
    await show()
    await edit(false, 'taken@example.test')
    await refuse()
    await click(find('[data-can-create-projects="anna"]'))
    await choose(find('[data-user-role="anna"]'), 'inactive')
    const apply = await invitationServer('anna@xn--bcher-kva.de', true)
    const saved = await apply(pending[1], pending[2])
    invitation().active = saved.active
    invitation().can_create_projects = saved.can_create_projects
    await act(async () => server.rerun())
    await act(async () => {
      pending[1].resolve(null)
      pending[2].resolve(null)
    })
    await edit(false, 'corrected@example.test')
    expect(pending).toHaveLength(4)
    expect(pending[3].args.expected_invitation).toMatchObject({
      active: false,
      can_create_projects: false,
    })
    expect(await apply(pending[3])).toMatchObject({
      email: 'corrected@example.test',
      active: false,
    })
  })

  it.each([true, false])('blocks a stale role choice when active becomes %s', async (active) => {
    await load()
    invitation().active = !active
    await show()
    const role = find<HTMLSelectElement>('[data-user-role="anna"]')
    await act(async () => role.focus())
    invitation().active = active
    await act(async () => server.rerun())
    const promote = () =>
      act(async () => {
        role.value = 'admin'
        role.dispatchEvent(new Event('change', { bubbles: true }))
      })
    await promote()
    expect(pending).toHaveLength(0)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    await act(async () => role.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true })))
    await promote()
    expect(pending[0].args.expected_invitation).toMatchObject({
      active,
      can_create_projects: false,
    })
    expect(pending[0].args.patch).toEqual(
      active ? { org_role: 'admin' } : { org_role: 'admin', active: true },
    )
  })

  it('rechecks project creation while correcting an address and after a refusal', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    await show()
    const field = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => field.focus())
    await type(field, 'new@example.test')
    invitation().can_create_projects = true
    await act(async () => server.rerun())
    await act(async () => field.blur())
    expect(pending).toHaveLength(0)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    await retry(field)
    expect(pending[0].args.expected_invitation).toMatchObject({
      active: true,
      can_create_projects: true,
    })
    await refuse()
    invitation().can_create_projects = undefined
    await act(async () => server.rerun())
    await retry(field)
    expect(pending).toHaveLength(1)
    expect(field.value).toBe('new@example.test')
    await retry(field)
    expect(pending[1].args.expected_invitation).toMatchObject({
      active: true,
      can_create_projects: false,
    })
  })

  it('blocks an open address confirmation after a project creation grant', async () => {
    await load()
    await show()
    await act(async () => publishDomains([rule]))
    await edit()
    invitation().can_create_projects = true
    await act(async () => server.rerun())
    expect(action('Require Google').disabled).toBe(true)
    expect(find('[role="alert"]', dialog()).textContent).toMatch(/invitation.*changed/i)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
  })

  it('blocks an open method confirmation after deactivation', async () => {
    await load()
    extra.methods.set('anna', 'google')
    await show()
    await choose(find('[aria-label="Sign-in method for Anna Berg"]'), 'any')
    invitation().active = false
    await act(async () => server.rerun())
    expect(action('Allow any method').disabled).toBe(true)
    expect(find('[role="alert"]', dialog()).textContent).toMatch(/invitation.*changed/i)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
  })

  it('checks a refused correction against the role it began with and each change since review', async () => {
    await load()
    invitation().org_role = 'viewer'
    await show()
    const field = await edit(false, 'taken@example.test')
    await refuse()
    expect(field.value).toBe('taken@example.test')
    await act(async () => field.focus())
    await type(field, 'corrected@example.test')
    invitation().org_role = 'admin'
    await act(async () => server.rerun())
    await act(async () => field.blur())
    expect(pending).toHaveLength(1)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    invitation().org_role = 'viewer'
    await act(async () => server.rerun())
    await retry(field)
    expect(pending).toHaveLength(1)
    expect(field.value).toBe('corrected@example.test')
    await retry(field)
    expect(pending[1].args).toMatchObject({
      patch: { email: 'corrected@example.test' },
      expected_invitation: { org_role: 'viewer' },
    })
  })

  it('keeps checking the destination policy after a wait for sign-in settings', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    await show()
    const domains = network.onUpdate.mock.calls.find(
      ([ref]) => getFunctionName(ref) === 'signIn:domains',
    )
    await act(async () => domains![3](new Error('Offline')))
    expect(find<HTMLButtonElement>('[data-can-create-projects="anna"]').disabled).toBe(true)
    const field = await edit()
    expect(pending).toHaveLength(0)
    await act(async () => publishDomains([{ domain: 'example.test', method: 'google' }]))
    await retry(field)
    expect(pending).toHaveLength(0)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    await retry(field)
    expect(pending[0].args.expected_invitation).toMatchObject({ new_domain_method: 'google' })
  })

  it('keeps grants and resends off until the row shows the accepted address', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    extra.deliveries.push({
      profile_id: 'anna',
      email: 'anna@xn--bcher-kva.de',
      state: 'held',
      since: '2026-10-01T10:00:00.000Z',
      free_at: null,
    })
    await show()
    const blocked = () => [
      find<HTMLOptionElement>('[data-user-role="anna"] option[value="admin"]').disabled,
      find<HTMLSelectElement>('[aria-label="Sign-in method for Anna Berg"]').disabled,
      find<HTMLButtonElement>('[data-can-create-projects="anna"]').disabled,
      find<HTMLButtonElement>('[data-invite-again="anna"]').disabled,
    ]
    const field = await edit()
    expect(blocked()).toEqual([true, true, true, true])
    await act(async () => pending[0].resolve(null))
    expect(field.value).toBe('anna@example.test')
    expect(blocked()).toEqual([true, true, true, true])
    invitation().email = 'anna@example.test'
    await act(async () => server.rerun())
    expect(has('[data-invite-again="anna"]')).toBe(false)
    expect(find('[data-invite-for="anna"]').textContent).toBe("couldn't check invitation")
    extra.deliveries[0].email = 'anna@example.test'
    await act(async () => server.rerun())
    expect(blocked()).toEqual([false, false, false, false])
    await act(async () => publishDomains([{ domain: 'example.test', method: 'google' }]))
    await click(find('[data-can-create-projects="anna"]'))
    expect(pending[1].args.expected_invitation).toMatchObject({
      email: 'anna@example.test',
      original_domain_method: 'google',
    })
  })

  it('allows deactivation but no promotion or reactivation until a refused draft is discarded', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    invitation().can_create_projects = true
    await show()
    const field = await edit(false, 'taken@example.test')
    await refuse()
    const role = find<HTMLSelectElement>('[data-user-role="anna"]')
    const method = find<HTMLSelectElement>('[aria-label="Sign-in method for Anna Berg"]')
    expect(method.disabled).toBe(true)
    const name = find<HTMLInputElement>('input[data-user-name="anna"]')
    await click(find('[data-can-create-projects="anna"]'))
    expect(pending[1].args.patch).toEqual({ can_create_projects: false })
    expect(pending[1].args).not.toHaveProperty('expected_invitation')
    expect(document.activeElement).toBe(name)
    expect(find<HTMLOptionElement>('[value="admin"]', role).disabled).toBe(true)
    expect(role.disabled).toBe(false)
    expect(find<HTMLOptionElement>('[value="inactive"]', role).disabled).toBe(false)
    await act(async () => {
      role.focus()
      role.value = 'inactive'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(pending[2]).toMatchObject({ name: 'profiles:deactivate', args: { id: 'anna' } })
    invitation().active = false
    await act(async () => server.rerun())
    await act(async () => pending[2].resolve(null))
    expect(role.disabled).toBe(true)
    expect(document.activeElement).toBe(name)
    expect(field.value).toBe('taken@example.test')
    await act(async () => field.focus())
    await type(field, '')
    await act(async () => field.blur())
    expect(field.value).toBe('anna@xn--bcher-kva.de')
    expect(role.disabled).toBe(false)
    expect(method.disabled).toBe(false)
  })

  it.each(['deactivate', 'revoke'] as const)(
    'keeps focus and refuses to %s when a correction arrives during the choice',
    async (action) => {
      await load((s) => {
        s.orgs[0].project_creators = 'selected'
      })
      invitation().can_create_projects = true
      await show()
      const role = find<HTMLSelectElement>('[data-user-role="anna"]')
      const box = find('[data-can-create-projects="anna"]')
      const field = action === 'deactivate' ? role : box
      const reduce = () => (action === 'deactivate' ? choose(role, 'inactive') : click(box))
      await act(async () => field.focus())
      invitation().email = 'other@example.test'
      await act(async () => server.rerun())
      expect(document.activeElement).toBe(field)
      await reduce()
      expect(pending).toHaveLength(0)
      expect(window.showToast).toHaveBeenLastCalledWith(
        expect.stringMatching(/invitation.*changed/i),
        'error',
      )
      expect(document.activeElement).toBe(field)
      await reduce()
      expect(pending[0].args.expected_invitation_email).toBe('other@example.test')
    },
  )

  it('checks a fresh role choice against the corrected invitation while deactivation waits', async () => {
    await load()
    await show()
    const role = find<HTMLSelectElement>('[data-user-role="anna"]')
    await choose(role, 'inactive')
    invitation().email = 'other@example.test'
    await act(async () => server.rerun())
    await choose(role, 'viewer')
    expect(pending).toHaveLength(1)
    await choose(role, 'viewer')
    expect(pending[1].args.expected_invitation).toMatchObject({
      email: 'other@example.test',
      active: true,
    })
  })

  it('does not show a pending project grant on the corrected invitation', async () => {
    await load((s) => {
      s.orgs[0].project_creators = 'selected'
    })
    await show()
    const box = find('[data-can-create-projects="anna"]')
    await click(box)
    expect(box.getAttribute('aria-checked')).toBe('true')
    invitation().email = 'other@example.test'
    await act(async () => server.rerun())
    expect(document.activeElement).toBe(box)
    expect(box.getAttribute('aria-checked')).toBe('false')
    await click(box)
    expect(pending).toHaveLength(1)
    expect(window.showToast).toHaveBeenLastCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
  })

  it('checks the recipient and sign-in policy when promoting an invited person', async () => {
    await load()
    extra.methods.set('anna', 'microsoft')
    await show()
    await act(async () => publishDomains([rule]))
    const role = find<HTMLSelectElement>('[data-user-role="anna"]')
    await act(async () => {
      role.value = 'admin'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(pending[0].args.patch).toEqual({ org_role: 'admin' })
    expect(pending[0].args.expected_invitation).toEqual({
      email: 'anna@xn--bcher-kva.de',
      org_role: 'user',
      active: true,
      can_create_projects: false,
      sign_in_method: 'microsoft',
      original_domain_method: 'google',
    })
  })

  it.each([
    ['role', '[data-user-role="anna"]', 'admin'],
    ['method', '[aria-label="Sign-in method for Anna Berg"]', 'google'],
  ])('blocks a %s choice if the recipient changes while choosing', async (_, selector, value) => {
    await load()
    await show()
    const field = find<HTMLSelectElement>(selector)
    const label = field.closest('label')
    await act(async () => {
      if (label) label.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      else field.focus()
    })
    invitation().email = 'other@example.test'
    await act(async () => server.rerun())
    await act(async () => {
      const option = find(`option[value="${value}"]`, field)
      option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      option.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: field }))
      field.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: option }))
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(pending).toHaveLength(0)
    expect(window.showToast).toHaveBeenCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
    await act(async () => {
      field.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(pending[0].args.expected_invitation).toMatchObject({ email: 'other@example.test' })
  })

  it('blocks an address correction when the invitation is promoted during confirmation', async () => {
    await load()
    await show()
    await act(async () => publishDomains([rule]))
    await edit()
    await choose(choice(), 'any')
    const anna = snap.profiles.find((p) => p.id === 'anna')
    if (!anna) throw new Error('Missing invitation')
    anna.org_role = 'admin'
    await act(async () => server.rerun())
    expect(action('Allow any method').disabled).toBe(true)
    expect(find('[role="alert"]', dialog()).textContent).toMatch(/invitation.*changed/i)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
  })

  it('refuses to transfer a changed role while typing an unprotected address', async () => {
    await load()
    await show()
    const field = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => field.focus())
    await type(field, 'anna@example.test')
    const anna = snap.profiles.find((p) => p.id === 'anna')
    if (!anna) throw new Error('Missing invitation')
    anna.org_role = 'admin'
    await act(async () => server.rerun())
    await act(async () => field.blur())
    expect(pending).toHaveLength(0)
    expect(field.value).toBe('anna@example.test')
    expect(window.showToast).toHaveBeenCalledWith(
      expect.stringMatching(/invitation.*changed/i),
      'error',
    )
  })

  it.each([false, true])('corrects Google to Gmail (domain rule %s)', async (locked) => {
    await load()
    extra.methods.set('anna', 'google')
    await show()
    if (locked) await act(async () => publishDomains([{ ...rule, method: 'microsoft' }]))
    await edit(false, 'anna@gmail.com')
    expect(pending).toHaveLength(0)
    expect(choice().value).toBe('google')
    await choose(choice(), 'any')
    expect(dialog().textContent).toContain('anna@gmail.com')
    expect(dialog().textContent).toContain('password')
    expect(pending).toHaveLength(0)
    await click(action('Allow any method'))
    expect(pending).toMatchObject([
      {
        name: 'profiles:update',
        args: {
          id: 'anna',
          patch: { email: 'anna@gmail.com', sign_in_method: 'any' },
          expected: {
            email: 'anna@xn--bcher-kva.de',
            sign_in_method: locked ? 'microsoft' : 'google',
          },
          expected_invitation: {
            email: 'anna@xn--bcher-kva.de',
            org_role: 'user',
            sign_in_method: 'google',
            ...(locked ? { original_domain_method: 'microsoft' } : {}),
          },
        },
      },
    ])
    await act(async () => pending[0].resolve(null))
  })

  it.each([
    ['google', 'Require Google'],
    ['microsoft', 'Require Microsoft'],
  ] as const)(
    'sends one invitation update requiring %s when leaving a company domain',
    async (method, label) => {
      await load()
      await show()
      await act(async () => publishDomains([rule]))
      expect(find<HTMLSelectElement>('[aria-label="Sign-in method for Anna Berg"]').disabled).toBe(
        true,
      )
      await edit(true)
      expect(choice().value).toBe('google')
      if (method !== 'google') await choose(choice(), method)
      expect(dialog().textContent).toContain('new invitation')
      expect(dialog().textContent).not.toContain('password')
      expect(pending).toHaveLength(0)
      await click(action(label))
      expect(pending).toMatchObject([
        {
          name: 'profiles:update',
          args: {
            id: 'anna',
            patch: { email: 'anna@example.test', sign_in_method: method },
            expected: { email: 'anna@xn--bcher-kva.de', sign_in_method: 'google' },
          },
        },
      ])
      await act(async () => pending[0].resolve(null))
    },
  )

  it('asks before moving a pending invitation outside a required domain to Any method', async () => {
    await load()
    await show()
    await act(async () => publishDomains([rule]))
    const field = await edit()
    await choose(choice(), 'any')
    expect(pending).toHaveLength(0)
    expect(dialog().textContent).toContain('anna@example.test')
    expect(dialog().textContent).toContain('password')
    await click(action('Cancel'))
    expect(field.value).toBe('anna@xn--bcher-kva.de')
    expect(pending).toHaveLength(0)
    await edit()
    expect(choice().value).toBe('google')
    await choose(choice(), 'any')
    await click(action('Allow any method'))
    expect(pending).toMatchObject([
      {
        name: 'profiles:update',
        args: {
          id: 'anna',
          patch: { email: 'anna@example.test', sign_in_method: 'any' },
          expected: { email: 'anna@xn--bcher-kva.de', sign_in_method: 'google' },
        },
      },
    ])
    await act(async () => pending[0].resolve(null))
  })

  it('blocks a stale choice when the new domain now requires a work account', async () => {
    await load()
    await show()
    await act(async () => publishDomains([rule]))
    await edit()
    await choose(choice(), 'any')
    await act(async () => publishDomains([rule, { domain: 'example.test', method: 'microsoft' }]))
    expect(choice().disabled).toBe(true)
    expect(action('Allow any method').disabled).toBe(true)
    await click(action('Cancel'))
    expect(pending).toHaveLength(0)
    await edit()
    expect(pending).toHaveLength(1)
    expect(pending[0].args.patch).toEqual({ email: 'anna@example.test' })
    expect(pending[0].args.expected_invitation).toEqual({
      email: 'anna@xn--bcher-kva.de',
      org_role: 'user',
      active: true,
      can_create_projects: false,
      sign_in_method: 'any',
      original_domain_method: 'google',
      new_domain_method: 'microsoft',
    })
    await act(async () => pending[0].resolve(null))
  })

  it('sends nothing when the address is retyped with a Unicode domain', async () => {
    await load()
    await show()
    const field = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => field.focus())
    await type(field, 'Anna@Bücher.de')
    await act(async () => field.blur())
    expect(sentNames()).not.toContain('profiles:update')
    expect(field.value).toBe('anna@xn--bcher-kva.de')
  })

  it('says why an address a password login cannot use is not saved, and restores the old one', async () => {
    await load()
    await show()
    const field = find<HTMLInputElement>('input[data-user-email="anna"]')
    await act(async () => field.focus())
    await type(field, 'ivan@правительство.рф')
    await act(async () => field.blur())
    expect(sentNames()).not.toContain('profiles:update')
    expect(window.showToast).toHaveBeenLastCalledWith(sentence(NO_PASSWORD_LOGIN), 'error')
    expect(field.value).toBe('anna@xn--bcher-kva.de')
  })
})
