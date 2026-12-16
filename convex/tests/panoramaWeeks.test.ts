import { describe, expect, it } from 'vitest'
import { calendarWeekForKey, isoWeekForDate } from '../lib/panoramaWeeks'

describe('operator weekly calendar dates', () => {
  it('computes ISO week at year boundaries', () => {
    expect(isoWeekForDate('2027-01-01')).toEqual({ year: 2026, week: 'W53' })
  })

  it('maps historical dates deterministically while retaining explicit week keys', () => {
    expect(calendarWeekForKey('12-25')).toBe('W52')
    expect(calendarWeekForKey('09-07')).toBe('W37')
    expect(calendarWeekForKey('W53')).toBe('W53')
  })
})
