import type { i18n } from 'i18next'
import { type ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { Button } from '../components/ui/button'
import { reloadPage } from '../lib/pageHistory'
import { createAppI18n, retryCatalogs } from './index'

type Props = { children: ReactNode; preserveLanding?: boolean }

export function AppLanguage({ children, preserveLanding = false }: Props) {
  const [language, setLanguage] = useState<i18n | 'loading' | 'retrying' | 'failed'>('loading')
  useEffect(() => {
    if (language !== 'loading' && language !== 'retrying') return
    let active = true
    const catalogs = language === 'retrying' ? retryCatalogs : undefined
    void createAppI18n(navigator.languages, catalogs)
      .catch(() => 'failed' as const)
      .then((result) => {
        if (active) setLanguage(result)
      })
    return () => {
      active = false
    }
  }, [language])
  useLayoutEffect(() => {
    const html = document.documentElement
    html.lang = typeof language === 'string' ? 'en' : language.language
    html.dir = typeof language === 'string' ? 'ltr' : language.dir()
  }, [language])

  if (typeof language !== 'string')
    return <I18nextProvider i18n={language}>{children}</I18nextProvider>

  return (
    <main className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      {language === 'failed' ? (
        <p role="alert">Qivo couldn’t load its language files.</p>
      ) : (
        <div role="status" aria-busy="true" className="text-muted-foreground">
          Qivo
        </div>
      )}
      {language !== 'loading' && (
        <Button
          data-language-retry
          noTooltip
          aria-disabled={language === 'retrying' || undefined}
          className="aria-disabled:cursor-progress aria-disabled:opacity-55"
          onClick={() => {
            if (language === 'retrying') return
            if (preserveLanding) setLanguage('retrying')
            else reloadPage()
          }}
        >
          Try again
        </Button>
      )}
    </main>
  )
}
