export function nameList(names: readonly string[], locale: string) {
  return locale === 'en' ? names.join(', ') : new Intl.ListFormat(locale).format(names)
}
