import { ApiError } from '../../utils/api-error.js'
import { withTransaction } from '../../database/tx.js'
import { pool, queryOne, queryRows, type Queryable } from '../../database/pool.js'
import { toMinor } from '../../utils/money.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { notifyRole, notifyUser } from '../notifications/notifications.service.js'
import type { AuthContext } from '../../types/express.js'
import { assertEmployeeInScope, resolveScope, scopeClause } from './employee-access.js'
import type { EmployeeRow } from './employees.repository.js'
import type { EmployeeChangeRequestListQuery, UpdateEmployeeInput } from './employees.validation.js'
import { updateEmployee } from './employees.service.js'

/**
 * Employee change requests.
 *
 * A supervisor or manager may fill in an employee's details that are still
 * empty, but a detail that already has a value is changed only by an
 * administrator (anyone holding `employee.update`). When a supervisor's edit
 * touches such a detail, that part of the edit is taken out and sent here as
 * a request; the rest is saved straight away. The administrator approves it -
 * which writes the change through the ordinary update, history and audit
 * included - or rejects it. The person who asked may withdraw it while it is
 * still open.
 */

type Field = Exclude<keyof UpdateEmployeeInput, 'changeReason'>

/** Each editable field, the column it is stored in, and how it reads to a person. */
const FIELDS: Record<Field, { column: keyof EmployeeRow; label: string; kind?: 'id' | 'enum' | 'bool' | 'money' }> = {
  firstName: { column: 'first_name', label: 'First name' },
  middleName: { column: 'middle_name', label: 'Middle name' },
  lastName: { column: 'last_name', label: 'Last name' },
  gender: { column: 'gender', label: 'Gender', kind: 'enum' },
  dateOfBirth: { column: 'date_of_birth', label: 'Date of birth' },
  maritalStatus: { column: 'marital_status', label: 'Marital status', kind: 'enum' },
  bloodGroup: { column: 'blood_group', label: 'Blood group' },
  parentName: { column: 'parent_name', label: "Father's / Mother's name" },
  personalEmail: { column: 'personal_email', label: 'Personal email' },
  workEmail: { column: 'work_email', label: 'Work email' },
  mobileNumber: { column: 'mobile_number', label: 'Mobile number' },
  alternateNumber: { column: 'alternate_number', label: 'Alternate number' },
  departmentId: { column: 'department_id', label: 'Department', kind: 'id' },
  designationId: { column: 'designation_id', label: 'Section', kind: 'id' },
  locationId: { column: 'location_id', label: 'Location', kind: 'id' },
  supervisorId: { column: 'supervisor_id', label: 'Supervisor', kind: 'id' },
  managerId: { column: 'manager_id', label: 'Manager', kind: 'id' },
  isSupervisor: { column: 'is_supervisor', label: 'Is a supervisor', kind: 'bool' },
  isManager: { column: 'is_manager', label: 'Is a manager', kind: 'bool' },
  employmentType: { column: 'employment_type', label: 'Employment type', kind: 'enum' },
  employmentStatus: { column: 'employment_status', label: 'Employment status', kind: 'enum' },
  salaryBasis: { column: 'salary_basis', label: 'Salary basis', kind: 'enum' },
  employeeTypeId: { column: 'employee_type_id', label: 'Supply type', kind: 'id' },
  plant: { column: 'plant', label: 'Plant', kind: 'enum' },
  skillCategory: { column: 'skill_category', label: 'Category of skill', kind: 'enum' },
  categoryId: { column: 'category_id', label: 'Category', kind: 'id' },
  duties: { column: 'duties', label: 'Broad nature of duties' },
  overtimeRateOverride: { column: 'overtime_rate_override_minor', label: 'Default overtime rate per hour', kind: 'money' },
  joiningDate: { column: 'joining_date', label: 'Joining date' },
  confirmationDate: { column: 'confirmation_date', label: 'Confirmation date' },
  noticeStartDate: { column: 'notice_start_date', label: 'Notice start date' },
  exitDate: { column: 'exit_date', label: 'Exit date' },
  exitReason: { column: 'exit_reason', label: 'Exit reason' },
}

/** The stored value of a field, in the shape the update API takes it. */
function currentValue(existing: EmployeeRow, field: Field): unknown {
  const spec = FIELDS[field]
  const raw = existing[spec.column] as unknown
  if (spec.kind === 'money') return raw === null || raw === undefined ? null : Number(raw) / 100
  return raw ?? null
}

/**
 * Whether a detail counts as not filled in yet. "Prefer not to say" on gender
 * and marital status is the form's starting value, so it counts as empty too.
 */
export function isEmptyValue(field: Field, value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string' && value.trim() === '') return true
  if ((field === 'gender' || field === 'maritalStatus') && value === 'UNDISCLOSED') return true
  return false
}

function sameValue(field: Field, next: unknown, current: unknown): boolean {
  if (FIELDS[field].kind === 'money') {
    if (next === null || current === null) return next === current
    return toMinor(Number(next)) === toMinor(Number(current))
  }
  return (next ?? null) === (current ?? null)
}

/**
 * Splits a supervisor's or manager's edit: what fills in an empty detail is
 * saved directly; what changes a detail that already has a value becomes a
 * request for an administrator. Unchanged fields are dropped from both.
 */
export function splitTeamUpdate(
  existing: EmployeeRow,
  input: UpdateEmployeeInput,
): { direct: UpdateEmployeeInput; requested: Partial<UpdateEmployeeInput> | null } {
  const direct: Record<string, unknown> = {}
  const requested: Record<string, unknown> = {}

  for (const [key, next] of Object.entries(input)) {
    if (next === undefined) continue
    if (key === 'changeReason') {
      direct[key] = next
      continue
    }
    const field = key as Field
    if (!(field in FIELDS)) continue
    const current = currentValue(existing, field)
    if (sameValue(field, next, current)) continue
    if (isEmptyValue(field, current) && FIELDS[field].kind !== 'bool') direct[field] = next
    else requested[field] = next
  }

  return {
    direct: direct as UpdateEmployeeInput,
    requested: Object.keys(requested).length > 0 ? (requested as Partial<UpdateEmployeeInput>) : null,
  }
}

export interface EmployeeChangeRequestSummary {
  id: string
  fields: string[]
}

interface ChangeRequestRow {
  id: string
  organization_id: string
  employee_id: string
  employee_code: string
  first_name: string
  last_name: string | null
  department_name: string | null
  changes: Record<string, unknown>
  previous: Record<string, unknown>
  reason: string | null
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
  requested_by: string | null
  requested_by_name: string | null
  reviewed_by_name: string | null
  reviewed_at: Date | null
  review_note: string | null
  created_at: Date
}

const SELECT = `
  SELECT r.*, e.employee_code, e.first_name, e.last_name, d.name AS department_name,
         ru.full_name AS requested_by_name, vu.full_name AS reviewed_by_name
    FROM employee_change_requests r
    JOIN employees e ON e.id = r.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN users ru ON ru.id = r.requested_by
    LEFT JOIN users vu ON vu.id = r.reviewed_by
`

async function findRequest(id: string, organizationId: string, db: Queryable = pool): Promise<ChangeRequestRow | null> {
  return queryOne<ChangeRequestRow>(db, `${SELECT} WHERE r.id = $1 AND r.organization_id = $2`, [id, organizationId])
}

/** Names for the ids the requests mention: departments, sections, locations, types, categories and people. */
async function loadNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await queryRows<{ id: string; name: string }>(
    pool,
    `SELECT id::text, name FROM departments WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id::text, name FROM designations WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id::text, name FROM locations WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id::text, name FROM employee_types WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id::text, name FROM employee_categories WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id::text, trim(first_name || ' ' || coalesce(last_name, '')) || ' (' || employee_code || ')'
                 FROM employees WHERE id = ANY($1::uuid[])`,
    [ids],
  )
  return new Map(rows.map((row) => [row.id, row.name]))
}

function humanise(value: string): string {
  const words = value.toLowerCase().replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function display(field: Field, value: unknown, names: Map<string, string>): string {
  if (value === null || value === undefined || value === '') return '—'
  const kind = FIELDS[field]?.kind
  if (kind === 'id') return names.get(String(value)) ?? String(value)
  if (kind === 'bool') return value ? 'Yes' : 'No'
  if (kind === 'enum') return humanise(String(value))
  return String(value)
}

function present(row: ChangeRequestRow, auth: AuthContext, names: Map<string, string>) {
  const fields = Object.keys(row.changes) as Field[]
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeName: [row.first_name, row.last_name].filter(Boolean).join(' '),
    departmentName: row.department_name,
    changes: fields.map((field) => ({
      field,
      label: FIELDS[field]?.label ?? field,
      from: display(field, row.previous[field], names),
      to: display(field, row.changes[field], names),
    })),
    reason: row.reason,
    status: row.status,
    requestedByName: row.requested_by_name,
    reviewedByName: row.reviewed_by_name,
    reviewedAt: row.reviewed_at,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    canReview: row.status === 'PENDING' && auth.has(PERMISSIONS.EMPLOYEE_UPDATE),
    canCancel: row.status === 'PENDING' && row.requested_by === auth.userId,
  }
}

async function presentAll(rows: ChangeRequestRow[], auth: AuthContext) {
  const ids = new Set<string>()
  for (const row of rows) {
    for (const source of [row.changes, row.previous]) {
      for (const [field, value] of Object.entries(source)) {
        if (FIELDS[field as Field]?.kind === 'id' && typeof value === 'string') ids.add(value)
      }
    }
  }
  const names = await loadNames([...ids])
  return rows.map((row) => present(row, auth, names))
}

/** Records the part of a supervisor's edit that needs an administrator, and tells the administrators. */
export async function createEmployeeChangeRequest(
  auth: AuthContext,
  existing: EmployeeRow,
  changes: Partial<UpdateEmployeeInput>,
  reason: string | null,
  context: AuditContext,
  tx: Queryable,
): Promise<EmployeeChangeRequestSummary> {
  const previous: Record<string, unknown> = {}
  for (const field of Object.keys(changes) as Field[]) previous[field] = currentValue(existing, field)

  const row = await queryOne<{ id: string }>(
    tx,
    `INSERT INTO employee_change_requests (organization_id, employee_id, changes, previous, reason, requested_by)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6) RETURNING id`,
    [auth.organizationId, existing.id, JSON.stringify(changes), JSON.stringify(previous), reason, auth.userId],
  )
  const id = (row as { id: string }).id
  const labels = Object.keys(changes).map((field) => FIELDS[field as Field]?.label ?? field)

  await recordAudit(
    {
      ...context,
      action: 'EMPLOYEE_CHANGE_REQUESTED',
      entityType: 'employee_change_request',
      entityId: id,
      oldValues: previous,
      newValues: { employeeId: existing.id, ...changes },
    },
    tx,
  )

  const employeeName = [existing.first_name, existing.last_name].filter(Boolean).join(' ')
  await notifyRole(
    auth.organizationId,
    ['SUPER_ADMIN'],
    {
      organizationId: auth.organizationId,
      type: 'EMPLOYEE_CHANGE_REQUESTED',
      title: 'Employee details change requested',
      body: `${auth.fullName} asks to change ${labels.join(', ')} for ${employeeName} (${existing.employee_code})${reason ? `: ${reason}` : '.'}`,
      link: '/employees?view=requests',
      metadata: { employeeChangeRequestId: id },
    },
    tx,
  )

  return { id, fields: labels }
}

export async function listEmployeeChangeRequests(auth: AuthContext, query: EmployeeChangeRequestListQuery) {
  const scope = resolveScope(auth, { all: PERMISSIONS.EMPLOYEE_UPDATE, team: PERMISSIONS.EMPLOYEE_UPDATE_TEAM })
  const clause = scopeClause(auth, scope, 'e', 1)
  const params: unknown[] = [...clause.params]
  const conditions = [`(${clause.sql})`]
  if (query.status) {
    params.push(query.status)
    conditions.push(`r.status = $${params.length}`)
  }
  if (query.employeeId) {
    params.push(query.employeeId)
    conditions.push(`r.employee_id = $${params.length}`)
  }
  const rows = await queryRows<ChangeRequestRow>(
    pool,
    `${SELECT} WHERE ${conditions.join(' AND ')} ORDER BY r.created_at DESC LIMIT 500`,
    params,
  )
  return presentAll(rows, auth)
}

/** Approves (writing the change) or rejects an open request. */
export async function reviewEmployeeChangeRequest(
  auth: AuthContext,
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  note: string | null,
  context: AuditContext,
) {
  if (!auth.has(PERMISSIONS.EMPLOYEE_UPDATE)) {
    throw ApiError.forbidden('Only an administrator can decide an employee change request')
  }
  const request = await findRequest(id, auth.organizationId)
  if (!request) throw ApiError.notFound('Change request')
  await assertEmployeeInScope(auth, request.employee_id, 'ALL')
  if (request.status !== 'PENDING') throw ApiError.conflict('This request has already been decided or withdrawn.')

  if (decision === 'APPROVED') {
    // The ordinary update writes it, so history, audit and every check apply.
    await updateEmployee(
      auth,
      request.employee_id,
      { ...(request.changes as UpdateEmployeeInput), changeReason: request.reason ?? undefined },
      context,
    )
  }

  const reviewed = await withTransaction(async (tx) => {
    const closed = await queryOne<{ id: string }>(
      tx,
      `UPDATE employee_change_requests
          SET status = $3, reviewed_by = $4, reviewed_at = now(), review_note = $5
        WHERE id = $1 AND organization_id = $2 AND status = 'PENDING'
        RETURNING id`,
      [id, auth.organizationId, decision, auth.userId, note],
    )
    if (!closed) throw ApiError.conflict('This request has already been decided or withdrawn.')

    await recordAudit(
      {
        ...context,
        action: decision === 'APPROVED' ? 'EMPLOYEE_CHANGE_APPROVED' : 'EMPLOYEE_CHANGE_REJECTED',
        entityType: 'employee_change_request',
        entityId: id,
        newValues: { note },
      },
      tx,
    )

    if (request.requested_by) {
      const outcome = decision === 'APPROVED' ? 'approved' : 'rejected'
      const employeeName = [request.first_name, request.last_name].filter(Boolean).join(' ')
      await notifyUser(
        request.requested_by,
        {
          organizationId: auth.organizationId,
          type: 'EMPLOYEE_CHANGE_REVIEWED',
          title: `Employee change ${outcome}`,
          body: `Your request to change details for ${employeeName} (${request.employee_code}) was ${outcome}${note ? `: ${note}` : '.'}`,
          link: '/employees?view=requests',
          metadata: { employeeChangeRequestId: id },
        },
        tx,
      )
    }
    return (await findRequest(id, auth.organizationId, tx)) as ChangeRequestRow
  })

  return (await presentAll([reviewed], auth))[0]
}

/** The requester withdraws a request that is still open. */
export async function cancelEmployeeChangeRequest(auth: AuthContext, id: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const request = await findRequest(id, auth.organizationId, tx)
    if (!request) throw ApiError.notFound('Change request')
    if (request.requested_by !== auth.userId) throw ApiError.forbidden('Only the person who asked can withdraw this request')
    if (request.status !== 'PENDING') throw ApiError.conflict('This request has already been decided or withdrawn.')

    await tx.query(`UPDATE employee_change_requests SET status = 'CANCELLED' WHERE id = $1`, [id])
    await recordAudit(
      { ...context, action: 'EMPLOYEE_CHANGE_CANCELLED', entityType: 'employee_change_request', entityId: id },
      tx,
    )
    const row = (await findRequest(id, auth.organizationId, tx)) as ChangeRequestRow
    return (await presentAll([row], auth))[0]
  })
}
