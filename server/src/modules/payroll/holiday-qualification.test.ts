import { describe, expect, it } from 'vitest'
import { isHolidayQualified } from './holiday-qualification.js'

describe('isHolidayQualified', () => {
  it('pays a holiday after the 30th day present, not one on or before it', () => {
    expect(isHolidayQualified('2026-12-25', '2026-12-24')).toBe(true)
    expect(isHolidayQualified('2026-12-24', '2026-12-24')).toBe(false)
    expect(isHolidayQualified('2026-11-01', '2026-12-24')).toBe(false)
  })

  it('pays nothing before 30 days, and applies no rule when it was not looked up', () => {
    expect(isHolidayQualified('2026-12-25', null)).toBe(false)
    expect(isHolidayQualified('2026-12-25', undefined)).toBe(true)
  })
})
