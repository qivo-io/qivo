// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { ConvexError } from 'convex/values'
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '../convex/_generated/api'
import type { Seatless } from '../convex/lib/workspaceJoin'
import type { Catalogs } from './i18n'
import { AppLanguage } from './i18n/AppLanguage'
import { english, renderInEnglish } from './i18n/english.setup'
import { LanguageAccount } from './i18n/LanguageAccount'
import germanPlanner from './i18n/locales/de/planner.json'
import englishAuth from './i18n/locales/en/auth.json'
import englishCommon from './i18n/locales/en/common.json'
import englishPlanner from './i18n/locales/en/planner.json'
import { type AuthLanding, captureAuthLanding, watchAuthLanding } from './lib/authLanding'
import { createAuthSession } from './lib/authSession'
import {
  checkoutFailure,
  clearCheckoutFailure,
  endCheckoutReturn,
  returnedFromCheckout,
} from './lib/checkoutLanding'
import { convex } from './lib/convex'
import {
  claimProviderReturn,
  redeemProviderReturn,
  SIGN_IN_PARAM,
  startProviderSignIn,
} from './lib/providerSignIn'
import { isUpdateBlocked } from './lib/updateSafety'
import { loadWorkspace } from './lib/workspacePreload'

/* The gate with the auth client, the store and the workspace code replaced.
   Each test starts signed out, so every auth call answers without a session
   until the test signs someone in. */

type AuthCall = (args: object) => Promise<object>
type SessionResult =
  | { data: { session: object; user: object } | null; error: null }
  | { data: null; error: { status: number; message: string } }
const auth = vi.hoisted(() => ({
  session: { data: null, error: null } as SessionResult,
  getCookie: vi.fn(() => 'better-auth.session_token=session'),
  // the session read, which answers `session` unless a test says otherwise
  getSession: vi.fn<() => Promise<SessionResult>>(),
  signIn: vi.fn<AuthCall>(async () => ({
    data: null,
    error: { code: 'INVALID_EMAIL_OR_PASSWORD' },
  })),
  // email verification is on, so a sign-up returns no token
  signUp: vi.fn<AuthCall>(async () => ({ data: {}, error: null })),
  verifyEmail: vi.fn<AuthCall>(async () => ({ data: { status: true }, error: null })),
  requestPasswordReset: vi.fn<AuthCall>(async () => ({ error: null })),
  resetPassword: vi.fn<AuthCall>(async () => ({ error: null })),
  sendVerificationEmail: vi.fn<AuthCall>(async () => ({ error: null })),
  // the server's answer that the provider's page is next
  social: vi.fn<(args: { callbackURL: string; errorCallbackURL: string }) => Promise<object>>(
    async () => ({ data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null }),
  ),
  // what the provider return in the address came to
  handleOAuthReturn: vi.fn<typeof import('./lib/auth').handleOAuthReturn>(async () => 'none'),
  armConvexAuth: vi.fn(async () => true),
  signOut: vi.fn<() => Promise<void>>(async () => {}),
  redeem: vi.fn<AuthCall>(),
  // whether the jar holds no session token once the sign-out is done
  signOutIfHeld: vi.fn<() => Promise<boolean>>(async () => true),
}))
vi.mock('./lib/auth', () => ({
  authClient: {
    getCookie: auth.getCookie,
    getSession: () => auth.getSession(),
    updateSession: vi.fn(),
    crossDomain: { oneTimeToken: { verify: auth.redeem } },
    signIn: { email: auth.signIn, social: auth.social },
    signUp: { email: auth.signUp },
    verifyEmail: auth.verifyEmail,
    requestPasswordReset: auth.requestPasswordReset,
    resetPassword: auth.resetPassword,
    sendVerificationEmail: auth.sendVerificationEmail,
  },
  handleOAuthReturn: auth.handleOAuthReturn,
  armConvexAuth: auth.armConvexAuth,
  signOut: auth.signOut,
  signOutIfHeld: auth.signOutIfHeld,
}))
/* The backend's answers, by function name, which a test sets: a read or
   write without one answers undefined, as the gate's tests before billing
   expect. */
const backend = vi.hoisted(() => ({
  answers: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  calls: [] as { name: string; args: Record<string, unknown> }[],
  changes: new Set<(transition: { tokens: Set<string>; connection: number }) => void>(),
}))
vi.mock('./lib/convex', async () => {
  const { getFunctionName } = await import('convex/server')
  const call = async (ref: unknown, args: Record<string, unknown> = {}) => {
    const name = getFunctionName(ref as never)
    backend.calls.push({ name, args })
    return await backend.answers[name]?.(args)
  }
  const live = {
    watch: (ref: unknown) => ({ token: getFunctionName(ref as never), joined: true, stop() {} }),
    read: (name: string) => backend.answers[name]?.({}),
    onTransition(fn: Parameters<typeof backend.changes.add>[0]) {
      backend.changes.add(fn)
      return () => backend.changes.delete(fn)
    },
  }
  const connectionState = () => ({ isWebSocketConnected: true, connectionCount: 1 })
  return { convex: { query: call, mutation: call, action: call, connectionState }, live }
})
/* What the gate passes the store's boot. */
type InitArgs = Parameters<typeof import('./store/planner').initStore>
// a login with no seat, unless a test says otherwise
const planner = vi.hoisted(() => ({
  seatIn: vi.fn((_org: string) => ''),
  discard: vi.fn(),
  initStore: vi.fn<(...args: InitArgs) => Promise<boolean | null>>(async () => null),
  // the root part's answer when the seatless boot found a seat the login
  // cannot open, in an organization being deleted or one that deactivated it
  seatless: vi.fn<() => Seatless | null>(() => null),
  // what the server answers the connect page about its signed request
  getOAuthConnectionContext: vi.fn(async () => ({
    oauthQuery: 'sig=s',
    clientName: 'Example App',
    redirectOrigin: 'https://app.example.com',
    profileName: 'Ada',
    orgName: 'Acme',
    scopes: ['qivo:read'],
  })),
}))
vi.mock('./store/planner', () => ({
  discardRevokedWorkspace: planner.discard,
  initStore: planner.initStore,
  // the task key's prefix, which the router reads an address's task by
  ISSUE_PREFIX: 'QN',
  MINE_SCOPE: 'mine',
  P: {
    seatIn: planner.seatIn,
    seatless: planner.seatless,
    getOAuthConnectionContext: planner.getOAuthConnectionContext,
    // the organization a boot after a create opens
    org: { id: 'org-new', slug: 'acme', name: 'Acme' },
  },
}))
vi.mock('./lib/workspacePreload', async () => {
  const { useWorkSignIn } = await import('./lib/workSignIn')
  function Workspace() {
    const start = useWorkSignIn()
    return (
      <>
        <main>Project board</main>
        <Button type="button" onClick={() => start?.('microsoft', 'switch-proof')}>
          Change my requirement
        </Button>
        <Button type="button" onClick={() => start?.('google', 'switch-proof')}>
          Require Google for me
        </Button>
      </>
    )
  }
  return {
    loadWorkspace: Object.assign(vi.fn(), { peek: () => ({ default: Workspace }) }),
    preloadWorkspacePage: vi.fn(),
  }
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // a provider sign-in an earlier test started lives in storage, and
  // Create an account leaves #signup in the address
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/app')
  auth.session = { data: null, error: null }
  auth.getCookie.mockReset()
  auth.getSession.mockReset()
  auth.verifyEmail.mockClear()
  auth.signOutIfHeld.mockReset()
  auth.getSession.mockImplementation(async () => auth.session)
  planner.seatless.mockReturnValue(null)
  planner.seatIn.mockReset()
  planner.discard.mockClear()
  backend.answers = {
    'identity:companyOrganizationStatus': () => 'none',
    'identity:requiredSignIns': () => [],
  }
  backend.calls = []
  assign.mockReset()
  planner.initStore.mockReset()
  planner.initStore.mockImplementation(async () => null)
  endCheckoutReturn()
  clearCheckoutFailure()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  vi.useRealTimers()
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)

/* The button that reads `label`. */
function button(label: string) {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!found) throw new Error(`no button reads ${label}`)
  return found
}

/* Opens the gate. */
async function render() {
  const { AuthGate } = await import('./AuthGate')
  await renderInEnglish(
    root,
    <TooltipProvider>
      <AuthGate landing={captureAuthLanding()} />
    </TooltipProvider>,
  )
}

async function reopen() {
  await act(async () => root.unmount())
  root = createRoot(container)
  await render()
}

/* Types into a React-controlled input. */
async function type(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error('no such field')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/* Submits the form holding `input`. Dispatched, since jsdom's email check
   refuses a Unicode domain that a browser such as Firefox lets through. */
async function submit(input: HTMLInputElement | null) {
  await act(async () =>
    input?.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  )
}

async function press(selector: string) {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click())
}

/* Gives the gate a session for ada@example.com, whose address is verified
   unless `verified` is false. */
function signIn(verified = true) {
  auth.session = {
    data: { session: {}, user: { id: 'ada', email: 'ada@example.com', emailVerified: verified } },
    error: null,
  }
}

// the connect page with a signed authorization request (lib/oauthConnection.ts)
const CONNECT_URL = 'http://localhost:3000/app/~/connect?sig=s&ba_param=client_id&client_id=c'

// where the page was sent last (location.assign), on a stubbed location
const assign = vi.fn<(url: string) => void>()

/* Replaces jsdom's location, whose reload and assign cannot be replaced,
   with a copy at `href` whose reload is a mock and whose assign is
   `assign`. afterEach puts the real one back. */
function stubLocation(href = 'http://localhost:3000/app') {
  const { origin, pathname, search, hash } = new URL(href)
  const reload = vi.fn()
  vi.stubGlobal('location', { href, origin, pathname, search, hash, reload, assign })
  return reload
}

async function renderWithLanguages(germanAvailable = true, workspace: Catalogs['loaders'] = {}) {
  const { AuthGate } = await import('./AuthGate')
  const catalogs = {
    locales: ['en', 'de'],
    loaders: {
      ...workspace,
      './locales/en/auth.json': async () => englishAuth,
      './locales/en/common.json': async () => englishCommon,
      './locales/de/common.json': async () => {
        if (!germanAvailable) throw new Error('Offline')
        return { language: { label: 'Sprache' } }
      },
      './locales/de/auth.json': async () => ({
        form: { signIn: 'Anmelden' },
        errors: { credentials: 'E-Mail oder Passwort falsch.' },
        mail: {
          resetUncertain: 'Der Versand konnte nicht bestätigt werden.',
          resetUnsent: 'Die E-Mail wurde nicht gesendet.',
        },
      }),
    },
  }
  await act(async () =>
    root.render(
      <AppLanguage catalogs={catalogs}>
        <LanguageAccount
          client={convex}
          saveLanguage={(choice) => convex.mutation(api.preferences.setLanguage, choice)}
        >
          <TooltipProvider>
            <AuthGate landing={captureAuthLanding()} />
          </TooltipProvider>
        </LanguageAccount>
      </AppLanguage>,
    ),
  )
}

async function chooseGerman() {
  const language = container.querySelector('[data-language-select]')
  if (!(language instanceof HTMLSelectElement)) throw new Error('No language selector')
  await act(async () => {
    language.value = 'de'
    language.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('changes language after a sign-in error without losing the form or repeating sign-in', async () => {
  auth.signIn.mockClear()
  await renderWithLanguages()
  const password = field('auth-password')
  await type(field('auth-email'), 'ada@example.com')
  await type(password, 'mistyped password')
  await submit(password)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Wrong email or password.')
  await chooseGerman()
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'E-Mail oder Passwort falsch.',
  )
  expect(button('Anmelden').disabled).toBe(false)
  expect(field('auth-password')).toBe(password)
  expect(password?.value).toBe('mistyped password')
  expect(field('auth-email')?.value).toBe('ada@example.com')
  expect(auth.signIn).toHaveBeenCalledOnce()
  expect(container.querySelector('[data-auth-forgot]')?.textContent).toBe('Forgot password?')
})

it('distinguishes uncertain reset email delivery from a failed send with the same code', async () => {
  await renderWithLanguages()
  await press('[data-auth-forgot]')
  await chooseGerman()
  const email = field('reset-email')
  await type(email, 'ada@example.com')
  for (const [message, translated] of [
    [
      'We could not confirm that the email was sent. If it does not arrive, try again in a few minutes.',
      'Der Versand konnte nicht bestätigt werden.',
    ],
    [
      'We could not send the email. Try again in a few minutes.',
      'Die E-Mail wurde nicht gesendet.',
    ],
  ]) {
    auth.requestPasswordReset.mockResolvedValueOnce({
      error: { code: 'AUTH_MAIL_NOT_SENT', message },
    })
    await submit(email)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(translated)
  }
})

function openLanguageAccount(locale: 'en' | null, workspace: true | null = true) {
  const save = vi.fn(() => null)
  backend.answers['preferences:setLanguage'] = save
  backend.answers['preferences:language'] = () => ({ accountId: 'ada', locale })
  planner.initStore.mockImplementationOnce(async (onAuthenticated) => {
    onAuthenticated?.('ada')
    return workspace
  })
  return save
}

it.each([true, false])(
  'saves the shown password signup language only when it loaded (%s)',
  async (loaded) => {
    history.replaceState(null, '', '/app?lang=de#signup')
    await renderWithLanguages(loaded)
    expect(container.querySelector('select')?.value).toBe(loaded ? 'de' : 'en')
    const email = 'ada@example.com'
    await type(field('auth-email'), email)
    await type(field('auth-password'), 'correct horse')
    const save = openLanguageAccount(null)
    auth.signUp.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'example', user: { id: 'ada', email } }, error: null }
    })
    await submit(field('auth-password'))
    await vi.waitFor(() =>
      expect(container.querySelector('main')?.textContent).toBe('Project board'),
    )
    if (loaded)
      expect(save).toHaveBeenCalledExactlyOnceWith({
        accountId: 'ada',
        locale: 'de',
        onlyIfUnset: true,
      })
    else expect(save).not.toHaveBeenCalled()
  },
)

it('retries missing English files before organization creation without repeating signup', async () => {
  history.replaceState(null, '', '/app?lang=de#signup')
  const roadmap = vi.fn(async () => ({ title: 'Roadmap' }))
  roadmap.mockRejectedValueOnce(new Error('Offline'))
  await renderWithLanguages(true, {
    './locales/en/roadmap.json': roadmap,
    './locales/de/roadmap.json': async () => ({ title: 'Zeitplan' }),
  })
  const email = 'ada@example.com'
  await type(field('auth-email'), email)
  await type(field('auth-password'), 'correct horse')
  const save = openLanguageAccount(null, null)
  auth.signUp.mockClear().mockImplementationOnce(async () => {
    signIn()
    return { data: { token: 'example', user: { id: 'ada', email } }, error: null }
  })
  await submit(field('auth-password'))
  expect(field('organization-name')).toBeNull()
  expect(container.querySelector('[role=alert]')?.textContent).toBe(
    'Qivo couldn’t load its language files.',
  )
  expect(save).not.toHaveBeenCalled()

  await act(async () => button('Try again').click())
  expect(field('organization-name')?.value).toBe('')
  expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(email)
  expect(document.documentElement.lang).toBe('de')
  expect(save).toHaveBeenCalledExactlyOnceWith({
    accountId: 'ada',
    locale: 'de',
    onlyIfUnset: true,
  })
  expect(auth.signUp).toHaveBeenCalledOnce()
})

async function finishProviderLogin(url: URL, saved: 'en' | null) {
  url.searchParams.set('ott', 'example')
  await act(async () => root.unmount())
  root = createRoot(container)
  history.replaceState(null, '', url)
  const { authClient } = await import('./lib/auth')
  auth.handleOAuthReturn.mockImplementationOnce((...args) =>
    redeemProviderReturn(authClient, ...args),
  )
  auth.redeem.mockResolvedValueOnce({ data: { session: { token: 'example', userId: 'ada' } } })
  signIn()
  const save = openLanguageAccount(saved)
  await renderWithLanguages()
  await vi.waitFor(() => expect(container.querySelector('main')?.textContent).toBe('Project board'))
  return save
}

it.each([
  { form: 'signup', provider: 'google', saved: null, expected: 'de' },
  { form: 'signup', provider: 'azure', saved: 'en', expected: 'en' },
  { form: 'signin', provider: 'google', saved: null, expected: 'en' },
] as const)(
  'uses the right account language after $provider $form',
  async ({ form, provider, saved, expected }) => {
    localStorage.setItem('qivo-language', 'de')
    history.replaceState(null, '', `/app#${form}`)
    await renderWithLanguages()
    expect(container.querySelector('select')?.value).toBe('de')
    await press(`[data-oauth-${provider}]`)
    const save = await finishProviderLogin(
      new URL(auth.social.mock.lastCall![0].callbackURL),
      saved,
    )
    expect(document.documentElement.lang).toBe(expected)
    if (expected === 'de')
      expect(save).toHaveBeenCalledExactlyOnceWith({
        accountId: 'ada',
        locale: 'de',
        onlyIfUnset: true,
      })
    else expect(save).not.toHaveBeenCalled()
  },
)

it.each([
  { source: 'suggested', replacement: false, minutes: 1 },
  { source: 'selected', replacement: true, minutes: 59 },
  { source: 'selected', replacement: true, minutes: 61 },
])(
  'limits the $source language to one hour from signup (replacement $replacement, verified at $minutes min)',
  async ({ source, replacement, minutes }) => {
    vi.stubGlobal('crypto', webcrypto)
    const digest = vi.spyOn(webcrypto.subtle, 'digest')
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.UTC(2026, 8, 24)
    vi.setSystemTime(start)
    history.replaceState(null, '', source === 'suggested' ? '/app?lang=de#signup' : '/app#signup')
    const email = 'ada@example.com'
    await renderWithLanguages()
    if (source === 'selected') await chooseGerman()
    expect(container.querySelector('select')?.value).toBe('de')
    await type(field('auth-email'), email)
    await type(field('auth-password'), 'correct horse')
    auth.signUp.mockResolvedValueOnce({
      data: { token: null, user: { email, emailVerified: false } },
      error: null,
    })
    await submit(field('auth-password'))
    await act(async () => {
      await digest.mock.results.at(-1)?.value
    })
    expect(container.querySelector('h1')?.textContent).toBe('Check your inbox')
    if (replacement) {
      vi.setSystemTime(start + 55 * 60_000)
      await act(async () => root.unmount())
      root = createRoot(container)
      history.replaceState(null, '', '/app')
      await renderWithLanguages()
      await type(field('auth-email'), email)
      await type(field('auth-password'), 'correct horse')
      auth.signIn.mockResolvedValueOnce({
        data: { token: null, user: { email, emailVerified: false } },
        error: null,
      })
      await submit(field('auth-password'))
      expect(container.querySelector('h1')?.textContent).toBe('Check your inbox')
    }
    vi.setSystemTime(start + minutes * 60_000)
    await act(async () => root.unmount())
    root = createRoot(container)
    history.replaceState(null, '', '/app#verify?token=example')
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: false, passwordRequired: true, user: { email } },
      error: null,
    })
    await renderWithLanguages()
    expect(field('auth-email')?.value).toBe(email)
    const save = openLanguageAccount(null)
    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return {
        data: { token: 'example', user: { id: 'ada', email, emailVerified: true } },
        error: null,
      }
    })
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-password'))
    await act(async () => vi.waitFor(() => expect(planner.initStore).toHaveBeenCalledOnce()))
    expect(container.querySelector('main')?.textContent).toBe('Project board')
    if (minutes > 60) {
      expect(document.documentElement.lang).toBe('en')
      expect(save).not.toHaveBeenCalled()
      return
    }
    expect(save).toHaveBeenCalledExactlyOnceWith({
      accountId: 'ada',
      locale: 'de',
      ...(source === 'suggested' && { onlyIfUnset: true }),
    })
  },
)

/* The sign-in gate sends an address as Qivo stores and mails it
   (convex/lib/email.ts asciiEmail): lowercase, with a Unicode domain in
   punycode, so it matches the address an invitation used. */
describe('the address the sign-in gate sends', () => {
  it('is the stored form for sign-in, sign-up and password reset', async () => {
    await render()
    const stored = 'anna@xn--bcher-kva.de'
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'Anna@Bücher.DE')
    await type(field('auth-password'), 'correct horse')

    await submit(field('auth-email'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: stored, password: 'correct horse' }),
    )

    await press('[data-auth-forgot]')
    await submit(field('reset-email'))
    expect(auth.requestPasswordReset).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: stored }),
    )

    await press('[data-auth-toggle]')
    await submit(field('auth-email'))
    expect(auth.signUp).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: stored, name: 'anna' }),
    )
  })
})

const inviteToken = 'ab12'.repeat(48)
const invitation = {
  org_id: 'northstar',
  org_name: 'Northstar Labs',
  email: 'ada@example.com',
  sign_in_method: 'any',
}

it.each([
  { method: 'google', form: 'signin', selected: true },
  { method: 'microsoft', form: 'signup', selected: false },
] as const)(
  'keeps the language when an invitation requires $method $form',
  async ({ method, form, selected }) => {
    history.replaceState(
      null,
      '',
      `/app${selected ? '' : '?lang=de'}#${form}?invite=${inviteToken}`,
    )
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: method })
    await renderWithLanguages()
    if (selected) await chooseGerman()
    expect(container.querySelector('select')?.value).toBe('de')
    await press(method === 'google' ? '[data-oauth-google]' : '[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    expect(url.hash).toContain(inviteToken)
    const save = await finishProviderLogin(url, selected ? 'en' : null)
    expect(save).toHaveBeenCalledExactlyOnceWith({
      accountId: 'ada',
      locale: 'de',
      ...(!selected && { onlyIfUnset: true }),
    })
  },
)

it.each(['original', 'replacement'])(
  'ties a desktop choice to its %s sign-in attempt',
  async (attempt) => {
    const callbackURL = 'http://localhost:3000/app?desktop_auth=s'
    vi.stubGlobal('qivoDesktop', {
      auth: { beginOAuth: async () => ({ callbackURL }), openOAuth: async () => true },
    })
    await renderWithLanguages()
    await chooseGerman()
    await press('[data-oauth-google]')
    expect(auth.social.mock.lastCall![0].callbackURL).toBe(callbackURL)
    if (attempt === 'replacement') startProviderSignIn(callbackURL, 'azure')
    const save = await finishProviderLogin(new URL('/app', location.origin), 'en')
    if (attempt === 'original')
      expect(save).toHaveBeenCalledExactlyOnceWith({ accountId: 'ada', locale: 'de' })
    else {
      expect(document.documentElement.lang).toBe('en')
      expect(save).not.toHaveBeenCalled()
    }
  },
)

it.each([
  { method: 'password', session: 'original' },
  { method: 'google', session: 'original' },
  { method: 'password', session: 'unrelated' },
])(
  'carries a $method choice through consent only for the $session session',
  async ({ method, session }) => {
    vi.stubGlobal('crypto', webcrypto)
    vi.stubEnv('VITE_CONVEX_SITE_URL', 'https://auth.example.test')
    const consent = `${CONNECT_URL}#consent`
    const request = vi.fn(async () =>
      Response.json(
        { redirect: true, url: consent },
        {
          headers: {
            'set-better-auth-cookie':
              '__Secure-better-auth.session_token=original.signature; HttpOnly; Secure',
          },
        },
      ),
    )
    vi.stubGlobal('fetch', request)
    const { authClient } = createAuthSession('test', convex)
    history.replaceState(null, '', CONNECT_URL)
    await renderWithLanguages()
    await chooseGerman()
    if (method === 'password') {
      const gate = await import('./lib/auth')
      vi.spyOn(gate.authClient.signIn, 'email').mockImplementationOnce(authClient.signIn.email)
      await type(field('auth-email'), 'ada@example.com')
      await type(field('auth-password'), 'correct horse')
      await submit(field('auth-password'))
    } else {
      await press('[data-oauth-google]')
      const url = new URL(auth.social.mock.lastCall![0].callbackURL)
      url.searchParams.set('ott', 'example')
      await act(async () => root.unmount())
      root = createRoot(container)
      history.replaceState(null, '', url)
      auth.handleOAuthReturn.mockImplementationOnce((...args) =>
        redeemProviderReturn(authClient, ...args),
      )
      await renderWithLanguages()
    }
    await act(async () => vi.waitFor(() => expect(location.href).toBe(consent)))
    expect(request).toHaveBeenCalledOnce()
    expect(JSON.stringify(sessionStorage)).not.toContain('original')
    await act(async () => root.unmount())
    root = createRoot(container)
    auth.session = {
      data: {
        session: { token: session },
        user: { id: 'ada', email: 'ada@example.com', emailVerified: true },
      },
      error: null,
    }
    const save = openLanguageAccount('en')
    await renderWithLanguages()
    await act(async () => vi.waitFor(() => expect(planner.initStore).toHaveBeenCalledOnce()))
    expect(container.querySelector('[data-oauth-consent]')).not.toBeNull()
    if (session === 'original')
      expect(save).toHaveBeenCalledExactlyOnceWith({ accountId: 'ada', locale: 'de' })
    else {
      expect(document.documentElement.lang).toBe('en')
      expect(save).not.toHaveBeenCalled()
    }
  },
)

async function renderStrict(landing = captureAuthLanding()) {
  const { AuthGate } = await import('./AuthGate')
  await act(async () =>
    root.render(
      <StrictMode>
        <I18nextProvider i18n={english}>
          <TooltipProvider>
            <AuthGate landing={landing} />
          </TooltipProvider>
        </I18nextProvider>
      </StrictMode>,
    ),
  )
}

describe('private links while startup waits for language files', () => {
  it('removes both parts of an invitation reset before opening the existing account form', async () => {
    history.replaceState(
      null,
      '',
      `/app?reset=existing&token=private%2Breset&keep=1#signin?invite=${inviteToken}`,
    )
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'microsoft' })
    const landing = captureAuthLanding()
    expect(location.href).toBe(`${location.origin}/app?keep=1`)
    const stored = JSON.stringify([history.state, localStorage, sessionStorage])
    expect(stored).not.toContain('private')
    expect(stored).not.toContain(inviteToken)
    expect(backend.calls).toEqual([])
    await renderStrict(landing)
    expect(container.textContent).toContain(invitation.org_name)
    await type(field('new-password'), 'a fresh password')
    await submit(field('new-password'))
    expect(auth.resetPassword).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: 'private+reset', newPassword: 'a fresh password' }),
    )
  })

  it('removes the provider credentials together and redeems once for the signed connection', async () => {
    const { authClient } = await import('./lib/auth')
    const callback = startProviderSignIn(CONNECT_URL)
    history.replaceState(null, '', `${callback}&ott=private-provider`)
    auth.redeem.mockClear().mockResolvedValueOnce({ data: {} })
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    const landing = captureAuthLanding()
    expect(location.href).toBe(CONNECT_URL)
    expect(auth.redeem).not.toHaveBeenCalled()
    await renderStrict(landing)
    expect(auth.redeem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ token: 'private-provider' }),
    )
    expect(location.href).toBe(CONNECT_URL)
  })

  it.each(['ott=private-provider', 'error=access_denied'])(
    'lets the visitor reopen the desktop app for %s until another link takes over',
    async (result) => {
      const state = 'abcdef01'.repeat(4)
      history.replaceState(null, '', `/app?desktop_auth=${state}&${result}`)
      const landing = captureAuthLanding()
      expect(location.href).toBe(`${location.origin}/app`)
      const original = location
      const replace = vi.fn()
      vi.stubGlobal('location', { ...original, replace })
      auth.handleOAuthReturn.mockClear()
      await renderStrict(landing)
      const callback = `qivo://auth?state=${state}&${result}`
      expect(replace).toHaveBeenCalledExactlyOnceWith(callback)
      expect(isUpdateBlocked()).toBe(true)
      await act(async () => button('Open Qivo').click())
      expect(replace.mock.calls).toEqual([[callback], [callback]])
      expect(auth.handleOAuthReturn).not.toHaveBeenCalled()
      const exposed = JSON.stringify([
        container.innerHTML,
        history.state,
        localStorage,
        sessionStorage,
      ])
      expect(exposed).not.toContain(state)
      expect(exposed).not.toContain(result.split('=')[1])

      vi.stubGlobal('location', original)
      await followHash('verify?token=second')
      expect(auth.verifyEmail).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ query: { token: 'second' } }),
      )
      expect(container.textContent).not.toContain('Open Qivo')
    },
  )

  it.each(['/board/mine', 'signup', 'Back'])(
    'checks the browser session when leaving the desktop prompt via %s',
    async (destination) => {
      const state = 'abcdef01'.repeat(4)
      history.pushState(null, '', `/app?desktop_auth=${state}&ott=private-provider`)
      const landing = captureAuthLanding()
      const original = location
      const replace = vi.fn()
      vi.stubGlobal('location', {
        ...original,
        replace,
        get hash() {
          return original.hash
        },
      })
      auth.handleOAuthReturn.mockClear()
      if (destination !== 'signup') {
        signIn()
        planner.initStore.mockImplementation(async (onAuthenticated) => {
          onAuthenticated?.('ada')
          return true
        })
      }
      await renderStrict(landing)
      expect(auth.getSession).not.toHaveBeenCalled()
      if (destination === 'Back') {
        await act(async () => {
          const popped = new Promise((resolve) =>
            window.addEventListener('popstate', resolve, { once: true }),
          )
          history.back()
          await popped
        })
      } else await followHash(destination)
      expect(auth.getSession).toHaveBeenCalledOnce()
      expect(replace).toHaveBeenCalledExactlyOnceWith(
        `qivo://auth?state=${state}&ott=private-provider`,
      )
      expect(auth.handleOAuthReturn).not.toHaveBeenCalled()
      if (destination === 'signup') expect(button('Create account').disabled).toBe(true)
      else expect(container.querySelector('main')?.textContent).toBe('Project board')
    },
  )

  it('uses the newer verification link when the hash changes before sign-in opens', async () => {
    history.replaceState(null, '', '/app#verify?token=first')
    let landing!: AuthLanding
    const stop = watchAuthLanding((current) => {
      landing = current
    })
    try {
      await followHash('verify?token=second')
      expect(location.hash).toBe('')
      expect(auth.verifyEmail).not.toHaveBeenCalled()
      await renderStrict(landing)
    } finally {
      stop()
    }
    expect(auth.verifyEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ query: { token: 'second' } }),
    )
  })
})

describe('required organization sign-in', () => {
  const requirement = { ...invitation, method: 'microsoft' }

  it('waits for language files before work sign-in and lets the user sign out on failure', async () => {
    const reload = stubLocation()
    signIn()
    openLanguageAccount('en', null)
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    let fail!: (error: Error) => void
    await renderWithLanguages(true, {
      './locales/en/roadmap.json': () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    })
    expect(container.querySelector('[data-oauth-azure]')).toBeNull()
    await act(async () => fail(new Error('Offline')))
    expect(button('Try again').disabled).toBe(false)
    auth.signOut.mockClear()
    await act(async () => button('Sign out').click())
    expect(auth.signOut).toHaveBeenCalledOnce()
    expect(reload).toHaveBeenCalledOnce()
  })

  function announceRequirements() {
    return act(async () => {
      for (const change of backend.changes)
        change({ tokens: new Set(['identity:requiredSignIns']), connection: 1 })
    })
  }

  it.each([
    ['microsoft', 'Microsoft', 'work or school'],
    ['google', 'Google', 'Google Workspace'],
  ])('offers only the required %s account even on a signup link', async (method, name, kind) => {
    history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: method })
    await render()
    expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
    expect(container.textContent).toContain(kind)
    expect(container.textContent).toContain(invitation.email)
    expect(container.querySelectorAll('button')).toHaveLength(1)
    expect(container.querySelector('form')).toBeNull()
    await act(async () => button(`Sign in with ${name}`).click())
    expect(auth.social).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: method,
        callbackURL: expect.stringContaining(inviteToken),
      }),
    )
  })

  it('keeps the invited organization through Microsoft email verification', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'microsoft' })
    signIn(false)
    await render()
    expect(container.textContent).toContain(invitation.org_name)
    expect(auth.sendVerificationEmail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        callbackURL: `${location.origin}/app#signin?invite=${inviteToken}`,
      }),
    )
  })

  it('keeps only the invited provider after a failed launch and lets the person retry', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'google' })
    auth.social.mockResolvedValueOnce({ error: { status: 404, code: 'PROVIDER_NOT_FOUND' } })
    await render()
    await press('[data-oauth-google]')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('unavailable')
    expect(button('Sign in with Google').disabled).toBe(false)
    expect(container.querySelector('form')).toBeNull()
    expect(container.querySelector('[data-oauth-azure]')).toBeNull()
  })

  it('uses the current requirement when an older reset link names an invitation', async () => {
    history.replaceState(null, '', `/app?reset=1&token=old#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'microsoft' })
    await render()
    expect(button('Sign in with Microsoft').disabled).toBe(false)
    expect(field('new-password')).toBeNull()
    expect(location.search).toBe('')
  })

  async function returnWithConflict(method: 'google' | 'microsoft') {
    history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: method })
    await render()
    await press(method === 'google' ? '[data-oauth-google]' : '[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    url.searchParams.set('error', 'account_not_linked')
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    await reopen()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Sign in to your existing Qivo account',
    )
    expect(field('auth-password')).toBeNull()
    await act(async () => button('Sign in to your existing account').click())
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.querySelector('[data-auth-toggle]')).toBeNull()
    expect(container.textContent).not.toContain('Create an account')
  }

  it('lets an unlinked Google invitee verify their existing password login and retry work sign-in', async () => {
    await returnWithConflict('google')
    auth.signIn.mockResolvedValueOnce({
      data: { token: null, user: { email: invitation.email, emailVerified: false } },
      error: null,
    })
    await type(field('auth-password'), 'existing password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        email: invitation.email,
        callbackURL: `${location.origin}/app#verify?invite=${inviteToken}`,
      }),
    )
    expect(container.textContent).toContain('Check your inbox')
    auth.verifyEmail.mockImplementationOnce(async () => {
      signIn()
      return { data: { status: true, user: { email: invitation.email } }, error: null }
    })
    backend.answers['identity:requiredSignIns'] = () => [{ ...requirement, method: 'google' }]
    history.replaceState(null, '', `/app#verify?token=link&invite=${inviteToken}`)
    await reopen()
    expect(button('Sign in with Google').disabled).toBe(false)
    expect(field('auth-password')).toBeNull()
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
  })

  it('keeps an unlinked Microsoft invitee on their existing account through password reset', async () => {
    await returnWithConflict('microsoft')
    await press('[data-auth-forgot]')
    await submit(field('reset-email'))
    const { redirectTo } = auth.requestPasswordReset.mock.lastCall![0] as { redirectTo: string }
    const url = new URL(redirectTo)
    url.searchParams.set('token', 'secret-reset')
    history.replaceState(null, '', url)
    await reopen()
    await type(field('new-password'), 'new password')
    await submit(field('new-password'))
    expect(auth.resetPassword).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: 'secret-reset', newPassword: 'new password' }),
    )
    expect(container.textContent).toContain('Password updated')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.querySelector('[data-auth-toggle]')).toBeNull()
    expect(button('Sign in').disabled).toBe(true)
  })

  it('asks for the signup password in another browser before the newly required work sign-in', async () => {
    history.replaceState(null, '', `/app#verify?token=link&invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'microsoft' })
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: false, passwordRequired: true, user: { email: invitation.email } },
      error: null,
    })
    await render()
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.querySelector('[data-oauth-azure], [data-auth-toggle]')).toBeNull()
    await type(field('auth-password'), 'wrong password')
    await submit(field('auth-password'))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Wrong')
    expect(planner.initStore).not.toHaveBeenCalled()
    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'signed-in', user: auth.session.data?.user }, error: null }
    })
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: invitation.email, verificationToken: 'link' }),
    )
    expect(container.querySelector('main')).toBeNull()
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(button('Sign in with Microsoft').disabled).toBe(false)
    expect(button('Continue to workspace').disabled).toBe(false)
  })

  it('lets a blocked guest create separately after the company warning and price check', async () => {
    signIn()
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    backend.answers['identity:companyOrganizationStatus'] = () => 'match'
    backend.answers['billing:newOrganizationPrice'] = () => ({
      seat_price_cents: 100,
      currency: 'usd',
      minimum_seats: 5,
    })
    await render()
    expect(button('Sign in with Microsoft').disabled).toBe(false)
    await act(async () => button('Create a separate organization').click())
    expect(container.textContent).toContain('Your company already uses Qivo')
    expect(field('organization-name')).toBeNull()
    await act(async () => button('Create a separate organization').click())
    expect(container.querySelector('[data-org-price]')?.textContent).toContain('5-user minimum')
    await type(field('organization-name'), 'Studio')
    await announceRequirements()
    expect(button('Continue to payment').disabled).toBe(false)
    expect(backend.calls.some((c) => c.name === 'identity:createOrganization')).toBe(false)
    planner.seatless.mockReturnValue({ deleting: false, create: 'blocked' })
    backend.answers['identity:requiredSignIns'] = () => [
      requirement,
      { ...requirement, org_id: 'studio', org_name: 'Studio', method: 'google' },
    ]
    await announceRequirements()
    expect(button('Sign in with Google').disabled).toBe(false)
    expect(container.textContent).not.toContain('Create a separate organization')
    expect(field('organization-name')).toBeNull()
  })

  it('lets a guest switch accounts from the separate organization form without reopening the invitation', async () => {
    signIn()
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'microsoft' })
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    await render()
    await act(async () => button('Create a separate organization').click())
    expect(field('organization-name')?.value).toBe('')
    const reload = stubLocation()
    await act(async () => button('Use another account').click())
    expect(reload).toHaveBeenCalledOnce()
    auth.session = { data: null, error: null }
    await reopen()
    expect(field('auth-email')).toMatchObject({ value: '', readOnly: false })
    expect(container.textContent).not.toContain(invitation.org_name)
  })

  it('connects Microsoft from a verified login without signing it out or offering creation', async () => {
    signIn()
    planner.seatless.mockReturnValue({ deleting: false, create: 'blocked' })
    auth.signOutIfHeld.mockClear()
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, org_id: 'studio', org_name: 'Studio' },
      requirement,
    ]
    await render()
    expect(container.textContent).toContain(invitation.org_name)
    expect(field('organization-name')).toBeNull()
    expect(container.textContent).not.toContain('Create a separate organization')
    const buttons = container.querySelectorAll<HTMLButtonElement>('[data-oauth-azure]')
    await act(async () => buttons.item(1).click())
    expect(auth.social).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'microsoft',
        additionalData: { linkMicrosoft: true, microsoftOrgId: invitation.org_id },
      }),
    )
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })

  it('opens the requested sign-in before another workspace and lets the user continue there', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => ({ ...invitation, sign_in_method: 'google' })
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, method: 'google' },
      { ...requirement, org_id: 'studio', org_name: 'Studio' },
    ]
    signIn()
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    await render()
    expect(button('Sign in with Google').disabled).toBe(false)
    expect(container.textContent).not.toMatch(/Studio|View all required sign-ins/)
    expect(container.querySelector('main')).toBeNull()
    await act(async () => button('Continue to workspace').click())
    expect(container.querySelector('main')?.textContent).toBe('Project board')
  })

  it('completes my own sign-in change with the new session before opening the workspace', async () => {
    signIn()
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    await render()
    await act(async () => button('Change my requirement').click())
    expect(container.querySelector('h1 bdi')?.textContent).toBe('Acme')
    await press('[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    expect(url.href).not.toContain('switch-proof')
    url.searchParams.set('ott', 'link-token')
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    auth.redeem.mockResolvedValueOnce({ data: { session: { token: 'new-session' } } })
    const order: string[] = []
    auth.armConvexAuth.mockImplementationOnce(async () => {
      order.push('authenticated')
      return true
    })
    backend.answers['signIn:finishSwitch'] = () => order.push('changed')
    planner.initStore.mockImplementationOnce(async (onAuthenticated) => {
      order.push('workspace')
      onAuthenticated?.('ada')
      return true
    })
    await reopen()
    expect(order).toEqual(['authenticated', 'changed', 'workspace'])
    expect(backend.calls).toContainEqual({
      name: 'signIn:finishSwitch',
      args: { ticket: 'switch-proof' },
    })
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('switch-proof')
    expect(container.querySelector('main')?.textContent).toBe('Project board')
  })

  it('explains a billing refusal in the sign-in language before opening the workspace', async () => {
    signIn()
    const url = new URL(startProviderSignIn(location.href, 'google', 'google', 'switch-proof'))
    url.searchParams.set('ott', 'google-token')
    url.searchParams.set('lang', 'de')
    history.replaceState(null, '', url)
    auth.handleOAuthReturn.mockResolvedValueOnce('signedIn')
    backend.answers['signIn:finishSwitch'] = () => {
      throw new ConvexError({
        code: 'forbidden',
        reason: 'billing_required',
        message: 'This organization is read-only.',
      })
    }
    await renderWithLanguages(true, {
      './locales/en/planner.json': async () => englishPlanner,
      './locales/de/planner.json': async () => germanPlanner,
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Diese Organisation ist schreibgeschützt.',
    )
    expect(planner.initStore).not.toHaveBeenCalled()
  })

  it('explains a refused self change and never repeats it on workspace retry', async () => {
    signIn()
    const url = new URL(startProviderSignIn(location.href, 'google', 'google', 'switch-proof'))
    url.searchParams.set('ott', 'google-token')
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    auth.redeem.mockResolvedValueOnce({ data: { session: { token: 'google-session' } } })
    backend.answers['signIn:finishSwitch'] = () => {
      throw new Error('expired switch-proof')
    }
    await render()
    expect(container.textContent).toContain('Couldn’t change your sign-in method')
    expect(container.textContent).not.toContain('switch-proof')
    expect(planner.initStore).not.toHaveBeenCalled()
    await act(async () => button('Continue').click())
    expect(planner.initStore).toHaveBeenCalledOnce()
    expect(backend.calls.filter((c) => c.name === 'signIn:finishSwitch')).toHaveLength(1)
  })

  function openAcme() {
    signIn()
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
  }

  async function returnFromProvider(
    result: 'cancel' | 'stale' | 'signedIn' | 'refused' | 'link' | 'network',
  ) {
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    if (result === 'cancel' || result === 'refused')
      url.searchParams.set('error', result === 'cancel' ? 'access_denied' : 'email_does_not_match')
    else {
      url.searchParams.set('ott', 'provider-token')
      if (result === 'network') auth.redeem.mockRejectedValueOnce(new TypeError())
      else if (result === 'stale' || result === 'link')
        auth.redeem.mockResolvedValueOnce({
          error: {
            status: 403,
            code: result === 'stale' ? 'SESSION_NOT_FRESH' : 'UNABLE_TO_LINK_ACCOUNT',
          },
        })
      else auth.redeem.mockResolvedValueOnce({ data: { session: { token: 'new-session' } } })
    }
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    await reopen()
  }

  it.each([
    ['launch', 'Check your connection'],
    ['unavailable', 'unavailable'],
    ['cancel', 'cancelled'],
    ['stale', 'Sign out and sign back in'],
    ['refused', 'different email'],
    ['link', 'Microsoft work or school account'],
    ['network', 'Check your connection'],
  ] as const)(
    'ends a failed self change at %s without offering a sign-in that cannot apply it',
    async (failure, reason) => {
      openAcme()
      await render()
      const microsoft = failure === 'stale' || failure === 'refused' || failure === 'link'
      await act(async () =>
        button(microsoft ? 'Change my requirement' : 'Require Google for me').click(),
      )
      if (failure === 'launch') auth.social.mockRejectedValueOnce(new TypeError())
      if (failure === 'unavailable')
        auth.social.mockResolvedValueOnce({
          error: { status: 404, code: 'PROVIDER_NOT_FOUND', message: 'private launch details' },
        })
      auth.signOutIfHeld.mockImplementation(async () => {
        auth.session = { data: null, error: null }
        return true
      })
      await press(microsoft ? '[data-oauth-azure]' : '[data-oauth-google]')
      if (failure !== 'launch' && failure !== 'unavailable') await returnFromProvider(failure)
      expect(container.textContent).toContain('Couldn’t change your sign-in method')
      expect(container.textContent).toContain('Settings under Users')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(reason)
      expect(container.textContent).not.toMatch(/account shown here|private launch details/)
      expect(container.querySelector('[data-oauth-google], [data-oauth-azure]')).toBeNull()
      expect(JSON.stringify([localStorage, sessionStorage, location.href])).not.toContain(
        'switch-proof',
      )
      expect(button('Sign out').disabled).toBe(false)
      await act(async () => button('Continue').click())
      if (microsoft) expect(container.querySelector('main')?.textContent).toBe('Project board')
      else expect(field('auth-email')).not.toBeNull()
      expect(backend.calls.some((c) => c.name === 'signIn:finishSwitch')).toBe(false)
    },
  )

  it('returns focus to the selected Microsoft sign-in when it cannot start', async () => {
    signIn()
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, org_id: 'studio', org_name: 'Studio' },
      requirement,
    ]
    auth.social.mockRejectedValueOnce(new TypeError())
    await render()
    await act(async () =>
      container.querySelectorAll<HTMLButtonElement>('[data-oauth-azure]').item(1).click(),
    )
    expect(container.querySelectorAll('h1 bdi')).toHaveLength(1)
    expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
    expect(document.activeElement).toBe(button('Sign in with Microsoft'))
  })

  it('lets a blocked member choose another organization after a Microsoft refusal', async () => {
    signIn()
    auth.signOutIfHeld.mockClear()
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, org_id: 'studio', org_name: 'Studio' },
      requirement,
    ]
    await render()
    await act(async () =>
      container.querySelectorAll<HTMLButtonElement>('[data-oauth-azure]').item(1).click(),
    )
    await returnFromProvider('refused')
    expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
    const all = button('View all required sign-ins')
    all.focus()
    await act(async () => all.click())
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelectorAll('h1 bdi')).toHaveLength(2)
    expect(container.querySelectorAll('[data-oauth-azure]')).toContain(document.activeElement)
    await press('[data-oauth-azure]')
    expect(auth.social).toHaveBeenLastCalledWith(
      expect.objectContaining({
        additionalData: { linkMicrosoft: true, microsoftOrgId: 'studio' },
      }),
    )
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })

  it('leaves a sign-in started in another tab intact when showing all organizations', async () => {
    signIn()
    backend.answers['identity:requiredSignIns'] = () => [
      requirement,
      { ...requirement, org_id: 'studio', org_name: 'Studio' },
    ]
    await render()
    await press('[data-oauth-azure]')
    await returnFromProvider('cancel')
    const other = new URL(startProviderSignIn(location.href, 'azure', 'linkMicrosoft'))
    await act(async () => button('View all required sign-ins').click())
    expect(container.querySelectorAll('h1 bdi')).toHaveLength(2)
    expect(claimProviderReturn(other.searchParams.get(SIGN_IN_PARAM))).toBe('ours')
  })

  it('explains an expired provider return without an identifier or company context', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    startProviderSignIn(location.href, 'google', 'google', undefined, requirement.org_id, {
      org_name: invitation.org_name,
      email: invitation.email,
    })
    vi.advanceTimersByTime(11 * 60_000)
    history.replaceState(null, '', '/app?error=state_mismatch')
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    await render()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'reopen your invitation',
    )
    expect(container.textContent).not.toMatch(/ada@example.com|Northstar Labs|state_mismatch/)
    expect(field('auth-email')?.value).toBe('')
  })

  async function startMicrosoftLink(from: 'member' | 'settings' | 'switch') {
    vi.useFakeTimers({ toFake: ['Date'] })
    if (from === 'settings') history.replaceState(null, '', '/app?work_sign_in=microsoft')
    if (from === 'member') {
      signIn()
      backend.answers['identity:requiredSignIns'] = () => [requirement]
    } else openAcme()
    if (auth.session.data) auth.session.data.session = { id: 'initial', token: 'private-token' }
    auth.signOutIfHeld.mockClear()
    auth.signOut.mockClear()
    auth.redeem.mockClear()
    await render()
    if (from === 'switch') await act(async () => button('Change my requirement').click())
    await press('[data-oauth-azure]')
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('private-token')
  }

  async function returnWithoutState(query = 'error=state_mismatch') {
    history.replaceState(null, '', `/app?${query}`)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    await reopen()
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(auth.redeem).not.toHaveBeenCalled()
    expect(backend.calls.some((c) => c.name === 'signIn:finishSwitch')).toBe(false)
  }

  it.each(['member', 'settings', 'switch'] as const)(
    'explains the expired Microsoft link from %s in the original tab and session',
    async (from) => {
      await startMicrosoftLink(from)
      vi.advanceTimersByTime(11 * 60_000)
      await returnWithoutState()
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'The sign-in you started in this tab expired.',
      )
      expect(container.textContent).not.toMatch(/state_mismatch|ada@example.com|Northstar Labs/)
      if (from === 'switch') expect(container.textContent).toContain('Settings under Users')
      else expect(container.textContent).toContain('try again')
      await act(async () => button('Continue').click())
      if (from === 'member') expect(button('Sign in with Microsoft').disabled).toBe(false)
      else expect(container.querySelector('main')?.textContent).toBe('Project board')
      expect(backend.calls.some((c) => c.name === 'signIn:finishSwitch')).toBe(false)
    },
  )

  it.each([
    'other tab',
    'new session',
    'storage blocked',
    'another attempt',
    'foreign identifier',
    'other error',
    'still pending',
  ] as const)('leaves the workspace alone on an unidentified return with %s', async (scenario) => {
    await startMicrosoftLink('switch')
    const own = new URL(auth.social.mock.lastCall![0].callbackURL)
    if (scenario === 'other tab') sessionStorage.clear()
    if (scenario === 'new session' && auth.session.data)
      auth.session.data.session = { id: 'new-session' }
    if (scenario === 'storage blocked')
      vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
        throw new DOMException('Storage blocked', 'SecurityError')
      })
    if (scenario !== 'still pending') vi.advanceTimersByTime(11 * 60_000)
    if (scenario === 'another attempt') {
      const saved = { ...sessionStorage }
      startProviderSignIn(location.href, 'azure', 'linkMicrosoft', 'other-ticket')
      Object.assign(sessionStorage, saved)
      vi.advanceTimersByTime(11 * 60_000)
    }
    await returnWithoutState(
      scenario === 'foreign identifier'
        ? `error=state_mismatch&${SIGN_IN_PARAM}=foreign`
        : scenario === 'other error'
          ? 'error=access_denied'
          : undefined,
    )
    expect(container.querySelector('main')?.textContent).toBe('Project board')
    if (scenario === 'still pending')
      expect(claimProviderReturn(own.searchParams.get(SIGN_IN_PARAM))).toBe('ours')
  })

  it('returns focus to Google and keeps the settings organization through retries after sign-out', async () => {
    history.replaceState(null, '', '/app?work_sign_in=google')
    openAcme()
    backend.answers['identity:requiredSignIns'] = () => [{ ...requirement, method: 'google' }]
    auth.social.mockRejectedValueOnce(new TypeError())
    await render()
    await press('[data-oauth-google]')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Check your connection',
    )
    expect(document.activeElement).toBe(button('Sign in with Google'))
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(container.querySelector('h1 bdi')?.textContent).toBe('Acme')
      expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
        'ada@example.com',
      )
      await press('[data-oauth-google]')
      const url = decodeURIComponent(auth.social.mock.lastCall![0].callbackURL)
      expect(JSON.stringify([url, localStorage])).not.toMatch(/ada@example.com|Acme/)
      await returnFromProvider('cancel')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('cancelled')
    }
    expect(container.querySelector('h1 bdi')?.textContent).toBe('Acme')
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe('ada@example.com')
    await press('[data-oauth-google]')
    await returnFromProvider('signedIn')
    expect(container.querySelector('main')?.textContent).toBe('Project board')
  })

  it('keeps the blocked Google target across launch failure and repeated cancellations', async () => {
    signIn()
    backend.answers['identity:requiredSignIns'] = () => [{ ...requirement, method: 'google' }]
    auth.social.mockRejectedValueOnce(new TypeError())
    await render()
    await press('[data-oauth-google]')
    expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(invitation.email)
    expect(JSON.stringify(sessionStorage)).not.toContain(invitation.email)
    for (let attempt = 0; attempt < 2; attempt++) {
      await press('[data-oauth-google]')
      const url = decodeURIComponent(auth.social.mock.lastCall![0].callbackURL)
      expect(JSON.stringify([url, localStorage])).not.toMatch(/ada@example.com|Northstar Labs/)
      await returnFromProvider('cancel')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('cancelled')
      expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
      expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
        invitation.email,
      )
      expect(JSON.stringify(sessionStorage)).not.toContain(invitation.email)
    }
  })

  it.each(['expired', 'other tab', 'superseded attempt', 'storage blocked'] as const)(
    'does not show Google account details on a return with %s',
    async (scenario) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      signIn()
      backend.answers['identity:requiredSignIns'] = () => [{ ...requirement, method: 'google' }]
      const blockStorage = () =>
        vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
          throw new DOMException('Storage blocked', 'SecurityError')
        })
      if (scenario === 'storage blocked') blockStorage()
      await render()
      await press('[data-oauth-google]')
      if (scenario === 'expired') vi.advanceTimersByTime(11 * 60_000)
      if (scenario === 'other tab') sessionStorage.clear()
      if (scenario === 'superseded attempt') {
        const blocked = blockStorage()
        await reopen()
        await press('[data-oauth-google]')
        blocked.mockRestore()
      }
      await returnFromProvider('cancel')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        scenario === 'expired' ? 'expired' : 'cancelled',
      )
      expect(container.textContent).not.toMatch(/ada@example.com|Northstar Labs/)
      expect(button('Sign in with Google').disabled).toBe(false)
      if (scenario !== 'storage blocked')
        expect(JSON.stringify(sessionStorage)).not.toContain(invitation.email)
    },
  )

  it.each([
    ['microsoft', 'refused'],
    ['microsoft', 'signedIn'],
    ['google', 'signedIn'],
  ] as const)('keeps the selected organization after %s returns %s', async (method, result) => {
    history.replaceState(null, '', '/app?work_sign_in=required')
    openAcme()
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, method, org_id: 'studio', org_name: 'Studio' },
      { ...requirement, method },
    ]
    await render()
    const selector = method === 'microsoft' ? '[data-oauth-azure]' : '[data-oauth-google]'
    await act(async () => container.querySelectorAll<HTMLButtonElement>(selector).item(1).click())
    if (method === 'google') {
      await returnFromProvider('cancel')
      expect(container.querySelector('h1 bdi')?.textContent).toBe(invitation.org_name)
      expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
        invitation.email,
      )
      expect(button('Sign in with Google').disabled).toBe(false)
      await press(selector)
    }
    backend.answers['identity:requiredSignIns'] = () => [
      { ...requirement, method, org_name: 'Northstar', email: 'ada@northstar.example' },
      { ...requirement, method, org_id: 'studio', org_name: 'Studio' },
    ]
    await returnFromProvider(result)
    expect(JSON.stringify(sessionStorage)).not.toContain(invitation.email)
    expect(container.querySelector('h1 bdi')?.textContent).toBe('Northstar')
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
      'ada@northstar.example',
    )
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      result === 'refused' ? 'different email' : 'didn’t meet',
    )
    expect(button('Continue to workspace').disabled).toBe(false)
    await press(selector)
    if (method === 'microsoft')
      expect(auth.social).toHaveBeenLastCalledWith(
        expect.objectContaining({
          additionalData: { linkMicrosoft: true, microsoftOrgId: invitation.org_id },
        }),
      )
    else {
      backend.answers['identity:requiredSignIns'] = () => [
        { ...requirement, method, org_id: 'studio', org_name: 'Studio' },
      ]
      await returnFromProvider('signedIn')
      expect(container.querySelector('main')?.textContent).toBe('Project board')
    }
  })

  it('offers sign-out when connecting Microsoft requires a fresh Qivo session', async () => {
    signIn()
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    await render()
    await press('[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    url.searchParams.set('ott', 'link-token')
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    auth.redeem.mockResolvedValueOnce({ error: { status: 403, code: 'SESSION_NOT_FRESH' } })
    await reopen()
    expect(auth.redeem).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'link-token' }))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Sign out and sign back in',
    )
    expect(button('Sign out').disabled).toBe(false)
    expect(field('auth-password')).toBeNull()
  })

  it('keeps the existing login after a refused Microsoft return and offers a retry', async () => {
    signIn()
    auth.signOutIfHeld.mockClear()
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    await render()
    await press('[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    url.searchParams.set('error', 'email_does_not_match')
    history.replaceState(null, '', url)
    const { authClient } = await import('./lib/auth')
    auth.handleOAuthReturn.mockImplementationOnce((params) =>
      redeemProviderReturn(authClient, params),
    )
    await reopen()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('different email')
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(button('Sign in with Microsoft').disabled).toBe(false)
  })

  it('stops showing revoked work and checks for access again when the requirement ends', async () => {
    signIn()
    const workspace = async (onAuthenticated: InitArgs[0]) => {
      onAuthenticated?.('ada')
      return true
    }
    planner.initStore.mockImplementationOnce(workspace)
    await render()
    expect(container.querySelector('main')?.textContent).toBe('Project board')
    planner.seatIn.mockReturnValueOnce('member')
    backend.answers['identity:requiredSignIns'] = () => [requirement]
    await announceRequirements()
    expect(container.textContent).toContain(invitation.org_name)
    expect(container.querySelector('main')).toBeNull()
    expect(planner.discard).toHaveBeenCalledOnce()
    planner.initStore.mockImplementationOnce(workspace)
    backend.answers['identity:requiredSignIns'] = () => []
    await announceRequirements()
    expect(container.querySelector('main')?.textContent).toBe('Project board')
  })
})

async function followHash(hash: string) {
  await act(async () => {
    history.pushState(null, '', `#${hash}`)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
}

describe('an invitation opened from email', () => {
  const signedInAs = (email: string) => {
    auth.session = {
      data: { session: { id: email }, user: { id: email, email, emailVerified: true } },
      error: null,
    }
  }

  const openWithAnotherAccount = async () => {
    history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    signedInAs('other@example.com')
    auth.signOutIfHeld.mockClear()
    await render()
  }

  it.each(['refresh', 'expiry'])(
    'keeps a newer sign-in when a delayed session %s answers the invitation check',
    async (change) => {
      vi.stubEnv('VITE_CONVEX_SITE_URL', 'https://auth.example.test')
      const storeLogin = (token: string) =>
        localStorage.setItem(
          'better-auth_cookie',
          JSON.stringify({ 'better-auth.session_token': { value: token, expires: null } }),
        )
      storeLogin('old')
      const checks: URL[] = []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(new Request(input).url)
        checks.push(url)
        const newer =
          new Headers(init?.headers).get('better-auth-cookie') === 'better-auth.session_token=new'
        if (!newer) storeLogin('new')
        const email = newer ? 'other@example.com' : invitation.email
        const result = { session: { id: email }, user: { email, emailVerified: true } }
        if (newer) return Response.json(result)
        if (change === 'expiry')
          return Response.json(null, {
            headers: { 'set-better-auth-cookie': 'better-auth.session_token=; Max-Age=0' },
          })
        return url.searchParams.has('disableRefresh')
          ? Response.json(result)
          : Response.json(result, {
              headers: { 'set-better-auth-cookie': 'better-auth.session_token=old; Max-Age=86400' },
            })
      })
      const { authClient } = createAuthSession('better-auth', convex)
      const gate = await import('./lib/auth')
      vi.spyOn(gate.authClient, 'getSession').mockImplementation(authClient.getSession)
      auth.getCookie.mockImplementation(() => authClient.getCookie())
      history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
      backend.answers['invites:landing'] = () => invitation
      await render()
      expect(authClient.getCookie()).toBe('better-auth.session_token=new')
      expect(checks.map((url) => url.searchParams.get('disableRefresh'))).toEqual(['true', 'true'])
      expect(container.textContent).toContain('other@example.com')
      expect(container.textContent).toContain(invitation.email)
      expect(planner.initStore).not.toHaveBeenCalled()
    },
  )

  it.each(['signed out', 'signed in as the invitee'])(
    'asks before opening another account that signed in during the lookup, initially %s',
    async (initial) => {
      history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
      if (initial === 'signed out') auth.getCookie.mockReturnValue('')
      else signedInAs(invitation.email)
      backend.answers['invites:landing'] = () => {
        signedInAs('other@example.com')
        auth.getCookie.mockReturnValue('better-auth.session_token=other')
        return invitation
      }
      await render()
      expect(planner.initStore).not.toHaveBeenCalled()
      expect(auth.signOutIfHeld).not.toHaveBeenCalled()
      expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
      expect(container.textContent).toContain(invitation.email)
      expect(container.textContent).toContain('other@example.com')
      expect(button('Switch accounts').disabled).toBe(false)
      await act(async () => button('Stay signed in').click())
      expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
        'other@example.com',
      )
    },
  )

  it('asks again if another account replaces the one being switched and keeps the password prompt', async () => {
    history.replaceState(null, '', `/app#verify?token=link&invite=${inviteToken}`)
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: false, passwordRequired: true, user: { email: invitation.email } },
      error: null,
    })
    signedInAs('other@example.com')
    backend.answers['invites:landing'] = () => invitation
    await render()
    backend.answers['invites:landing'] = () => {
      signedInAs('changed@example.com')
      auth.getCookie.mockReturnValue('better-auth.session_token=changed')
      return invitation
    }
    await act(async () => button('Switch accounts').click())
    expect(container.textContent).toContain('changed@example.com')
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(planner.initStore).not.toHaveBeenCalled()
    backend.answers['invites:landing'] = () => invitation
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      auth.session = { data: null, error: null }
      auth.getCookie.mockReturnValue('')
      return true
    })
    await act(async () => button('Switch accounts').click())
    expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.textContent).toContain(invitation.org_name)
    expect(container.textContent).toContain('Enter your password to verify your email and sign in.')
  })

  it('offers retry when the session keeps changing while confirming Stay signed in', async () => {
    await openWithAnotherAccount()
    const replaceSession = async (email: string) => {
      const previous = auth.session
      signedInAs(email)
      auth.getCookie.mockReturnValue(`better-auth.session_token=${email}`)
      return previous
    }
    auth.getSession
      .mockImplementationOnce(() => replaceSession('bo@example.com'))
      .mockImplementationOnce(() => replaceSession('sam@example.com'))
    await act(async () => button('Stay signed in').click())
    expect(planner.initStore).not.toHaveBeenCalled()
    expect(container.querySelector('h1')?.textContent).toBe('Your sign-in changed')
    expect(container.textContent).toContain('Try again to check which account is signed in.')
    expect(container.querySelectorAll('button')).toHaveLength(1)
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain('sam@example.com')
    expect(container.textContent).toContain(invitation.email)
    expect(button('Stay signed in').disabled).toBe(false)
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })

  it('lets the person stay with the signed-in account after showing both addresses', async () => {
    await openWithAnotherAccount()
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(container.textContent).toContain(invitation.email)
    expect(container.textContent).toContain('other@example.com')
    expect(planner.initStore).not.toHaveBeenCalled()
    await act(async () => button('Stay signed in').click())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
      'other@example.com',
    )
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(JSON.stringify(history.state)).not.toContain(inviteToken)
  })

  it('rechecks the invitation and keeps the selected form on reload only for this entry', async () => {
    history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    await render()
    expect(location.href).toBe(`${location.origin}/app`)
    expect(JSON.stringify(history.state)).not.toContain(invitation.email)
    await reopen()
    expect(button('Sign up with Google').disabled).toBe(false)
    await press('[data-auth-toggle]')
    backend.answers['invites:landing'] = () => ({ ...invitation, org_name: 'Renamed' })
    await reopen()
    expect(button('Sign in with Google').disabled).toBe(false)
    expect(container.querySelector('h1')?.textContent).toContain('Renamed')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    await followHash('signup')
    expect(field('auth-email')).toMatchObject({ value: '', readOnly: false })
    history.pushState(null, '', '/app')
    await reopen()
    expect(field('auth-email')).toMatchObject({ value: '', readOnly: false })
  })

  it('leaves the invited form on Back even when both entries now show /app', async () => {
    backend.answers['invites:landing'] = () => invitation
    await render()
    await followHash(`signup?invite=${inviteToken}`)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    await act(async () => {
      const popped = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      )
      history.back()
      await popped
    })
    expect(location.href).toBe(`${location.origin}/app`)
    expect(field('auth-email')).toMatchObject({ value: '', readOnly: false })
    expect(button('Sign in').disabled).toBe(true)
  })

  it('checks a changed session before opening a workspace after invited password sign-in', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    await render()
    auth.signIn.mockImplementationOnce(async () => {
      signedInAs('other@example.com')
      return { data: { token: 'signed-in', user: { email: invitation.email } }, error: null }
    })
    await type(field('auth-password'), 'a fresh password')
    await submit(field('auth-password'))
    expect(button('Switch accounts').disabled).toBe(false)
    expect(container.textContent).toContain(invitation.org_name)
    expect(container.textContent).toContain('other@example.com')
    expect(planner.initStore).not.toHaveBeenCalled()
  })

  it.each(['signup', 'signin'])(
    'keeps the %s invitation after provider cancellation',
    async (mode) => {
      history.replaceState(null, '', `/app#${mode}?invite=${inviteToken}`)
      backend.answers['invites:landing'] = () => invitation
      await render()
      await press('[data-oauth-google]')
      const { callbackURL, errorCallbackURL } = auth.social.mock.lastCall![0]
      expect(callbackURL).toBe(errorCallbackURL)
      const url = new URL(errorCallbackURL)
      url.searchParams.set('error', 'access_denied')
      url.searchParams.set('error_description', 'Private email')
      history.replaceState(null, '', url)
      const { authClient } = await import('./lib/auth')
      auth.handleOAuthReturn.mockImplementationOnce((params) =>
        redeemProviderReturn(authClient, params),
      )
      await reopen()
      expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
      expect(button(mode === 'signup' ? 'Create account' : 'Sign in').disabled).toBe(true)
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('access_denied')
      expect(location.href).toBe(`${location.origin}/app`)
    },
  )

  it('offers the account choice when a provider returns a different login', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    await render()
    await press('[data-oauth-azure]')
    const url = new URL(auth.social.mock.lastCall![0].callbackURL)
    expect(claimProviderReturn(url.searchParams.get(SIGN_IN_PARAM))).toBe('ours')
    url.searchParams.delete(SIGN_IN_PARAM)
    history.replaceState(null, '', url)
    signedInAs('other@example.com')
    auth.handleOAuthReturn.mockResolvedValueOnce('signedIn')
    await reopen()
    expect(container.textContent).toContain(invitation.org_name)
    expect(container.textContent).toContain('other@example.com')
    expect(button('Switch accounts').disabled).toBe(false)
    expect(planner.initStore).not.toHaveBeenCalled()
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      auth.session = { data: null, error: null }
      return true
    })
    await act(async () => button('Switch accounts').click())
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.textContent).not.toContain('Sign-in failed')
  })

  it('returns to the identified invitation after resetting a password in another browser', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    await render()
    await press('[data-auth-forgot]')
    await submit(field('reset-email'))
    const { redirectTo } = auth.requestPasswordReset.mock.lastCall![0] as { redirectTo: string }
    const url = new URL(redirectTo)
    url.searchParams.set('token', 'secret-reset')
    history.replaceState(null, '', url)
    await reopen()
    expect(location.href).toBe(`${location.origin}/app`)
    expect(JSON.stringify(history.state)).not.toContain('secret-reset')
    await type(field('new-password'), 'a fresh password')
    await submit(field('new-password'))
    expect(auth.resetPassword).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: 'secret-reset', newPassword: 'a fresh password' }),
    )
    expect(container.textContent).toContain('Password updated')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(button('Sign in').disabled).toBe(true)
    expect(field('auth-password')?.value).toBe('')
  })

  it('keeps the invitation when a reset link has expired', async () => {
    history.replaceState(null, '', `/app?reset=1&error=INVALID_TOKEN#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    await render()
    expect(container.textContent).toContain('That reset link has expired')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(button('Forgot password?').disabled).toBe(false)
  })

  it('rechecks the signed-in account and switches to the invited form only on confirmation', async () => {
    await openWithAnotherAccount()
    signedInAs('changed@example.com')
    await act(async () => button('Switch accounts').click())
    expect(container.textContent).toContain('changed@example.com')
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    auth.getCookie
      .mockReturnValueOnce('better-auth.session_token=session; better-auth.convex_jwt=first')
      .mockReturnValueOnce('better-auth.session_token=session; better-auth.convex_jwt=refreshed')
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      auth.session = { data: null, error: null }
      return true
    })
    await act(async () => button('Switch accounts').click())
    expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
    expect(button('Create account').disabled).toBe(true)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(location.hash).toBe('')
  })

  it('keeps the session when an invitation lookup fails or the invitation no longer applies', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    signedInAs('other@example.com')
    auth.signOutIfHeld.mockClear()
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await render()
    expect(container.textContent).toContain("Couldn't load your invitation")
    expect(button('Stay signed in').disabled).toBe(false)
    backend.answers['invites:landing'] = () => null
    await act(async () => button('Try again').click())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
      'other@example.com',
    )
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })

  it('identifies the organization and keeps the address fixed across signup, sign-in and reset', async () => {
    history.replaceState(null, '', `/app#signup?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => {
      expect(location.hash).toBe('')
      return invitation
    }
    await render()
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(button('Sign up with Microsoft').disabled).toBe(false)
    await press('[data-auth-toggle]')
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(button('Sign in with Google').disabled).toBe(false)
    await type(field('auth-email'), 'other@example.com')
    await type(field('auth-password'), 'a password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: invitation.email }),
    )
    await press('[data-auth-forgot]')
    expect(field('reset-email')).toMatchObject({ value: invitation.email, readOnly: true })
    await type(field('reset-email'), 'other@example.com')
    await submit(field('reset-email'))
    expect(auth.requestPasswordReset).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: invitation.email }),
    )
    await press('[data-auth-toggle]')
    await submit(field('auth-password'))
    expect(auth.signUp).toHaveBeenLastCalledWith(
      expect.objectContaining({
        email: invitation.email,
        callbackURL: `${location.origin}/app#verify?invite=${inviteToken}`,
      }),
    )
    expect(container.textContent).toContain(invitation.email)
    expect(container.querySelector('form')).toBeNull()
  })

  it('drops the previous password and ignores an earlier lookup when a new invitation opens', async () => {
    let answer!: (result: typeof invitation) => void
    const first = new Promise<typeof invitation>((resolve) => {
      answer = resolve
    })
    backend.answers['invites:landing'] = ({ token }) =>
      token === inviteToken ? first : { email: 'sam@example.com', org_name: 'Acme' }
    await render()
    await type(field('auth-password'), 'previous password')
    await followHash(`signup?invite=${inviteToken}`)
    expect(container.querySelector('form')).toBeNull()
    await followHash(`signin?invite=${'cd34'.repeat(48)}`)
    await act(async () => answer(invitation))
    expect(button('Sign in').disabled).toBe(true)
    expect(field('auth-password')?.value).toBe('')
    expect(field('auth-email')).toMatchObject({ value: 'sam@example.com', readOnly: true })
    expect(container.querySelector('h1')?.textContent).toContain('Acme')
  })

  it('offers another lookup after a network failure and explains a no longer active link', async () => {
    history.replaceState(null, '', `/app#signin?invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await render()
    expect(container.textContent).toContain("Couldn't load your invitation")
    expect(container.querySelector('form')).toBeNull()
    backend.answers['invites:landing'] = () => null
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain('This invitation is no longer available')
    expect(container.querySelector('form')).toBeNull()
    await act(async () => button('Go to sign in').click())
    expect(field('auth-email')).toMatchObject({ value: '', readOnly: false })
  })
})

describe('password signup and email verification', () => {
  async function openVerifiedConnection(entry: 'signed out' | 'switching accounts') {
    history.replaceState(null, '', `${CONNECT_URL}#verify?token=verified-proof`)
    if (entry === 'switching accounts') signIn()
    auth.signIn.mockClear()
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: true, user: { email: 'sam@example.com' } },
      error: null,
    })
    await render()
    if (entry === 'switching accounts') {
      expect(container.textContent).toContain('You verified sam@example.com')
      auth.signOutIfHeld.mockImplementationOnce(async () => {
        auth.session = { data: null, error: null }
        auth.getCookie.mockReturnValue('')
        return true
      })
      await act(async () => button('Switch accounts').click())
    }
    expect(location.href).toBe(CONNECT_URL)
    expect(JSON.stringify([history.state, localStorage, sessionStorage])).not.toContain(
      'verified-proof',
    )
    expect(container.textContent).toContain('Email verified')
    expect(field('auth-email')?.value).toBe('sam@example.com')
    expect(button('Sign in').disabled).toBe(true)
    expect(auth.signIn).not.toHaveBeenCalled()
    await type(field('auth-password'), 'wrong password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: 'sam@example.com', verificationToken: 'verified-proof' }),
    )
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Wrong')
  }

  it.each(['signed out', 'switching accounts'] as const)(
    'keeps proof for a password retry on an expired connection when %s',
    async (entry) => {
      await openVerifiedConnection(entry)
      auth.signIn.mockImplementationOnce(async () => {
        const user = { email: 'sam@example.com', emailVerified: true }
        auth.session = { data: { session: { id: 'sam' }, user }, error: null }
        return { data: { token: 'signed-in', user }, error: null }
      })
      const expired = 'This connection request is invalid or expired. Reconnect from your app.'
      planner.getOAuthConnectionContext.mockRejectedValueOnce(
        new ConvexError({ code: 'bad_request', message: expired }),
      )
      await type(field('auth-password'), 'correct password')
      await submit(field('auth-password'))
      expect(auth.signIn).toHaveBeenLastCalledWith(
        expect.objectContaining({
          email: 'sam@example.com',
          password: 'correct password',
          verificationToken: 'verified-proof',
          callbackURL: `${CONNECT_URL}#verify`,
        }),
      )
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(expired)
      expect(location.href).toBe(CONNECT_URL)
    },
  )

  it.each(['another address', 'password reset', 'signup'])(
    'leaves the verified connection proof behind on %s',
    async (exit) => {
      await openVerifiedConnection('switching accounts')
      if (exit === 'password reset') {
        await press('[data-auth-forgot]')
        await submit(field('reset-email'))
        expect(auth.requestPasswordReset.mock.lastCall?.[0]).not.toHaveProperty('verificationToken')
      } else if (exit === 'signup') {
        await press('[data-auth-toggle]')
        await type(field('auth-password'), 'new password')
        await submit(field('auth-password'))
        expect(auth.signUp.mock.lastCall?.[0]).not.toHaveProperty('verificationToken')
        expect(container.textContent).toContain('Check your inbox')
        return
      } else await type(field('auth-email'), 'other@example.com')
      await type(field('auth-password'), 'another password')
      await submit(field('auth-password'))
      expect(auth.signIn.mock.lastCall?.[0]).not.toHaveProperty('verificationToken')
      expect(auth.signIn.mock.lastCall?.[0]).toMatchObject({
        email: exit === 'password reset' ? 'sam@example.com' : 'other@example.com',
        password: 'another password',
      })
    },
  )

  const passwordRequired = (email: string) => ({
    data: { status: false, passwordRequired: true, user: { email } },
    error: null,
  })

  it('retries the session for a new verification link after the workspace code failed', async () => {
    signIn()
    vi.mocked(loadWorkspace).mockRejectedValueOnce(new TypeError('Failed to fetch module'))
    await render()
    expect(container.textContent).toContain("Couldn't load your workspace")

    auth.verifyEmail.mockResolvedValueOnce(passwordRequired('sam@example.com'))
    auth.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await followHash('verify?token=private-proof')
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(container.textContent).not.toContain('ada@example.com')
    expect(isUpdateBlocked()).toBe(true)
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain('This link is for sam@example.com')
    expect(container.textContent).toContain('You’re signed in as ada@example.com')
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(isUpdateBlocked()).toBe(true)
  })

  it('blocks updates through session retries until password verification succeeds', async () => {
    history.replaceState(null, '', '/app#verify?token=private-proof')
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invitation.email))
    auth.getSession
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: null, error: { status: 503, message: 'Unavailable' } })
    await render()
    expect(location.hash).toBe('')
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(isUpdateBlocked()).toBe(true)
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(isUpdateBlocked()).toBe(true)
    await act(async () => button('Try again').click())
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(isUpdateBlocked()).toBe(true)

    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'signed-in', user: auth.session.data?.user }, error: null }
    })
    auth.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: invitation.email, verificationToken: 'private-proof' }),
    )
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(isUpdateBlocked()).toBe(false)

    vi.mocked(loadWorkspace).mockRejectedValueOnce(new TypeError('Failed to fetch module'))
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain("Couldn't load your workspace")
    const reload = stubLocation()
    await act(async () => button('Try again').click())
    expect(reload).toHaveBeenCalledOnce()
  })

  it('protects connection proof through session recovery and an empty email field', async () => {
    history.replaceState(null, '', `${CONNECT_URL}#verify?token=connection-proof`)
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: true, user: { email: invitation.email } },
      error: null,
    })
    auth.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await render()
    expect(location.href).toBe(CONNECT_URL)
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(isUpdateBlocked()).toBe(true)
    await act(async () => button('Try again').click())
    await type(field('auth-email'), '')
    expect(isUpdateBlocked()).toBe(true)
    await type(field('auth-email'), invitation.email)
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: invitation.email, verificationToken: 'connection-proof' }),
    )
  })

  it('asks only for the password of the link address and keeps the link for a retry', async () => {
    history.replaceState(
      null,
      '',
      `${CONNECT_URL}#verify?token=link%2Bproof&email=other@example.com`,
    )
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invitation.email))
    auth.signIn.mockClear()
    await render()
    expect(location.href).toBe(CONNECT_URL)
    expect(JSON.stringify([history.state, localStorage, sessionStorage])).not.toContain('proof')
    expect(container.textContent).toContain('Enter your password to verify your email and sign in.')
    expect(container.textContent).not.toContain('Email verified')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(
      container.querySelector('[data-oauth-azure], [data-oauth-google], [data-auth-toggle]'),
    ).toBeNull()
    expect(auth.signIn).not.toHaveBeenCalled()
    await type(field('auth-password'), 'wrong password')
    await submit(field('auth-password'))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Wrong')
    expect(planner.initStore).not.toHaveBeenCalled()
    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'signed-in', user: auth.session.data?.user }, error: null }
    })
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith({
      email: invitation.email,
      password: 'correct password',
      verificationToken: 'link+proof',
      callbackURL: `${CONNECT_URL}#verify`,
      fetchOptions: { signal: expect.any(AbortSignal), onSuccess: expect.any(Function) },
    })
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(planner.initStore).toHaveBeenCalledOnce()
  })

  it('asks for the password instead of resending a link for a matching unverified session', async () => {
    history.replaceState(null, '', `/app#verify?token=link&invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    signIn(false)
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invitation.email))
    auth.sendVerificationEmail.mockClear()
    await render()
    expect(container.textContent).toContain('Enter your password to verify your email and sign in.')
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(auth.sendVerificationEmail).not.toHaveBeenCalled()
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(planner.initStore).not.toHaveBeenCalled()
    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'signed-in', user: auth.session.data?.user }, error: null }
    })
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith({
      email: invitation.email,
      password: 'correct password',
      verificationToken: 'link',
      callbackURL: `${location.origin}/app#verify?invite=${inviteToken}`,
      fetchOptions: { signal: expect.any(AbortSignal) },
    })
    expect(planner.initStore).toHaveBeenCalledOnce()
  })

  it('checks the session again after verifying with a password even without an invitation', async () => {
    history.replaceState(null, '', '/app#verify?token=link')
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired('sam@example.com'))
    await render()
    auth.signIn.mockImplementationOnce(async () => {
      signIn()
      return { data: { token: 'signed-in', user: { email: 'sam@example.com' } }, error: null }
    })
    await type(field('auth-password'), 'correct password')
    await submit(field('auth-password'))
    expect(planner.initStore).not.toHaveBeenCalled()
    expect(container.textContent).toContain('sam@example.com')
    expect(container.textContent).toContain(invitation.email)
    expect(button('Stay signed in').disabled).toBe(false)
  })

  it.each(['Switch accounts', 'Stay signed in'])(
    'offers %s if another session appears during password verification',
    async (choice) => {
      history.replaceState(null, '', '/app#verify?token=link')
      auth.verifyEmail.mockResolvedValueOnce(passwordRequired('sam@example.com'))
      await render()
      signIn()
      auth.signIn.mockResolvedValueOnce({
        data: null,
        error: { status: 403, code: 'ACCOUNT_MISMATCH' },
      })
      await type(field('auth-password'), 'password')
      await submit(field('auth-password'))
      expect(container.textContent).toContain('sam@example.com')
      expect(container.textContent).toContain(invitation.email)
      expect(container.textContent).not.toContain('verified')
      expect(auth.signOutIfHeld).not.toHaveBeenCalled()
      expect(planner.initStore).not.toHaveBeenCalled()
      if (choice === 'Stay signed in') {
        await act(async () => button(choice).click())
        expect(auth.signOutIfHeld).not.toHaveBeenCalled()
        expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(
          invitation.email,
        )
        return
      }
      auth.signOutIfHeld.mockImplementationOnce(async () => {
        auth.session = { data: null, error: null }
        return true
      })
      await act(async () => button(choice).click())
      expect(field('auth-password')?.value).toBe('')
      await type(field('auth-password'), 'password')
      await submit(field('auth-password'))
      expect(auth.signIn).toHaveBeenLastCalledWith(
        expect.objectContaining({ email: 'sam@example.com', verificationToken: 'link' }),
      )
      expect(auth.verifyEmail).toHaveBeenCalledOnce()
    },
  )

  it('keeps the pending link through an interrupted account switch', async () => {
    history.replaceState(null, '', `/app#verify?token=link&invite=${inviteToken}`)
    const invited = { ...invitation, email: 'sam@example.com' }
    backend.answers['invites:landing'] = () => invited
    signIn()
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invited.email))
    await render()
    expect(container.querySelector('h1')?.textContent).toContain(invited.org_name)
    expect(container.textContent).toContain(invited.email)
    expect(container.textContent).toContain(invitation.email)
    expect(container.textContent).not.toContain('verified')
    expect(button('Stay signed in').disabled).toBe(false)
    expect(planner.initStore).not.toHaveBeenCalled()
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await act(async () => button('Switch accounts').click())
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      auth.session = { data: null, error: null }
      return true
    })
    backend.answers['invites:landing'] = () => invited
    await act(async () => button('Try again').click())
    expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(field('auth-email')).toMatchObject({ value: invited.email, readOnly: true })
    expect(container.textContent).toContain('Enter your password')
    await type(field('auth-password'), 'password')
    await submit(field('auth-password'))
    expect(auth.signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        email: invited.email,
        verificationToken: 'link',
        callbackURL: `${location.origin}/app#verify?invite=${inviteToken}`,
      }),
    )
  })

  it('returns to ordinary sign-in for a new link if the token expires while typing', async () => {
    history.replaceState(null, '', '/app#verify?token=old')
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invitation.email))
    await render()
    auth.signIn.mockResolvedValueOnce({ data: null, error: { code: 'TOKEN_EXPIRED' } })
    await type(field('auth-password'), 'password')
    await submit(field('auth-password'))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('new link')
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: false })
    await type(field('auth-password'), 'password')
    await submit(field('auth-password'))
    expect(auth.signIn.mock.calls.at(-1)?.[0]).not.toHaveProperty('verificationToken')
  })

  it.each(['reset', 'new invitation'])('drops the verification link on %s', async (exit) => {
    history.replaceState(null, '', '/app#verify?token=old')
    auth.verifyEmail.mockResolvedValueOnce(passwordRequired(invitation.email))
    await render()
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    await type(field('auth-password'), 'previous password')
    if (exit === 'reset') {
      await press('[data-auth-forgot]')
      await submit(field('reset-email'))
      expect(auth.requestPasswordReset).toHaveBeenLastCalledWith({
        email: invitation.email,
        redirectTo: `${location.origin}/app?reset=1`,
        fetchOptions: { signal: expect.any(AbortSignal) },
      })
      await type(field('auth-email'), 'sam@example.com')
    } else {
      backend.answers['invites:landing'] = () => ({ ...invitation, email: 'sam@example.com' })
      await followHash(`signin?invite=${inviteToken}`)
    }
    expect(field('auth-password')?.value).toBe('')
    await type(field('auth-password'), 'another password')
    await submit(field('auth-password'))
    expect(auth.signIn.mock.calls.at(-1)?.[0]).toMatchObject({ email: 'sam@example.com' })
    expect(auth.signIn.mock.calls.at(-1)?.[0]).not.toHaveProperty('verificationToken')
  })

  it.each([
    ['/app', '/app#verify'],
    [CONNECT_URL, `${CONNECT_URL}#verify`],
    [`/app#signin?invite=${inviteToken}`, `/app#verify?invite=${inviteToken}`],
  ])(
    'shows inbox instructions for a replacement verification email from %s',
    async (from, callback) => {
      history.replaceState(null, '', from)
      backend.answers['invites:landing'] = () => invitation
      await render()
      const email = invitation.email
      auth.signIn.mockResolvedValueOnce({
        data: { token: null, user: { email, emailVerified: false } },
        error: null,
      })
      await type(field('auth-email'), email)
      await type(field('auth-password'), 'correct password')
      await submit(field('auth-email'))
      expect(auth.signIn).toHaveBeenLastCalledWith(
        expect.objectContaining({ callbackURL: new URL(callback, location.origin).href, email }),
      )
      expect(container.querySelector('h1')?.textContent).toBe('Check your inbox')
      expect(container.textContent).toContain('Verify email')
      expect(container.textContent).toContain('spam folder')
      expect(container.textContent).not.toContain('already have an account')
      expect(container.querySelector('form')).toBeNull()
      expect(auth.getSession).toHaveBeenCalledOnce()
    },
  )

  it.each(['absent', 'inactive', 'unreachable'])(
    'checks the session against the verified address when the invitation is %s',
    async (status) => {
      const invite = status === 'absent' ? '' : `&invite=${inviteToken}`
      history.replaceState(null, '', `/app#verify?token=untrusted${invite}`)
      backend.answers['invites:landing'] = () =>
        status === 'unreachable' ? Promise.reject(new TypeError('Failed to fetch')) : null
      signIn()
      auth.signOutIfHeld.mockClear()
      auth.verifyEmail.mockResolvedValueOnce({
        data: { status: true, user: { email: 'sam@example.com' } },
        error: null,
      })
      await render()
      if (status === 'unreachable') {
        expect(container.textContent).toContain("Couldn't load your invitation")
        expect(planner.initStore).not.toHaveBeenCalled()
        backend.answers['invites:landing'] = () => null
        await act(async () => button('Try again').click())
      }
      expect(container.textContent).toContain('sam@example.com')
      expect(container.textContent).toContain(invitation.email)
      expect(location.href).toBe(`${location.origin}/app`)
      expect(JSON.stringify(history.state)).not.toContain('untrusted')
      expect(JSON.stringify(history.state)).not.toContain('sam@example.com')
      expect(planner.initStore).not.toHaveBeenCalled()
      expect(button('Stay signed in').disabled).toBe(false)
      auth.session = {
        data: { session: { id: 'bo' }, user: { id: 'bo', email: 'bo@example.com' } },
        error: null,
      }
      await act(async () => button('Switch accounts').click())
      expect(auth.signOutIfHeld).not.toHaveBeenCalled()
      expect(container.textContent).toContain('bo@example.com')
      auth.signOutIfHeld.mockImplementationOnce(async () => {
        auth.session = { data: null, error: null }
        return true
      })
      await act(async () => button('Switch accounts').click())
      expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
      expect(field('auth-email')).toMatchObject({ value: 'sam@example.com', readOnly: false })
      expect(button('Sign in').disabled).toBe(true)
      expect(auth.verifyEmail).toHaveBeenCalledOnce()
    },
  )

  async function interruptSwitch() {
    history.replaceState(null, '', `/app#verify?token=replay&invite=${inviteToken}`)
    signIn()
    const invited = { ...invitation, email: 'sam@example.com' }
    backend.answers['invites:landing'] = () => invited
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: true, user: { email: invited.email } },
      error: null,
    })
    await render()
    expect(container.textContent).toContain(invited.email)
    expect(container.textContent).toContain(invitation.email)
    expect(container.textContent).toContain(invited.org_name)
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await act(async () => button('Switch accounts').click())
    expect(container.textContent).toContain("Couldn't load your invitation")
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(field('auth-email')).toBeNull()
    return invited
  }

  it('retries the invitation before switching the verified account and keeps the address fixed', async () => {
    const invited = await interruptSwitch()
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      auth.session = { data: null, error: null }
      return true
    })
    backend.answers['invites:landing'] = () => invited
    await act(async () => button('Try again').click())
    expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Email verified')
    expect(container.textContent).toContain(invited.org_name)
    expect(field('auth-email')).toMatchObject({ value: invited.email, readOnly: true })
  })

  it('keeps the verification error and invitation while the invitation is unreachable', async () => {
    history.replaceState(null, '', `/app#verify?token=expired&invite=${inviteToken}`)
    auth.verifyEmail.mockResolvedValueOnce({ data: null, error: { code: 'TOKEN_EXPIRED' } })
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await render()
    expect(container.textContent).toContain("Couldn't load your invitation")
    expect(field('auth-email')).toBeNull()
    backend.answers['invites:landing'] = () => invitation
    await act(async () => button('Try again').click())
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('expired')
    expect(container.textContent).toContain(invitation.org_name)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
  })

  it('does not apply an interrupted switch to a new session on retry', async () => {
    const invited = await interruptSwitch()
    auth.session = {
      data: { session: { id: 'bo' }, user: { id: 'bo', email: 'bo@example.com' } },
      error: null,
    }
    await act(async () => button('Try again').click())
    backend.answers['invites:landing'] = () => invited
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain('bo@example.com')
    expect(container.textContent).toContain(invited.email)
    expect(button('Switch accounts').dataset.variant).toBe('primary')
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
  })

  it.each([
    ['TOKEN_EXPIRED', 'expired'],
    ['BANNED_USER', 'banned'],
  ])('explains %s without opening the signed-in account until asked', async (code, message) => {
    history.replaceState(null, '', '/app#verify?token=untrusted')
    signIn()
    auth.signOutIfHeld.mockClear()
    auth.verifyEmail.mockResolvedValueOnce({ data: null, error: { code } })
    await render()
    expect(container.textContent).toContain(message)
    expect(container.textContent).not.toContain('Verify your email address')
    expect(container.textContent).not.toContain('Sign in to get a new link')
    expect(button('Stay signed in').dataset.variant).toBe('primary')
    expect(button('Switch accounts').disabled).toBe(false)
    expect(container.textContent).not.toContain('connection')
    expect(container.textContent).toContain(invitation.email)
    expect(planner.initStore).not.toHaveBeenCalled()
    await act(async () => button('Stay signed in').click())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(invitation.email)
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
  })

  it.each([
    ['without an invitation', ''],
    ['with a matching invitation', invitation.email],
    ['with a different invitation', 'sam@example.com'],
  ])(
    'asks before opening the current workspace for an unidentified replay %s',
    async (_, email) => {
      const invite = email ? `&invite=${inviteToken}` : ''
      history.replaceState(null, '', `/app#verify?token=replay${invite}`)
      backend.answers['invites:landing'] = () => ({ ...invitation, email })
      signIn()
      auth.verifyEmail.mockResolvedValueOnce({ data: { status: true, user: null }, error: null })
      await render()
      expect(container.textContent).toContain('verified')
      expect(button('Stay signed in').dataset.variant).toBe('primary')
      expect(button('Switch accounts').disabled).toBe(false)
      expect(planner.initStore).not.toHaveBeenCalled()
    },
  )

  it('opens the matching account on a replay identified by the server', async () => {
    history.replaceState(null, '', '/app#verify?token=replay&email=other@example.com')
    signIn()
    auth.verifyEmail.mockResolvedValueOnce({
      data: { status: true, user: { email: invitation.email } },
      error: null,
    })
    await render()
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(invitation.email)
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })

  it.each(['TOKEN_EXPIRED', 'INVALID_TOKEN'])(
    'sends a fresh link to an unverified login after a legacy %s return',
    async (code) => {
      history.replaceState(null, '', `/app?error=${code}`)
      signIn(false)
      auth.sendVerificationEmail.mockClear()
      await render()
      expect(container.textContent).toContain('Verify your email address')
      expect(auth.sendVerificationEmail).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ email: invitation.email, callbackURL: `${location.origin}/app` }),
      )
      await act(async () => button('Resend verification email').click())
      expect(auth.sendVerificationEmail).toHaveBeenCalledTimes(2)
    },
  )

  it('asks before opening an existing workspace on a legacy expired link', async () => {
    history.replaceState(null, '', '/app?error=INVALID_TOKEN')
    signIn(false)
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    auth.sendVerificationEmail.mockClear()
    await render()
    expect(container.querySelector('main')).toBeNull()
    expect(button('Stay signed in').dataset.variant).toBe('primary')
    expect(auth.sendVerificationEmail).not.toHaveBeenCalled()
    await act(async () => button('Stay signed in').click())
    expect(container.querySelector('main')?.textContent).toBe('Project board')
  })

  it.each(['/app', CONNECT_URL])('replaces signup with inbox instructions for %s', async (path) => {
    history.replaceState(null, '', `${path}#signup`)
    await render()
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    expect(container.querySelector('h1')?.textContent).toBe('Check your inbox')
    expect(container.textContent).toContain('ada@example.com')
    expect(container.textContent).toContain('spam folder')
    expect(container.textContent).toContain('Verify email')
    expect(container.textContent).toContain('another browser')
    expect(container.textContent).toContain('already have an account')
    expect(container.querySelector('form, input, button')).toBeNull()
    expect(auth.signUp).toHaveBeenLastCalledWith(
      expect.objectContaining({ callbackURL: new URL(`${path}#verify`, location.origin).href }),
    )
  })

  it('verifies once before reading the session and opens the account that the browser proved', async () => {
    history.replaceState(null, '', `/app#verify?token=example%2Btoken&invite=${inviteToken}`)
    backend.answers['invites:landing'] = () => invitation
    backend.answers['identity:companyOrganizationStatus'] = () => 'match'
    auth.verifyEmail.mockImplementationOnce(async () => {
      expect(location.hash).toBe('')
      signIn()
      return { data: { status: true, user: { email: invitation.email } }, error: null }
    })
    await renderStrict()
    expect(auth.verifyEmail).toHaveBeenCalledExactlyOnceWith({
      query: { token: 'example+token' },
      fetchOptions: { signal: expect.any(AbortSignal) },
    })
    expect(container.textContent).toContain('Your company already uses Qivo')
    expect(container.textContent).not.toContain('Sign in to continue')
    expect(field('auth-password')).toBeNull()
  })

  it('opens the invited sign-in form after verification in a browser with no session', async () => {
    backend.answers['invites:landing'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await render()
    await followHash(`verify?token=verify-token&invite=${inviteToken}`)
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(location.hash).toBe('')
    backend.answers['invites:landing'] = () => invitation
    await act(async () => button('Try again').click())
    expect(auth.verifyEmail).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Email verified')
    expect(container.querySelector('h1')?.textContent).toContain(invitation.org_name)
    expect(field('auth-email')).toMatchObject({ value: invitation.email, readOnly: true })
    expect(button('Sign in').disabled).toBe(true)
  })

  it('keeps a signed connection request and offers recovery for an expired verification link', async () => {
    history.replaceState(null, '', `${CONNECT_URL}#verify?token=expired`)
    auth.verifyEmail.mockResolvedValueOnce({ data: null, error: { code: 'TOKEN_EXPIRED' } })
    await render()
    expect(location.href).toBe(CONNECT_URL)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('new link')
    expect(button('Sign in').disabled).toBe(true)
  })
})

/* A password sign-in or a new account whose request fails on the network
   leaves every control usable, since the one-at-a-time rule holds the
   provider buttons while the form signs in. */
describe('a password request that gets no answer', () => {
  const sayNoAnswer = async () => {
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Check your connection, then try again.',
      ),
    )
    expect(container.querySelector<HTMLButtonElement>('[data-oauth-google]')?.disabled).toBe(false)
  }

  it.each([
    { form: 'a sign-in', call: auth.signIn, signUp: false, label: 'Sign in' },
    { form: 'a new account', call: auth.signUp, signUp: true, label: 'Create account' },
  ])(
    'says so for $form when the request fails, and frees every control',
    async ({ call, signUp, label }) => {
      call.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await render()
      await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
      if (signUp) await press('[data-auth-toggle]')
      await type(field('auth-email'), 'ada@example.com')
      await type(field('auth-password'), 'correct horse')
      await submit(field('auth-email'))
      await sayNoAnswer()
      expect(button(label).disabled).toBe(false)
    },
  )

  it('ends on the card when the session read after a sign-in does not finish within 15 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    auth.signIn.mockResolvedValueOnce({
      data: { user: { email: 'ada@example.com', emailVerified: true } },
      error: null,
    })
    // the first read, as the screen opens, finds no session
    auth.getSession
      .mockImplementationOnce(async () => auth.session)
      .mockReturnValueOnce(new Promise(() => {}))
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(container.textContent).toContain('Check your connection, then try again.')
  })

  it('says so when a sign-in does not finish within 15 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    auth.signIn.mockReturnValueOnce(new Promise(() => {}))
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    await sayNoAnswer()
  })
})

/* The reset and verification forms share the busy state with the sign-in
   controls, so a request that gets no answer must free it. */
describe('a reset or verification request that gets no answer', () => {
  const openForgot = async () => {
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-auth-forgot]')
    await type(field('reset-email'), 'ada@example.com')
  }

  it.each([
    {
      request: 'for a reset link',
      fail: () => auth.requestPasswordReset.mockRejectedValueOnce(new TypeError('Failed to fetch')),
      open: openForgot,
      send: () => submit(field('reset-email')),
      label: 'Send reset link',
    },
    {
      request: 'that sets a new password',
      fail: () => auth.resetPassword.mockRejectedValueOnce(new TypeError('Failed to fetch')),
      open: async () => {
        history.replaceState(null, '', '/app?reset=1&token=reset-token')
        await render()
        await vi.waitFor(() => expect(field('new-password')).not.toBeNull())
        await type(field('new-password'), 'a new horse')
      },
      send: () => submit(field('new-password')),
      label: 'Set new password',
    },
    {
      request: 'that sends the verification email again',
      // the screen sends one by itself on arrival
      fail: () =>
        auth.sendVerificationEmail
          .mockResolvedValueOnce({ error: null })
          .mockRejectedValueOnce(new TypeError('Failed to fetch')),
      open: async () => {
        signIn(false)
        await render()
        await vi.waitFor(() => button('Resend verification email'))
      },
      send: async () => act(async () => button('Resend verification email').click()),
      label: 'Resend verification email',
    },
  ])('$request says so and frees the form', async ({ fail, open, send, label }) => {
    fail()
    await open()
    await send()
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Check your connection, then try again.',
      ),
    )
    expect(button(label).disabled).toBe(false)
  })

  /* A form the person left keeps no hold on the screen they went to. */
  it.each([
    {
      request: 'for a reset link',
      pending: () => auth.requestPasswordReset.mockReturnValueOnce(new Promise(() => {})),
      open: openForgot,
      send: () => submit(field('reset-email')),
    },
    {
      request: 'that sets a new password',
      pending: () => auth.resetPassword.mockReturnValueOnce(new Promise(() => {})),
      open: async () => {
        history.replaceState(null, '', '/app?reset=1&token=reset-token')
        await render()
        await vi.waitFor(() => expect(field('new-password')).not.toBeNull())
        await type(field('new-password'), 'a new horse')
      },
      send: () => submit(field('new-password')),
    },
  ])(
    '$request changes nothing on the sign-in form the person went back to',
    async ({ pending, open, send }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      pending()
      await open()
      await send()
      await act(async () => button('Back to sign in').click())
      expect(field('auth-email')).not.toBeNull()
      expect(button('Create an account').disabled).toBe(false)
      await act(async () => vi.advanceTimersByTimeAsync(15_000))
      expect(container.querySelector('[role="alert"]')).toBeNull()
    },
  )

  it('sends one verification email at a time, also while the one on arrival runs', async () => {
    let sent!: (answer: object) => void
    auth.sendVerificationEmail.mockReturnValueOnce(
      new Promise((resolve) => {
        sent = resolve
      }),
    )
    signIn(false)
    await render()
    const resend = await vi.waitFor(() => button('Sending…'))
    expect(resend.disabled).toBe(true)
    await act(async () => sent({ error: null }))
    expect(button('Resend verification email').disabled).toBe(false)
    expect(container.textContent).toContain(
      'Verification email sent. Check your inbox and spam folder.',
    )
  })

  it('for a reset link says so when it does not finish within 15 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    auth.requestPasswordReset.mockReturnValueOnce(new Promise(() => {}))
    await openForgot()
    await submit(field('reset-email'))
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Check your connection, then try again.',
    )
    expect(button('Send reset link').disabled).toBe(false)
  })
})

/* The sign-in card links the terms and the privacy notice in every mode.
   Creating an account and creating an organization each say, beside their
   button, that the terms apply. */
describe('the terms and the privacy notice', () => {
  const said = (selector: string) => container.querySelector(selector)?.textContent
  const linked = () =>
    [...container.querySelectorAll('[data-legal-links] a')].map((a) => a.textContent)

  it('are named beside Sign in and Create account, and linked on the other screens', async () => {
    // an address without #signup opens the card on sign-in
    history.replaceState(null, '', '/app')
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    const sentence =
      'The Terms of service apply when you use Qivo. The Privacy notice says how we use personal data.'
    expect(said('[data-auth-terms]')).toBe(sentence)
    await press('[data-auth-toggle]')
    expect(said('[data-auth-terms]')).toBe(sentence)
    await press('[data-auth-toggle]')
    await press('[data-auth-forgot]')
    expect(said('[data-auth-terms]')).toBeUndefined()
    expect(linked()).toEqual(['Terms of service', 'Privacy notice'])
  })

  it('are accepted for the organization beside Create organization', async () => {
    signIn()
    await render()
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    expect(said('[data-org-terms]')).toBe(
      'By creating an organization you accept the Terms of service on its behalf.',
    )
  })
})

describe('a login with no seat', () => {
  const heading = () => container.querySelector('[data-seats-deleting]')
  const buttonNamed = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === name)

  it('says why a login whose organization is being deleted has no seat, and keeps the form', async () => {
    signIn()
    planner.seatless.mockReturnValue({ deleting: true, create: 'now' })
    await render()
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    expect(backend.calls.some((c) => c.name === 'identity:companyOrganizationStatus')).toBe(false)
    expect(heading()?.textContent).toBe('This organization is being deleted')
    expect(container.textContent).toContain(
      'You no longer have access to it. You can create a new organization.',
    )
    expect(container.textContent).not.toContain('Invited to an existing organization?')
  })

  it('offers no new organization while the deletion still holds the home seat, and checks again', async () => {
    signIn()
    planner.seatless.mockReturnValue({ deleting: true, create: 'after_deletion' })
    await render()
    await vi.waitFor(() => expect(heading()).not.toBeNull())
    expect(container.textContent).toContain(
      'You can create a new organization once the deletion has removed you from it.',
    )
    expect(field('organization-name')).toBeNull()
    expect(buttonNamed('Create organization')).toBeUndefined()
    // the screen does not follow the deletion, so Check again reloads
    expect(document.activeElement).toBe(buttonNamed('Check again'))
    const reload = stubLocation()
    await act(async () => buttonNamed('Check again')?.click())
    expect(reload).toHaveBeenCalledOnce()
  })

  /* Outside the demo, which never shows this screen, `blocked` beside a
     deletion means another organization deactivated the login's member
     seat, so the screen says that too. */
  it('tells a login whose member seat another organization deactivated so, and checks again', async () => {
    signIn()
    planner.seatless.mockReturnValue({ deleting: true, create: 'blocked' })
    await render()
    await vi.waitFor(() => expect(heading()).not.toBeNull())
    expect(container.textContent).toContain(
      'You no longer have access to it. Another organization has deactivated your account. An admin there can reactivate it, or remove you so you can create your own organization.',
    )
    expect(container.textContent).not.toContain('create a new organization')
    expect(field('organization-name')).toBeNull()
    expect(document.activeElement).toBe(buttonNamed('Check again'))
    expect(buttonNamed('Use another account')).toBeDefined()
  })

  it('tells a deactivated member so, with no form and no word of a deletion, and checks again', async () => {
    signIn()
    planner.seatless.mockReturnValue({ deleting: false, create: 'blocked' })
    await render()
    const title = () => container.querySelector('[data-seatless="deactivated"]')
    await vi.waitFor(() => expect(title()).not.toBeNull())
    expect(title()?.textContent).toBe('You no longer have access')
    expect(container.textContent).toContain(
      'Your organization has deactivated your account. An admin there can reactivate it, or remove you so you can create your own organization.',
    )
    expect(heading()).toBeNull()
    expect(container.textContent).not.toContain('being deleted')
    expect(container.textContent).not.toContain('Invited to an existing organization?')
    expect(field('organization-name')).toBeNull()
    expect(buttonNamed('Create organization')).toBeUndefined()
    expect(buttonNamed('Use another account')).toBeDefined()
    // an admin's reactivation or removal reaches the screen only by a reload,
    // which the desktop app does not offer by itself
    expect(document.activeElement).toBe(buttonNamed('Check again'))
    const reload = stubLocation()
    await act(async () => buttonNamed('Check again')?.click())
    expect(reload).toHaveBeenCalledOnce()
  })

  it.each([
    { screen: 'the organization form', seatless: null },
    {
      screen: 'a deactivated member',
      seatless: { deleting: false, create: 'blocked' } as Seatless,
    },
  ])('names the signed-in address on $screen', async ({ seatless }) => {
    signIn()
    planner.seatless.mockReturnValue(seatless)
    await render()
    await vi.waitFor(() => expect(buttonNamed('Use another account')).toBeDefined())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe('ada@example.com')
  })

  /* Another tab can sign in as someone else while the card is open, and
     Create organization would then act as that login. */
  it('names the login that Try again found after the workspace failed to load', async () => {
    signIn()
    planner.initStore.mockRejectedValueOnce(new Error('Server Error'))
    await render()
    await vi.waitFor(() => expect(container.textContent).toContain("Couldn't load your workspace"))
    auth.session = {
      data: { session: {}, user: { email: 'bo@example.com', emailVerified: true } },
      error: null,
    }
    await act(async () => buttonNamed('Try again')?.click())
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe('bo@example.com')
  })

  it('offers no Check again where the form is', async () => {
    signIn()
    await render()
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    expect(buttonNamed('Check again')).toBeUndefined()
  })
})

describe('when the company already uses Qivo', () => {
  const warning = 'Your company already uses Qivo'
  const check = 'identity:companyOrganizationStatus'

  beforeEach(() => {
    signIn()
    backend.answers[check] = () => 'match'
  })

  function expectOnlySignedInAddress(email: string) {
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe(email)
    expect(container.textContent?.replace(email, '')).not.toMatch(/ada|@|example\.com|\d/i)
  }

  it('shows only the signed-in address and opens the usual form without creating or charging', async () => {
    backend.answers['billing:newOrganizationPrice'] = () => ({
      seat_price_cents: 100,
      currency: 'usd',
      minimum_seats: 5,
    })
    await render()
    expect(container.textContent).toContain(warning)
    expect(container.textContent).toContain(
      'To join your company’s organization, ask your Qivo admin to invite you.',
    )
    expect(container.textContent).toContain(
      'If you continue, you’ll create a separate organization with its own projects, users and subscription.',
    )
    expectOnlySignedInAddress('ada@example.com')
    expect(field('organization-name')).toBeNull()
    expect(backend.calls).toContainEqual({ name: check, args: {} })
    await act(async () => button('Create a separate organization').click())
    expect(container.querySelector('[data-signed-in-address]')?.textContent).toBe('ada@example.com')
    expect(field('organization-name')?.value).toBe('')
    expect(button('Continue to payment').disabled).toBe(true)
    expect(backend.calls.some((c) => c.name === 'identity:createOrganization')).toBe(false)
    expect(backend.calls.some((c) => c.name === 'billingActions:checkout')).toBe(false)
  })

  it('reports an empty invitation check and opens the workspace when an invitation arrives', async () => {
    await render()
    await act(async () => button('Check for invitation').click())
    expect(container.querySelector('[role="status"]')?.textContent).toContain('No invitation found')
    expect(planner.initStore).toHaveBeenCalledTimes(2)
    planner.initStore.mockImplementationOnce(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    backend.calls = []
    await act(async () => button('Check for invitation').click())
    expect(container.querySelector('main')?.textContent).toBe('Project board')
    expect(backend.calls.some((c) => c.name === check)).toBe(false)
  })

  it('helps a former guest recheck access without asking for a duplicate invitation', async () => {
    backend.answers[check] = () => 'returningGuest'
    await render()
    expect(container.textContent).toContain(warning)
    expect(container.textContent).toContain('ask your Qivo admin to reactivate your access')
    expectOnlySignedInAddress('ada@example.com')
    await act(async () => button('Check for invitation').click())
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'No access yet. Check again after your admin invites you or restores your access.',
    )
    expect(field('organization-name')).toBeNull()
  })

  it('claims an invitation that arrived between the first claim and the company check', async () => {
    await render()
    backend.answers[check] = () => 'refresh'
    planner.initStore
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (onAuthenticated) => {
        onAuthenticated?.('ada')
        return true
      })
    await act(async () => button('Check for invitation').click())
    expect(container.querySelector('main')?.textContent).toBe('Project board')
    expect(backend.calls.some((c) => c.name === 'billing:newOrganizationPrice')).toBe(false)
  })

  it('offers a retry if the new membership still cannot be loaded', async () => {
    backend.answers[check] = () => 'refresh'
    await render()
    expect(container.textContent).toContain("Couldn't load your workspace")
    expect(planner.initStore).toHaveBeenCalledTimes(2)
    expect(field('organization-name')).toBeNull()
  })

  it('requires an explicit choice after an incomplete company check without claiming a match', async () => {
    backend.answers[check] = () => 'incomplete'
    await render()
    expect(container.textContent).toContain('We couldn’t check whether your company uses Qivo')
    expectOnlySignedInAddress('ada@example.com')
    expect(container.textContent).toContain(
      'If your company uses Qivo, ask its admin to invite you.',
    )
    expect(container.textContent).not.toContain(warning)
    expect(field('organization-name')).toBeNull()
    await act(async () => button('Check for invitation').click())
    expect(container.querySelector('[role="status"]')?.textContent).toBe('No invitation found.')
    await act(async () => button('Create a separate organization').click())
    expect(field('organization-name')?.value).toBe('')
  })

  it('does not apply the choice to create separately to another login in the browser', async () => {
    await render()
    auth.session = {
      data: { session: {}, user: { id: 'bo', email: 'bo@example.com', emailVerified: true } },
      error: null,
    }
    await act(async () => button('Create a separate organization').click())
    expect(container.textContent).toContain(warning)
    expectOnlySignedInAddress('bo@example.com')
    expect(field('organization-name')).toBeNull()
    const reload = stubLocation()
    await act(async () => button('Use another account').click())
    expect(reload).toHaveBeenCalledOnce()
  })

  it('offers a retry instead of creation after a timeout and ignores the late answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let answer!: (result: 'none') => void
    backend.answers[check] = () =>
      new Promise((resolve) => {
        answer = resolve
      })
    await render()
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(container.textContent).toContain("Couldn't load your workspace")
    expect(field('organization-name')).toBeNull()
    backend.answers[check] = () => 'match'
    await act(async () => button('Try again').click())
    expect(container.textContent).toContain(warning)
    await act(async () => answer('none'))
    expect(container.textContent).toContain(warning)
    expect(field('organization-name')).toBeNull()
  })
})

/* Creating an organization that needs a subscription goes straight to
   checkout, and lands on Billing whenever checkout does not open. Without
   billing the form and its result are as they always were. */
describe('creating an organization', () => {
  const CHECKOUT = 'https://sandbox.polar.sh/checkout/session'
  const priceLine = () => container.querySelector('[data-org-price]')?.textContent
  const buttonNamed = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === name)

  /* Billing is on with a connected default plan, and a created
     organization needs a subscription. */
  function billingOn() {
    backend.answers['billing:newOrganizationPrice'] = () => ({
      seat_price_cents: 100,
      currency: 'usd',
      minimum_seats: 5,
    })
    backend.answers['billing:status'] = () => ({ enabled: true, writable: false })
    backend.answers['identity:createOrganization'] = () => 'org-new'
    backend.answers['billingActions:checkout'] = () => ({ url: CHECKOUT, slug: 'acme' })
  }

  // the boot after the create finds the new organization's seat
  function seatAfterCreate() {
    planner.initStore.mockImplementationOnce(async () => null).mockImplementation(async () => true)
  }

  async function create() {
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    await type(field('organization-name'), 'Acme')
    await submit(field('organization-name'))
  }

  const checkouts = () => backend.calls.filter((c) => c.name === 'billingActions:checkout')

  it('requires accepting guest access for earlier invitations before creating and paying', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    signIn()
    billingOn()
    planner.seatless.mockReturnValue({ deleting: false, create: 'confirm_guest' })
    backend.answers['identity:requiredSignIns'] = () => [{ ...invitation, method: 'google' }]
    backend.answers['identity:companyOrganizationStatus'] = () => 'match'
    await render()
    expect(button('Sign in with Google').disabled).toBe(false)
    await act(async () => button('Create a separate organization').click())
    expect(container.textContent).toContain('Your company already uses Qivo')
    await act(async () => button('Create a separate organization').click())
    expect(container.textContent).toContain('Create your organization')
    expect(container.textContent).not.toContain('deactivated')
    expect(container.textContent).toContain(
      'you’ll join as a guest when you accept an earlier invitation, even if you were invited as an admin',
    )
    expect(priceLine()).toContain('5-user minimum')
    await type(field('organization-name'), 'Studio')
    expect(button('Continue to payment').disabled).toBe(true)
    await submit(field('organization-name'))
    expect(backend.calls.some((c) => c.name === 'identity:createOrganization')).toBe(false)
    await press('[role="checkbox"]')
    expect(button('Continue to payment').disabled).toBe(false)
    stubLocation()
    await submit(field('organization-name'))
    expect(backend.calls).toContainEqual({
      name: 'identity:createOrganization',
      args: { name: 'Studio', accept_guest: true },
    })
    expect(assign).toHaveBeenCalledWith(CHECKOUT)
  })

  it('with billing on names the price and sends the browser to checkout without opening the workspace', async () => {
    signIn()
    billingOn()
    await render()
    await vi.waitFor(() => expect(buttonNamed('Continue to payment')).toBeDefined())
    expect(priceLine()).toBe(
      '$1 per user/month, with a 5-user minimum. Pay by card through Polar. Applicable taxes are shown at checkout.',
    )
    stubLocation()
    // the page's address as the browser leaves it, which Back loads anew
    let leftFrom = ''
    assign.mockImplementation(() => {
      leftFrom = document.location.pathname
    })
    await create()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(CHECKOUT))
    expect(checkouts()).toEqual([{ name: 'billingActions:checkout', args: { org_id: 'org-new' } }])
    expect(leftFrom).toBe('/app/acme/settings/org-billing')
    // the form waits for the page to leave, and the workspace never boots
    expect(buttonNamed('Opening payment…')?.disabled).toBe(true)
    expect(planner.initStore).toHaveBeenCalledOnce()
  })

  it('opens no checkout and no workspace when Use another account was pressed while payment opens', async () => {
    signIn()
    billingOn()
    let answer!: (opened: object) => void
    backend.answers['billingActions:checkout'] = () =>
      new Promise((resolve) => {
        answer = resolve
      })
    // the sign-out is still under way when the checkout answers
    auth.signOut.mockReturnValueOnce(new Promise(() => {}))
    seatAfterCreate()
    await render()
    stubLocation()
    await create()
    await vi.waitFor(() => expect(buttonNamed('Opening payment…')).toBeDefined())
    await act(async () => buttonNamed('Use another account')?.click())
    await act(async () => answer({ url: CHECKOUT, slug: 'acme' }))
    expect(checkouts()).toHaveLength(1)
    expect(buttonNamed('Signing out…')).toBeDefined()
    expect(assign).not.toHaveBeenCalled()
    expect(planner.initStore).toHaveBeenCalledOnce()
    expect(document.location.pathname).toBe('/app')
  })

  it('opens Billing, which asks to check the connection, when checkout does not answer within 15 seconds, also with no billing status', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    signIn()
    billingOn()
    backend.answers['billingActions:checkout'] = () => new Promise(() => {})
    // the connection that dropped answers no other read either
    backend.answers['billing:status'] = () => new Promise(() => {})
    seatAfterCreate()
    await render()
    await create()
    await vi.waitFor(() => expect(buttonNamed('Opening payment…')).toBeDefined())
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    await vi.waitFor(() => expect(location.pathname).toBe('/app/acme/settings/org-billing'))
    expect(checkoutFailure('org-new')).toBe('Check your connection, then try again.')
  })

  it('with a price opens checkout without waiting for the billing status', async () => {
    signIn()
    billingOn()
    backend.answers['billing:status'] = () => new Promise(() => {})
    seatAfterCreate()
    await render()
    stubLocation()
    await create()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(CHECKOUT))
  })

  it.each([
    {
      failure: 'a refusal of Qivo’s own',
      thrown: new ConvexError({
        code: 'rule',
        message: 'This plan is not connected to checkout yet.',
      }),
      said: 'This plan is not connected to checkout yet.',
    },
    {
      failure: 'Polar failing',
      thrown: new Error('[CONVEX A(billingActions:checkout)] Server Error'),
      said: 'Try again in a moment.',
    },
  ])(
    'opens Billing, which says why, when checkout fails with $failure',
    async ({ thrown, said }) => {
      signIn()
      billingOn()
      backend.answers['billingActions:checkout'] = () => {
        throw thrown
      }
      seatAfterCreate()
      await render()
      await create()
      await vi.waitFor(() => expect(location.pathname).toBe('/app/acme/settings/org-billing'))
      expect(container.querySelector('[data-workspace-loading]')).not.toBeNull()
      expect(checkoutFailure('org-new')).toBe(said)
    },
  )

  it('opens Billing after Try again when the workspace did not load once checkout had failed', async () => {
    signIn()
    billingOn()
    backend.answers['billingActions:checkout'] = () => {
      throw new Error('[CONVEX A(billingActions:checkout)] Server Error')
    }
    // no seat at the boot, no answer to the load after the failed checkout,
    // and the new organization's seat for the load that Try again starts
    planner.initStore
      .mockImplementationOnce(async () => null)
      .mockRejectedValueOnce(new Error('Server Error'))
      .mockImplementation(async () => true)
    await render()
    await create()
    await vi.waitFor(() => expect(container.textContent).toContain("Couldn't load your workspace"))
    expect(location.pathname).toBe('/app')
    await act(async () => buttonNamed('Try again')?.click())
    await vi.waitFor(() => expect(location.pathname).toBe('/app/acme/settings/org-billing'))
    expect(checkoutFailure('org-new')).toBe('Try again in a moment.')
  })

  it.each([
    {
      how: 'is shown again after Back',
      leave: () =>
        act(async () =>
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
        ),
    },
    {
      how: 'is still here 20 seconds later',
      leave: () => act(async () => vi.advanceTimersByTimeAsync(20_000)),
    },
  ])('opens Billing when the page that left for checkout $how', async ({ leave }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    signIn()
    billingOn()
    seatAfterCreate()
    await render()
    stubLocation()
    await create()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(CHECKOUT))
    expect(buttonNamed('Opening payment…')).toBeDefined()
    expect(planner.initStore).toHaveBeenCalledOnce()
    await leave()
    await vi.waitFor(() => expect(planner.initStore).toHaveBeenCalledTimes(2))
    expect(container.querySelector('[data-workspace-loading]')).not.toBeNull()
    expect(document.location.pathname).toBe('/app/acme/settings/org-billing')
  })

  it('in the desktop app opens the workspace once checkout went to the system browser', async () => {
    vi.stubGlobal('qivoDesktop', {})
    signIn()
    billingOn()
    seatAfterCreate()
    await render()
    stubLocation()
    await create()
    await vi.waitFor(() => expect(planner.initStore).toHaveBeenCalledTimes(2))
    expect(assign).toHaveBeenCalledWith(CHECKOUT)
    await vi.waitFor(() =>
      expect(container.querySelector('[data-workspace-loading]')).not.toBeNull(),
    )
    // the workspace, not Billing
    expect(document.location.pathname).toBe('/app')
  })

  it('with billing off keeps the form and opens the workspace, as before', async () => {
    signIn()
    backend.answers['billing:newOrganizationPrice'] = () => null
    backend.answers['billing:status'] = () => ({ enabled: false, writable: true })
    backend.answers['identity:createOrganization'] = () => 'org-new'
    seatAfterCreate()
    await render()
    await vi.waitFor(() => expect(buttonNamed('Create organization')).toBeDefined())
    expect(priceLine()).toBeUndefined()
    await create()
    expect(backend.calls).toContainEqual({
      name: 'identity:createOrganization',
      args: { name: 'Acme' },
    })
    await vi.waitFor(() =>
      expect(container.querySelector('[data-workspace-loading]')).not.toBeNull(),
    )
    expect(planner.initStore).toHaveBeenCalledTimes(2)
    expect(location.pathname).toBe('/app')
    expect(checkouts()).toEqual([])
  })
})

/* Polar's success address carries ?checkout=complete. The gate keeps it for
   the workspace's banner and takes it off the address, so a reload does
   not confirm the payment again. */
describe('the return from a finished checkout', () => {
  it('is kept for the organization it names and taken off the address', async () => {
    history.replaceState(null, '', '/app/acme?checkout=complete')
    await render()
    await vi.waitFor(() => expect(location.search).toBe(''))
    expect(location.pathname).toBe('/app/acme')
    expect(returnedFromCheckout('acme')).toBe(true)
    expect(returnedFromCheckout('other')).toBe(false)
  })
})

/* The boot reads the task its address names with the first parts
   (store/liveParts.ts `address`), so the gate passes that task to the
   store, and none for an address that names no organization. */
describe('the boot on a task address', () => {
  it('passes the store the task the address names under its organization', async () => {
    stubLocation('http://localhost:3000/app/northstar/tasks/qn-7')
    planner.initStore.mockClear()
    signIn()
    await render()
    await vi.waitFor(() => expect(planner.initStore).toHaveBeenCalled())
    expect(planner.initStore.mock.lastCall?.[2]).toEqual({
      address: { slug: 'northstar', ref: 'QN-7' },
    })
  })

  it('passes no task for an address under ~', async () => {
    stubLocation('http://localhost:3000/app/~/tasks/7')
    planner.initStore.mockClear()
    signIn()
    await render()
    await vi.waitFor(() => expect(planner.initStore).toHaveBeenCalled())
    expect(planner.initStore.mock.lastCall?.[2]?.address).toBeUndefined()
  })
})

/* A Google or Microsoft sign-in returns with a one-time token that only the
   browser that started it redeems (lib/providerSignIn.ts). */
describe('a provider sign-in', () => {
  const task = '/app/north-star/tasks/qn-7'
  const myViewTask = '/app/north-star/board/mine/tasks/qn-7'
  const preferences = '/app/~/settings/account-notifications'
  it.each([
    { where: 'a browser', from: '/app', back: '/app' },
    {
      where: 'a browser on a notification task link',
      from: `${task}?next=https://example.com&ott=old#private`,
      back: task,
    },
    {
      where: 'a browser on a notification preferences link',
      from: preferences,
      back: preferences,
      provider: 'azure',
    },
    {
      where: 'a browser on My view in Board',
      from: '/app/my/board?next=https://example.com#private',
      back: '/app/my/board',
    },
    {
      where: 'a browser on My view in Overview',
      from: '/app/my/overview',
      back: '/app/my/overview',
      provider: 'azure',
    },
    {
      where: 'a browser on My view in Roadmap',
      from: '/app/my/roadmap',
      back: '/app/my/roadmap',
    },
    {
      where: 'a browser on an old My view bookmark',
      from: '/app/~/board/mine',
      back: '/app/my/board',
    },
    {
      where: 'a browser on an old My view bookmark under an organization',
      from: '/app/North-Star/split/mine?next=https://example.com#private',
      back: '/app/my/roadmap',
    },
    {
      where: 'a browser on a task over My view',
      from: '/app/North-Star/board/mine/tasks/qn-7?next=https://example.com#private',
      back: myViewTask,
      provider: 'azure',
    },
    {
      where: 'a browser on a My view bookmark without a view name',
      from: '/app/~/mine',
      back: '/app/~/mine',
    },
    {
      where: 'a browser on an old My view hash link',
      from: '/app#/board/mine',
      back: '/app/my/board',
    },
    {
      where: 'a browser on an old hash link to a task over My view',
      from: '/app#/o/north-star/roadmap/mine/tasks/qn-7',
      back: '/app/north-star/roadmap/mine/tasks/qn-7',
    },
    {
      where: 'My view with an invalid organization',
      from: '/app/north--star/board/mine/tasks/qn-7',
      back: '/app',
    },
    {
      where: 'My view with an invalid task',
      from: '/app/north-star/board/mine/tasks/qn-0',
      back: '/app',
    },
    { where: 'a longer path after a task over My view', from: `${myViewTask}/more`, back: '/app' },
    { where: 'a task outside My view', from: '/app/north-star/board/tasks/qn-7', back: '/app' },
    { where: 'a project hash link', from: '/app#/board/p/7', back: '/app' },
    { where: 'an invalid organization', from: '/app/north--star/tasks/qn-7', back: '/app' },
    { where: 'an invalid task', from: '/app/north-star/tasks/qn-0', back: '/app' },
    { where: 'a different route', from: `${task}/more`, back: '/app' },
    { where: 'the sign-up form', from: `${task}#signup`, back: '/app' },
    {
      where: 'the desktop app',
      from: task,
      shell: 'http://localhost:3000/app?desktop_auth=shell-state',
    },
  ])(
    'started in $where returns to an address that it redeems',
    async ({ from, back, provider = 'google', shell }) => {
      history.replaceState(null, '', from)
      if (shell)
        vi.stubGlobal('qivoDesktop', {
          auth: { beginOAuth: async () => ({ callbackURL: shell }), openOAuth: async () => true },
        })
      auth.social.mockClear()
      await render()
      await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
      await press(`[data-oauth-${provider}]`)
      await vi.waitFor(() => expect(auth.social).toHaveBeenCalledOnce())
      const [sent] = auth.social.mock.lastCall
      expect(sent.errorCallbackURL).toBe(sent.callbackURL)
      const carried = new URL(sent.callbackURL).searchParams.get(SIGN_IN_PARAM)
      if (shell) expect(sent.callbackURL).toBe(shell)
      else expect(sent.callbackURL).toBe(`http://localhost:3000${back}?${SIGN_IN_PARAM}=${carried}`)
      expect(claimProviderReturn(carried)).toBe('ours')
    },
  )

  /* A failed return then ends signed out, never in a login that the browser
     held before. */
  it('ends the session the browser holds before it starts', async () => {
    const order: string[] = []
    auth.signOutIfHeld.mockImplementationOnce(async () => {
      order.push('sign-out')
      return true
    })
    auth.social.mockImplementationOnce(async () => {
      order.push('provider')
      return { data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null }
    })
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(order).toEqual(['sign-out', 'provider']))
  })

  it('starts nothing while a session token is still stored after the sign-out, and says it failed', async () => {
    auth.signOutIfHeld.mockResolvedValueOnce(false)
    auth.social.mockClear()
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Sign-in failed. Try again.',
      ),
    )
    expect(auth.social).not.toHaveBeenCalled()
    expect(container.querySelector<HTMLButtonElement>('[data-oauth-google]')?.disabled).toBe(false)
  })

  /* The desktop shell drops a return that comes after its 10 minutes and
     tells the window nothing. */
  it('whose request for the provider page does not finish ends after 15 seconds and frees the screen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    auth.social.mockReturnValueOnce(new Promise(() => {}))
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await press('[data-oauth-google]')
    await act(async () => vi.advanceTimersByTimeAsync(14_900))
    expect(button('Sign in').disabled).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(100))
    // the same words as the password form's request that got no answer
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Check your connection, then try again.',
    )
    expect(button('Sign in').disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>('[data-oauth-google]')?.disabled).toBe(false)
  })

  /* The line under the sentence quotes the provider, so it holds only words
     a server's answer carried. */
  it.each([
    {
      failure: 'fails on the network',
      answer: () => Promise.reject(new TypeError('Failed to fetch')),
      said: 'Check your connection, then try again.',
    },
    {
      failure: 'is refused by the server',
      answer: async () => ({
        data: null,
        error: { status: 400, statusText: 'Bad Request', message: 'Provider not found' },
      }),
      said: 'Sign-in failed. Try again.Reported by the provider: “Provider not found”',
    },
  ])('whose request $failure says so', async ({ answer, said }) => {
    auth.social.mockImplementationOnce(answer)
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(said),
    )
  })

  it('in the desktop app quotes no provider when the system browser could not be opened', async () => {
    const shell = desktopShell()
    shell.openOAuth.mockResolvedValueOnce(false)
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Sign-in failed. Try again.',
      ),
    )
  })

  /* The desktop app's shell, whose begin-oauth replaces the sign-in it
     waits for, so that it drops an earlier sign-in's return. */
  function desktopShell() {
    const shell = {
      beginOAuth: vi.fn(async () => ({ callbackURL: 'http://localhost:3000/app?desktop_auth=s' })),
      openOAuth: vi.fn(async () => true),
    }
    vi.stubGlobal('qivoDesktop', { auth: shell })
    return shell
  }
  const waitingNote = () => container.querySelector('[data-oauth-waiting]')?.textContent

  it('ends a desktop self change when the browser wait expires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    desktopShell()
    signIn()
    planner.initStore.mockImplementation(async (onAuthenticated) => {
      onAuthenticated?.('ada')
      return true
    })
    await render()
    await act(async () => button('Require Google for me').click())
    await press('[data-oauth-google]')
    expect(waitingNote()).toContain('Google')
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000))
    expect(container.textContent).toContain('Couldn’t change your sign-in method')
    expect(claimProviderReturn(null)).toBe('foreign')
    expect(container.querySelector('[data-oauth-google]')).toBeNull()
  })

  it('in the desktop app stops waiting after 10 minutes and says it failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const shell = desktopShell()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(shell.openOAuth).toHaveBeenCalledOnce())
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000 - 1_000))
    expect(waitingNote()).toBe('Finish signing in with Google in your browser.')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(1_000))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed. Try again.',
    )
    expect(waitingNote()).toBeUndefined()
  })

  it('in the desktop app gives focus back to the pressed button when the wait starts', async () => {
    desktopShell()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(waitingNote()).toBeDefined())
    expect(document.activeElement).toBe(container.querySelector('[data-oauth-google]'))
  })

  it('in the desktop app leaves focus in a field when the 10 minutes run out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const shell = desktopShell()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(shell.openOAuth).toHaveBeenCalledOnce())
    field('auth-email')?.focus()
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed. Try again.',
    )
    expect(document.activeElement).toBe(field('auth-email'))
  })

  /* A person who gave up in the system browser signs in another way, and
     the sign-in they left must not sign anybody in when its return comes. */
  it('in the desktop app takes a password sign-in while it waits, and leaves the waiting sign-in', async () => {
    const shell = desktopShell()
    auth.signIn.mockClear()
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(waitingNote()).toBeDefined())
    expect(button('Sign in').disabled).toBe(false)
    await submit(field('auth-email'))
    expect(auth.signIn).toHaveBeenCalledOnce()
    expect(waitingNote()).toBeUndefined()
    // the window's record is gone, and the shell begins another in place of
    // the one it would hand the return of
    expect(claimProviderReturn(null)).toBe('foreign')
    expect(shell.beginOAuth).toHaveBeenCalledTimes(2)
  })

  /* A reload, or a window the desktop app made anew, loses track of the
     sign-in it waited for, while the browser and the shell keep it. */
  it('ends a provider sign-in started before the page loaded when a password sign-in starts', async () => {
    const shell = desktopShell()
    startProviderSignIn('http://localhost:3000/app?desktop_auth=s', 'google')
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    expect(claimProviderReturn(null)).toBe('foreign')
    expect(shell.beginOAuth).toHaveBeenCalledOnce()
  })

  it('says that a failed password attempt ended the provider sign-in that was waiting', async () => {
    desktopShell()
    await render()
    await press('[data-oauth-azure]')
    await vi.waitFor(() => expect(waitingNote()).toBeDefined())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'wrong horse')
    await submit(field('auth-email'))
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Wrong email or password.',
      ),
    )
    expect(container.textContent).toContain(
      'The Microsoft sign-in you started in your browser has ended.',
    )
  })

  /* A sign-in older than 10 minutes can no longer finish: the desktop
     shell has dropped it, and a browser takes its return as late. */
  it('ends a provider sign-in older than 10 minutes without a word about it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const shell = desktopShell()
    startProviderSignIn('http://localhost:3000/app?desktop_auth=s', 'google')
    vi.setSystemTime(Date.now() + 11 * 60_000)
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'wrong horse')
    await submit(field('auth-email'))
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Wrong email or password.',
      ),
    )
    expect(container.textContent).not.toContain('has ended')
    expect(shell.beginOAuth).not.toHaveBeenCalled()
    // gone all the same, so a return now counts as no sign-in of this browser
    expect(claimProviderReturn(null)).toBe('foreign')
  })

  it('leaves nothing to end of a provider sign-in whose start failed', async () => {
    auth.social.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Check your connection, then try again.',
      ),
    )
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'wrong horse')
    await submit(field('auth-email'))
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        'Wrong email or password.',
      ),
    )
    expect(container.textContent).not.toContain('has ended')
  })

  it('in the desktop app says its wait failed on the new account form it moved to', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const shell = desktopShell()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(shell.openOAuth).toHaveBeenCalledOnce())
    await press('[data-auth-toggle]')
    expect(button('Create account')).toBeDefined()
    expect(waitingNote()).toBe('Finish signing in with Google in your browser.')
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed. Try again.',
    )
  })

  it('in the desktop app says nothing when its wait ends while a reset form is shown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const shell = desktopShell()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(shell.openOAuth).toHaveBeenCalledOnce())
    await press('[data-auth-forgot]')
    expect(field('reset-email')).not.toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000))
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('shows nothing of a password sign-in answered after an address with #signup opened the account form', async () => {
    let answered!: (answer: object) => void
    auth.signIn.mockReturnValueOnce(
      new Promise((resolve) => {
        answered = resolve
      }),
    )
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'wrong horse')
    await submit(field('auth-email'))
    await followHash('signup')
    await vi.waitFor(() => button('Create account'))
    await act(async () => answered({ data: null, error: { code: 'INVALID_EMAIL_OR_PASSWORD' } }))
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  // The answer would come after the person left the form, with a session.
  it('keeps the sign-in form while a password sign-in runs', async () => {
    auth.signIn.mockReturnValueOnce(new Promise(() => {}))
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    expect(button('Forgot password?').disabled).toBe(true)
  })

  it('in the desktop app starts a provider sign-in again while it waits', async () => {
    const shell = desktopShell()
    auth.social.mockClear()
    await render()
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(waitingNote()).toBeDefined())
    await press('[data-oauth-azure]')
    await vi.waitFor(() =>
      expect(waitingNote()).toBe('Finish signing in with Microsoft in your browser.'),
    )
    expect(auth.social).toHaveBeenCalledTimes(2)
    expect(shell.openOAuth).toHaveBeenCalledTimes(2)
  })

  /* The sign-out that a provider press starts would clear the session a
     password sign-in stores meanwhile. */
  it('takes no password sign-in while it starts, and starts none while a password sign-in runs', async () => {
    let signedOut!: (cleared: boolean) => void
    auth.signOutIfHeld.mockReturnValueOnce(
      new Promise((resolve) => {
        signedOut = resolve
      }),
    )
    auth.signIn.mockClear()
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await press('[data-oauth-google]')
    expect(button('Sign in').disabled).toBe(true)
    await submit(field('auth-email'))
    expect(auth.signIn).not.toHaveBeenCalled()
    await act(async () => signedOut(true))
    await vi.waitFor(() => expect(auth.social).toHaveBeenCalled())

    // the provider's page did not load, so the screen is back to its controls
    await act(async () => window.dispatchEvent(new Event('pageshow')))
    let signedIn!: (answer: object) => void
    auth.signIn.mockReturnValueOnce(
      new Promise((resolve) => {
        signedIn = resolve
      }),
    )
    auth.social.mockClear()
    await submit(field('auth-email'))
    expect(auth.signIn).toHaveBeenCalledOnce()
    const google = container.querySelector<HTMLButtonElement>('[data-oauth-google]')
    expect(google?.disabled).toBe(true)
    await press('[data-oauth-google]')
    expect(auth.social).not.toHaveBeenCalled()
    await act(async () => signedIn({ data: null, error: { code: 'INVALID_EMAIL_OR_PASSWORD' } }))
  })

  it.each([
    { returned: 'without an error code', address: '/app', said: 'Sign-in failed. Try again.' },
    {
      returned: 'with an error code',
      address: '/app?error=access_denied',
      said: 'Sign-in failed (access_denied).',
    },
  ])(
    'that this browser started and that came back failed $returned ends a session that still answers, and says so',
    async ({ address, said }) => {
      history.replaceState(null, '', address)
      auth.handleOAuthReturn.mockResolvedValueOnce('failed')
      auth.signOutIfHeld.mockClear()
      planner.initStore.mockClear()
      signIn()
      await render()
      await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(said)
      expect(auth.signOutIfHeld).toHaveBeenCalledOnce()
      expect(planner.initStore).not.toHaveBeenCalled()
    },
  )

  it('that this browser did not start leaves a signed-out person on the sign-in screen with Sign-in failed', async () => {
    auth.handleOAuthReturn.mockResolvedValueOnce('foreign')
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed. Try again.',
    )
  })

  it("that this browser did not start gives no reason that belongs to the other browser's account", async () => {
    history.replaceState(null, '', '/app?error=account_not_linked')
    auth.handleOAuthReturn.mockResolvedValueOnce('foreign')
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Sign-in failed. Try again.',
    )
  })

  it('that this browser did not start keeps a signed-in person where they were, with no message', async () => {
    auth.handleOAuthReturn.mockResolvedValueOnce('foreign')
    auth.signOutIfHeld.mockClear()
    signIn()
    await render()
    await vi.waitFor(() => expect(field('organization-name')).not.toBeNull())
    expect(container.textContent).not.toContain('Sign-in failed')
    expect(auth.signOutIfHeld).not.toHaveBeenCalled()
  })
})

/* Only the auth service's refusal (401 or 403) or an answer without a
   session means signed out (lib/authSession.ts). A fault or a rate limit
   says nothing about the session the browser holds. */
describe('a session read that fails', () => {
  it('with a server fault says Qivo could not be reached, offers no sign-in, and tries again', async () => {
    auth.session = { data: null, error: { status: 503, message: 'Unavailable' } }
    await render()
    await vi.waitFor(() => expect(container.textContent).toContain("Couldn't reach Qivo"))
    // the server answered, so the connection is not what failed
    expect(container.textContent).toContain(
      'Something went wrong while loading. Try again in a moment.',
    )
    expect(container.textContent).not.toContain('Check your connection')
    expect(container.querySelector('[data-oauth-google]')).toBeNull()
    expect(field('auth-email')).toBeNull()
    // the service answers again, now that the session has ended
    auth.session = { data: null, error: null }
    await act(async () => button('Try again').click())
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    expect(field('organization-name')).toBeNull()
  })

  it('that never answers ends on the card after 15 seconds, and Try again reads it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    auth.getSession.mockReturnValueOnce(new Promise(() => {}))
    await render()
    await act(async () => vi.advanceTimersByTimeAsync(14_900))
    expect(container.textContent).toContain('Loading')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(container.textContent).toContain("Couldn't reach Qivo")
    expect(container.textContent).toContain('Check your connection, then try again.')
    vi.useRealTimers()
    await act(async () => button('Try again').click())
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
  })

  it('with no answer asks the person to check the connection', async () => {
    auth.getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await render()
    await vi.waitFor(() => expect(container.textContent).toContain("Couldn't reach Qivo"))
    expect(container.textContent).toContain('Check your connection, then try again.')
  })

  /* The address was cleaned of the link's code before the read, so only
     the gate still knows why the link failed. */
  it.each([
    {
      link: 'an expired verification link',
      address: '/app?error=INVALID_TOKEN',
      returned: 'none' as const,
      said: 'That verification link has expired. Send yourself a new one.',
    },
    {
      link: 'a provider return another browser started',
      address: '/app',
      returned: 'foreign' as const,
      said: 'Sign-in failed. Try again.',
    },
  ])(
    'still says why $link failed when Try again gets the answer',
    async ({ address, returned, said }) => {
      history.replaceState(null, '', address)
      auth.handleOAuthReturn.mockResolvedValueOnce(returned)
      auth.session = { data: null, error: { status: 503, message: 'Unavailable' } }
      await render()
      await vi.waitFor(() => expect(container.textContent).toContain("Couldn't reach Qivo"))
      auth.session = { data: null, error: null }
      await act(async () => button('Try again').click())
      await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(said)
    },
  )

  it('with a refusal shows the sign-in screen', async () => {
    auth.session = { data: null, error: { status: 401, message: 'Unauthorized' } }
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    expect(container.querySelector('[data-oauth-google]')).not.toBeNull()
    expect(container.textContent).not.toContain("Couldn't reach Qivo")
  })
})

/* The connect page's signed request runs out 10 minutes after the assistant
   opened it, and the server refuses one that does not hold. */
describe('a connection request that is invalid or has run out', () => {
  const INVALID = 'This connection request is invalid or expired. Reconnect from your app.'
  const alert = () => container.querySelector('[role="alert"]')?.textContent

  it('says so when the server refuses the sign-in before the trip to the provider', async () => {
    stubLocation(CONNECT_URL)
    auth.social.mockResolvedValueOnce({
      data: null,
      error: {
        status: 400,
        statusText: 'Bad Request',
        error: 'invalid_request',
        error_description: INVALID,
      },
    })
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(alert()).toBe(INVALID))
  })

  it('says so on the connect page to a person whose return signed them in after it ran out', async () => {
    stubLocation(CONNECT_URL)
    signIn()
    planner.getOAuthConnectionContext.mockRejectedValueOnce(
      new ConvexError({ code: 'bad_request', message: INVALID }),
    )
    await render()
    await vi.waitFor(() => expect(alert()).toBe(INVALID))
    expect(container.textContent).not.toContain('Sign-in failed')
  })

  it.each([
    { form: 'a password sign-in', call: auth.signIn, signUp: false },
    { form: 'creating an account', call: auth.signUp, signUp: true },
  ])('says so when the server refuses $form', async ({ call, signUp }) => {
    stubLocation(CONNECT_URL)
    call.mockResolvedValueOnce({
      data: null,
      error: {
        status: 400,
        statusText: 'Bad Request',
        error: 'invalid_request',
        error_description: INVALID,
      },
    })
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    if (signUp) await press('[data-auth-toggle]')
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    await vi.waitFor(() => expect(alert()).toBe(INVALID))
    expect(call).toHaveBeenCalled()
  })

  it('rejects a password sign-in before sending credentials on a connect page with no request', async () => {
    history.replaceState(null, '', '/app/~/connect')
    auth.signIn.mockClear()
    await render()
    await type(field('auth-email'), 'ada@example.com')
    await type(field('auth-password'), 'correct horse')
    await submit(field('auth-email'))
    expect(alert()).toBe(INVALID)
    expect(auth.signIn).not.toHaveBeenCalled()
    expect(button('Sign in').disabled).toBe(false)
  })

  it('says so, without a trip to the provider, on a connect page whose address holds no signed request', async () => {
    stubLocation('http://localhost:3000/app/~/connect?client_id=example')
    auth.social.mockClear()
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(alert()).toBe(INVALID))
    expect(auth.social).not.toHaveBeenCalled()
  })

  it('takes an earlier note off the screen when it says so', async () => {
    stubLocation('http://localhost:3000/app/~/connect?client_id=example')
    await render()
    await vi.waitFor(() => expect(field('auth-email')).not.toBeNull())
    await type(field('auth-email'), 'ada@example.com')
    await press('[data-auth-forgot]')
    await submit(field('reset-email'))
    await vi.waitFor(() => expect(container.textContent).toContain('receive a reset link'))
    await press('[data-oauth-google]')
    await vi.waitFor(() => expect(alert()).toBe(INVALID))
    expect(container.textContent).not.toContain('receive a reset link')
  })
})

/* The sign-out holds in this browser whatever the server answers
   (lib/authSession.ts signOut), so every press ends in a reload. */
describe('a sign-out from the gate', () => {
  it('holds the verification screen while it runs, then reloads the page', async () => {
    let end!: () => void
    auth.signOut.mockReturnValueOnce(
      new Promise((resolve) => {
        end = resolve
      }),
    )
    signIn(false)
    const reload = stubLocation()
    await render()
    const pressed = await vi.waitFor(() => button('Use another account'))
    const held = [pressed, button('Resend verification email'), button('Already verified? Reload')]
    await act(async () => pressed.click())
    expect(pressed.textContent).toBe('Signing out…')
    for (const b of held) expect(b.disabled, b.textContent ?? '').toBe(true)
    expect(reload).not.toHaveBeenCalled()
    await act(async () => end())
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads the page from the connect page', async () => {
    signIn()
    const reload = stubLocation(CONNECT_URL)
    await render()
    const pressed = await vi.waitFor(() => button('Use another account'))
    await act(async () => pressed.click())
    expect(reload).toHaveBeenCalledOnce()
  })
})
