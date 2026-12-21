import { describe, expect, it } from 'vitest'
import { registeredEmail } from '../auth/auth.service.js'
import { generatedUsername, initialPassword } from './employee-login.js'

describe('employee logins', () => {
  it('makes the username from the employee ID', () => {
    expect(generatedUsername(' SENT0583 ')).toBe('sent0583@sktransport.io')
  })

  it('starts the password as the date of birth, or the employee ID without one', () => {
    expect(initialPassword('sent0583', '1990-04-07')).toBe('07041990')
    expect(initialPassword('sent0583', null)).toBe('SENT0583')
  })
})

describe('registeredEmail', () => {
  const login = { email: 'sent0583@sktransport.io', employee_code: 'SENT0583', personal_email: null, work_email: null }

  it('prefers the personal email, then the work email', () => {
    expect(registeredEmail({ ...login, personal_email: 'p@example.com', work_email: 'w@example.com' })).toBe('p@example.com')
    expect(registeredEmail({ ...login, work_email: 'w@example.com' })).toBe('w@example.com')
  })

  it('never sends to a generated username, which is not a mailbox', () => {
    expect(registeredEmail(login)).toBeNull()
    expect(registeredEmail({ ...login, email: 'admin@example.com' })).toBe('admin@example.com')
  })
})
