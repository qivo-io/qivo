// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  credentialListsStandIn,
  type StandInConnection,
} from '../../store/credentialListsStandIn.setup'
import { plannerFixture } from '../../store/plannerFixture.setup'

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../../lib/convex', async () => ({
  convex: network,
  live: (await import('../../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }) },
  signOut: vi.fn(),
}))

const agent = (name: string, id = 'atlas') => ({
  id,
  name,
  color: '#335577',
  initials: name.slice(0, 2),
  avatar: null,
  portrait: null,
  picture_version: `saved-${id}`,
  keys: [] as { id: string; name: string; prefix: string }[],
})
let agents: ReturnType<typeof agent>[]
let connections: StandInConnection[]
const connection = (id: string, owner?: ReturnType<typeof agent>): StandInConnection => ({
  id,
  clientId: 'assistant',
  clientName: 'Assistant',
  profileId: 'seat',
  orgId: org,
  scopes: ['qivo:read'],
  createdAt: '2026-10-20T12:00:00Z',
  lastUsedAt: null,
  revokedAt: null,
  login: 'test-account',
  approvedAt: '2026-10-20T12:00:00Z',
  codeUsedAt: '2026-10-20T12:01:00Z',
  revocationReason: null,
  created: 1,
  docId: id,
  profileName: 'Nora Berg',
  orgName: 'Northstar Labs',
  clientGone: false,
  ...(owner && { personalAgentId: owner.id, personalAgent: { state: 'active', name: owner.name } }),
})
const row = (id: string) => document.querySelector<HTMLElement>(`[data-oauth-connection="${id}"]`)
const appReads = () =>
  network.query.mock.calls
    .filter(([ref]) => getFunctionName(ref) === 'connectedApps:list')
    .map(([, args]) => args)
let root: Root
let org: string
let writable: boolean
let eligible: boolean

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  const snap = plannerFixture()
  snap.profiles[0].org_role = 'user'
  org = snap.orgs[0].id
  agents = []
  connections = []
  eligible = true
  writable = true
  network.onUpdate.mockImplementation((ref, _args, next) => {
    next(getFunctionName(ref) === 'billing:status' ? { writable } : structuredClone(snap))
    return () => {}
  })
  network.query.mockImplementation(async (ref, args) => {
    const name = getFunctionName(ref)
    if (name === 'personalAgents:list') return structuredClone({ eligible, agents })
    if (name === 'connectedApps:list')
      return credentialListsStandIn(name, args, {
        login: 'test-account',
        connections,
        seats: [],
        tokens: [],
      })
    return { rows: [], next: null, stopped: false }
  })
  network.mutation.mockResolvedValue(null)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  Reflect.deleteProperty(document, 'visibilityState')
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

async function openSettings() {
  const store = await import('../../store/planner')
  await store.initStore()
  const { AccountPage } = await import('./AccountSettings')
  const { TooltipProvider } = await import('../../components/ui/tooltip')
  await act(async () => {
    root.render(
      <TooltipProvider>
        <AccountPage page="account" narrow section="mcp" setPage={vi.fn()} />
      </TooltipProvider>,
    )
  })
}

const writes = () =>
  network.mutation.mock.calls
    .map(([ref, args]) => [getFunctionName(ref), args] as const)
    .filter(([name]) => name.startsWith('personalAgents:'))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
function button(text: string) {
  const match = [...(dialog() ?? document).querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text,
  )
  if (!match) throw new Error(`Missing button ${text}`)
  return match
}
const press = async (label: string) => act(async () => button(label).click())
async function type(label: string, name: string) {
  const input = dialog()?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!input) throw new Error(`Missing ${label}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}

it('adds an agent without a key, keeps a refused rename editable and confirms retirement', async () => {
  await openSettings()
  expect(document.body.textContent).toContain('3 personal agents')
  expect(document.body.textContent).toContain('no extra seats')
  await press('Add agent')
  expect(button('Add agent').disabled).toBe(true)
  await type('Agent name', ' Atlas  Writer ')
  agents = [agent('Atlas Writer')]
  network.mutation.mockResolvedValueOnce('atlas')
  await press('Add agent')
  expect(writes()).toEqual([['personalAgents:create', { org_id: org, name: 'Atlas Writer' }]])
  expect(button('Atlas Writer').getAttribute('aria-expanded')).toBe('false')
  await press('Atlas Writer')
  await press('Rename')
  const input = await type('Agent name', 'Atlas')
  network.mutation.mockRejectedValueOnce(
    new ConvexError({ code: 'rule', message: 'choose a different name.' }),
  )
  await press('Save')
  expect(dialog()?.textContent).toContain('Choose a different name.')
  expect(input.value).toBe('Atlas')
  await type('Agent name', 'Review assistant')
  agents[0].name = 'Review assistant'
  await press('Save')
  expect(writes().at(-1)).toEqual([
    'personalAgents:rename',
    { org_id: org, agent_id: 'atlas', name: 'Review assistant' },
  ])
  await press('Retire')
  expect(dialog()?.textContent).toContain('Review assistant')
  await press('Cancel')
  expect(writes()).toHaveLength(3)
  await press('Retire')
  agents = []
  await press('Retire agent')
  expect(writes().at(-1)).toEqual(['personalAgents:retire', { org_id: org, agent_id: 'atlas' }])
  expect(document.body.textContent).not.toContain('Review assistant')
  expect(button('Add agent').disabled).toBe(false)
})

it('distinguishes agents and updates an existing connection when a lookalike is added', async () => {
  const first = agent('Scout', '5128ba71-32d8-427e-bb4f-925b13434bb1')
  const second = agent('Scout\u2060', '607dd08d-27f3-4f3d-b8e9-6d3fcf4f64ef')
  agents = [first]
  connections = [connection('connected', first)]
  await openSettings()
  await press('Scout')
  expect(row('connected')?.textContent).toContain('Connected as Scout (personal agent)')
  await press('Add agent')
  await type('Agent name', second.name)
  agents.push(second)
  connections[0].personalAgent = { state: 'active', name: first.name, suffix: ' (5128ba71)' }
  await press('Add agent')
  expect(row('connected')?.textContent).toContain('Connected as Scout (5128ba71) (personal agent)')
  const rows = [...document.querySelectorAll('[data-personal-agent]')]
  expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
    'Scout (5128ba71)',
    'Scout\u2060 (607dd08d)',
  ])
  expect(rows[0].textContent).toContain('Scout (5128ba71)')
  expect(rows[1].textContent).toContain('Scout\u2060 (607dd08d)')
  await press('Rename')
  expect(dialog()?.querySelector('input')?.value).toBe('Scout')
  await press('Cancel')
  await press('Retire')
  expect(dialog()?.textContent).toContain('Retiring Scout (5128ba71)')
})

it('distinguishes connections to the same app and updates them on rename and retirement', async () => {
  const atlas = agent('Atlas')
  agents = [atlas]
  connections = [
    connection('human'),
    connection('agent', atlas),
    { ...connection('missing'), personalAgent: { state: 'unavailable' } },
    { ...connection('other', agent('Atlas', 'other-atlas')), orgId: 'other', orgName: 'Harbor' },
  ]
  await openSettings()
  expect(row('human')?.textContent).toContain('Connected as Nora Berg (you)')
  expect(row('other')?.textContent).toContain('Harbor')
  expect(row('agent')).toBeNull()
  expect(appReads()).toEqual([{ excludeAgentIds: ['atlas'] }])
  await press('Atlas')
  expect(row('agent')?.closest('[data-personal-agent]')?.getAttribute('aria-label')).toBe('Atlas')
  expect(row('agent')?.textContent).toContain('Connected as Atlas (personal agent)')
  expect(document.querySelectorAll('[data-oauth-connection]')).toHaveLength(4)
  expect(row('missing')?.textContent).toContain('Personal agent unavailable')
  expect(row('missing')?.textContent).not.toContain('Connected as Nora Berg')

  await press('Rename')
  await type('Agent name', 'Copy editor')
  atlas.name = 'Copy editor'
  connections[1].personalAgent = { state: 'active', name: atlas.name }
  await press('Save')
  expect(row('agent')?.textContent).toContain('Connected as Copy editor (personal agent)')
  await press('Retire')
  expect(dialog()?.textContent).toContain('stops all its app connections')
  expect(dialog()?.textContent).toContain('Any linked task event subscriptions will also end.')
  agents = []
  connections[1].personalAgent = { state: 'retired', name: atlas.name }
  await press('Retire agent')
  expect(row('agent')?.textContent).toContain('Personal agent retired')
  expect(row('agent')?.querySelector('button')?.disabled).toBe(false)
  expect(row('human')?.textContent).toContain('Connected as Nora Berg (you)')
})

it('keeps the picture separate and drops an older app list after the agent closes and reopens', async () => {
  const atlas = agent('Atlas')
  agents = [atlas]
  const read = network.query.getMockImplementation()
  let release!: () => void
  network.query.mockImplementation(async (ref, args) => {
    if (getFunctionName(ref) === 'connectedApps:list' && args.agentId && !release) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { rows: [connection('older', atlas)], next: null, stopped: false }
    }
    return read?.(ref, args)
  })
  await openSettings()
  const toggle = button('Atlas')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(
    document.querySelector('[data-connected-apps=""] [data-connected-apps-note]')?.textContent,
  ).toBe('No other connected apps.')
  const picture = document.querySelector<HTMLButtonElement>('[aria-label="Change Atlas’s picture"]')
  await act(async () => picture?.click())
  expect(dialog()?.textContent).toContain('Agent picture')
  await press('Cancel')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(appReads()).toHaveLength(1)
  await press('Atlas')
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(document.body.textContent).toContain('Adding or revoking a key')
  await press('Atlas')
  connections = [connection('recent', atlas)]
  await press('Atlas')
  await act(async () => release())
  expect(row('older')).toBeNull()
  expect(row('recent')?.textContent).toContain('Connected as Atlas')
})

it('keeps app deletion and focus inside the selected agent while another agent uses the same app', async () => {
  const atlas = agent('Atlas')
  const scout = agent('Scout', 'scout')
  agents = [atlas, scout]
  connections = [connection('a', atlas), connection('s', scout), connection('me')]
  await openSettings()
  await press('Atlas')
  await press('Scout')
  expect(row('s')?.closest('[data-personal-agent]')?.getAttribute('aria-label')).toBe('Scout')
  const owner = row('a')?.closest('[data-personal-agent]')
  expect(owner?.getAttribute('aria-label')).toBe('Atlas')
  await act(async () => row('a')?.querySelector('button')?.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    'Connected as Atlas',
  )
  connections.shift()
  await press('Delete connection')
  expect(
    network.mutation.mock.calls.map(([ref, args]) => [getFunctionName(ref), args]),
  ).toContainEqual(['oauthConnections:revoke', { id: 'a' }])
  expect(row('a')).toBeNull()
  expect(row('s')?.textContent).toContain('Connected as Scout')
  expect(row('me')?.textContent).toContain('Connected as Nora Berg (you)')
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('No connected apps.'))
  expect(owner?.contains(document.activeElement)).toBe(true)
})

it('shows all connections after a failed agent read and regroups them on retry', async () => {
  const atlas = agent('Atlas')
  agents = [atlas]
  connections = [connection('a', atlas), connection('me')]
  const read = network.query.getMockImplementation()
  let reject!: () => void
  network.query.mockImplementation(async (ref, args) => {
    if (getFunctionName(ref) === 'personalAgents:list' && !reject) {
      return new Promise((_, fail) => {
        reject = () => fail(new Error('Offline'))
      })
    }
    return read?.(ref, args)
  })
  await openSettings()
  expect(document.body.textContent).toContain('Loading personal agents')
  expect(appReads()).toEqual([])
  await act(async () => reject())
  expect(row('a')?.textContent).toContain('Connected as Atlas')
  expect(row('a')?.querySelector('button')?.disabled).toBe(false)
  await press('Retry')
  expect(row('a')).toBeNull()
  expect(row('me')?.textContent).toContain('Connected as Nora Berg (you)')
  await press('Atlas')
  expect(row('a')?.closest('[data-personal-agent]')?.getAttribute('aria-label')).toBe('Atlas')
})

it('shows a key only after a successful save, sends just its hash and prefix and confirms revocation', async () => {
  agents = [agent('Atlas')]
  await openSettings()
  await press('Atlas')
  await press('New key')
  const input = await type('Key name', 'Laptop')
  network.mutation.mockRejectedValueOnce(
    new ConvexError({ code: 'rule', message: 'try another key name.' }),
  )
  const create = async () => {
    const calls = writes().length
    await act(async () => {
      button('Create key').click()
      await vi.waitFor(() => expect(writes()).toHaveLength(calls + 1))
    })
  }
  await create()
  expect(input.value).toBe('Laptop')
  expect(dialog()?.textContent).toContain('Try another key name.')
  expect(document.body.textContent).not.toMatch(/qva_[0-9a-f]{48}/)
  network.mutation.mockImplementationOnce(async (_ref, args) => {
    agents[0].keys.push({ id: args.id, name: args.name, prefix: args.key_prefix })
    return { id: args.id }
  })
  await create()
  const secret = dialog()?.textContent?.match(/qva_[0-9a-f]{48}/)?.[0]
  if (!secret) throw new Error('No one-time agent key')
  const id = agents[0].keys[0].id
  expect(writes().at(-1)).toEqual([
    'personalAgents:createKey',
    {
      org_id: org,
      agent_id: 'atlas',
      name: 'Laptop',
      id,
      key_hash: createHash('sha256').update(secret).digest('hex'),
      key_prefix: `${secret.slice(0, 7)}...${secret.slice(-5)}`,
    },
  ])
  await press('Done')
  expect(document.body.textContent).not.toContain(secret)
  expect(document.body.textContent).toContain(agents[0].keys[0].prefix)
  expect(button('Revoke').getAttribute('aria-label')).toBe('Revoke Laptop')
  await press('Revoke')
  expect(dialog()?.textContent).toContain('Revoke Laptop?')
  expect(dialog()?.textContent).toContain(agents[0].keys[0].prefix)
  expect(dialog()?.textContent).toContain('Atlas')
  expect(dialog()?.textContent).toContain('Any linked task event subscriptions will also end.')
  await press('Cancel')
  expect(writes()).toHaveLength(2)
  await press('Revoke')
  network.mutation.mockRejectedValueOnce(new ConvexError({ code: 'forbidden' }))
  await press('Revoke')
  expect(dialog()?.textContent).toContain("You don't have permission for that.")
  agents[0].keys = []
  await press('Revoke')
  expect(writes().at(-1)).toEqual([
    'personalAgents:revokeKey',
    { org_id: org, agent_id: 'atlas', id },
  ])
  expect(document.body.textContent).not.toContain('Laptop')
})

it('keeps removal available when all three agents and one agent’s 50 keys are in use', async () => {
  agents = [agent('Atlas'), agent('Scout', 'scout'), agent('Sage', 'sage')]
  agents[0].keys = Array.from({ length: 50 }, (_, n) => ({
    id: `key-${n}`,
    name: `Runner ${n}`,
    prefix: `qva_000...${String(n).padStart(5, '0')}`,
  }))
  await openSettings()
  expect(button('Add agent').disabled).toBe(true)
  await press('Atlas')
  expect(button('New key').disabled).toBe(true)
  expect(button('Revoke').disabled).toBe(false)
  expect(button('Retire').disabled).toBe(false)
})

it('allows only revocation and retirement in a read-only organization', async () => {
  writable = false
  agents = [agent('Atlas')]
  agents[0].keys = [{ id: 'key-1', name: 'Laptop', prefix: 'qva_123...45678' }]
  await openSettings()
  expect(button('Add agent').disabled).toBe(true)
  await press('Atlas')
  expect(button('New key').disabled).toBe(true)
  expect(button('Rename').disabled).toBe(true)
  expect(button('Revoke').disabled).toBe(false)
  expect(button('Retire').disabled).toBe(false)
})

it('keeps focus on the same agent when its focused picture becomes read-only', async () => {
  agents = [agent('Atlas'), agent('Scout', 'scout')]
  await openSettings()
  const billing = network.onUpdate.mock.calls.find(
    ([ref]) => getFunctionName(ref) === 'billing:status',
  )
  const update = (writable: boolean) => act(async () => billing?.[2]({ writable }))
  const picture = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Change Scout’s picture"]')
  await act(async () => picture()?.focus())
  expect(document.activeElement).toBe(picture())
  await update(false)
  expect(picture()).toBeNull()
  expect(document.activeElement).toBe(button('Scout'))
  await update(true)
  await act(async () => button('Atlas').focus())
  await update(false)
  expect(document.activeElement).toBe(button('Atlas'))
})

it('waits for a fresh billing check on return and retries it inside the personal picture picker', async () => {
  agents = [agent('Atlas')]
  await openSettings()
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Change Atlas’s picture"]')?.click(),
  )
  const choice = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Choose Orbit"]')!
  await act(async () => {
    choice.focus()
    choice.click()
  })
  expect(button('Save').disabled).toBe(false)
  const subscribe = network.onUpdate.getMockImplementation()
  network.onUpdate.mockImplementation((ref, ...args) =>
    getFunctionName(ref) === 'billing:status' ? () => {} : subscribe?.(ref, ...args),
  )
  for (const value of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  }
  const status = () =>
    network.onUpdate.mock.calls.filter(([ref]) => getFunctionName(ref) === 'billing:status').at(-1)!
  expect(button('Save').disabled).toBe(true)
  expect(document.activeElement).toBe(choice)
  await act(async () => status()[3](new Error('Offline')))
  expect(dialog()?.textContent).not.toContain('paused')
  expect(document.activeElement).toBe(choice)
  await act(async () => button('Retry').focus())
  await press('Retry')
  expect(button('Save').disabled).toBe(true)
  expect(dialog()?.contains(document.activeElement)).toBe(true)
  await act(async () => status()[2]({ writable: true }))
  expect(choice.getAttribute('aria-pressed')).toBe('true')
  await press('Save')
  const calls = network.mutation.mock.calls.map(([ref, args]) => [getFunctionName(ref), args])
  expect(calls).toContainEqual([
    'files:setAgentPicture',
    { org_id: org, agent_id: 'atlas', expected_version: 'saved-atlas', picture: 3 },
  ])
})

it('keeps new keys disabled if the organization’s write status fails to load, then retries', async () => {
  const subscribe = network.onUpdate.getMockImplementation()
  let first = true
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    if (getFunctionName(ref) === 'billing:status' && first) {
      first = false
      fail(new Error('Offline'))
      return () => {}
    }
    return subscribe?.(ref, args, next, fail)
  })
  agents = [agent('Atlas')]
  await openSettings()
  await press('Atlas')
  expect(button('New key').disabled).toBe(true)
  expect(button('Retire').disabled).toBe(false)
  await press('Retry')
  expect(button('New key').disabled).toBe(false)
})

it('shows the demo restriction without requesting personal agents or keys', async () => {
  vi.stubEnv('VITE_APP_MODE', 'demo')
  await openSettings()
  expect(document.body.textContent).toContain('credentials are unavailable in the demo')
  expect(network.query.mock.calls.map(([ref]) => getFunctionName(ref))).not.toContain(
    'personalAgents:list',
  )
})

it('offers a retry on a failed read and no editing for an ineligible seat', async () => {
  const read = network.query.getMockImplementation()
  let first = true
  network.query.mockImplementation(async (ref, args) => {
    if (getFunctionName(ref) === 'personalAgents:list' && first) {
      first = false
      throw new Error('Offline')
    }
    return read?.(ref, args)
  })
  eligible = false
  await openSettings()
  expect(document.body.textContent).toContain("Couldn't load personal agents")
  await press('Retry')
  expect(document.body.textContent).toContain('Standard users')
  expect(document.body.textContent).not.toContain('Add agent')
})
