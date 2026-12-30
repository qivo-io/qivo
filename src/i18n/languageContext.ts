import { createContext, useContext } from 'react'
import type { LanguageScope } from './index'
import type { Locale } from './locales'

type Language = {
  locale: Locale
  choose: (locale: Locale, scope?: LanguageScope) => Promise<boolean>
  busy: boolean
}

export const LanguageContext = createContext<Language>({
  locale: 'en',
  choose: async () => false,
  busy: false,
})

export function useLanguage() {
  return useContext(LanguageContext)
}
