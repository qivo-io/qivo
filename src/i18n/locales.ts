export const releasedLocales = ['en'] as const

export function matchLocale(languages: readonly string[], available: readonly string[]): string {
  for (const tag of languages) {
    let locale: Intl.Locale
    try {
      locale = new Intl.Locale(tag)
    } catch {
      continue
    }

    if (available.includes(locale.baseName)) return locale.baseName
    const shared =
      locale.language === 'zh' ? `zh-${locale.script ?? locale.maximize().script}` : locale.language
    if (available.includes(shared)) return shared
  }
  return 'en'
}
