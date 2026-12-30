// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Input } from '../components/ui/input'
import { TooltipProvider } from '../components/ui/tooltip'
import { AppLanguage } from './AppLanguage'
import { type Catalogs, getAppI18n } from './index'
import { useLanguage } from './languageContext'
import { readLastLanguage, rememberLanguage } from './locales'

let container: HTMLDivElement
let root: Root
let language: ReturnType<typeof useLanguage>
let loaders: Catalogs['loaders']

function Form() {
  const choice = useLanguage()
  useLayoutEffect(() => {
    language = choice
  }, [choice])
  const { t } = useTranslation('auth')
  const { t: common } = useTranslation('common')
  return (
    <>
      {t('form.signIn')} / {common('language.label')}
      <Input aria-label="Email" />
    </>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  container = document.createElement('div')
  root = createRoot(container)
  loaders = {
    './locales/en/auth.json': async () => ({ form: { signIn: 'Sign in' } }),
    './locales/en/common.json': async () => ({ language: { label: 'Language' } }),
    './locales/de/auth.json': async () => ({ form: { signIn: 'Anmelden' } }),
    './locales/de/common.json': async () => ({ language: { label: 'Sprache' } }),
    './locales/fr/auth.json': async () => ({ form: { signIn: 'Se connecter' } }),
    './locales/fr/common.json': async () => ({ language: { label: 'Langue' } }),
  }
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

async function open(path: string) {
  history.replaceState({ page: 2 }, '', path)
  await act(async () =>
    root.render(
      <AppLanguage catalogs={{ locales: ['en', 'de', 'fr'], loaders }}>
        <TooltipProvider>
          <Form />
        </TooltipProvider>
      </AppLanguage>,
    ),
  )
}

it('keeps planner and Admin choices separate and prefers the saved choice over the website', async () => {
  rememberLanguage('de')
  history.replaceState(null, '', '/admin/')
  expect(readLastLanguage()).toBeNull()
  rememberLanguage('fr')
  await open('/app?lang=fr#signup')
  expect(container.textContent).toBe('Anmelden / Sprache')
  expect(location.pathname + location.search + location.hash).toBe('/app#signup')
  history.replaceState(null, '', '/admin')
  expect(readLastLanguage()).toBe('fr')
})

it('matches a regional website hint despite invalid storage and preserves the landing', async () => {
  localStorage.setItem('qivo-language', 'unknown')
  await open('/app?keep=1&lang=de-AT#signup')
  expect(container.textContent).toBe('Anmelden / Sprache')
  expect(location.search + location.hash).toBe('?keep=1#signup')
  expect(history.state).toEqual({ page: 2 })
  expect(readLastLanguage()).toBeNull()
})

it('keeps draft languages out of the picker, saved choices and links in a public build', async () => {
  vi.stubGlobal('__QIVO_REVIEW_TRANSLATIONS__', false)
  vi.resetModules()
  try {
    const { TooltipProvider } = await import('../components/ui/tooltip')
    const { LanguageSelect } = await import('./LanguageSelect')
    const languages = await import('./locales')
    const { createAppI18n } = await import('./index')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <LanguageSelect />
        </TooltipProvider>,
      ),
    )
    expect(Array.from(container.querySelectorAll('option'), (option) => option.value)).toEqual([
      'en',
    ])
    history.replaceState(null, '', '/app?lang=de-AT')
    localStorage.setItem('qivo-language', 'fr')
    expect(languages.initialLanguage()).toBe('en')
    languages.rememberLanguage('en')
    languages.rememberLanguage('de')
    expect(localStorage.getItem('qivo-language')).toBe('en')
    expect((await createAppI18n(['es'])).language).toBe('en')
  } finally {
    vi.resetModules()
  }
})

it('starts in English without a valid hint or storage even on a German browser', async () => {
  vi.stubGlobal('navigator', { languages: ['de'] })
  const denied = () => {
    throw new DOMException('Denied', 'SecurityError')
  }
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied })
  rememberLanguage('fr')
  await open('/app?lang=unknown_XX')
  expect(container.textContent).toBe('Sign in / Language')
  expect(readLastLanguage()).toBeNull()
})

it.each([
  ['/admin', 'adminUsers', 'board'],
  ['/app', 'board', 'adminUsers'],
])('defers %s features until sign-in and only loads that app', async (path, included, excluded) => {
  const feature = vi.fn(async () => ({ title: 'Page' }))
  const unrelated = vi.fn(async () => ({ title: 'Unrelated' }))
  const unused = vi.fn(async () => ({ title: 'Non sélectionné' }))
  for (const locale of ['de', 'en']) {
    loaders[`./locales/${locale}/${included}.json`] = feature
    loaders[`./locales/${locale}/ui.json`] = async () => ({ close: 'Close' })
    loaders[`./locales/${locale}/${excluded}.json`] = unrelated
  }
  loaders[`./locales/fr/${included}.json`] = unused
  await open(`${path}?lang=de`)
  expect(container.textContent).toBe('Anmelden / Sprache')
  expect(feature).not.toHaveBeenCalled()
  await act(async () => {
    expect(await language.choose('de', 'workspace')).toBe(true)
  })
  for (const locale of ['de', 'en']) {
    expect(getAppI18n()?.getResource(locale, included, 'title')).toBe('Page')
    expect(getAppI18n()?.getResource(locale, 'ui', 'close')).toBe('Close')
  }
  expect(unrelated).not.toHaveBeenCalled()
  expect(unused).not.toHaveBeenCalled()
})

it('switches both namespaces together without losing a draft or saving the selection', async () => {
  let finish!: () => void
  loaders['./locales/de/auth.json'] = () =>
    new Promise((resolve) => {
      finish = () => resolve({ form: { signIn: 'Anmelden' } })
    })
  await open('/app')
  const email = container.querySelector('input')!
  email.value = 'draft@example.test'
  let switched!: Promise<boolean>
  await act(async () => {
    switched = language.choose('de')
  })
  expect(language.busy).toBe(true)
  expect(container.textContent).toBe('Sign in / Language')
  expect(document.documentElement.lang).toBe('en')
  await act(async () => {
    finish()
    expect(await switched).toBe(true)
  })
  expect(language.busy).toBe(false)
  expect(language.locale).toBe('de')
  expect(getAppI18n()?.language).toBe('de')
  expect(document.documentElement.lang).toBe('de')
  expect(document.documentElement.dir).toBe('ltr')
  expect(container.textContent).toBe('Anmelden / Sprache')
  expect(container.querySelector('input')?.value).toBe('draft@example.test')
  expect(readLastLanguage()).toBeNull()
})

it('falls back to English on a timeout and ignores the late translation', async () => {
  let finish!: () => void
  loaders['./locales/fr/common.json'] = () =>
    new Promise((resolve) => {
      finish = () => resolve({ language: { label: 'Langue' } })
    })
  rememberLanguage('de')
  await open('/app')
  expect(container.textContent).toBe('Anmelden / Sprache')
  await act(async () => {
    const switched = language.choose('fr')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await switched).toBe(false)
    finish()
  })
  expect(container.textContent).toBe('Sign in / Language')
  expect(document.documentElement.lang).toBe('en')
  expect(readLastLanguage()).toBe('de')
})

it('keeps a newer selection when an earlier download finishes later', async () => {
  let finish!: () => void
  loaders['./locales/de/common.json'] = () =>
    new Promise((resolve) => {
      finish = () => resolve({ language: { label: 'Sprache' } })
    })
  await open('/app')
  await act(async () => {
    const earlier = language.choose('de')
    expect(await language.choose('fr')).toBe(true)
    finish()
    expect(await earlier).toBe(false)
  })
  expect(container.textContent).toBe('Se connecter / Langue')
  expect(document.documentElement.lang).toBe('fr')
  expect(getAppI18n()?.language).toBe('fr')
})
