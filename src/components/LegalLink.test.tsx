// @vitest-environment jsdom
import { createInstance } from 'i18next'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import de from '../i18n/locales/de/common.json'
import en from '../i18n/locales/en/common.json'
import { LegalLinks } from './LegalLink'

it('updates both legal link labels when the language changes and keeps their destinations', async () => {
  const language = createInstance()
  await language.init({ lng: 'en', resources: { en: { common: en }, de: { common: de } } })
  const container = document.createElement('div')
  const root = createRoot(container)
  const links = () => [...container.querySelectorAll('a')].map((a) => [a.textContent, a.pathname])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={language}>
          <LegalLinks />
        </I18nextProvider>,
      ),
    )
    expect(links()).toEqual([
      ['Terms of service', '/terms/'],
      ['Privacy notice', '/privacy/'],
    ])
    await act(async () => {
      await language.changeLanguage('de')
    })
    expect(links()).toEqual([
      ['Nutzungsbedingungen', '/terms/'],
      ['Datenschutzhinweise', '/privacy/'],
    ])
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
