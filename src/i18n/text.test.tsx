// @vitest-environment jsdom
import { createInstance } from 'i18next'
import { act, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppI18n } from './active'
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
