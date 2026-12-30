// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { getFunctionName } from 'convex/server'
import { act, type ComponentProps, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Textarea } from '../components/ui/textarea'
import { TooltipProvider } from '../components/ui/tooltip'
import { startProviderSignIn } from '../lib/providerSignIn'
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
const mutation = vi.fn<Client['mutation']>()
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
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(id: string | null, page = 1) {
  await act(async () =>
    root.render(
      <AppLanguage key={page} catalogs={{ ...catalogs, loaders }}>
        <TooltipProvider>
          <LanguageAccount client={{ query, mutation }}>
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
  const callback = startProviderSignIn('https://qivo.io/app', 'google')
  gate.providerStarted(callback)
  await render(null, 2)
  gate.providerReturned(new URL(callback).searchParams, 'ana')
  query.mockResolvedValueOnce({ accountId: 'ana', locale: null })
  await render('ana', 2)
  expect(mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    accountId: 'ana',
    locale: 'de',
  })
  await render(null, 2)
  await choose('es')
  const next = startProviderSignIn('https://qivo.io/app', 'azure')
  gate.providerStarted(next)
  await render(null, 3)
  gate.providerReturned(new URL(next).searchParams, 'ana')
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
