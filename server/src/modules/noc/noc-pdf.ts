import {
  buildPdf,
  COLOR,
  drawFooter,
  drawLetterhead,
  longDate,
  PAGE,
  type Letterhead,
  type Pdf,
} from '../../utils/pdf.js'

/**
 * The two employment certificates, issued on the organization's letterhead: a
 * No Objection Certificate, which confirms the employment and adds a "no
 * objection" statement, and an Experience Certificate, which confirms the
 * length of service. Neither carries pay figures nor is tied to any month.
 */

/** What sets one certificate apart from the other. */
interface CertificateWording {
  title: string
  refPrefix: string
  /** Rows after the ones every certificate has. */
  extraRows: [string, string][]
  /** The paragraphs under the particulars. */
  closing: string[]
}

export interface NocData {
  letterhead: Letterhead
  employeeName: string
  employeeCode: string
  /** The employee's designation, which the organization calls their section. */
  designation: string | null
  department: string | null
  joiningDate: string
  exitDate: string | null
  /** Still on the rolls (active or serving notice), which decides the tense. */
  isCurrent: boolean
  /** What the employee asked for the certificate for; optional. */
  purpose: string | null
  issuedOn: string
}

function body(doc: Pdf, text: string, y: number): number {
  doc.font('Helvetica').fontSize(11).fillColor(COLOR.ink).text(text, PAGE.left, y, {
    width: PAGE.width,
    align: 'justify',
    lineGap: 4,
  })
  return doc.y
}

export function drawNoc(doc: Pdf, data: NocData): void {
  drawCertificate(doc, data, {
    title: 'NO OBJECTION CERTIFICATE',
    refPrefix: 'NOC',
    extraRows: [],
    closing: [
      data.purpose
        ? `This certificate is issued at the request of the employee for the purpose of ${data.purpose}. The Company has no objection to the same.`
        : 'This certificate is issued at the request of the employee. The Company has no objection in this regard.',
      'This certificate is issued without any liability or obligation on the part of the Company.',
    ],
  })
}

/** Completed years and months from one date to another, the last day included: "2 years 3 months". */
export function serviceLength(from: string, to: string): string {
  const start = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() + 1)
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth())
  if (end.getUTCDate() < start.getUTCDate()) months -= 1
  if (months < 1) return 'Less than a month'
  const count = (value: number, unit: string): string => (value === 0 ? '' : `${value} ${unit}${value === 1 ? '' : 's'}`)
  return [count(Math.floor(months / 12), 'year'), count(months % 12, 'month')].filter(Boolean).join(' ')
}

export function drawExperienceCertificate(doc: Pdf, data: NocData): void {
  const until = data.isCurrent ? data.issuedOn : data.exitDate
  drawCertificate(doc, data, {
    title: 'EXPERIENCE CERTIFICATE',
    refPrefix: 'EXP',
    extraRows: until ? [['Length of service', serviceLength(data.joiningDate, until)]] : [],
    closing: [
      `This certificate is issued on the basis of the Company's records, as proof of the employee's experience with ${data.letterhead.name}.`,
      `We wish ${data.employeeName} success in all future endeavours.`,
    ],
  })
}

function drawCertificate(doc: Pdf, data: NocData, wording: CertificateWording): void {
  let y = drawLetterhead(doc, data.letterhead) + 34

  // --- Title ---------------------------------------------------------------------
  doc.font('Helvetica-Bold').fontSize(16).fillColor(COLOR.accent).text(wording.title, PAGE.left, y, {
    width: PAGE.width,
    align: 'center',
    characterSpacing: 0.6,
  })
  y = doc.y + 4
  doc.moveTo(PAGE.left + 170, y).lineTo(PAGE.right - 170, y).lineWidth(1).strokeColor(COLOR.accent).stroke()
  y += 22

  // --- Reference and date --------------------------------------------------------
  const ref = `${wording.refPrefix}/${data.employeeCode}/${data.issuedOn.replace(/-/g, '')}`
  doc.font('Helvetica').fontSize(9.5).fillColor(COLOR.muted)
  doc.text(`Ref. No: ${ref}`, PAGE.left, y, { width: PAGE.width / 2, lineBreak: false })
  doc.text(`Date: ${longDate(data.issuedOn)}`, PAGE.left + PAGE.width / 2, y, { width: PAGE.width / 2, align: 'right', lineBreak: false })
  y += 34

  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLOR.ink).text('TO WHOMSOEVER IT MAY CONCERN', PAGE.left, y, { lineBreak: false })
  y += 28

  // --- Employment statement --------------------------------------------------------
  // The organization calls a designation a "section" throughout the application.
  const role = [
    data.designation ? `in the ${data.designation} section` : '',
    data.department ? `${data.designation ? 'of' : 'in'} the ${data.department} department` : '',
  ]
    .filter(Boolean)
    .join(' ')
  const tenure = data.isCurrent
    ? `since ${longDate(data.joiningDate)}`
    : data.exitDate
      ? `from ${longDate(data.joiningDate)} to ${longDate(data.exitDate)}`
      : `from ${longDate(data.joiningDate)}`
  y = body(
    doc,
    `This is to certify that ${data.employeeName} (Employee ID: ${data.employeeCode}) ${data.isCurrent ? 'is' : 'was'} ${
      data.isCurrent ? 'working' : 'employed'
    } with ${data.letterhead.name}${role ? ` ${role}` : ''} ${tenure}.`,
    y,
  )
  y += 16

  // --- Employee particulars ----------------------------------------------------------
  const rows: [string, string][] = [
    ['Employee name', data.employeeName],
    ['Employee ID', data.employeeCode],
    ['Section', data.designation ?? '-'],
    ['Department', data.department ?? '-'],
    ['Date of joining', longDate(data.joiningDate)],
  ]
  if (!data.isCurrent && data.exitDate) rows.push(['Date of leaving', longDate(data.exitDate)])
  rows.push(...wording.extraRows)

  const rowHeight = 24
  const tableTop = y
  doc.rect(PAGE.left, tableTop, PAGE.width, rows.length * rowHeight).lineWidth(0.75).strokeColor(COLOR.border).stroke()
  rows.forEach(([label, value], index) => {
    const rowY = tableTop + index * rowHeight
    if (index % 2 === 0) doc.rect(PAGE.left + 0.4, rowY + 0.4, PAGE.width - 0.8, rowHeight - 0.8).fill(COLOR.band)
    doc.font('Helvetica').fontSize(9.5).fillColor(COLOR.muted).text(label, PAGE.left + 12, rowY + 7.5, { width: 150, lineBreak: false })
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLOR.ink).text(value, PAGE.left + 170, rowY + 7, { width: PAGE.width - 182, lineBreak: false, ellipsis: true })
  })
  y = tableTop + rows.length * rowHeight + 22

  // --- Closing statement --------------------------------------------------------------
  wording.closing.forEach((paragraph, index) => {
    if (index > 0) y += 12
    y = body(doc, paragraph, y)
  })

  // --- Signature -----------------------------------------------------------------------
  const signatureTop = Math.max(y + 70, 560)
  const blockX = PAGE.right - 200
  doc.font('Helvetica').fontSize(10).fillColor(COLOR.ink).text(`For ${data.letterhead.name}`, blockX, signatureTop, { width: 200, align: 'right', lineBreak: false })
  const lineY = signatureTop + 66
  doc.moveTo(blockX, lineY).lineTo(PAGE.right, lineY).lineWidth(0.75).strokeColor(COLOR.ink).stroke()
  doc.font('Helvetica-Bold').fontSize(10).text('Authorised Signatory', blockX, lineY + 6, { width: 200, align: 'right', lineBreak: false })
  doc.font('Helvetica').fontSize(8).fillColor(COLOR.muted).text('Company seal', PAGE.left, lineY + 6, { lineBreak: false })

  drawFooter(doc, 'Issued on the basis of the Company\'s employment records.')
}

export function renderNocPdf(data: NocData): Promise<Buffer> {
  return buildPdf(`No Objection Certificate ${data.employeeCode}`, (doc) => drawNoc(doc, data))
}

export function renderExperienceCertificatePdf(data: NocData): Promise<Buffer> {
  return buildPdf(`Experience Certificate ${data.employeeCode}`, (doc) => drawExperienceCertificate(doc, data))
}
