import { describe, expect, it } from 'vitest'
import { markEligibility } from './report-amounts.js'
import { toCsv } from './report-exporters.js'
import { REPORT_DEFINITIONS, findReportDefinition } from './report-definitions.js'
import { maskSensitiveColumns } from './reports.service.js'

describe('markEligibility', () => {
  const rows = [
    { employee_code: 'E1', attendance_status: 'PRESENT', worked: 'Full day' },
    { employee_code: 'E2', attendance_status: 'ABSENT', worked: 'Rested' },
    { employee_code: 'E3', attendance_status: null, worked: 'Rested' },
  ]
  const marked = markEligibility(rows, (row) => row.employee_code !== 'E2')

  it('keeps every employee, and pays one not eligible nothing', () => {
    expect(marked.map((row) => [row.employee_code, row.eligible, row.not_eligible])).toEqual([
      ['E1', 1, 0],
      ['E2', 0, 1],
      ['E3', 1, 0],
    ])
    expect(marked[1]).toMatchObject({ worked: 'Absent', holiday_wage: 0, extra_pay: 0, total_amount: 0 })
  })

  it('exports Yes on the rows and the counts in the total', () => {
    const report = findReportDefinition('holiday-report')
    if (!report) throw new Error('No holiday report')
    const definition = { ...report, columns: report.columns.filter((c) => ['employee_code', 'eligible', 'not_eligible'].includes(c.key)) }
    const csv = toCsv({
      definition,
      rows: marked,
      totals: { eligible: 2, not_eligible: 1 },
      organizationName: 'SKT',
      currencyCode: 'INR',
      generatedAt: new Date(0),
      filterSummary: '',
    }).toString('utf8')
    expect(csv.trim().split('\r\n').slice(1)).toEqual(['E1,Yes,', 'E2,,Yes', 'E3,Yes,', 'Total,2,1'])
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
