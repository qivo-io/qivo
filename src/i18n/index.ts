import { createInstance, type i18n, type ResourceLanguage } from 'i18next'
import resourcesToBackend from 'i18next-resources-to-backend'
import { withinRequestBudget } from '../lib/authSession'
import { matchLocale, releasedLocales } from './locales'
import type common from './locales/en/common.json'
import englishUrl from './locales/en/common.json?url&no-inline'

type Catalogs = {
  locales: readonly string[]
  loaders: Record<string, (signal: AbortSignal) => Promise<ResourceLanguage>>
}

const catalogs: Catalogs = {
  locales: releasedLocales,
  loaders: import.meta.glob<ResourceLanguage>('./locales/*/*.json', { import: 'default' }),
}

type MessageKeys<T> = { [K in keyof T]: T[K] extends string ? true : MessageKeys<T[K]> }
type MessageTree = { [key: string]: true | MessageTree }

const commonKeys: MessageKeys<typeof common> = {
  actions: { hideNotice: true },
  desktopSignIn: { continue: true, open: true },
  appUpdates: {
    title: true,
    updateNow: true,
    messages: { updating: true, offline: true, edits: true, updateNow: true, soon: true },
  },
}

function isCatalog(value: unknown, keys: MessageTree): value is ResourceLanguage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const messages = Object.entries(value)
  const expected = Object.keys(keys)
  return (
    messages.length === expected.length &&
    messages.every(([key, message]) => {
      if (!expected.includes(key)) return false
      return keys[key] === true
        ? typeof message === 'string' && message.trim() !== ''
        : isCatalog(message, keys[key])
    })
  )
}

// A browser can remember a failed module import until the page reloads.
export const retryCatalogs: Catalogs = {
  locales: releasedLocales,
  loaders: {
    ...catalogs.loaders,
    './locales/en/common.json': async (signal) => {
      const response = await fetch(englishUrl, { signal, mode: 'same-origin', cache: 'no-store' })
      if (!response.ok) throw new Error('English download failed')
      const messages: unknown = await response.json()
      if (!isCatalog(messages, commonKeys)) throw new Error('Invalid English catalog')
      return messages
    },
  },
}

export async function createAppI18n(
  languages: readonly string[],
  { locales, loaders }: Catalogs = catalogs,
): Promise<i18n> {
  const language = matchLocale(languages, locales)
  const instance = createInstance()
  const backend = resourcesToBackend(async (locale: string, namespace: string) => {
    if (!locales.includes(locale) || namespace !== 'common') {
      throw new Error('Unsupported catalog')
    }
    const load = loaders[`./locales/${locale}/${namespace}.json`]
    if (!load) throw new Error('Missing catalog')
    return withinRequestBudget(load)
  })

  await instance.use(backend).init({
    lng: language,
    supportedLngs: locales,
    fallbackLng: 'en',
    load: 'currentOnly',
    ns: ['common'],
    defaultNS: 'common',
    returnEmptyString: false,
    parseMissingKeyHandler: () => '',
    interpolation: { escapeValue: false },
  })

  if (!instance.hasResourceBundle('en', 'common')) {
    throw new Error('English messages unavailable')
  }
  if (!instance.hasResourceBundle(language, 'common')) {
    await instance.changeLanguage('en')
  }
  return instance
}
