// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../convex/_generated/api'
import { DEMO_UNAVAILABLE } from '../convex/lib/demoRefusals'
import { TooltipProvider } from './components/ui/tooltip'
import type { Catalogs } from './i18n'
import { AppLanguage } from './i18n/AppLanguage'
import { LanguageAccount } from './i18n/LanguageAccount'
import german from './i18n/locales/de/workspace.json'
import common from './i18n/locales/en/common.json'
import english from './i18n/locales/en/workspace.json'
import spanish from './i18n/locales/es/workspace.json'
import french from './i18n/locales/fr/workspace.json'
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
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

function demoCatalogs(overrides: Catalogs['loaders']): Catalogs {
  return {
    locales: ['en', 'fr', 'es', 'de'],
    loaders: {
      './locales/en/common.json': async () => common,
      './locales/es/common.json': async () => common,
      './locales/fr/common.json': async () => common,
      './locales/de/common.json': async () => common,
      './locales/en/workspace.json': async () => english,
      './locales/es/workspace.json': async () => spanish,
      './locales/fr/workspace.json': async () => french,
      './locales/de/workspace.json': async () => german,
      ...overrides,
    },
  }
}

async function showDemo(saved: 'es' | 'de' | null = null, catalogs?: Catalogs) {
  const { DemoGate } = await import('./DemoGate')
  const save = vi.fn().mockResolvedValue(null)
  const client: ComponentProps<typeof LanguageAccount>['client'] = {
    query: async () => ({ accountId: 'nora', locale: saved }),
    connectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
  }
  await act(async () =>
    root.render(
      <AppLanguage catalogs={catalogs}>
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

async function startFreshDemo(catalogs?: Catalogs) {
  localStorage.removeItem(DEMO_MARKER_KEY)
  network.getSession.mockResolvedValueOnce({ data: null, error: null })
  const save = await showDemo(null, catalogs)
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
  it('keeps the website language when returning to the lost screen without a saved choice', async () => {
    history.replaceState(null, '', '/app?lang=de')
    localStorage.setItem(DEMO_MARKER_KEY, JSON.stringify({ state: 'lost', expiresAt: null }))
    await showDemo()
    expect(container.querySelector('h1')?.textContent).toBe(
      'Deine Demo-Sitzung ist nicht mehr verfügbar.',
    )
    expect(localStorage.getItem('qivo-language')).toBeNull()
  })

  it.each(['expired', 'lost'])(
    'keeps the language chosen on the %s screen through refreshes before Try again',
    async (state) => {
      localStorage.setItem('qivo-language', 'es')
      localStorage.setItem(
        DEMO_MARKER_KEY,
        JSON.stringify({ state, expiresAt: EXPIRES_AT - 86_400_000 }),
      )
      await showDemo()
      await choose(container.querySelector('select')!, 'de')
      for (let reload = 0; reload < 2; reload++) {
        await act(async () => root.unmount())
        root = createRoot(container)
        history.replaceState(null, '', '/app?lang=fr')
        await showDemo()
        expect(container.querySelector('select')?.value).toBe('de')
        expect(container.querySelector('h1')?.textContent).toBe(
          state === 'expired'
            ? 'Deine Demo ist abgelaufen.'
            : 'Deine Demo-Sitzung ist nicht mehr verfügbar.',
        )
        expect(localStorage.getItem('qivo-language')).toBe('es')
      }
      network.getSession.mockResolvedValueOnce({ data: null, error: null })
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-demo-action=${state}]`)!.click(),
      )
      expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    },
  )

  it.each(['expired', 'lost'])(
    'keeps the language chosen after a demo is %s through a refresh after sign-in',
    async (state) => {
      localStorage.setItem(
        DEMO_MARKER_KEY,
        JSON.stringify({ state, expiresAt: EXPIRES_AT - 86_400_000 }),
      )
      network.getSession.mockResolvedValueOnce({ data: null, error: null })
      network.query
        .mockResolvedValueOnce({ mode: 'demo', admissionOpen: true })
        .mockResolvedValueOnce({ status: 'unprovisioned', progress: { step: 1, steps: 4 } })
      network.mutation.mockReturnValueOnce(new Promise(() => {}))
      await showDemo()
      await choose(container.querySelector('select')!, 'de')
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-demo-action=${state}]`)!.click(),
      )
      expect(container.querySelector('h1')?.textContent).toBe(
        'Deine private Demo wird vorbereitet…',
      )
      expect(container.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe(
        '25',
      )
      await act(async () => root.unmount())
      root = createRoot(container)
      const save = await showDemo()
      expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
      expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
        accountId: 'nora',
        locale: 'de',
        onlyIfUnset: true,
      })
      expect(network.signIn).toHaveBeenCalledOnce()
    },
  )

  it('keeps the last working choice if reloaded before the replacement login starts', async () => {
    localStorage.setItem(
      DEMO_MARKER_KEY,
      JSON.stringify({ state: 'expired', expiresAt: EXPIRES_AT }),
    )
    network.getSession.mockReturnValueOnce(new Promise(() => {}))
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    await showDemo(null, demoCatalogs({ './locales/fr/workspace.json': download }))
    const language = container.querySelector('select')!
    await choose(language, 'es')
    await choose(language, 'fr')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=expired]')!.click(),
    )
    expect(localStorage.getItem(DEMO_MARKER_KEY)).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    history.replaceState(null, '', '/app?lang=fr')
    const retry = await startFreshDemo()
    expect(retry.language.value).toBe('es')
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(retry.save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'es',
      onlyIfUnset: true,
    })
    expect(network.signIn).toHaveBeenCalledOnce()
  })

  it('uses a welcome choice ahead of a website hint in a new tab until the workspace opens', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    await showDemo()
    await choose(container.querySelector('select')!, 'de')
    expect(container.querySelector('h1')?.textContent).toBe('Entdecke Qivo in einer privaten Demo')
    expect(localStorage.getItem('qivo-language')).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    sessionStorage.clear()
    history.replaceState(null, '', '/app?lang=fr')
    const { language, save } = await startFreshDemo()
    expect(language.value).toBe('de')
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
      onlyIfUnset: true,
    })
    expect(localStorage.getItem('qivo-language')).toBe('de')
  })

  it('leaves a demo opened in another tab in its own language when starting from an old welcome screen', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    const save = await showDemo('es')
    await choose(container.querySelector('select')!, 'de')
    localStorage.setItem(
      DEMO_MARKER_KEY,
      JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }),
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=intro]')!.click(),
    )
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(save).not.toHaveBeenCalled()
    expect(network.signIn).not.toHaveBeenCalled()
  })

  it('uses a choice made on Preparing while checking for a demo started in another tab', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    const save = await showDemo('es')
    localStorage.setItem(
      DEMO_MARKER_KEY,
      JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }),
    )
    let resume!: () => void
    network.getSession.mockReturnValueOnce(
      new Promise((resolve) => {
        resume = () => resolve({ data: { session: {} }, error: null })
      }),
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=intro]')!.click(),
    )
    expect(network.getSession).toHaveBeenCalledOnce()
    await choose(container.querySelector('select')!, 'de')
    expect(container.querySelector('h1')?.textContent).toBe('Deine private Demo wird vorbereitet…')
    await act(async () => resume())
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
    })
    expect(network.signIn).not.toHaveBeenCalled()
  })

  it('leaves another tab’s saved language intact on Retry from a stale error screen', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    network.getSession.mockResolvedValueOnce({ error: new Error('Offline') })
    const save = await showDemo()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=intro]')!.click(),
    )
    expect(container.querySelector('h1')?.textContent).toBe('Could not open your demo')
    localStorage.setItem(
      DEMO_MARKER_KEY,
      JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }),
    )
    await choose(container.querySelector('select')!, 'de')
    expect(container.querySelector('h1')?.textContent).toBe(
      'Deine Demo konnte nicht geöffnet werden',
    )
    const original = location
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=error]')!.click(),
    )
    expect(reload).toHaveBeenCalledOnce()
    vi.stubGlobal('location', original)
    await act(async () => root.unmount())
    root = createRoot(container)
    const resume = await showDemo('es')
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(save).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(network.signIn).not.toHaveBeenCalled()
  })

  it('accepts an error screen choice for a new demo on Retry only if unset', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    network.getSession
      .mockResolvedValueOnce({ error: new Error('Offline') })
      .mockResolvedValueOnce({ data: null, error: null })
    const save = await showDemo()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=intro]')!.click(),
    )
    await choose(container.querySelector('select')!, 'de')
    expect(save).not.toHaveBeenCalled()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=error]')!.click(),
    )
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
      onlyIfUnset: true,
    })
    expect(network.signIn).toHaveBeenCalledOnce()
  })

  it('keeps the welcome choice through Retry, reload and Try again after sign-in fails', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    localStorage.setItem('qivo-language', 'es')
    network.getSession.mockResolvedValue({ data: null, error: null })
    network.signIn.mockRejectedValueOnce(new Error('Offline'))
    let save = await showDemo()
    await choose(container.querySelector('select')!, 'de')
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=intro]')!.click(),
    )
    expect(container.querySelector('h1')?.textContent).toBe(
      'Deine Demo konnte nicht geöffnet werden',
    )
    expect(save).not.toHaveBeenCalled()
    const original = location
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=error]')!.click(),
    )
    expect(reload).toHaveBeenCalledOnce()
    vi.stubGlobal('location', original)
    for (let refresh = 0; refresh < 2; refresh++) {
      await act(async () => root.unmount())
      root = createRoot(container)
      save = await showDemo()
      expect(container.querySelector('h1')?.textContent).toBe(
        'Deine Demo-Sitzung ist nicht mehr verfügbar.',
      )
      expect(save).not.toHaveBeenCalled()
      expect(localStorage.getItem('qivo-language')).toBe('es')
      expect(network.signIn).toHaveBeenCalledOnce()
    }
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=lost]')!.click(),
    )
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
      onlyIfUnset: true,
    })
    expect(localStorage.getItem('qivo-language')).toBe('de')
    expect(network.signIn).toHaveBeenCalledTimes(2)
  })

  it('does not restore a failed welcome choice on refresh', async () => {
    localStorage.removeItem(DEMO_MARKER_KEY)
    localStorage.setItem('qivo-language', 'es')
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    await showDemo(null, demoCatalogs({ './locales/fr/workspace.json': download }))
    await choose(container.querySelector('select')!, 'fr')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    await act(async () => root.unmount())
    root = createRoot(container)
    network.loadStore.mockReturnValueOnce(new Promise(() => {}))
    const retry = await startFreshDemo()
    expect(retry.language.value).toBe('es')
    await act(async () => root.unmount())
    root = createRoot(container)
    await showDemo()
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
  })

  it.each(['intro', 'expired', 'lost'])(
    'keeps choices on a stale %s screen out of a demo already opened in another tab',
    async (phase) => {
      if (phase === 'intro') localStorage.removeItem(DEMO_MARKER_KEY)
      else localStorage.setItem(DEMO_MARKER_KEY, JSON.stringify({ state: phase, expiresAt: 1 }))
      const save = await showDemo('es')
      localStorage.setItem(
        DEMO_MARKER_KEY,
        JSON.stringify({ state: 'started', expiresAt: EXPIRES_AT }),
      )
      await choose(container.querySelector('select')!, 'de')
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-demo-action=${phase}]`)!.click(),
      )
      expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
      expect(save).not.toHaveBeenCalled()
      expect(network.signIn).not.toHaveBeenCalled()
    },
  )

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

  it('uses the last choice over a website suggestion for a new demo without requiring a change', async () => {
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

  it('restores the saved demo language on expiry after a workspace file failed', async () => {
    localStorage.setItem('qivo-language', 'de')
    const board = vi
      .fn(async () => ({ title: 'Board' }))
      .mockRejectedValueOnce(new Error('Offline'))
    const save = await showDemo(
      'de',
      demoCatalogs({
        './locales/en/board.json': async () => ({ title: 'Board' }),
        './locales/de/board.json': board,
      }),
    )
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    await endWith(new DemoSessionEnded('expired'))
    expect(container.querySelector('h1')?.textContent).toBe('Deine Demo ist abgelaufen.')
    expect(container.querySelector('select')?.value).toBe('de')
    expect(board).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })

  it('does not retry a failed startup language automatically when the demo has expired', async () => {
    localStorage.setItem('qivo-language', 'de')
    localStorage.setItem(DEMO_MARKER_KEY, JSON.stringify({ state: 'started', expiresAt: 1 }))
    network.getSession.mockResolvedValueOnce({ data: null, error: null })
    const download = vi.fn(async () => german).mockRejectedValueOnce(new Error('Offline'))
    const save = await showDemo(null, demoCatalogs({ './locales/de/workspace.json': download }))
    expect(container.querySelector('h1')?.textContent).toBe('Your demo has expired.')
    expect(download).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    expect(network.signIn).not.toHaveBeenCalled()
  })

  it.each(['website', 'browser'])(
    'does not adopt the %s language on resuming a demo without a saved choice',
    async (source) => {
      if (source === 'website') history.replaceState(null, '', '/app?lang=es')
      else localStorage.setItem('qivo-language', 'de')
      const save = await showDemo()
      expect((await signupLink()).textContent).toBe('Sign up for Qivo')
      expect(save).not.toHaveBeenCalled()
    },
  )

  it('accepts the website language once when a new demo reloads during setup', async () => {
    history.replaceState(null, '', '/app?lang=es')
    network.loadStore.mockReturnValueOnce(new Promise(() => {}))
    const { save } = await startFreshDemo()
    expect(container.querySelector('h1')?.textContent).toBe('Preparando tu demo privada…')
    expect(save).not.toHaveBeenCalled()
    await act(async () => root.unmount())
    root = createRoot(container)
    const retry = await showDemo()
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(retry).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'es',
      onlyIfUnset: true,
    })
    await act(async () => root.unmount())
    root = createRoot(container)
    const resume = await showDemo()
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(resume).not.toHaveBeenCalled()
    expect(network.signIn).toHaveBeenCalledOnce()
  })

  it('retains the English fallback and retries a failed preparation choice only on request', async () => {
    let open!: () => void
    network.loadStore.mockReturnValueOnce(
      new Promise((resolve) => {
        open = () => resolve(true)
      }),
    )
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    const save = await showDemo('es', demoCatalogs({ './locales/fr/workspace.json': download }))
    await choose(container.querySelector('select')!, 'fr')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    await act(async () => open())
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(download).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    expect(localStorage.getItem('qivo-language')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
    expect((await signupLink()).textContent).toBe('S’inscrire à Qivo')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'fr',
    })
    expect(document.querySelector('[role=alert]')).toBeNull()
  })

  it('keeps the previous choice if only the workspace translation fails', async () => {
    localStorage.setItem('qivo-language', 'es')
    let open!: () => void
    network.loadStore.mockReturnValueOnce(
      new Promise((resolve) => {
        open = () => resolve(true)
      }),
    )
    const board = vi
      .fn(async () => ({ title: 'Tableau' }))
      .mockRejectedValueOnce(new Error('Offline'))
    const save = await showDemo(
      'es',
      demoCatalogs({
        './locales/en/board.json': async () => ({ title: 'Board' }),
        './locales/fr/board.json': board,
      }),
    )
    await choose(container.querySelector('select')!, 'fr')
    expect(container.querySelector('h1')?.textContent).toBe('Préparation de votre démo privée…')
    await act(async () => open())
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(localStorage.getItem('qivo-language')).toBe('es')
    expect(save).not.toHaveBeenCalled()
    await act(async () => document.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
    expect((await signupLink()).textContent).toBe('S’inscrire à Qivo')
    expect(localStorage.getItem('qivo-language')).toBe('fr')
  })

  it('keeps an explicit choice through a refresh while a returning demo is preparing', async () => {
    localStorage.setItem('qivo-language', 'es')
    network.getSession.mockReturnValueOnce(new Promise(() => {}))
    const save = await showDemo('es')
    await choose(container.querySelector('select')!, 'de')
    expect(container.querySelector('h1')?.textContent).toBe('Deine private Demo wird vorbereitet…')
    expect(save).not.toHaveBeenCalled()
    await act(async () => root.unmount())
    root = createRoot(container)
    const retry = await showDemo('es')
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(retry).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
    })
  })

  it('keeps a preparation choice across a refresh when sign-in finishes before its download', async () => {
    localStorage.setItem('qivo-language', 'es')
    let open!: () => void
    network.loadStore.mockReturnValueOnce(
      new Promise((resolve) => {
        open = () => resolve(true)
      }),
    )
    let finish!: () => void
    const gate = new Promise<typeof german>((resolve) => {
      finish = () => resolve(german)
    })
    const board = vi.fn(() => new Promise<never>(() => {}))
    const save = await showDemo(
      'es',
      demoCatalogs({
        './locales/de/workspace.json': () => gate,
        './locales/en/board.json': async () => ({ title: 'Board' }),
        './locales/de/board.json': board,
      }),
    )
    await choose(container.querySelector('select')!, 'de')
    await act(async () => open())
    expect(container.querySelector('h1')?.textContent).toBe('Preparando tu demo privada…')
    await act(async () => finish())
    expect(container.querySelector('h1')?.textContent).toBe('Deine private Demo wird vorbereitet…')
    expect(board).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    expect(localStorage.getItem('qivo-language')).toBe('es')
    await act(async () => root.unmount())
    root = createRoot(container)
    const retry = await showDemo('es')
    expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
    expect(retry).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'de',
    })
  })

  it('keeps progress and accepts a late choice while the workspace language downloads', async () => {
    let finish!: () => void
    const board = new Promise<{ title: string }>((resolve) => {
      finish = () => resolve({ title: 'Board' })
    })
    network.query
      .mockResolvedValueOnce({ mode: 'demo', admissionOpen: true })
      .mockResolvedValueOnce({ status: 'unprovisioned', progress: { step: 1, steps: 4 } })
    network.mutation.mockResolvedValueOnce(ready)
    const { language, save } = await startFreshDemo(
      demoCatalogs({
        './locales/en/board.json': () => board,
        './locales/es/board.json': async () => ({ title: 'Tablero' }),
      }),
    )
    expect(container.querySelector('h1')?.textContent).toBe('Preparing your private demo…')
    expect(container.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('100')
    expect(container.querySelector('select')).toBe(language)
    expect(container.querySelector('[data-demo-banner]')).toBeNull()
    await choose(language, 'es')
    await act(async () => finish())
    expect((await signupLink()).textContent).toBe('Registrarse en Qivo')
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'es',
    })
    expect(network.loadStore).toHaveBeenCalledOnce()
  })

  it.each(['expired', 'lost'])(
    'keeps a successful preparation choice when the returning demo is %s and through Try again',
    async (state) => {
      localStorage.setItem('qivo-language', 'es')
      localStorage.setItem(
        DEMO_MARKER_KEY,
        JSON.stringify({ state: 'started', expiresAt: state === 'expired' ? 1 : EXPIRES_AT }),
      )
      let finish!: () => void
      network.getSession
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finish = () => resolve({ data: null, error: null })
          }),
        )
        .mockResolvedValueOnce({ data: null, error: null })
      const save = await showDemo()
      await choose(container.querySelector('select')!, 'de')
      expect(container.querySelector('h1')?.textContent).toBe(
        'Deine private Demo wird vorbereitet…',
      )
      await act(async () => finish())
      expect(container.querySelector('h1')?.textContent).toBe(
        state === 'expired'
          ? 'Deine Demo ist abgelaufen.'
          : 'Deine Demo-Sitzung ist nicht mehr verfügbar.',
      )
      expect(localStorage.getItem('qivo-language')).toBe('es')
      expect(save).not.toHaveBeenCalled()
      expect(network.signIn).not.toHaveBeenCalled()
      await act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-demo-action=${state}]`)!.click(),
      )
      expect((await signupLink()).textContent).toBe('Bei Qivo registrieren')
      expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
        accountId: 'nora',
        locale: 'de',
        onlyIfUnset: true,
      })
      expect(network.signIn).toHaveBeenCalledOnce()
    },
  )

  it('keeps a failed choice out of the next demo if the first ends during preparation', async () => {
    network.getSession.mockReturnValueOnce(new Promise(() => {}))
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    const save = await showDemo(null, demoCatalogs({ './locales/fr/workspace.json': download }))
    await choose(container.querySelector('select')!, 'fr')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    await endWith(new DemoSessionEnded('lost'))
    network.getSession.mockResolvedValueOnce({ data: null, error: null })
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-demo-action=lost]')!.click(),
    )
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(document.querySelector('[role=alert]')).toBeNull()
    expect(download).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledExactlyOnceWith('preferences:setLanguage', {
      accountId: 'nora',
      locale: 'en',
      onlyIfUnset: true,
    })
  })

  it('retries missing English files without also retrying French or starting the demo again', async () => {
    history.replaceState(null, '', '/app?lang=fr')
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    const board = vi
      .fn(async () => ({ title: 'Board' }))
      .mockRejectedValueOnce(new Error('Offline'))
    const { save } = await startFreshDemo(
      demoCatalogs({
        './locales/fr/workspace.json': download,
        './locales/en/board.json': board,
        './locales/fr/board.json': async () => ({ title: 'Tableau' }),
      }),
    )
    expect(document.querySelector('[role=alert]')?.textContent).toContain('language files')
    expect(container.querySelector('[data-demo-banner]')).toBeNull()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-language-retry]')!.click(),
    )
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    expect(download).toHaveBeenCalledOnce()
    expect(network.loadStore).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })

  it('does not save English when the suggested demo language fails to load', async () => {
    history.replaceState(null, '', '/app?lang=fr')
    const download = vi.fn(async () => french).mockRejectedValueOnce(new Error('Offline'))
    const { language, save } = await startFreshDemo(
      demoCatalogs({ './locales/fr/workspace.json': download }),
    )
    expect(language.value).toBe('en')
    expect((await signupLink()).textContent).toBe('Sign up for Qivo')
    expect(save).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
    expect(download).toHaveBeenCalledOnce()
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
