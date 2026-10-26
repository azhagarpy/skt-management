import { ApiError } from '../../utils/api-error.js'
import { withTransaction } from '../../database/tx.js'
import { formatDayMonthYear } from '../../utils/dates.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { assertEmployeeInScope, scopeClause } from '../employees/employee-access.js'
import { notifyRole, notifyUser } from '../notifications/notifications.service.js'
import type { AuthContext } from '../../types/express.js'
import * as repository from './attendance.repository.js'
import { checkAbsenceStreaks } from './absence-alert.js'
import {
  assertEmployedOn,
  assertLeaveTypeValid,
  canChangeMarked,
  isMarked,
  manageScope,
} from './attendance.service.js'
import type { ChangeRequestInput, ChangeRequestListQuery } from './attendance.validation.js'

/**
 * Attendance change requests.
 *
 * Attendance is marked once: a supervisor or manager cannot change a day that
 * is already marked (attendance.service.ts). They ask for the change here,
 * with a reason, and an administrator - anyone holding `attendance.edit` -
 * approves it, which writes the change, or rejects it. The requester may
 * withdraw a request while it is still open.
 */

const STATUS_LABELS: Record<string, string> = {
  PRESENT: 'Present',
  ABSENT: 'Absent',
  ON_LEAVE: 'On leave',
  HALF_DAY_LEAVE: 'Half day leave',
  HOLIDAY: 'Holiday',
  WEEKLY_OFF: 'Weekly off',
}

const label = (status: string | null): string => (status ? STATUS_LABELS[status] ?? status : 'Not marked')

const LOCKED_MESSAGE =
  'This attendance date is part of a locked payroll run and can no longer be changed. Raise a payroll adjustment instead.'

function present(row: repository.ChangeRequestRow, auth: AuthContext) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeName: [row.first_name, row.last_name].filter(Boolean).join(' '),
    departmentName: row.department_name,
    attendanceDate: row.attendance_date,
    currentStatus: row.current_status,
    liveStatus: row.live_status,
    requestedStatus: row.requested_status,
    requestedLeaveTypeId: row.requested_leave_type_id,
    requestedLeaveTypeName: row.requested_leave_type_name,
    reason: row.reason,
    status: row.status,
    requestedByName: row.requested_by_name,
    reviewedByName: row.reviewed_by_name,
    reviewedAt: row.reviewed_at,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    canReview: row.status === 'PENDING' && canChangeMarked(auth),
    canCancel: row.status === 'PENDING' && row.requested_by === auth.userId,
  }
}

export async function listChangeRequests(auth: AuthContext, query: ChangeRequestListQuery) {
  const clause = scopeClause(auth, manageScope(auth), 'e', 1)
  const rows = await repository.listChangeRequests(clause, query)
  return rows.map((row) => present(row, auth))
}

export async function requestChange(auth: AuthContext, input: ChangeRequestInput, context: AuditContext) {
  const scope = manageScope(auth)

  return withTransaction(async (tx) => {
    await assertEmployeeInScope(auth, input.employeeId, scope, tx)
    await assertLeaveTypeValid(auth.organizationId, input.leaveTypeId, tx)

    const existing = await repository.findAttendanceForDate(input.employeeId, input.attendanceDate, tx)
    if (!existing || !isMarked(existing)) {
      throw ApiError.businessRule('This day is not marked yet, so it can be marked straight away.')
    }
    if (existing.locked_by_payroll_run_id) throw ApiError.businessRule(LOCKED_MESSAGE)
    const leaveTypeId = input.leaveTypeId ?? null
    if (existing.status === input.status && (existing.leave_type_id ?? null) === leaveTypeId) {
      throw ApiError.badRequest(`The day is already marked ${label(input.status).toLowerCase()}.`)
    }

    const open = await repository.listPendingChangeRequests([input.employeeId], input.attendanceDate, input.attendanceDate, tx)
    if (open.length > 0) {
      throw ApiError.conflict('A change to this day is already waiting for an administrator.')
    }

    const id = await repository.insertChangeRequest(
      {
        organizationId: auth.organizationId,
        employeeId: input.employeeId,
        attendanceDate: input.attendanceDate,
        currentStatus: existing.status,
        requestedStatus: input.status,
        requestedLeaveTypeId: leaveTypeId,
        reason: input.reason,
        requestedBy: auth.userId,
      },
      tx,
    )
    const row = (await repository.findChangeRequest(id, auth.organizationId, tx)) as repository.ChangeRequestRow

    await recordAudit(
      {
        ...context,
        action: 'ATTENDANCE_CHANGE_REQUESTED',
        entityType: 'attendance_change_request',
        entityId: id,
        newValues: {
          employeeId: input.employeeId,
          date: input.attendanceDate,
          from: existing.status,
          to: input.status,
          reason: input.reason,
        },
      },
      tx,
    )

    const employeeName = [row.first_name, row.last_name].filter(Boolean).join(' ')
    await notifyRole(
      auth.organizationId,
      ['SUPER_ADMIN'],
      {
        organizationId: auth.organizationId,
        type: 'ATTENDANCE_CHANGE_REQUESTED',
        title: 'Attendance change requested',
        body: `${auth.fullName} asks to change ${employeeName} (${row.employee_code}) on ${formatDayMonthYear(input.attendanceDate)} from ${label(existing.status)} to ${label(input.status)}: ${input.reason}`,
        link: '/attendance?view=requests',
        metadata: { changeRequestId: id },
      },
      tx,
    )

    return present(row, auth)
  })
}

/** Approves or rejects an open request. Approving writes the requested status onto the day. */
export async function reviewChange(
  auth: AuthContext,
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  note: string | null,
  context: AuditContext,
) {
  if (!canChangeMarked(auth)) throw ApiError.forbidden('Only an administrator can decide an attendance change request')
  const scope = manageScope(auth)

  const reviewed = await withTransaction(async (tx) => {
    const request = await repository.findChangeRequest(id, auth.organizationId, tx, true)
    if (!request) throw ApiError.notFound('Change request')
    await assertEmployeeInScope(auth, request.employee_id, scope, tx)
    if (request.status !== 'PENDING') throw ApiError.conflict('This request has already been decided or withdrawn.')

    if (decision === 'APPROVED') {
      const existing = await repository.findAttendanceForDate(request.employee_id, request.attendance_date, tx)
      if (existing?.locked_by_payroll_run_id) throw ApiError.businessRule(LOCKED_MESSAGE)
      await assertEmployedOn(request.employee_id, request.attendance_date, tx)
      await assertLeaveTypeValid(auth.organizationId, request.requested_leave_type_id, tx)

      // Changed in place, as an administrator's own edit is: the shift, the note
      // and any link to the leave request that wrote the day all stay.
      const row = await repository.upsertAttendance(
        {
          organizationId: auth.organizationId,
          employeeId: request.employee_id,
          attendanceDate: request.attendance_date,
          status: request.requested_status,
          leaveTypeId: request.requested_leave_type_id,
          leaveRequestId: existing?.leave_request_id ?? null,
          shiftId: existing?.shift_id ?? null,
          source: 'MANUAL',
          remarks: existing?.remarks ?? null,
          userId: auth.userId,
        },
        tx,
      )
      await repository.recordAttendanceHistory(
        {
          attendanceId: row.id,
          organizationId: auth.organizationId,
          employeeId: request.employee_id,
          attendanceDate: request.attendance_date,
          previousStatus: existing?.status ?? null,
          newStatus: request.requested_status,
          reason: `Change request approved: ${request.reason}`,
          changedBy: auth.userId,
        },
        tx,
      )
      await recordAudit(
        {
          ...context,
          action: 'ATTENDANCE_CHANGED',
          entityType: 'attendance',
          entityId: row.id,
          oldValues: existing ? { status: existing.status } : undefined,
          newValues: { status: request.requested_status, changeRequestId: id, reason: request.reason },
        },
        tx,
      )
    }

    await repository.closeChangeRequest(id, decision, auth.userId, note, tx)
    await recordAudit(
      {
        ...context,
        action: decision === 'APPROVED' ? 'ATTENDANCE_CHANGE_APPROVED' : 'ATTENDANCE_CHANGE_REJECTED',
        entityType: 'attendance_change_request',
        entityId: id,
        newValues: { note },
      },
      tx,
    )

    if (request.requested_by) {
      const employeeName = [request.first_name, request.last_name].filter(Boolean).join(' ')
      const outcome = decision === 'APPROVED' ? 'approved' : 'rejected'
      await notifyUser(
        request.requested_by,
        {
          organizationId: auth.organizationId,
          type: 'ATTENDANCE_CHANGE_REVIEWED',
          title: `Attendance change ${outcome}`,
          body: `Your request to mark ${employeeName} (${request.employee_code}) ${label(request.requested_status).toLowerCase()} on ${formatDayMonthYear(request.attendance_date)} was ${outcome}${note ? `: ${note}` : '.'}`,
          link: '/attendance?view=requests',
          metadata: { changeRequestId: id },
        },
        tx,
      )
    }

    return (await repository.findChangeRequest(id, auth.organizationId, tx)) as repository.ChangeRequestRow
  })

  // After the commit, so a rolled-back approval cannot send a WhatsApp message.
  if (decision === 'APPROVED') await checkAbsenceStreaks(auth.organizationId, [reviewed.employee_id])
  return present(reviewed, auth)
}

/** The requester withdraws a request that is still open. */
export async function cancelChange(auth: AuthContext, id: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const request = await repository.findChangeRequest(id, auth.organizationId, tx, true)
    if (!request) throw ApiError.notFound('Change request')
    if (request.requested_by !== auth.userId) throw ApiError.forbidden('Only the person who asked can withdraw this request')
    if (request.status !== 'PENDING') throw ApiError.conflict('This request has already been decided or withdrawn.')

    await repository.closeChangeRequest(id, 'CANCELLED', null, null, tx)
    await recordAudit(
      { ...context, action: 'ATTENDANCE_CHANGE_CANCELLED', entityType: 'attendance_change_request', entityId: id },
      tx,
    )
    return present((await repository.findChangeRequest(id, auth.organizationId, tx)) as repository.ChangeRequestRow, auth)
  })
}
