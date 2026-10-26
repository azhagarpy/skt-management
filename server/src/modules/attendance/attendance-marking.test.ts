import { describe, expect, it } from 'vitest'
import { PERMISSIONS, type PermissionCode } from '../auth/permissions.js'
import type { AuthContext } from '../../types/express.js'
import { canChangeMarked, isMarked } from './attendance.service.js'
import { changeRequestSchema } from './attendance.validation.js'

function authWith(...permissions: PermissionCode[]): AuthContext {
  const set = new Set(permissions)
  return {
    userId: 'u',
    organizationId: 'o',
    role: 'SUPERVISOR',
    email: 'x@example.com',
    fullName: 'X',
    employeeId: 'e',
    permissions: set,
    has: (permission) => set.has(permission),
    hasAny: (...wanted) => wanted.some((permission) => set.has(permission)),
  }
}

/** Attendance is marked once; only attendance.edit changes a day someone marked. */
describe('marking attendance once', () => {
  it('treats a day anyone marked as marked, and a day the calendar filled in as open', () => {
    for (const source of ['MANUAL', 'BULK', 'IMPORT', 'LEAVE_APPROVAL']) expect(isMarked({ source })).toBe(true)
    expect(isMarked({ source: 'HOLIDAY_RULE' })).toBe(false)
    expect(isMarked({ source: 'WEEKLY_OFF_RULE' })).toBe(false)
    expect(isMarked(null)).toBe(false)
  })

  it('lets only a holder of attendance.edit change a marked day', () => {
    expect(canChangeMarked(authWith(PERMISSIONS.ATTENDANCE_MANAGE_TEAM))).toBe(false)
    expect(canChangeMarked(authWith(PERMISSIONS.ATTENDANCE_MANAGE_ALL))).toBe(false)
    expect(canChangeMarked(authWith(PERMISSIONS.ATTENDANCE_MANAGE_ALL, PERMISSIONS.ATTENDANCE_EDIT))).toBe(true)
  })

  it('needs a reason, and a leave type when asking for leave', () => {
    const base = { employeeId: '6f1c1f0e-8a5e-4c55-9d6c-3e2b9b0a7c11', attendanceDate: '2026-10-20', status: 'PRESENT' }
    expect(changeRequestSchema.safeParse({ ...base, reason: 'Was on site all day' }).success).toBe(true)
    expect(changeRequestSchema.safeParse({ ...base, reason: '  ' }).success).toBe(false)
    expect(changeRequestSchema.safeParse({ ...base, status: 'ON_LEAVE', reason: 'Sick' }).success).toBe(false)
  })
})
