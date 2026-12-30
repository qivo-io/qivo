export const catalogLocales = [
  'en',
  'es',
  'de',
  'fr',
  'sv',
  'nb',
  'zh-Hans',
  'zh-Hant',
  'ja',
  'ko',
  'pt-PT',
  'it',
  'pl',
  'nl',
  'ru',
  'tr',
  'uk',
  'ro',
  'da',
  'fi',
  'hi',
  'id',
  'vi',
] as const

export type Locale = (typeof catalogLocales)[number]

const approvedLocales: readonly Locale[] = ['en']

export function canReviewTranslations(environment: string | undefined) {
  return environment === 'development' || environment === 'preview' || environment === 'staging'
}

export function languageOptions(includeDrafts: boolean) {
  const locales = includeDrafts ? catalogLocales : approvedLocales
  function isLocale(value: unknown): value is Locale {
    return locales.some((locale) => locale === value)
  }
  return { locales, isLocale }
}
