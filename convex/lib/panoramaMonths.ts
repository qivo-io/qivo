export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function monthKey(month: number): string {
  return `M${String(month).padStart(2, '0')}`
}

export function calendarMonths(): string[] {
  return Array.from({ length: 12 }, (_, i) => monthKey(i + 1))
}

export function calendarMonthForKey(key: string): string {
  if (/^M(?:0[1-9]|1[0-2])$/.test(key)) return key
  if (/^W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(key)) {
    // January 1 was the first ISO Thursday of 2026, the fixed year for legacy keys.
    const thursday = new Date(Date.UTC(2026, 0, 1 + (Number(key.slice(1)) - 1) * 7))
    return monthKey(thursday.getUTCMonth() + 1)
  }
  if (isCalendarDate(`2026-${key}`)) return `M${key.slice(0, 2)}`
  throw new Error(
    'choose a month from M01 to M12, a week from W01 to W53, or a valid month and day excluding February 29',
  )
}
