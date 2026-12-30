import { currentLocale, messages } from '../i18n/text'
import { fmtDateYear, fmtTime } from './dates'

const t = messages('dates')

/* Whole local calendar days from `at` to `now`: 0 on the same day, 1 the day
   before. Counted on calendar dates, so a daylight saving change in between
   never makes yesterday read as today. */
function daysBefore(at: Date, now: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  return Math.round((day(now) - day(at)) / 86_400_000)
}

/** Whether `a` and `b` fall on the same local day. */
export function sameDay(a: Date, b: Date): boolean {
  return daysBefore(a, b) === 0
}

/** "Today", "Yesterday" or "14 Oct", with the year when it is not this
    year's ("20 Dec 2025"). A time a little ahead of `now` (another clock)
    still reads as today. */
export function dayLabel(at: Date, now: Date): string {
  const days = daysBefore(at, now)
  if (days <= 0) return t('today')
  if (days === 1) return t('yesterday')
  return fmtDateYear(at, now)
}

/** A row's time: "Today 14:09", "Yesterday 16:40" or "14 Oct 10:22". */
export function deletedAtLabel(at: Date, now: Date): string {
  return `${dayLabel(at, now)} ${fmtTime(at)}`
}

/** An archived task's time: "Today 14:09", "Yesterday 16:40", or only the
    day before that, "14 Oct" or "20 Dec 2025". */
export function archivedAtLabel(at: Date, now: Date): string {
  const day = dayLabel(at, now)
  return daysBefore(at, now) <= 1 ? `${day} ${fmtTime(at)}` : day
}

/** The month a list's divider names: "October 2026". */
export function monthLabel(at: Date): string {
  return at.toLocaleDateString(currentLocale(), { month: 'long', year: 'numeric' })
}

/** The hover over a row's time: "14 October 2026, 10:22". */
export function deletedAtFull(at: Date): string {
  const locale = currentLocale()
  const date = at.toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { dateStyle: 'long' })
  return t('fullTimestamp', { date, time: fmtTime(at) })
}

/** The day as a word inside a sentence: "today", "yesterday" or "14 Oct". */
function dayWord(at: Date, now: Date, afterVerb = false): string {
  const days = daysBefore(at, now)
  if (days <= 0) return t('todayInSentence')
  if (days === 1) return t('yesterdayInSentence')
  const date = fmtDateYear(at, now)
  return afterVerb ? t('onDate', { date }) : date
}

/** The day after a verb: "today", "yesterday" or "on 14 Oct". */
export function dayInSentence(at: Date, now: Date): string {
  return dayWord(at, now, true)
}

const ordered = (a: Date, b: Date): [Date, Date] => (a.getTime() <= b.getTime() ? [a, b] : [b, a])

/** The clock times from the earlier of `a` and `b` to the later: "14:02 to
    14:09", or "14:09" when both read the same minute. */
export function timeSpan(a: Date, b: Date): string {
  const [first, last] = ordered(a, b)
  const start = fmtTime(first)
  const end = fmtTime(last)
  return start === end ? start : t('timeSpan', { start, end })
}

/** A stretch of time with its day: "today 14:02 to 14:08", or with both days
    when it runs over midnight: "yesterday 23:58 to today 00:03". */
export function stretch(a: Date, b: Date, now: Date): string {
  const [first, last] = ordered(a, b)
  if (sameDay(first, last)) return `${dayWord(first, now)} ${timeSpan(first, last)}`
  return t('timeSpan', {
    start: `${dayWord(first, now)} ${fmtTime(first)}`,
    end: `${dayWord(last, now)} ${fmtTime(last)}`,
  })
}
