import { describe, expect, it } from 'vitest'
import { calendarMonthForDate } from '../lib/panorama'
import { calendarMonthForKey } from '../lib/panoramaMonths'

describe('operator monthly calendar dates', () => {
  it('switches months at the turn of the year even within one ISO week', () => {
    expect(calendarMonthForDate('2026-12-31')).toBe('M12')
    expect(calendarMonthForDate('2027-01-01')).toBe('M01')
  })

  it('uses the 2026 Thursday for a week key but the given month for a month and day', () => {
    expect(calendarMonthForKey('W01')).toBe('M01')
    expect(calendarMonthForKey('W14')).toBe('M04')
    expect(calendarMonthForKey('W53')).toBe('M12')
    expect(calendarMonthForKey('02-01')).toBe('M02')
    expect(calendarMonthForKey('M09')).toBe('M09')
  })
})
