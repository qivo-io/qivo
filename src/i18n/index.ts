import { createInstance, type i18n, type ResourceLanguage } from 'i18next'
import resourcesToBackend from 'i18next-resources-to-backend'
import { withinRequestBudget } from '../lib/authSession'
import { DEMO_MODE } from '../lib/demoMode'
import { isAdminPage, matchLocale, releasedLocales } from './locales'

export { getAppI18n } from './active'

export type Catalogs = {
  locales: readonly string[]
  loaders: Record<string, (signal: AbortSignal) => Promise<ResourceLanguage>>
}

const modules = import.meta.glob<ResourceLanguage>('./locales/*/*.json', { import: 'default' })
const urls = import.meta.glob<string>('./locales/*/*.json', {
  import: 'default',
  query: '?url&no-inline',
  eager: true,
})

type MessageTree = { [key: string]: true | MessageTree }
declare const __QIVO_CATALOG_KEYS__: Record<string, MessageTree>

export function isCatalog(
  value: unknown,
  keys: MessageTree,
  locale: string,
): value is ResourceLanguage {
  const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories
  function matches(node: unknown, expected: MessageTree): boolean {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false
    const messages = new Map<string, unknown>(Object.entries(node))
    for (const [key, shape] of Object.entries(expected)) {
      if (shape === true && key.endsWith('_one')) continue
      const names =
        shape === true && key.endsWith('_other')
          ? forms.map((form) => `${key.slice(0, -6)}_${form}`)
          : [key]
      for (const name of names) {
        const message = messages.get(name)
        if (shape === true) {
          if (typeof message !== 'string' || !message.trim()) return false
        } else if (!matches(message, shape)) return false
        messages.delete(name)
      }
    }
    return messages.size === 0
  }
  return matches(value, keys)
}

// A browser can remember a failed module import until the page reloads.
async function retryCatalog(path: string, namespace: string, locale: string, signal: AbortSignal) {
  const response = await fetch(urls[path], { signal, mode: 'same-origin', cache: 'no-store' })
  if (!response.ok) throw new Error('Language download failed')
  const messages: unknown = await response.json()
  if (!isCatalog(messages, __QIVO_CATALOG_KEYS__[namespace], locale))
    throw new Error('Invalid catalog')
  return messages
}

export type LanguageScope = 'gate' | 'workspace'

const shared = ['common', 'auth', 'ui', 'helpers', 'dates', 'projects']
const gate = ['common', 'auth', 'helpers', 'ui']
// Root notices, store startup and desktop notifications can run before App mounts.
const plannerStartup = ['dates', 'modals', 'store', 'planner', 'inbox']

function requiredNamespaces(loaders: Catalogs['loaders']) {
  const admin = isAdminPage()
  const namespaces = new Set(DEMO_MODE ? ['common'] : ['common', 'auth'])
  for (const path of Object.keys(loaders)) {
    const name = /^\.\/locales\/en\/([^/]+)\.json$/.exec(path)?.[1]
    if (!name || (DEMO_MODE && name === 'auth')) continue
    if (name.startsWith('admin') === admin || shared.includes(name)) namespaces.add(name)
  }
  const workspace = [...namespaces]
  return {
    workspace,
    gate: workspace.filter(
      (name) =>
        gate.includes(name) ||
        (!admin && plannerStartup.includes(name)) ||
        (DEMO_MODE && name === 'workspace'),
    ),
  }
}

export function createLanguageLoader(
  { locales, loaders }: Catalogs = { locales: releasedLocales, loaders: modules },
) {
  const groups = requiredNamespaces(loaders)
  const cache = new Map<string, Promise<ResourceLanguage>>()
  const failed = new Set<string>()

  async function load(locale: string, namespace: string) {
    const path = `./locales/${locale}/${namespace}.json`
    const loader = loaders[path]
    if (!loader) throw new Error('Missing catalog')
    const cached = cache.get(path)
    if (cached) return cached
    const request = withinRequestBudget(async (signal) =>
      failed.has(path) && loaders === modules
        ? retryCatalog(path, namespace, locale, signal)
        : loader(signal),
    ).catch((error) => {
      cache.delete(path)
      failed.add(path)
      throw error
    })
    cache.set(path, request)
    return request
  }

  return async function open(languages: readonly string[], scope: LanguageScope): Promise<i18n> {
    const namespaces = groups[scope]
    const language = matchLocale(languages, locales)
    const instance = createInstance()
    const pending = new Map<string, Promise<ResourceLanguage[]>>()
    const backend = resourcesToBackend(async (locale: string, namespace: string) => {
      if (!locales.includes(locale) || !namespaces.includes(namespace)) {
        throw new Error('Unsupported catalog')
      }
      let catalogs = pending.get(locale)
      if (!catalogs) {
        catalogs = Promise.all(namespaces.map((name) => load(locale, name)))
        pending.set(locale, catalogs)
      }
      return (await catalogs)[namespaces.indexOf(namespace)]
    })

    await instance.use(backend).init({
      initAsync: false,
      lng: language,
      supportedLngs: locales,
      fallbackLng: 'en',
      load: 'currentOnly',
      ns: namespaces,
      maxParallelReads: namespaces.length * 2,
      defaultNS: 'common',
      returnEmptyString: false,
      parseMissingKeyHandler: () => '',
      interpolation: { escapeValue: false },
    })

    const ready = (locale: string) =>
      namespaces.every((namespace) => instance.hasResourceBundle(locale, namespace))
    if (!ready('en')) throw new Error('English messages unavailable')
    if (!ready(language)) await instance.changeLanguage('en')
    return instance
  }
}

export function createAppI18n(languages: readonly string[], catalogs?: Catalogs) {
  return createLanguageLoader(catalogs)(languages, 'workspace')
}
