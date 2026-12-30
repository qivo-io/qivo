import { createInstance } from 'i18next'
import { afterEach, expect, it } from 'vitest'
import { setAppI18n } from '../i18n/active'
import de from '../i18n/locales/de/dates.json'
import fr from '../i18n/locales/fr/dates.json'
import zhHans from '../i18n/locales/zh-Hans/dates.json'
import zhHant from '../i18n/locales/zh-Hant/dates.json'
import {
  DEFAULT_WIN,
  fmtDate,
  fmtDateTime,
  isoFromDate,
  MONTHS,
  relativeWeek,
  setDateFormat,
  setWeekConfig,
  TODAY_WEEK,
  WEEKDAYS,
  weekLabel,
  weekToISO,
  winLabel,
} from './dates'
import { dayInSentence, deletedAtLabel, stretch } from './deletedTime'
import { autoMoveTitle } from './schedule'
import { fmtSnoozeUntil } from './snooze'

async function switchTo(lng: string) {
  const instance = createInstance()
  await instance.init({
    lng,
    resources: {
      de: { dates: de },
      fr: { dates: fr },
      'zh-Hans': { dates: zhHans },
      'zh-Hant': { dates: zhHant },
    },
  })
  setAppI18n(instance)
}

afterEach(() => {
  setAppI18n(undefined)
  setDateFormat(null)
  setWeekConfig(null, null)
})

it('switches the calendar language without moving the week or changing the date pattern', async () => {
  const now = new Date(2026, 0, 1, 15, 5)
  setWeekConfig(0, 'jan1', now)
  setDateFormat('MMM D, YYYY')
  expect(fmtDateTime(now)).toBe('Jan 1, 2026 15:05')
  expect(WEEKDAYS[0]).toBe('Sunday')
  await switchTo('fr')
  expect(WEEKDAYS[0]).toBe('dimanche')
  expect(MONTHS[0]).toBe('janv.')
  expect(fmtDateTime(now)).toBe('janv. 1, 2026 15:05')
  expect(weekLabel(TODAY_WEEK)).toBe('S1, déc. 28')
  expect(weekToISO(TODAY_WEEK)).toBe('2025-12-28')
  setDateFormat('DD.MM.YYYY')
  expect(fmtDateTime(now)).toBe('01.01.2026 15:05')
  expect(fmtDate(now)).toBe('1 janv.')
  expect(isoFromDate(now)).toBe('2026-01-01')
})

it('keeps compact date order and switches roadmap offsets between Chinese scripts', async () => {
  const date = new Date(2026, 9, 14)
  await switchTo('zh-Hans')
  expect(fmtDate(date)).toBe('14日 10月')
  expect(winLabel(DEFAULT_WIN)).toBe('−2周 … +6周')
  await switchTo('zh-Hant')
  setDateFormat('MM/DD/YYYY')
  expect(fmtDate(date)).toBe('10月 14日')
  expect(winLabel(DEFAULT_WIN)).toBe('−2週 … +6週')
})

it('uses the selected language across local midnight for snoozed and deleted items', async () => {
  await switchTo('fr')
  const before = new Date(2026, 9, 15, 23, 58)
  const after = new Date(2026, 9, 16, 0, 3)
  expect(fmtSnoozeUntil(after.getTime(), before.getTime())).toBe('Demain 00:03')
  expect(fmtSnoozeUntil(new Date(2026, 9, 18, 9, 5).getTime(), before.getTime())).toBe('dim. 09:05')
  expect(deletedAtLabel(before, after)).toBe('Hier 23:58')
  expect(dayInSentence(new Date(2026, 9, 12), after)).toBe('le 12 oct.')
  expect(stretch(before, after, after)).toBe('hier 23:58 – aujourd’hui 00:03')
})

it('localizes week counts and blocked task counts after switching languages', async () => {
  await switchTo('de')
  expect(relativeWeek(TODAY_WEEK + 1)).toBe('nächste Woche')
  expect(relativeWeek(TODAY_WEEK - 2)).toBe('vor 2 Wochen')
  expect(autoMoveTitle(1)).toContain('1 blockierte Aufgabe ')
  expect(autoMoveTitle(2)).toContain('2 blockierte Aufgaben ')
  await switchTo('zh-Hans')
  expect(autoMoveTitle(2)).toContain('2 个受阻任务')
})
