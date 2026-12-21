import { describe, expect, it } from 'vitest'
import { attachmentDisposition, camelFilename } from './files.js'

describe('camelFilename', () => {
  it.each([
    ['payslip-SENT0583-2026-03.pdf', 'payslipSENT0583Mar2026.pdf'],
    ['PAN card_front.jpg', 'panCardFront.jpg'],
    ['employee-master.xlsx', 'employeeMaster.xlsx'],
    ['attendance report 2026-03-05.CSV', 'attendanceReport05Mar2026.csv'],
    ['SENT0583-noc.pdf', 'SENT0583Noc.pdf'],
    ['alreadyCamel.pdf', 'alreadyCamel.pdf'],
    ['___.pdf', 'file.pdf'],
  ])('%s -> %s', (from, to) => {
    expect(camelFilename(from)).toBe(to)
  })

  it('leaves nothing in a header that could end the quoted name', () => {
    expect(attachmentDisposition('a"b\r\nc d.pdf')).toBe('attachment; filename="aBCD.pdf"')
  })
})
