/* Timeline mapping — ports the prototype's week-indexed grid (data.js) onto
   real dates. The DB stores absolute week-start dates (ISO date strings —
   Mondays under the default settings); the client anchors the grid where the
   prototype did: week 0 starts 11 weeks before this week's first day, so
   "today" is mid-program. That anchor is an ORIGIN, not a viewport — indexes
   run negative and past 28, and each view clips to its own window instead.
   All math is done on local-midnight
   dates; ISO strings are built manually (never via toISOString) to avoid
   timezone drift on date-only values. Each week start is built from its
   year, month and day (dayStart), so where a daylight-saving change skips a
   midnight (such as Santiago, Havana and Beirut) only that day starts at
   01:00, and no other week takes its wall time. */

import { LIMITS } from '../../convex/lib/limits'
import { currentLocale, messages } from '../i18n/text'

const t = messages('dates')

function monthsInDates(locale: string, months: string[]) {
  if (locale !== 'ru' && locale !== 'vi' && locale !== 'fi') return months
  const date = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: locale === 'fi' ? 'long' : 'short',
    timeZone: 'UTC',
  })
  return months.map((name, i) => {
    const parts = date.formatToParts(Date.UTC(2023, i, 1))
    return parts.find((part) => part.type === 'month')?.value ?? name
  })
}

function calendarFormats(locale: string) {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  const month = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
  const day = new Intl.DateTimeFormat(locale, { day: 'numeric', timeZone: 'UTC' })
  const months = Array.from({ length: 12 }, (_, i) => month.format(Date.UTC(2023, i, 1)))
  const dateMonths = monthsInDates(locale, months)
  return {
    locale,
    weekdays: Array.from({ length: 7 }, (_, i) => weekday.format(Date.UTC(2023, 0, 1 + i))),
    months,
    dateMonths,
    monthsBeforeDay:
      locale === 'fi' ? dateMonths.map((name) => name.replace(/kuuta$/, 'kuun')) : dateMonths,
    days: Array.from({ length: 31 }, (_, i) => day.format(Date.UTC(2023, 0, 1 + i))),
    number: new Intl.NumberFormat(locale, { useGrouping: false }),
    padded: new Intl.NumberFormat(locale, { useGrouping: false, minimumIntegerDigits: 2 }),
    relative: new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }),
  }
}

let formats: ReturnType<typeof calendarFormats> | undefined

function calendar() {
  const locale = currentLocale()
  if (formats?.locale !== locale) formats = calendarFormats(locale)
  return formats
}

function calendarNames(key: 'weekdays' | 'months', length: number) {
  const names: string[] = []
  for (let i = 0; i < length; i++) {
    Object.defineProperty(names, i, { enumerable: true, get: () => calendar()[key][i] })
  }
  return names
}

export const TODAY_WEEK = 11
const DAY = 86400000

/* --- organization week settings --------------------------------------------
   Which weekday each week begins on (the org's first workday) and which week
   is week 1 of the year — the parameterization Outlook and ICU/CLDR share:
   week 1 is the first week with at least `minDays` days in the new year,
   i.e. the week containing Jan (minDays).
     'jan1'      minDays 1 — week containing Jan 1 (North American calendars)
     'first4day' minDays 4 — first 4-day week (ISO 8601; week of Jan 4)
     'firstfull' minDays 7 — first full week (the week of Jan 7)
   Defaults are ISO 8601: Monday + first4day. */

export const WEEKDAYS = calendarNames('weekdays', 7)
export const WEEK_ONE_RULES = ['jan1', 'first4day', 'firstfull'] as const
type WeekOneRule = (typeof WEEK_ONE_RULES)[number]
export const DEFAULT_WEEK_START = 1 // JS Date#getDay numbering: Monday
export const DEFAULT_WEEK_ONE_RULE: WeekOneRule = 'first4day'
const WEEK_ONE_MIN_DAYS: Record<WeekOneRule, number> = { jan1: 1, first4day: 4, firstfull: 7 }

let weekStart: number = DEFAULT_WEEK_START
let weekOneRule: WeekOneRule = DEFAULT_WEEK_ONE_RULE
/* isoToWeek's answers for the grid in weekCacheKey (its anchor and week
   start). A rebuild converts every task's dates, and most tasks share them. */
const weekCache = new Map<string, number>()
let weekCacheKey = ''

/* The first instant of local day `day` of month `month` (0-based) of
   `year`: its midnight, or where a daylight-saving change skips that
   midnight the instant after the gap. Days past either end of the month
   roll over. The date is set at noon, then its first instant, so the
   wall time of another day never carries over, and setFullYear keeps
   years 0-99 as they are. */
function dayStart(year: number, month: number, day: number): Date {
  const date = new Date(2000, 0, 1, 12)
  date.setFullYear(year, month, day)
  date.setHours(0, 0, 0, 0)
  return date
}

/** First day of d's week — the org's week-start day at local midnight. */
export function weekStartOf(d: Date): Date {
  return weekStartIn(d, weekStart)
}

/* First day of d's week for weeks that start on weekday `start` (Date#getDay
   numbering), at local midnight. */
function weekStartIn(d: Date, start: number): Date {
  const dow = (d.getDay() - start + 7) % 7 // days since the week started
  return dayStart(d.getFullYear(), d.getMonth(), d.getDate() - dow)
}

/** The first day of the week that holds day `day` (YYYY-MM-DD) for weeks
    that start on weekday `start` (Date#getDay numbering), whatever week
    start the app's grid uses, as a day. */
export function firstDayOfWeek(day: string, start: number): string {
  return isoFromDate(weekStartIn(isoToDate(day), start))
}

function computeTimelineStart(now: Date): Date {
  const d = weekStartOf(now)
  return dayStart(d.getFullYear(), d.getMonth(), d.getDate() - TODAY_WEEK * 7)
}
const initialToday = new Date()
export let TIMELINE_START: Date = computeTimelineStart(initialToday)
export let TODAY_ISO = isoFromDate(initialToday)

/* Today at DAY precision — a FRACTIONAL index on the same week grid: the
   whole part is TODAY_WEEK, the fraction is how far into the week today
   falls (0 on the week's first workday, 6/7 on its last day). Scheduling
   math stays week-granular on TODAY_WEEK; the timeline's "today" marker uses
   this so the line sits on today's date instead of jumping back to the
   week's first day. Depends on the week start, so setWeekConfig re-derives
   it with TIMELINE_START. */
function computeTodayPos(now: Date): number {
  const t = new Date(now)
  t.setHours(0, 0, 0, 0)
  return Math.round((t.getTime() - TIMELINE_START.getTime()) / DAY) / 7
}
export let TODAY_POS: number = computeTodayPos(initialToday)

/** Apply the organization's week settings. Re-anchors the whole grid, so all
    stored week indexes must be re-derived afterwards — the store calls this
    at the top of rebuild(), before any isoToWeek conversion. */
export function setWeekConfig(start?: number | null, rule?: string | null, now = new Date()): void {
  weekStart =
    typeof start === 'number' && start >= 0 && start <= 6 ? Math.round(start) : DEFAULT_WEEK_START
  weekOneRule = (WEEK_ONE_RULES as readonly string[]).includes(rule as string)
    ? (rule as WeekOneRule)
    : DEFAULT_WEEK_ONE_RULE
  TIMELINE_START = computeTimelineStart(now)
  TODAY_POS = computeTodayPos(now)
  TODAY_ISO = isoFromDate(now)
}

/** The first day of week index w at local midnight (dayStart). */
export function weekToDate(w: number): Date {
  const d = TIMELINE_START
  return dayStart(d.getFullYear(), d.getMonth(), d.getDate() + Math.round(w * 7))
}

/** The weeks of `w0`..`w1`, the first excepted, whose first day opens a
    month. */
export function monthStartWeeks(w0: number, w1: number): ReadonlySet<number> {
  const out = new Set<number>()
  for (let w = w0 + 1; w <= w1; w++) {
    if (weekToDate(w).getMonth() !== weekToDate(w - 1).getMonth()) out.add(w)
  }
  return out
}

export const MONTHS = calendarNames('months', 12)

/* --- organization date-format setting ----------------------------------- */
/* Full dates (due dates etc.) render in the organization's format; compact
   week labels only follow its day/month order. The date controls draw their
   own face AND calendar popup (components/index.tsx CalendarPop) — a native
   date input would follow the browser locale instead of the org settings. */

export const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD'
export const DATE_FORMATS = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'DD.MM.YYYY',
  'D MMM YYYY',
  'MMM D, YYYY',
]
let dateFormat = DEFAULT_DATE_FORMAT

/** The date format dates are shown in now (setDateFormat). */
export const dateFormatInUse = () => dateFormat

export function setDateFormat(f?: string | null): void {
  dateFormat = f && DATE_FORMATS.includes(f) ? f : DEFAULT_DATE_FORMAT
}
export function fmtFullWith(f: string, d: Date): string {
  const { number, padded, dateMonths, monthsBeforeDay, locale } = calendar()
  const y = number.format(d.getFullYear()),
    mm = padded.format(d.getMonth() + 1),
    dd = padded.format(d.getDate())
  switch (f) {
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${y}`
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${y}`
    case 'DD.MM.YYYY':
      return `${dd}.${mm}.${y}`
    case 'D MMM YYYY':
    case 'MMM D, YYYY': {
      const day = number.format(d.getDate()) + (locale === 'fi' ? '.' : '')
      return f === 'D MMM YYYY'
        ? `${day} ${dateMonths[d.getMonth()]} ${y}`
        : `${monthsBeforeDay[d.getMonth()]} ${day}, ${y}`
    }
    default:
      return `${y}-${mm}-${dd}`
  }
}
export function fmtFull(d: Date): string {
  return fmtFullWith(dateFormat, d)
}
/** 24-hour wall-clock time, "09:05" — the app never shows AM/PM. */
export function fmtTime(d: Date): string {
  const { padded } = calendar()
  return `${padded.format(d.getHours())}:${padded.format(d.getMinutes())}`
}
/** An exact moment for hover help: the org's date format, then the time. */
export function fmtDateTime(d: Date, precision: 'minutes' | 'seconds' = 'minutes'): string {
  const dateTime = `${fmtFull(d)} ${fmtTime(d)}`
  return precision === 'seconds'
    ? `${dateTime}:${calendar().padded.format(d.getSeconds())}`
    : dateTime
}

export function fmtDate(d: Date, yearFormat?: '2-digit' | 'numeric'): string {
  const { days, months, dateMonths, locale, number, padded } = calendar()
  const monthFirst = dateFormat === 'MM/DD/YYYY' || dateFormat === 'MMM D, YYYY'
  const day = days[d.getDate() - 1] + (locale === 'fi' ? '.' : '')
  const year =
    yearFormat === '2-digit'
      ? padded.format(d.getFullYear() % 100)
      : yearFormat === 'numeric'
        ? number.format(d.getFullYear())
        : ''
  if (locale === 'fi' && !monthFirst) return `${day}${d.getMonth() + 1}.${year}`
  const month = (locale === 'fi' ? months : dateMonths)[d.getMonth()]
  const date = monthFirst ? `${month} ${day}` : `${day} ${month}`
  if (!year) return date
  return monthFirst && yearFormat === 'numeric' ? `${date}, ${year}` : `${date} ${year}`
}
/** fmtDate, plus the year when `d` falls in another year than `now`:
    "14 Oct", "12 Jan 2027", or "Jan 12, 2027" in a month-first format. */
export function fmtDateYear(d: Date, now: Date): string {
  return fmtDate(d, d.getFullYear() === now.getFullYear() ? undefined : 'numeric')
}
/* --- calendar week numbers ------------------------------------------------ */

function week1Start(year: number): Date {
  return weekStartOf(new Date(year, 0, WEEK_ONE_MIN_DAYS[weekOneRule]))
}

/** Calendar week number of week index w under the org's rule. The week-year
    can differ from the start date's year around New Year (ISO semantics). */
export function weekNumberOf(w: number): { year: number; num: number } {
  const s = weekToDate(w)
  const e = new Date(s)
  e.setDate(e.getDate() + 6)
  let year = e.getFullYear() // a Dec–Jan straddler may already be week 1 of the new year
  if (s.getTime() < week1Start(year).getTime()) year = s.getFullYear()
  return { year, num: Math.round((s.getTime() - week1Start(year).getTime()) / (7 * DAY)) + 1 }
}

export function weekNumLabel(w: number): string {
  return t('weekNumber', { number: calendar().number.format(weekNumberOf(w).num) })
}

export function weekLabel(w: number): string {
  return t('weekDate', { week: weekNumLabel(w), date: fmtDate(weekToDate(w)) })
}
/** A week in words relative to this one — "this week", "next week",
    "in 3 weeks", "last week", "2 weeks ago" — as the Overview's milestone
    rows and the Milestones window say it. */
export function relativeWeek(w: number): string {
  return calendar().relative.format(w - TODAY_WEEK, 'week')
}
export function fmtRange(a: number, b: number): string {
  return `${fmtDate(weekToDate(a))} → ${fmtDate(weekToDate(b))}`
}

export function isoFromDate(d: Date): string {
  return (
    String(d.getFullYear()).padStart(4, '0') +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  )
}
export function isoToDate(s: string): Date {
  const p = s.split('-').map(Number)
  return dayStart(p[0], p[1] - 1, p[2]) // Date's constructor maps years 0–99 into 1900–1999.
}
export function fmtISO(s: string): string {
  return fmtFull(isoToDate(s))
}

/* --- DB (ISO week-start date) ↔ week index ------------------------------- */

/** ISO date of week w's first day — what the DB stores for week-granular fields. */
export function weekToISO(w: number): string {
  return isoFromDate(weekToDate(w))
}

/** Week index of an ISO date that is (or should be treated as) a week start.
    Uses floor: any day within a week belongs to that week. */
export function isoToWeek(s: string): number {
  const anchor = TIMELINE_START.getTime()
  if (weekCacheKey !== `${anchor}:${weekStart}` || weekCache.size > 100_000) {
    weekCache.clear()
    weekCacheKey = `${anchor}:${weekStart}`
  }
  let week = weekCache.get(s)
  if (week === undefined) {
    const d = weekStartOf(isoToDate(s))
    week = Math.round((d.getTime() - anchor) / (7 * DAY))
    weekCache.set(s, week)
  }
  return week
}

/** Week index of a full timestamp (issues.remaining_set_at etc.) — the local
    week the moment falls in. Math.round absorbs the DST hour like isoToWeek. */
export function tsToWeek(ts: string): number {
  const d = weekStartOf(new Date(ts))
  return Math.round((d.getTime() - TIMELINE_START.getTime()) / (7 * DAY))
}

/** Picker rounding — the prototype's DateSelect rounds the picked day to the
    NEAREST week-grid start (late-week picks land on the following week).
    Unclamped, and there is no clamped twin: a `snapToWeek` used to pin the
    answer inside the prototype's 28-week viewport, which was right while that
    viewport was the whole roadmap and wrong the moment the visible range
    became a window you choose — it would drag a date a few months out back
    onto the edge of the grid. Week indexes are unbounded so a date outside
    the window survives the round trip. */
export function nearestWeek(s: string): number {
  const d = isoToDate(s)
  return Math.round((d.getTime() - TIMELINE_START.getTime()) / (7 * DAY))
}

/** Roadmap bar drag, clamped to the window.
    · d is the dragged distance in whole weeks; os/oe the committed span.
    · The bar keeps intersecting [w0, w1]: a bar that leaves the window would
      unmount mid-drag and lose the release commit. */
export function clampBarDrag(
  mode: 'move' | 'start' | 'end',
  os: number,
  oe: number,
  d: number,
  w0: number,
  w1: number,
): { start: number; end: number } {
  const len = oe - os
  let s = os
  let en = oe
  if (mode === 'move') {
    // keep the bar inside the window; when it's LONGER than the window,
    // the same clamp (bounds swap) keeps it covering the window instead
    const sMin = Math.min(w0, w1 - len)
    const sMax = Math.max(w0, w1 - len)
    s = Math.max(sMin, Math.min(sMax, os + d))
    en = s + len
  } else if (mode === 'start') {
    s = Math.max(w0, Math.min(Math.min(oe, w1), os + d))
  } else {
    en = Math.min(w1, Math.max(Math.max(os, w0), oe + d))
  }
  return { start: s, end: en }
}

/* --- roadmap view window --------------------------------------------------
   The roadmap shows a user-chosen span of weeks. Each endpoint is either
   relative — "N weeks from today's week", so the window follows the
   calendar — or an exact date, pinned. Defaults: −2w … +6w around today.
   Resolved week indexes count from TIMELINE_START and are UNBOUNDED:
   negative and ≥ WEEKS are fine; views clip to their window. */

export type WinEndpoint = { mode: 'weeks'; value: number } | { mode: 'date'; value: string }
export type RoadmapWin = { start: WinEndpoint; end: WinEndpoint }

export const DEFAULT_WIN: RoadmapWin = {
  start: { mode: 'weeks', value: -2 },
  end: { mode: 'weeks', value: 6 },
}

/** Coerce anything (saved prefs, old formats, garbage) into a valid window. */
export function sanitizeWin(win: unknown): RoadmapWin {
  const ep = (e: unknown, dflt: WinEndpoint): WinEndpoint => {
    const cand = (e ?? {}) as { mode?: unknown; value?: unknown }
    if (
      cand.mode === 'date' &&
      typeof cand.value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(cand.value)
    ) {
      return { mode: 'date', value: cand.value }
    }
    if (cand.mode === 'weeks' && Number.isFinite(Number(cand.value))) {
      return { mode: 'weeks', value: Math.round(Number(cand.value)) }
    }
    return dflt
  }
  const w = (win ?? {}) as { start?: unknown; end?: unknown }
  return {
    start: ep(w.start, DEFAULT_WIN.start),
    end: ep(w.end, DEFAULT_WIN.end),
  }
}

export function endpointWeek(e: WinEndpoint): number {
  return e.mode === 'date' ? isoToWeek(e.value) : TODAY_WEEK + e.value
}

/** A window as a short phrase, for a control that has to SAY which range it
    would restore or store. A relative endpoint writes the offset alone
    (`−2w`, `+6w`, `today`) exactly as the old chips did: that end follows the
    calendar, so printing a date there would be a promise it is not making. A
    pinned endpoint writes its date, because there the date IS the value. */
export function winLabel(win: RoadmapWin): string {
  const one = (e: WinEndpoint) =>
    e.mode === 'date'
      ? fmtDate(isoToDate(e.value))
      : e.value === 0
        ? t('todayInSentence')
        : t('weekOffset', {
            offset: (e.value > 0 ? '+' : '−') + calendar().number.format(Math.abs(e.value)),
          })
  return `${one(win.start)} … ${one(win.end)}`
}

/** Same window? Compared field by field rather than by JSON.stringify, which
    answers on KEY ORDER — `{start,end}` and `{end,start}` are one window, and
    a saved blob that has been through a round trip need not keep the order it
    was written in. */
export function sameWin(a: RoadmapWin, b: RoadmapWin): boolean {
  const eq = (x: WinEndpoint, y: WinEndpoint) => x.mode === y.mode && x.value === y.value
  return eq(a.start, b.start) && eq(a.end, b.end)
}

/** How many weeks `win` spans, before resolveWin's cap. */
export const winWeeks = (win: RoadmapWin): number =>
  Math.abs(endpointWeek(win.end) - endpointWeek(win.start)) + 1

/** Resolve to inclusive week indexes [w0, w1]. Swaps a backwards pair. A
    window wider than LIMITS.roadmapWeeks shows its first weeks up to that
    cap, so the grid stays renderable, and `capped` says so, for the header to tell. The range picker refuses such a
    window, but a pinned start drifts away from a relative end as the weeks
    pass, and a jump to a very long task can ask for one. */
export function resolveWin(win: RoadmapWin): { w0: number; w1: number; capped: boolean } {
  let w0 = endpointWeek(win.start)
  let w1 = endpointWeek(win.end)
  if (w1 < w0) {
    const t = w0
    w0 = w1
    w1 = t
  }
  const capped = w1 - w0 + 1 > LIMITS.roadmapWeeks.max
  if (capped) w1 = w0 + LIMITS.roadmapWeeks.max - 1
  return { w0, w1, capped }
}

/** Pan by whole weeks: relative endpoints shift their offset, exact dates
    move by 7·n days (calendar-safe across DST). */
export function shiftWin(win: RoadmapWin, dw: number): RoadmapWin {
  const mv = (e: WinEndpoint): WinEndpoint => {
    if (e.mode === 'date') {
      const d = isoToDate(e.value)
      d.setDate(d.getDate() + dw * 7)
      return { mode: 'date', value: isoFromDate(d) }
    }
    return { mode: 'weeks', value: e.value + dw }
  }
  return { start: mv(win.start), end: mv(win.end) }
}
