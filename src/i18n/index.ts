import { createInstance, type i18n, type ResourceLanguage } from 'i18next'
import resourcesToBackend from 'i18next-resources-to-backend'
import { matchLocale, releasedLocales } from './locales'

type Catalogs = {
  locales: readonly string[]
  loaders: Record<string, () => Promise<ResourceLanguage>>
}

const catalogs: Catalogs = {
  locales: releasedLocales,
  loaders: import.meta.glob<ResourceLanguage>('./locales/*/*.json', { import: 'default' }),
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
    return load()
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
