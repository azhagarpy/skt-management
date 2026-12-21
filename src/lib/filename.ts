const MONTH_ABBREVIATIONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The name a file is downloaded under: camelCase, with no spaces, underscores
 * or hyphens. Dates and months are written out so their digits do not run into
 * the words around them:
 *
 *   payslip-SENT0583-2026-03.pdf -> payslipSENT0583Mar2026.pdf
 *   PAN card_front.jpg           -> panCardFront.jpg
 *
 * The API has the same function in server/src/utils/files.ts; keep the two alike.
 */
export function camelFilename(filename: string): string {
  const dot = filename.lastIndexOf('.')
  const hasExtension = dot > 0 && /^[A-Za-z0-9]{1,8}$/.test(filename.slice(dot + 1))
  const stem = hasExtension ? filename.slice(0, dot) : filename
  const extension = hasExtension ? filename.slice(dot).toLowerCase() : ''

  const monthName = (month: string): string | undefined => MONTH_ABBREVIATIONS[Number(month) - 1]
  const words = stem
    .replace(/(?<!\d)((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})(?!\d)/g, (match, year: string, month: string, day: string) =>
      monthName(month) ? ` ${day.padStart(2, '0')}${monthName(month)}${year} ` : match,
    )
    .replace(/(?<!\d)((?:19|20)\d{2})-(\d{1,2})(?!\d)/g, (match, year: string, month: string) =>
      monthName(month) ? ` ${monthName(month)}${year} ` : match,
    )
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)

  const name = words
    .map((word, index) => {
      // PAN, NOC: an all-capitals word is cased like any other. One with digits is a code, kept as it is.
      const cased = /^[A-Z]{2,}$/.test(word) ? word.toLowerCase() : word
      const first = cased.charAt(0)
      if (index > 0) return first.toUpperCase() + cased.slice(1)
      return /^[A-Z]+\d/.test(cased) ? cased : first.toLowerCase() + cased.slice(1)
    })
    .join('')
  return `${name || 'file'}${extension}`
}
