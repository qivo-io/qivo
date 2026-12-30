// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { getFunctionName } from 'convex/server'
import { act, type ComponentProps, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import { sendMutation } from '../admin/convex'
import { Textarea } from '../components/ui/textarea'
import { TooltipProvider } from '../components/ui/tooltip'
import { SLOW_SAVE_MS, syncStatus } from '../lib/syncStatus'
import { P } from '../store/planner'
import { AppLanguage } from './AppLanguage'
import { type Catalogs, getAppI18n } from './index'
import { LanguageAccount } from './LanguageAccount'
import { LanguageSelect } from './LanguageSelect'
import type { Locale } from './locales'
import common from './locales/en/common.json'
import { useLanguageAccount } from './useLanguageAccount'

type Preference = { accountId: string; locale: Locale | null }

type Client = ComponentProps<typeof LanguageAccount>['client']
const query = vi.fn<Client['query']>()
type Save = ComponentProps<typeof LanguageAccount>['saveLanguage']
const mutation = vi.hoisted(() =>
  vi.fn<(ref: typeof api.preferences.setLanguage, ...args: Parameters<Save>) => ReturnType<Save>>(),
)
vi.mock('../lib/convex', () => ({ convex: { mutation }, live: {} }))
vi.mock('../lib/auth', () => ({}))
let connected: boolean
let connectionCount: number
const connectionState = () => ({ isWebSocketConnected: connected, connectionCount })
const catalogs: Catalogs = {
  locales: ['en', 'de', 'es', 'fr'],
  loaders: {
    './locales/en/common.json': async () => common,
    './locales/en/auth.json': async () => ({}),
    './locales/de/common.json': async () => common,
    './locales/de/auth.json': async () => ({}),
    './locales/es/common.json': async () => common,
    './locales/es/auth.json': async () => ({}),
    './locales/fr/common.json': async () => {
      throw new Error('Offline')
    },
    './locales/fr/auth.json': async () => ({}),
  },
}

let root: Root
let gate: ReturnType<typeof useLanguageAccount>
let loaders: Catalogs['loaders']

function Gate({ id }: { id: string | null }) {
  const callbacks = useLanguageAccount(id)
  useLayoutEffect(() => {
    gate = callbacks
  }, [callbacks])
  if (id && callbacks.languageStartup) return callbacks.languageStartup
  return (
    <>
      <Textarea defaultValue="" />
      <LanguageSelect />
    </>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('crypto', webcrypto)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  loaders = { ...catalogs.loaders }
  query.mockReset()
  mutation.mockReset().mockResolvedValue(null)
  connected = true
  connectionCount = 1
  syncStatus.setSocket({ connected, everConnected: true })
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(id: string | null, page = 1) {
  const admin = location.pathname === '/admin'
  await act(async () =>
    root.render(
      <AppLanguage key={page} catalogs={{ ...catalogs, loaders }}>
        <TooltipProvider>
          <LanguageAccount
            admin={admin}
            client={{ query, connectionState }}
            saveLanguage={
              admin ? (choice) => sendMutation(api.preferences.setLanguage, choice) : P.setLanguage
            }
          >
            <Gate id={id} />
          </LanguageAccount>
        </TooltipProvider>
      </AppLanguage>,
    ),
  )
  await settle()
}

async function settle() {
  await act(async () => vi.advanceTimersByTimeAsync(10))
}

function select() {
  return document.querySelector('select')!
}

async function choose(locale: Locale) {
  await act(async () => {
    select().value = locale
    select().dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}

it('lists languages alphabetically by their native names', async () => {
  await render(null)
  expect(Array.from(select().options, ({ value, label }) => [value, label])).toEqual([
    ['id', 'Bahasa Indonesia'],
    ['da', 'Dansk'],
    ['de', 'Deutsch'],
    ['en', 'English'],
    ['es', 'Español'],
    ['fr', 'Français'],
    ['it', 'Italiano'],
    ['nl', 'Nederlands'],
    ['nb', 'Norsk bokmål'],
    ['pl', 'Polski'],
    ['pt-PT', 'Português'],
    ['ro', 'Română'],
    ['fi', 'Suomi'],
    ['sv', 'Svenska'],
    ['vi', 'Tiếng Việt'],
    ['tr', 'Türkçe'],
    ['ru', 'Русский'],
    ['uk', 'Українська'],
    ['hi', 'हिन्दी'],
    ['ko', '한국어'],
    ['ja', '日本語'],
    ['zh-Hans', '简体中文'],
    ['zh-Hant', '繁體中文'],
  ])
})

it('uses each account’s own language and leaves an unset account in English without saving', async () => {
  localStorage.setItem('qivo-language', 'es')
  query.mockResolvedValueOnce({ accountId: 'ana', locale: 'de' })
  query.mockResolvedValueOnce({ accountId: 'ben', locale: null })
  await render(null)
  expect(select().value).toBe('es')
  expect(query).not.toHaveBeenCalled()
  await render('ana')
  expect(select().selectedOptions[0].textContent).toBe('Deutsch')
  expect(localStorage.getItem('qivo-language')).toBe('de')
  await render('ben')
  expect(document.documentElement.lang).toBe('en')
  expect(mutation).not.toHaveBeenCalled()
})

it('keeps a website suggestion through refresh and a cancelled sign-in until a login opens', async () => {
  history.replaceState(null, '', '/app?lang=de-AT#signup')
  await render(null)
  expect(location.search + location.hash).toBe('#signup')
  await render(null, 2)
  expect(select().value).toBe('de')
  history.replaceState(null, '', '/app?lang=es')
  await render(null, 3)
  expect(select().value).toBe('es')
  history.replaceState(null, '', '/admin')
  await render(null, 4)
  expect(select().value).toBe('en')
  history.replaceState(null, '', '/app?error=access_denied')
  await render(null, 5)
  expect(select().value).toBe('es')
  expect(localStorage.getItem('qivo-language')).toBeNull()
  gate.signedIn('ben')
  query.mockResolvedValueOnce({ accountId: 'ben', locale: null })
  await render('ben', 5)
  expect(select().value).toBe('en')
  expect(mutation).not.toHaveBeenCalled()
  await render(null, 6)
  expect(select().value).toBe('en')
})

it('uses the language another session saved while signup was loading', async () => {
  localStorage.setItem('qivo-language', 'es')
  await render(null)
  gate.signedIn('ana', gate.signupLanguage())
  query.mockResolvedValueOnce({ accountId: 'ana', locale: null })
  mutation.mockResolvedValueOnce('de')
  await render('ana')
  expect(select().value).toBe('de')
  expect(localStorage.getItem('qivo-language')).toBe('de')
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'es',
    onlyIfUnset: true,
  })
})

it('applies a sign-in choice only after the matching account opens, preserving the draft', async () => {
  await render(null)
  const draft = document.querySelector('textarea')!
  draft.value = 'Draft'
  await choose('es')
  expect(document.querySelector('textarea')?.value).toBe('Draft')
  expect(mutation).not.toHaveBeenCalled()
  gate.signedIn('ana')
  query.mockResolvedValueOnce({ accountId: 'ana', locale: 'de' })
  await render('ana')
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'es',
  })
  expect(getFunctionName(mutation.mock.calls[0][0])).toBe('preferences:setLanguage')
  expect(document.documentElement.lang).toBe('es')
})

it('carries a sign-up choice through email verification only once on this browser', async () => {
  await render(null)
  await choose('es')
  await gate.awaitingVerification('ana@example.test')
  await render(null, 2)
  await gate.verified('ana', 'ana@example.test')
  query.mockResolvedValue({ accountId: 'ana', locale: null })
  await render('ana', 2)
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'es',
  })
  await render(null, 3)
  await gate.verified('ana', 'ana@example.test')
  await render('ana', 3)
  expect(select().value).toBe('en')
  expect(mutation).toHaveBeenCalledTimes(1)
})

it('ignores a verification choice for another address or an expired link', async () => {
  await render(null)
  await choose('es')
  await gate.awaitingVerification('ana@example.test')
  await render(null, 2)
  await gate.verified('ben', 'ben@example.test')
  query.mockResolvedValueOnce({ accountId: 'ben', locale: null })
  await render('ben', 2)
  expect(select().value).toBe('en')
  await render(null, 3)
  await choose('de')
  await gate.awaitingVerification('ana@example.test')
  vi.advanceTimersByTime(3_600_001)
  await render(null, 4)
  await gate.verified('ana', 'ana@example.test')
  query.mockResolvedValueOnce({ accountId: 'ana', locale: 'es' })
  await render('ana', 4)
  expect(select().value).toBe('es')
  expect(mutation).not.toHaveBeenCalled()
})

it('keeps a provider choice across a verified redirect but never applies it to a different login', async () => {
  await render(null)
  await choose('de')
  gate.providerStarted('google-attempt')
  await render(null, 2)
  gate.providerReturned('ana', 'google-attempt')
  query.mockResolvedValueOnce({ accountId: 'ana', locale: null })
  await render('ana', 2)
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'de',
  })
  await render(null, 2)
  await choose('es')
  gate.providerStarted('microsoft-attempt')
  await render(null, 3)
  gate.providerReturned('ana', 'microsoft-attempt')
  query.mockResolvedValueOnce({ accountId: 'ben', locale: null })
  await render('ben', 3)
  expect(select().value).toBe('en')
  expect(mutation).toHaveBeenCalledTimes(1)
})

it('ignores a previous login’s late reply after an account switch', async () => {
  let finish!: (value: Preference) => void
  query.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  query.mockResolvedValueOnce({ accountId: 'ben', locale: 'de' })
  await render('ana')
  await render('ben')
  finish({ accountId: 'ana', locale: 'es' })
  await settle()
  expect(select().value).toBe('de')
  expect(localStorage.getItem('qivo-language')).toBe('de')
})

it('does not send a login choice to a different account on the connection', async () => {
  await render(null)
  await choose('es')
  gate.signedIn('ana')
  query.mockResolvedValueOnce({ accountId: 'ben', locale: 'de' })
  await render('ana')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t check')
  expect(select().value).toBe('en')
  query.mockResolvedValueOnce({ accountId: 'ben', locale: 'de' })
  await render('ben')
  expect(select().value).toBe('de')
  expect(mutation).not.toHaveBeenCalled()
})

it('keeps the saved choice after a refused change and retries the requested language', async () => {
  query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
  mutation.mockRejectedValueOnce(new Error('Refused'))
  await render('ana')
  await choose('es')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t save')
  expect(select().value).toBe('de')
  expect(localStorage.getItem('qivo-language')).toBe('de')
  await act(async () => document.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  await settle()
  expect(mutation).toHaveBeenLastCalledWith(expect.anything(), { accountId: 'ana', locale: 'es' })
  expect(select().value).toBe('es')
  expect(localStorage.getItem('qivo-language')).toBe('es')
  expect(document.querySelector('[role=alert]')).toBeNull()
})

it('keeps the current language when a manual switch cannot read the preference', async () => {
  query.mockResolvedValueOnce({ accountId: 'ana', locale: 'de' })
  await render('ana')
  query.mockRejectedValueOnce(new Error('Offline'))
  await choose('es')
  expect(select().value).toBe('de')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('hasn’t changed')
  expect(localStorage.getItem('qivo-language')).toBe('de')
  expect(mutation).not.toHaveBeenCalled()
})

it.each(['/app', '/admin'])(
  'refuses an offline switch in %s and counts the retry until saved',
  async (path) => {
    history.replaceState(null, '', path)
    query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
    await render('ana')
    connected = false
    await choose('es')
    expect(query).toHaveBeenCalledTimes(1)
    expect(select().value).toBe('de')
    expect(mutation).not.toHaveBeenCalled()
    connected = true
    connectionCount++
    let saved!: () => void
    mutation.mockReturnValueOnce(
      new Promise((resolve) => {
        saved = () => resolve(null)
      }),
    )
    await act(async () => document.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
    await settle()
    try {
      expect(mutation).toHaveBeenCalledTimes(1)
      const [ref, choice] = mutation.mock.calls[0]
      expect(getFunctionName(ref)).toBe('preferences:setLanguage')
      expect(choice).toEqual({ accountId: 'ana', locale: 'es' })
      expect(syncStatus.unconfirmed()).toBe(1)
    } finally {
      saved()
      await settle()
    }
    expect(syncStatus.unconfirmed()).toBe(0)
    expect(select().value).toBe('es')
  },
)

it('does not send a language change after reconnecting during the preference check', async () => {
  query.mockResolvedValueOnce({ accountId: 'ana', locale: 'de' })
  await render('ana')
  const spanish = vi.fn(async () => common)
  loaders['./locales/es/common.json'] = spanish
  let checked!: () => void
  query.mockReturnValueOnce(
    new Promise((resolve) => {
      checked = () => resolve({ accountId: 'ana', locale: 'de' })
    }),
  )
  await choose('es')
  connectionCount++
  checked()
  await settle()
  expect(select().value).toBe('de')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Try again')
  expect(spanish).not.toHaveBeenCalled()
  expect(mutation).not.toHaveBeenCalled()
})

it('does not send a change when the browser goes offline as its translation finishes', async () => {
  query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
  await render('ana')
  let downloaded!: () => void
  loaders['./locales/es/common.json'] = () =>
    new Promise((resolve) => {
      downloaded = () => resolve(common)
    })
  await choose('es')
  let answered!: () => void
  syncStatus.setProbe(
    () =>
      new Promise<void>((resolve) => {
        answered = resolve
      }),
  )
  try {
    syncStatus.setOnline(false)
    downloaded()
    await settle()
    expect(select().value).toBe('de')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Try again')
    expect(mutation).not.toHaveBeenCalled()
  } finally {
    answered()
    syncStatus.setProbe(async () => {})
    syncStatus.setOnline(true)
    await settle()
  }
})

it('refuses a switch while another save has paused edits on a connected socket', async () => {
  query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
  await render('ana')
  const settleWrite = syncStatus.track(true)
  try {
    vi.advanceTimersByTime(SLOW_SAVE_MS)
    await choose('es')
    expect(query).toHaveBeenCalledTimes(1)
    expect(select().value).toBe('de')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Try again')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-hide-notice]')!.click())
    expect(document.querySelector('[role=alert]')?.textContent).not.toContain('Try again')
    await choose('en')
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Try again')
    expect(mutation).not.toHaveBeenCalled()
  } finally {
    settleWrite()
  }
})

it('uses English when a download fails and never saves the fallback', async () => {
  query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
  await render('ana')
  await choose('fr')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')
  expect(select().value).toBe('en')
  expect(localStorage.getItem('qivo-language')).toBe('de')
  expect(mutation).not.toHaveBeenCalled()
})

it('can sign in with Roadmap offline and retry opening it without losing the choice', async () => {
  const roadmap = vi.fn(async () => ({ title: 'Roadmap' }))
  roadmap.mockRejectedValueOnce(new Error('Offline'))
  loaders['./locales/en/roadmap.json'] = roadmap
  loaders['./locales/es/roadmap.json'] = async () => ({ title: 'Hoja de ruta' })
  query.mockResolvedValue({ accountId: 'ana', locale: null })
  await render(null)
  expect(select()?.value).toBe('en')
  await choose('es')
  expect(select().value).toBe('es')
  expect(roadmap).not.toHaveBeenCalled()
  gate.signedIn('ana')
  await render('ana')
  expect(document.querySelector('[role=alert]')?.textContent).toContain('language files')
  expect(document.querySelector('textarea')).toBeNull()
  expect(mutation).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-language-retry]')!.click())
  await settle()
  expect(getAppI18n()?.getResource('es', 'roadmap', 'title')).toBe('Hoja de ruta')
  expect(select().value).toBe('es')
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'es',
  })
})

it('waits for the account language before opening and keeps the editor during switches', async () => {
  let german!: () => void
  let spanish!: () => void
  loaders['./locales/en/board.json'] = async () => ({ title: 'Board' })
  loaders['./locales/de/board.json'] = () =>
    new Promise((resolve) => {
      german = () => resolve({ title: 'Board' })
    })
  loaders['./locales/es/board.json'] = () =>
    new Promise((resolve) => {
      spanish = () => resolve({ title: 'Tablero' })
    })
  query.mockResolvedValue({ accountId: 'ana', locale: 'de' })
  await render('ana')
  expect(document.querySelector('[role=status]')?.textContent).toBe('Qivo')
  expect(document.querySelector('textarea')).toBeNull()
  german()
  await settle()
  const draft = document.querySelector('textarea')!
  draft.value = 'Draft'
  await choose('es')
  expect(select().value).toBe('de')
  expect(document.querySelector('textarea')).toBe(draft)
  expect(mutation).not.toHaveBeenCalled()
  spanish()
  await settle()
  expect(select().value).toBe('es')
  expect(getAppI18n()?.getResource('es', 'board', 'title')).toBe('Tablero')
  expect(document.querySelector('textarea')?.value).toBe('Draft')
})
