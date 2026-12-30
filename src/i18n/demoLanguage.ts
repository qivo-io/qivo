import { DEMO_MODE } from '../lib/demoMode'
import { readDemoMarker } from '../lib/demoSession'
import { isLocale, type Locale } from './locales'

const KEY = 'qivo:opening-demo'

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

export function preparingDemo(creating: boolean, orgId: string | null, expiresAt: number | null) {
  if (!creating) return read(expiresAt)?.creating === orgId
  if (orgId) write({ expiresAt, creating: orgId, locale: read(null)?.locale })
  return true
}

export function pendingDemoLanguage() {
  if (!DEMO_MODE) return null
  return read(readDemoMarker(localStorage)?.expiresAt ?? null)?.locale ?? null
}

export function keepDemoLanguage(locale: Locale | null) {
  if (!locale) return write(null)
  const expiresAt = readDemoMarker(localStorage)?.expiresAt ?? null
  write({ ...read(expiresAt), expiresAt, locale })
}
