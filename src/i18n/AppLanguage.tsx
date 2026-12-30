import type { i18n } from 'i18next'
import { type ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { Button } from '../components/ui/button'
import { reloadPage } from '../lib/pageHistory'
import { createAppI18n } from './index'

export function AppLanguage({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<i18n | 'loading' | 'failed'>('loading')
  useEffect(() => {
    void createAppI18n(navigator.languages).then(setLanguage, () => setLanguage('failed'))
  }, [])
  useLayoutEffect(() => {
    const html = document.documentElement
    html.lang = typeof language === 'string' ? 'en' : language.language
    html.dir = typeof language === 'string' ? 'ltr' : language.dir()
  }, [language])

  if (typeof language !== 'string')
    return <I18nextProvider i18n={language}>{children}</I18nextProvider>

  return (
    <main className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      {language === 'loading' ? (
        <div role="status" aria-busy="true" className="text-muted-foreground">
          Qivo
        </div>
      ) : (
        <>
          <p role="alert">Qivo couldn’t load its language files.</p>
          <Button data-language-retry noTooltip onClick={reloadPage}>
            Try again
          </Button>
        </>
      )}
    </main>
  )
}
