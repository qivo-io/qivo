export function adminSearch(search: string, locale: string) {
  const query = search.trim()
  if (!query) return null
  const needle = query.toLowerCase()
  const turkish = locale === 'tr' ? query.toLocaleLowerCase(locale) : null
  return (text: string) =>
    text.toLowerCase().includes(needle) ||
    (turkish !== null && text.toLocaleLowerCase(locale).includes(turkish))
}
