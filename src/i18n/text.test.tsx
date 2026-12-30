// @vitest-environment jsdom
import { createInstance } from 'i18next'
import { act, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppI18n } from './active'
import { createAppI18n } from './index'
import { currentLocale, messages, useCurrentLocale, useText } from './text'

afterEach(() => {
  setAppI18n(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function Notice() {
  const t = useText('common')
  const label = useMemo(() => t('actions.hideNotice'), [t])
  return `${useCurrentLocale()}: ${label}`
}

it('gives isolated views and helpers English without requiring a provider', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const warn = vi.spyOn(console, 'warn')
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<Notice />))
    expect(container.textContent).toBe('en: Hide notice')
    expect(messages('tasks')('openFile', { file: 'A & B' })).toBe('Open A & B')
    expect(warn).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})

it('refreshes memoized labels and the locale when the provider changes language', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const instance = createInstance()
  await instance.init({
    lng: 'en',
    resources: {
      en: { common: { actions: { hideNotice: 'Hide notice' } } },
      fr: { common: { actions: { hideNotice: 'Masquer' } } },
    },
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={instance}>
          <Notice />
        </I18nextProvider>,
      ),
    )
    expect(container.textContent).toBe('en: Hide notice')
    await act(async () => {
      await instance.changeLanguage('fr')
    })
    expect(container.textContent).toBe('fr: Masquer')
  } finally {
    await act(async () => root.unmount())
  }
})

it('formats counts and picks plurals at call time without exposing missing IDs', async () => {
  const t = messages('adminOps')
  const instance = createInstance()
  await instance.init({
    lng: 'de',
    resources: {
      de: {
        adminOps: {
          sampleDate_one: '{{date}}: {{count}} Stunde',
          sampleDate_other: '{{date}}: {{count}} Stunden',
        },
      },
    },
  })
  setAppI18n(instance)
  expect(currentLocale()).toBe('de')
  expect(t('sampleDate', { date: 'Mai', count: 1 })).toBe('Mai: 1 Stunde')
  expect(t('sampleDate', { date: 'Mai', count: 1234.56789 })).toBe('Mai: 1.234,56789 Stunden')
  expect(t('audit')).toBe('')
})

it('formats remaining hours with the language’s plural forms and decimal separator', async () => {
  const t = messages('overview')
  const hours = () => [0, 1, 3, 1.5].map((count) => t('remainingHours', { count }))
  setAppI18n(await createAppI18n(['sv']))
  expect(hours()).toEqual(['0 timmar kvar', '1 timme kvar', '3 timmar kvar', '1,5 timmar kvar'])
  setAppI18n(await createAppI18n(['nb']))
  expect(hours()).toEqual(['0 timer igjen', '1 time igjen', '3 timer igjen', '1,5 timer igjen'])
  setAppI18n(await createAppI18n(['pt-PT']))
  expect(hours()).toEqual(['Restam 0 horas', 'Resta 1 hora', 'Restam 3 horas', 'Restam 1,5 horas'])
  setAppI18n(await createAppI18n(['fr']))
  expect(hours()).toEqual([
    '0 heure restante',
    '1 heure restante',
    '3 heures restantes',
    '1,5 heure restante',
  ])
  setAppI18n(await createAppI18n(['en']))
  expect(hours()).toEqual(['0 hours left', '1 hour left', '3 hours left', '1.5 hours left'])
})

it('uses the singular for one hour of weekly load with or without a capacity', () => {
  const t = messages('overview')
  expect(t('weekHours', { count: 1 })).toBe('1 hour this week')
  expect(t('weekShare', { count: 1, percent: '5%' })).toBe('5% of their week, 1 hour')
})

it('labels a single new member on the Admin dashboard', () => {
  const t = messages('adminShell')
  expect(t('newMembers', { count: 1 })).toBe('1 new member')
  expect(t('newMembers', { count: 2 })).toBe('2 new members')
})
