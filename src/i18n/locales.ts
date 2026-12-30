import { type Locale, languageOptions } from '../../convex/lib/locales'
import { DEMO_MODE } from '../lib/demoMode'

export type { Locale }

export const languageNames: Record<Locale, string> = {
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
  sv: 'Svenska',
  nb: 'Norsk bokmål',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  ja: '日本語',
  ko: '한국어',
  'pt-PT': 'Português',
  it: 'Italiano',
  pl: 'Polski',
  nl: 'Nederlands',
  ru: 'Русский',
  tr: 'Türkçe',
  uk: 'Українська',
  ro: 'Română',
  da: 'Dansk',
  fi: 'Suomi',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
}

declare const __QIVO_REVIEW_TRANSLATIONS__: boolean

export const { locales: releasedLocales, isLocale } = languageOptions(
  typeof __QIVO_REVIEW_TRANSLATIONS__ === 'undefined'
    ? import.meta.env.MODE === 'test'
    : __QIVO_REVIEW_TRANSLATIONS__,
)

export function isAdminPage() {
  return (
    !DEMO_MODE &&
    typeof location !== 'undefined' &&
    /^\/admin(?:\.html|\/|$)/.test(location.pathname)
  )
}

function languageKey() {
  return isAdminPage() ? 'qivo-admin-language' : 'qivo-language'
}

export function readLastLanguage(): Locale | null {
  try {
    const saved = localStorage.getItem(languageKey())
    return isLocale(saved) ? saved : null
  } catch {
    return null
  }
}

export function rememberLanguage(locale: Locale) {
  if (!isLocale(locale)) return
  clearLanguageHint()
  try {
    localStorage.setItem(languageKey(), locale)
  } catch {}
}

function hintKey() {
  return `${languageKey()}-hint`
}

export function clearLanguageHint() {
  try {
    sessionStorage.removeItem(hintKey())
  } catch {}
}

export function initialLanguage() {
  const saved = readLastLanguage()
  if (saved) return saved
  const hint = new URLSearchParams(location.search).get('lang')
  if (hint !== null) return matchLocale([hint], releasedLocales)
  try {
    const suggested = sessionStorage.getItem(hintKey())
    if (isLocale(suggested)) return suggested
  } catch {}
  return 'en'
}

export function consumeLanguageHint() {
  const hint = new URLSearchParams(location.search).get('lang')
  if (hint === null) return
  const suggested = matchLocale([hint], releasedLocales)
  clearLanguageHint()
  if (!readLastLanguage() && suggested !== 'en') {
    try {
      sessionStorage.setItem(hintKey(), suggested)
    } catch {}
  }
  const url = new URL(location.href)
  url.searchParams.delete('lang')
  try {
    history.replaceState(history.state, '', url)
  } catch {}
}

export function matchLocale(languages: readonly string[], available: readonly string[]): string {
  for (const tag of languages) {
    let locale: Intl.Locale
    try {
      locale = new Intl.Locale(tag)
    } catch {
      continue
    }

    if (available.includes(locale.baseName)) return locale.baseName
    if (locale.language === 'pt' && available.includes('pt-PT')) return 'pt-PT'
    const shared =
      locale.language === 'zh' ? `zh-${locale.script ?? locale.maximize().script}` : locale.language
    if (available.includes(shared)) return shared
  }
  return 'en'
}
