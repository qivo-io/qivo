// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../convex/_generated/api'
import { DEMO_UNAVAILABLE } from '../convex/lib/demoRefusals'
import { TooltipProvider } from './components/ui/tooltip'
import { AppLanguage } from './i18n/AppLanguage'
import { LanguageAccount } from './i18n/LanguageAccount'
import { DEMO_ENDED_EVENT } from './lib/demoMode'
import { DEMO_MARKER_KEY, DemoSessionEnded } from './lib/demoSession'

vi.hoisted(() => {
  vi.stubEnv('VITE_APP_MODE', 'demo')
})
afterAll(() => {
  vi.unstubAllEnvs()
})

const EXPIRES_AT = Date.now() + 3_600_000
const ready = {
  mode: 'demo',
  status: 'ready',
  expiresAt: EXPIRES_AT,
  orgId: 'org-1',
  orgSlug: 'northstar-labs',
  progress: null,
  serverNow: Date.now(),
}
const network = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  onUpdate: vi.fn(() => () => {}),
  getSession: vi.fn(),
  signIn: vi.fn(async () => ({ error: null })),
  loadStore: vi.fn(async () => true),
}))
vi.mock('./i18n/locales/fr/workspace.json', () => {
  throw new Error('Offline')
})
vi.mock('./lib/convex', () => ({ convex: network }))
vi.mock('./lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: network.getSession, signIn: { anonymous: network.signIn } },
  clearLocalSession: vi.fn(),
}))
vi.mock('./store/planner', () => ({
  initStore: (authenticated: (id: string) => void) => {
    authenticated('nora')
    return network.loadStore()
  },
  disposeDemoStore: vi.fn(),
}))
vi.mock('./lib/workspacePreload', () => {
  const workspace = { default: () => <p data-workspace>Workspace</p> }
  return {
    loadWorkspace: Object.assign(async () => workspace, { peek: () => workspace }),
    preloadWorkspacePage: vi.fn(),
  }
})
vi.mock('./AppearanceProvider', () => ({
  AppearanceProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('./components/AppUpdates', () => ({ AppUpdates: () => null }))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  localStorage.setItem(DEMO_MARKER_KEY, JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }))
  network.getSession.mockResolvedValue({ data: { session: {} }, error: null })
  network.query.mockImplementation(async (ref) =>
    getFunctionName(ref) === 'demo:configuration' ? { mode: 'demo', admissionOpen: true } : ready,
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

async function showDemo(saved: 'es' | null = null) {
  const { DemoGate } = await import('./DemoGate')
  const save = vi.fn().mockResolvedValue(null)
  const client: ComponentProps<typeof LanguageAccount>['client'] = {
    query: async () => ({ accountId: 'nora', locale: saved }),
    connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  }
  await act(async () =>
    root.render(
      <AppLanguage>
        <TooltipProvider>
          <LanguageAccount
            client={client}
            saveLanguage={(choice) => save(getFunctionName(api.preferences.setLanguage), choice)}
          >
            <DemoGate />
          </LanguageAccount>
        </TooltipProvider>
      </AppLanguage>,
    ),
  )
  await act(async () => vi.dynamicImportSettled())
  return save
}

async function startFreshDemo() {
  localStorage.removeItem(DEMO_MARKER_KEY)
  network.getSession.mockResolvedValueOnce({ data: null, error: null })
  const save = await showDemo()
  const language = container.querySelector('select')!
  const start = container.querySelector<HTMLButtonElement>('[data-slot="button"]')!
  await act(async () => start.click())
  return { language, save }
}

async function signupLink() {
  await act(async () => vi.dynamicImportSettled())
  return container.querySelector<HTMLAnchorElement>('[data-demo-banner] a')!
}

async function choose(language: HTMLSelectElement, value: string) {
  await act(async () => {
    language.value = value
    language.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.dynamicImportSettled()
  })
}

describe('demo language', () => {
  it('keeps the menu through preparation and opens in the latest choice without restarting', async () => {
    let provision!: () => void
    let open!: () => void
    network.query
      .mockResolvedValueOnce({ mode: 'demo', admissionOpen: true })
      .mockResolvedValueOnce({
        status: 'unprovisioned',
        progress: { step: 1, steps: 4 },
      })
    network.mutation.mockReturnValueOnce(
      new Promise((resolve) => {
        provision = () => resolve(ready)
      }),
    )
    network.loadStore.mockReturnValueOnce(
      new Promise((resolve) => {
        open = () => resolve(true)
      }),
    )

    const { language, save } = await startFreshDemo()
    expect(container.querySelector('select')).toBe(language)
    await choose(language, 'es')
    expect(container.querySelector('h1')?.textContent).toBe('Preparando tu demo privada…')
    expect(container.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('25')
    await act(async () => provision())
    expect(network.loadStore).toHaveBeenCalledOnce()
    await choose(language, 'de')
    expect(container.querySelector('h1')?.textContent).toBe('Deine private Demo wird vorbereitet…')
    await act(async () => open())
    const signup = await signupLink()
    expect(signup.textContent).toBe('Bei Qivo registrieren')
    expect(signup.href).toBe('https://qivo.io/app?lang=de#signup')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
    })
    expect(network.signIn).toHaveBeenCalledOnce()
    expect(network.mutation).toHaveBeenCalledOnce()
    expect(network.loadStore).toHaveBeenCalledOnce()
  })

  it('uses the preselected browser language for a new demo without requiring a change', async () => {
    history.replaceState(null, '', '/app?lang=es')
    localStorage.setItem('qivo-language', 'de')
    const { language, save } = await startFreshDemo()
    expect(language.value).toBe('de')
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
      onlyIfUnset: true,
    })
  })

  it('opens a returning demo in its saved language without replacing it', async () => {
    localStorage.setItem('qivo-language', 'de')
    const save = await showDemo('es')
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(save).not.toHaveBeenCalled()
  })

  it('does not save English when the suggested demo language fails to load', async () => {
    history.replaceState(null, '', '/app?lang=fr')
    const { language, save } = await startFreshDemo()
    expect(language.value).toBe('en')
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(save).not.toHaveBeenCalled()
  })
})

/** Renders the gate and waits for the loaded demo's workspace. */
async function loaded() {
  const { DemoGate } = await import('./DemoGate')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <DemoGate />
      </TooltipProvider>,
    ),
  )
  await vi.waitFor(() => expect(container.querySelector('[data-workspace]')).not.toBeNull())
}

/** Ends the loaded demo as the store does, with `cause`, and returns the
    screen's heading and sentence. */
async function endWith(cause?: unknown) {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(DEMO_ENDED_EVENT, { detail: cause }))
  })
  return {
    heading: container.querySelector('h1')?.textContent,
    sentence: container.querySelector('h1 + p')?.textContent,
  }
}

const refusal = (reason: string, message: string) =>
  new ConvexError({ code: 'forbidden', message, reason })

describe('a loaded demo the server refuses', () => {
  it('shows the demo backend’s own sentence for a demo it no longer serves', async () => {
    await loaded()
    expect(await endWith(refusal('demo_unavailable', DEMO_UNAVAILABLE.mainDeployment))).toEqual({
      heading: 'Your demo session is no longer available.',
      sentence: 'Demo access is unavailable on the main deployment.',
    })
    expect(JSON.parse(localStorage.getItem(DEMO_MARKER_KEY) ?? 'null')?.state).toBe('lost')
  })

  it('shows no other server text for a demo it no longer serves', async () => {
    await loaded()
    expect(await endWith(refusal('demo_unavailable', 'Index by_auth_user is not ready.'))).toEqual({
      heading: 'Your demo session is no longer available.',
      sentence: 'Start a new private copy to explore Qivo again.',
    })
  })

  it('says the demo expired for an expired demo and for a cause it cannot read', async () => {
    const expired = {
      heading: 'Your demo has expired.',
      sentence: 'Your 24 hours are up. Qivo automatically removes your demo and temporary login.',
    }
    await loaded()
    expect(await endWith(refusal('demo_expired', 'Your demo has expired.'))).toEqual(expired)
    await act(async () => root.unmount())
    root = createRoot(container)
    localStorage.setItem(
      DEMO_MARKER_KEY,
      JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }),
    )
    await loaded()
    // a demo whose seat is gone ends without a refusal
    expect(await endWith()).toEqual(expired)
  })

  it('shows the lost screen when the visitor leaves the demo', async () => {
    await loaded()
    expect(await endWith(new DemoSessionEnded('lost'))).toEqual({
      heading: 'Your demo session is no longer available.',
      sentence: 'Start a new private copy to explore Qivo again.',
    })
  })
})
