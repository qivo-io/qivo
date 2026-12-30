import type { i18n } from 'i18next'
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { I18nextProvider } from 'react-i18next'
import { Button } from '../components/ui/button'
import { reloadPage } from '../lib/pageHistory'
import { setAppI18n } from './active'
import { pendingDemoLanguage } from './demoLanguage'
import { type Catalogs, createLanguageLoader, type LanguageScope } from './index'
import { LanguageContext } from './languageContext'
import { consumeLanguageHint, initialLanguage, isLocale, type Locale } from './locales'

type Props = { children: ReactNode; preserveLanding?: boolean; catalogs?: Catalogs }

export function AppLanguage({ children, preserveLanding = false, catalogs }: Props) {
  const [language, setLanguage] = useState<i18n | 'loading' | 'retrying' | 'failed'>('loading')
  const [load] = useState(() => createLanguageLoader(catalogs))
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  useLayoutEffect(() => {
    return () => {
      request.current++
      setAppI18n(undefined)
    }
  }, [])
  useEffect(() => {
    if (language !== 'loading' && language !== 'retrying') return
    let active = true
    void load([pendingDemoLanguage() ?? initialLanguage()], 'gate').then(
      (result) => {
        if (!active) return
        consumeLanguageHint()
        setAppI18n(result)
        setLanguage(result)
      },
      () => {
        if (active) setLanguage('failed')
      },
    )
    return () => {
      active = false
    }
  }, [language, load])
  const choose = useCallback(
    async (locale: Locale, scope: LanguageScope = 'gate') => {
      const current = ++request.current
      setBusy(true)
      const next = await load([locale], scope).catch((error) => {
        if (current === request.current) setBusy(false)
        throw error
      })
      if (current !== request.current) return false
      flushSync(() => {
        setAppI18n(next)
        setLanguage(next)
        setBusy(false)
      })
      return next.language === locale
    },
    [load],
  )
  useLayoutEffect(() => {
    const html = document.documentElement
    html.lang = typeof language === 'string' ? 'en' : language.language
    html.dir = typeof language === 'string' ? 'ltr' : language.dir()
  }, [language])

  if (typeof language !== 'string') {
    const locale = isLocale(language.language) ? language.language : 'en'
    return (
      <LanguageContext value={{ locale, choose, busy }}>
        <I18nextProvider i18n={language}>{children}</I18nextProvider>
      </LanguageContext>
    )
  }

  const retry = preserveLanding ? () => setLanguage('retrying') : reloadPage
  return (
    <LanguageStartup
      retry={language === 'loading' ? undefined : retry}
      retrying={language === 'retrying'}
    />
  )
}

export function LanguageStartup({ retry, retrying }: { retry?: () => void; retrying?: boolean }) {
  return (
    <main
      lang="en"
      className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
    >
      {retry && !retrying ? (
        <p role="alert">Qivo couldn’t load its language files.</p>
      ) : (
        <div role="status" aria-busy="true" className="text-muted-foreground">
          Qivo
        </div>
      )}
      {retry && (
        <Button
          data-language-retry
          noTooltip
          aria-disabled={retrying || undefined}
          className="aria-disabled:cursor-progress aria-disabled:opacity-55"
          onClick={() => {
            if (!retrying) retry()
          }}
        >
          Try again
        </Button>
      )}
    </main>
  )
}
