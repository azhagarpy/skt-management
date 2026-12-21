/**
 * Employee logins.
 *
 * Every new employee gets one. The username is their employee ID at the
 * company's domain; it is a name to sign in with, not a mailbox, so mail goes
 * to the email address on their record instead.
 */

export const USERNAME_DOMAIN = 'sktransport.io'

/** SENT0583 -> sent0583@sktransport.io. Signing in ignores case. */
export function generatedUsername(employeeCode: string): string {
  return `${employeeCode.trim().toLowerCase()}@${USERNAME_DOMAIN}`
}

export function isGeneratedUsername(email: string, employeeCode: string | null): boolean {
  return employeeCode !== null && email.trim().toLowerCase() === generatedUsername(employeeCode)
}

/**
 * The first password when none is given: the date of birth as DDMMYYYY, or the
 * employee ID in capitals when there is no date of birth. It must be changed
 * at the first sign-in.
 */
export function initialPassword(employeeCode: string, dateOfBirth: string | null | undefined): string {
  const [year, month, day] = (dateOfBirth ?? '').split('-')
  return year && month && day ? `${day}${month}${year}` : employeeCode.trim().toUpperCase()
}
