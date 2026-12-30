import { DEMO_MODE } from '../lib/demoMode'
import { readDemoMarker } from '../lib/demoSession'
import { isLocale, type Locale } from './locales'
import { currentLocale } from './text'
import type { LanguageSelection } from './useLanguageAccount'

const KEY = 'qivo:opening-demo'
const WELCOME_KEY = 'qivo:demo-welcome-language'

type Draft = {
  expiresAt: number | null
  creating?: string
  locale?: Locale
}

function read(expiresAt: number | null): Draft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    if (draft?.expiresAt === expiresAt)
      return {
        expiresAt,
        creating: typeof draft.creating === 'string' ? draft.creating : undefined,
        locale: isLocale(draft.locale) ? draft.locale : undefined,
      }
  } catch {}
  return null
}

function write(draft: Draft | null) {
  try {
    if (draft) sessionStorage.setItem(KEY, JSON.stringify(draft))
    else sessionStorage.removeItem(KEY)
  } catch {}
}

function welcomeLanguage() {
  try {
    const welcome = localStorage.getItem(WELCOME_KEY)
    if (isLocale(welcome)) return welcome
  } catch {}
}

function setWelcomeLanguage(locale: Locale | null) {
  try {
    if (locale) localStorage.setItem(WELCOME_KEY, locale)
    else localStorage.removeItem(WELCOME_KEY)
  } catch {}
}

export function preparingDemo(creating: boolean, orgId: string | null, expiresAt: number | null) {
  if (!creating) return read(expiresAt)?.creating === orgId
  if (orgId) write({ expiresAt, creating: orgId, locale: welcomeLanguage() })
  return true
}

export function activeDemo() {
  const marker = readDemoMarker(localStorage)
  return marker?.state === 'started' ? marker : null
}

export function pendingDemoLanguage() {
  if (!DEMO_MODE) return null
  const expiresAt = activeDemo()?.expiresAt
  return expiresAt ? read(expiresAt)?.locale : welcomeLanguage()
}

export function keepDemoLanguage({ locale, onlyIfUnset }: LanguageSelection) {
  const expiresAt = activeDemo()?.expiresAt
  if (expiresAt) {
    const draft = read(expiresAt)
    if (onlyIfUnset && !draft?.creating) return
    write({ ...draft, expiresAt, locale })
    return
  }
  setWelcomeLanguage(locale)
}

export function endDemoLanguage(marker: ReturnType<typeof readDemoMarker>) {
  const prepared = marker?.expiresAt ? read(marker.expiresAt)?.locale : undefined
  write(null)
  if (prepared && prepared === currentLocale()) setWelcomeLanguage(prepared)
  else if (marker?.state === 'started' && marker.expiresAt !== null) setWelcomeLanguage(null)
}

export function clearDemoLanguage() {
  write(null)
  setWelcomeLanguage(null)
}
