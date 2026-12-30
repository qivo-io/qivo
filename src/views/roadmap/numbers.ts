import { currentLocale } from '../../i18n/text'

let format: Intl.NumberFormat | undefined
let language: string | undefined

export function roadmapNumber(value: number) {
  const locale = currentLocale()
  if (!format || language !== locale) {
    language = locale
    format = new Intl.NumberFormat(locale, { useGrouping: false, maximumSignificantDigits: 21 })
  }
  return format.format(value)
}
