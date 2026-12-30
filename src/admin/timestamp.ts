export function adminTimestamp(value: string | number, locale: string, timeZone?: 'UTC') {
  return new Date(value).toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    hourCycle: 'h23',
    timeZone,
  })
}
