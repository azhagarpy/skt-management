import { describe, expect, it } from 'vitest'
import { countEligibility } from './report-amounts.js'
import { REPORT_DEFINITIONS, findReportDefinition } from './report-definitions.js'
import { maskSensitiveColumns } from './reports.service.js'

describe('countEligibility', () => {
  it('counts each holiday on its own and keeps only the eligible rows', () => {
    const row = (holiday_date: string, paid: boolean) => ({ holiday_date, paid })
    const rows = [row('2026-01-26', true), row('2026-01-26', false), row('2026-01-26', true), row('2026-05-01', true)]
    expect(countEligibility(rows, (entry) => entry.paid === true)).toEqual([
      { holiday_date: '2026-01-26', paid: true, eligible_count: 2, ineligible_count: 1 },
      { holiday_date: '2026-01-26', paid: true, eligible_count: 2, ineligible_count: 1 },
      { holiday_date: '2026-05-01', paid: true, eligible_count: 1, ineligible_count: 0 },
    ])
  })
})

describe('maskSensitiveColumns', () => {
  it('masks identity and account numbers on the employee master', () => {
    const master = findReportDefinition('employee-master')
    if (!master) throw new Error('No employee master report')
    const sensitive = master.columns.filter((column) => column.sensitive)
    expect(sensitive.length).toBeGreaterThan(0)
    const [masked] = maskSensitiveColumns(master, [
      { employee_code: 'E1', ...Object.fromEntries(sensitive.map((column) => [column.key, '123456789012'])) },
    ])
    expect(masked?.employee_code).toBe('E1')
    for (const column of sensitive) expect(masked?.[column.key]).not.toBe('123456789012')
  })
})

it('offers Location wherever a report filters by Section, right after it', () => {
  for (const report of REPORT_DEFINITIONS) {
    const at = report.filters.indexOf('designationId')
    if (at !== -1) expect(report.filters[at + 1], report.key).toBe('locationId')
  }
})
