import { LIMITS } from '../../convex/lib/limits'
import { currentLocale, messages } from '../i18n/text'
import { fmtDate, fmtTime } from './dates'

const t = messages('dates')

export const SNOOZE_UNIT_MS = {
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 7 * 86_400_000,
} as const
export type SnoozeUnit = keyof typeof SNOOZE_UNIT_MS

/** The most steps of `unit` a snooze takes: as far as the server's
    LIMITS.snooze allows (366 days ahead) and never past it, so 366 days
    or 52 weeks. */
export const snoozeStepMax = (unit: SnoozeUnit): number =>
  Math.floor((LIMITS.snooze.max * SNOOZE_UNIT_MS.days) / SNOOZE_UNIT_MS[unit])

/* When a snoozed item returns, for the age slot and the Unsnooze row: the
   time alone today, "Tomorrow" + time, the weekday within a week, else day
   and month. 24-hour clock, so the slot never needs an AM/PM suffix. The
   boundary is the calendar day, not 24 hours. */
export function fmtSnoozeUntil(until: number, now = Date.now()): string {
  const d = new Date(until)
  const time = fmtTime(d)
  const dayStart = (t: number) => new Date(t).setHours(0, 0, 0, 0)
  const days = Math.round((dayStart(until) - dayStart(now)) / 86_400_000)
  if (days <= 0) return time
  if (days === 1) return t('tomorrowAt', { time })
  if (days < 7) return `${d.toLocaleDateString(currentLocale(), { weekday: 'short' })} ${time}`
  return `${fmtDate(d)} ${time}`
}
