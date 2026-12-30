// @vitest-environment jsdom
import { type FunctionReturnType, getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { api } from '../../../convex/_generated/api'
import { TooltipProvider } from '../../components/ui/tooltip'
import { WHOLE } from '../../store/guard/liveDouble.setup'
import { plannerFixture } from '../../store/plannerFixture.setup'

const network = vi.hoisted(() => ({
  mutation: vi.fn(),
  action: vi.fn(),
  query: vi.fn(),
  onUpdate: vi.fn(),
}))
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

type Settings = FunctionReturnType<typeof api.signIn.settings>
const defaults: Settings = {
  suggested: null,
  signed_in_with: null,
  email_domain: 'testbed.example',
  google_domain: null,
  domains: [],
}
const start = vi.fn()
let container: HTMLDivElement
let root: Root
let publish: (settings: Settings) => void
let fail: (error: Error) => void

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function open(settings: Settings, admin = true) {
  const snapshot = plannerFixture()
  if (!admin) snapshot.profiles[0].org_role = 'user'
  network.query.mockResolvedValue([])
  network.mutation.mockResolvedValue(null)
  network.action.mockResolvedValue(null)
  network.onUpdate.mockImplementation((ref, args, next, error) => {
    const name = getFunctionName(ref)
    if (name === WHOLE) next(snapshot)
    if (name === 'signIn:settings') {
      expect(args).toEqual({ org_id: snapshot.orgs[0].id })
      publish = next
      fail = error
      next(settings)
    }
    return () => {}
  })
  const store = await import('../../store/planner')
  await store.initStore()
  const { WorkSignInContext } = await import('../../lib/workSignIn')
  const { OrgGeneralPage } = await import('./OrganizationSettings')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <WorkSignInContext.Provider value={{ required: false, start }}>
          <OrgGeneralPage setPage={vi.fn()} />
        </WorkSignInContext.Provider>
      </TooltipProvider>,
    ),
  )
  return snapshot.orgs[0].id
}

const method = () => container.querySelector<HTMLSelectElement>('[aria-label="Sign-in method"]')
const dialog = () => document.querySelector('[role="alertdialog"]')
function button(text: string) {
  const found = [...(dialog() ?? container).querySelectorAll('button')].find(
    (b) => b.textContent === text,
  )
  if (!found) throw new Error(`Missing button: ${text}`)
  return found
}
const click = (text: string) => act(async () => button(text).click())

it.each(['member', 'demo'])('does not request admin sign-in settings for a %s', async (who) => {
  if (who === 'demo') vi.stubEnv('VITE_APP_MODE', 'demo')
  await open(defaults, who === 'demo')
  expect(container.textContent).toContain('Name and address')
  expect(network.onUpdate.mock.calls.map(([ref]) => getFunctionName(ref))).not.toContain(
    'signIn:settings',
  )
})

it('asks for the suggested work account before allowing a requirement', async () => {
  await open({ ...defaults, suggested: 'google', signed_in_with: 'microsoft' })
  expect(method()?.value).toBe('google')
  await click('Sign in with Google')
  expect(start).toHaveBeenCalledExactlyOnceWith('google')
  expect(network.action).not.toHaveBeenCalled()
  expect(container.textContent).not.toContain('Require Google')
})

it('keeps Any method without a suggestion even when the admin signs in with a work account', async () => {
  await open({ ...defaults, signed_in_with: 'microsoft' })
  expect(method()?.value).toBe('any')
  expect(container.textContent).not.toContain('Require Microsoft')
})

it('requires Google only for the signed-in Workspace domain after confirmation', async () => {
  const orgId = await open({
    ...defaults,
    suggested: 'google',
    signed_in_with: 'google',
    google_domain: 'work.example',
  })
  await click('Require Google')
  expect(dialog()?.textContent).toContain('work.example')
  await click('Cancel')
  expect(network.action).not.toHaveBeenCalled()
  await click('Require Google')
  await click('Require Google')
  expect(network.action).toHaveBeenCalledTimes(1)
  const [ref, args] = network.action.mock.calls[0]
  expect(getFunctionName(ref)).toBe('signIn:requireMethod')
  expect(args).toEqual({ org_id: orgId, domain: 'work.example', method: 'google' })
  expect(dialog()).toBeNull()
})

it('checks an additional Microsoft domain and shows a refusal without applying it', async () => {
  const orgId = await open(defaults)
  expect(method()?.value).toBe('any')
  const field = method()
  if (!field) throw new Error('Missing sign-in method')
  await act(async () => {
    field.value = 'microsoft'
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('Sign in with Microsoft')
  expect(start).toHaveBeenCalledExactlyOnceWith('microsoft')
  await act(async () => publish({ ...defaults, signed_in_with: 'microsoft' }))
  const domain = container.querySelector<HTMLInputElement>('[aria-label="Email domain"]')
  if (!domain) throw new Error('Missing email domain')
  expect(domain.value).toBe('testbed.example')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      domain,
      ' Other.Example ',
    )
    domain.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Require Microsoft')
  expect(dialog()?.textContent).toContain('other.example')
  expect(dialog()?.textContent).toContain('personal tokens')
  expect(dialog()?.textContent).toContain('reconnect')
  const message = 'Microsoft could not verify this domain.'
  network.action.mockRejectedValueOnce(new ConvexError({ code: 'rule', message }))
  await click('Require Microsoft')
  expect(network.action.mock.calls[0][1]).toEqual({
    org_id: orgId,
    domain: 'other.example',
    method: 'microsoft',
  })
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(message)
  await click('Cancel')
  expect(domain.value.trim().toLowerCase()).toBe('other.example')
})

it('shows a scheduled deletion in the current language when a sign-in change is refused', async () => {
  const rule = { domain: 'testbed.example', method: 'microsoft' as const, version: 'first' }
  await open({ ...defaults, domains: [rule] })
  await click('Remove')
  const { createAppI18n } = await import('../../i18n')
  const { setAppI18n } = await import('../../i18n/active')
  setAppI18n(await createAppI18n(['zh-Hans']))
  network.mutation.mockRejectedValueOnce(
    new ConvexError({
      code: 'forbidden',
      reason: 'deletion_scheduled',
      delete_after: '2026-10-31T23:59:37.000Z',
      message: 'This organization is read-only.',
    }),
  )
  await click('Remove requirement')
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    '此组织处于只读状态，计划于 2026年10月31日 23:59:37 UTC 删除。',
  )
})

it('blocks removal on a failed read or a replaced rule and confirms the current version', async () => {
  const rule = { domain: 'testbed.example', method: 'microsoft' as const, version: 'first' }
  const orgId = await open({ ...defaults, domains: [rule] })
  await click('Remove')
  expect(dialog()?.textContent).toContain('testbed.example')
  expect(dialog()?.textContent).toContain('Individual sign-in requirements')
  await act(async () => fail(new Error('Connection lost')))
  expect(button('Remove requirement').disabled).toBe(true)
  await act(async () => publish({ ...defaults, domains: [{ ...rule, version: 'second' }] }))
  expect(button('Remove requirement').disabled).toBe(true)
  const removals = () =>
    network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'signIn:removeDomain')
  expect(removals()).toHaveLength(0)
  await click('Cancel')
  await click('Remove')
  await click('Remove requirement')
  expect(removals().map(([, args]) => args)).toEqual([
    { org_id: orgId, domain: 'testbed.example', version: 'second' },
  ])
  expect(dialog()).toBeNull()
})

it('asks before keeping the admin’s work account and blocks a stale confirmation', async () => {
  const rule = { domain: 'testbed.example', method: 'microsoft' as const, version: 'current' }
  const settings = { ...defaults, signed_in_with: 'microsoft' as const, domains: [rule] }
  const orgId = await open(settings)
  await click('Remove')
  await act(async () => publish({ ...settings, domains: [{ ...rule, keep_own_method: true }] }))
  expect(button('Remove requirement').disabled).toBe(true)
  await click('Cancel')
  await click('Remove')
  expect(dialog()?.textContent).toContain('your current Microsoft work account')
  expect(dialog()?.textContent).toContain('replace your personal tokens')
  expect(dialog()?.textContent).toContain('reconnect your assistants')
  const removals = () =>
    network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'signIn:removeDomain')
  expect(removals()).toHaveLength(0)
  await click('Remove and keep Microsoft')
  expect(removals().map(([, args]) => args)).toEqual([
    { org_id: orgId, domain: rule.domain, version: rule.version, keep_own_method: true },
  ])
  expect(dialog()).toBeNull()
})

it('drops the open confirmation and domain when the admin loses access', async () => {
  await open({
    ...defaults,
    domains: [{ domain: 'work.example', method: 'google', version: 'current' }],
  })
  await click('Remove')
  expect(dialog()?.textContent).toContain('work.example')
  await act(async () => fail(new ConvexError({ code: 'forbidden', message: 'admin only' })))
  expect(document.body.textContent).not.toContain('work.example')
  expect(dialog()).toBeNull()
  expect(container.textContent).toContain('Couldn’t load current sign-in settings.')
})
