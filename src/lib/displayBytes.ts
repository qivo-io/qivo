import { currentLocale } from '../i18n/text'

export function displayBytes(bytes: number, base: 1000 | 1024): string {
  const locale = currentLocale()
  const power = bytes < base ? 0 : bytes < base ** 2 ? 1 : bytes < base ** 3 ? 2 : 3
  const digits = power === 3 ? 2 : power === 0 ? 0 : 1
  const value = base === 1024 && power === 0 ? Math.round(bytes) : bytes / base ** power
  if (locale === 'en') {
    const unit = ['B', 'KB', 'MB', 'GB'][power]
    return `${power === 0 ? value : value.toFixed(digits)} ${unit}`
  }
  return value.toLocaleString(locale, {
    style: 'unit',
    unit: ['byte', 'kilobyte', 'megabyte', 'gigabyte'][power],
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}
