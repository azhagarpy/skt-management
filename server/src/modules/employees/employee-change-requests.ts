import { ApiError } from '../../utils/api-error.js'
import { withTransaction } from '../../database/tx.js'
import { pool, queryOne, queryRows, type Queryable } from '../../database/pool.js'
import { toMinor } from '../../utils/money.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { notifyRole, notifyUser } from '../notifications/notifications.service.js'
import type { AuthContext } from '../../types/express.js'
import { assertEmployeeInScope, resolveScope, scopeClause } from './employee-access.js'
import { findEmployeeById, updateEmployee as updateEmployeeRow, type EmployeeRow } from './employees.repository.js'
import type { EmployeeChangeRequestListQuery, UpdateEmployeeInput } from './employees.validation.js'
import { updateEmployee, writeAddress, writeEmergencyContact } from './employees.service.js'
import {
  changedSectionFields,
  classifySection,
  isSectionKey,
  SECTIONS,
  showSectionValue,
  type SectionKey,
  type SectionValues,
} from './employee-sections.js'
import { writeIdentitySection } from '../documents/documents.service.js'
import { storage } from '../documents/storage.service.js'
import { logger } from '../../utils/logger.js'

/**
 * Employee change requests.
 *
 * Employees, supervisors and managers may fill in details that are still
 * empty - their own, or their team's - but a detail that already has a value
 * is changed only by an administrator (anyone holding `employee.update`). When
 * an edit touches such a detail, that part of the edit is taken out and sent
 * here as a request; the rest is saved straight away. The administrator
 * approves it - which writes the change through the ordinary update, history
 * and audit included - or rejects it. The person who asked may withdraw it
 * while it is still open.
 *
 * A request holds plain fields (FIELDS), whole sections (employee-sections.ts)
 * and, for a photo, the uploaded file waiting in storage.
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

/** A new photo waiting for approval, or a request to take the photo away. */
export type PhotoChange = { storageKey: string; contentType: string } | { remove: true }

export type RequestedChanges = Partial<UpdateEmployeeInput> &
  Partial<Record<SectionKey, SectionValues>> & { photo?: PhotoChange }

function changeLabel(key: string): string {
  if (key === 'photo') return 'Photo'
  if (isSectionKey(key)) return SECTIONS[key].label
  return FIELDS[key as Field]?.label ?? key
}

/** Whether the caller changes filled details themselves, or has to ask. */
export function changesDirectly(auth: AuthContext): boolean {
  return auth.has(PERMISSIONS.EMPLOYEE_UPDATE)
}

/**
 * Decides one section's save. WRITE: the caller may save it now. UNCHANGED:
 * there is nothing to save. Otherwise the change needed an administrator, and
 * the request made for it is returned.
 */
export async function routeSectionChange(
  auth: AuthContext,
  employeeId: string,
  section: SectionKey,
  current: SectionValues | null,
  next: SectionValues,
  context: AuditContext,
): Promise<'WRITE' | 'UNCHANGED' | EmployeeChangeRequestSummary> {
  if (changesDirectly(auth)) return 'WRITE'
  const kind = classifySection(section, current, next)
  if (kind === 'UNCHANGED') return 'UNCHANGED'
  if (kind === 'FILLS_EMPTY') return 'WRITE'
  return withTransaction(async (tx) => {
    const existing = await findEmployeeById(employeeId, auth.organizationId, tx)
    if (!existing) throw ApiError.notFound('Employee')
    return createEmployeeChangeRequest(auth, existing, { [section]: next }, null, context, tx, { [section]: current })
  })
}

interface ChangeRequestRow {
  id: string
  organization_id: string
  employee_id: string
  employee_user_id: string | null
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
  SELECT r.*, e.user_id AS employee_user_id, e.employee_code, e.first_name, e.last_name, d.name AS department_name,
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

/** The stored file of a requested photo, if the request carries one. */
function photoKey(row: ChangeRequestRow): string | null {
  const photo = row.changes.photo as PhotoChange | undefined
  return photo && 'storageKey' in photo ? photo.storageKey : null
}

function presentChange(row: ChangeRequestRow, key: string, names: Map<string, string>) {
  if (key === 'photo') {
    return [
      {
        field: key,
        label: 'Photo',
        from: row.previous.photo ? 'Current photo' : '—',
        to: photoKey(row) ? 'New photo' : 'Removed',
      },
    ]
  }
  if (isSectionKey(key)) {
    const next = row.changes[key] as SectionValues
    const current = (row.previous[key] ?? null) as SectionValues | null
    return changedSectionFields(key, current, next).map((field) => ({
      field: `${key}.${field}`,
      label: `${SECTIONS[key].label}: ${SECTIONS[key].fields[field]?.label ?? field}`,
      from: showSectionValue(key, field, current?.[field]),
      to: showSectionValue(key, field, next[field]),
    }))
  }
  const field = key as Field
  return [
    {
      field: key,
      label: FIELDS[field]?.label ?? key,
      from: display(field, row.previous[field], names),
      to: display(field, row.changes[field], names),
    },
  ]
}

function present(row: ChangeRequestRow, auth: AuthContext, names: Map<string, string>) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeName: [row.first_name, row.last_name].filter(Boolean).join(' '),
    departmentName: row.department_name,
    changes: Object.keys(row.changes).flatMap((key) => presentChange(row, key, names)),
    /** A photo waits with the request, at /employees/change-requests/:id/photo. */
    hasPhoto: row.status === 'PENDING' && photoKey(row) !== null,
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

/**
 * Records the part of an edit that needs an administrator, and tells the
 * administrators. `sectionsBefore` is what the sections it changes hold now.
 */
export async function createEmployeeChangeRequest(
  auth: AuthContext,
  existing: EmployeeRow,
  changes: RequestedChanges,
  reason: string | null,
  context: AuditContext,
  tx: Queryable,
  sectionsBefore: Partial<Record<SectionKey, SectionValues | null>> = {},
): Promise<EmployeeChangeRequestSummary> {
  const previous: Record<string, unknown> = {}
  for (const key of Object.keys(changes)) {
    if (key === 'photo') previous[key] = existing.photo_path !== null
    else if (isSectionKey(key)) previous[key] = sectionsBefore[key] ?? null
    else previous[key] = currentValue(existing, key as Field)
  }

  const waiting = await queryOne<{ id: string }>(
    tx,
    `SELECT id FROM employee_change_requests
      WHERE employee_id = $1 AND status = 'PENDING' AND changes = $2::jsonb LIMIT 1`,
    [existing.id, JSON.stringify(changes)],
  )
  if (waiting) throw ApiError.conflict('This change has already been sent and is waiting for an administrator.')

  const row = await queryOne<{ id: string }>(
    tx,
    `INSERT INTO employee_change_requests (organization_id, employee_id, changes, previous, reason, requested_by)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6) RETURNING id`,
    [auth.organizationId, existing.id, JSON.stringify(changes), JSON.stringify(previous), reason, auth.userId],
  )
  const id = (row as { id: string }).id
  const labels = Object.keys(changes).map(changeLabel)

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

/** Whose requests the caller may see: everyone's, their team's, or their own. */
function requestScope(auth: AuthContext) {
  return resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_UPDATE,
    team: PERMISSIONS.EMPLOYEE_UPDATE_TEAM,
    self: PERMISSIONS.EMPLOYEE_UPDATE_SELF,
  })
}

/** The photo an open request asks for, so it can be looked at before deciding. */
export async function readRequestedPhoto(auth: AuthContext, id: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const request = await findRequest(id, auth.organizationId)
  if (!request) throw ApiError.notFound('Change request')
  await assertEmployeeInScope(auth, request.employee_id, requestScope(auth))
  const photo = request.changes.photo as PhotoChange | undefined
  if (request.status !== 'PENDING' || !photo || !('storageKey' in photo)) throw ApiError.notFound('Photo')
  return { buffer: await storage.get(photo.storageKey), mimeType: photo.contentType }
}

/** Best effort: a stale file is harmless, a failed request is not. */
async function discardFile(key: string | null): Promise<void> {
  if (!key) return
  await storage.delete(key).catch((error: unknown) => logger.warn({ error, key }, 'Could not delete a stored photo'))
}

/** Writes an approved request's sections and photo. Returns the photo file it replaced, to be deleted after. */
async function applySections(
  auth: AuthContext,
  request: ChangeRequestRow,
  context: AuditContext,
  tx: Queryable,
): Promise<string | null> {
  for (const [key, value] of Object.entries(request.changes)) {
    if (!isSectionKey(key)) continue
    const values = value as SectionValues
    if (key === 'currentAddress' || key === 'permanentAddress') {
      await writeAddress(request.employee_id, values as never, context, tx)
    } else if (key === 'emergencyContact') {
      await writeEmergencyContact(request.employee_id, values as never, context, tx)
    } else {
      await writeIdentitySection(auth.organizationId, request.employee_id, key, values, context, tx)
    }
  }

  const photo = request.changes.photo as PhotoChange | undefined
  if (!photo) return null
  const before = await findEmployeeById(request.employee_id, auth.organizationId, tx)
  const added = 'storageKey' in photo ? photo : null
  await updateEmployeeRow(
    request.employee_id,
    auth.organizationId,
    {
      photo_path: added?.storageKey ?? null,
      photo_mime_type: added?.contentType ?? null,
      photo_updated_at: added ? new Date() : null,
      updated_by: auth.userId,
    },
    tx,
  )
  await recordAudit(
    {
      ...context,
      action: added ? 'EMPLOYEE_PHOTO_UPDATED' : 'EMPLOYEE_PHOTO_REMOVED',
      entityType: 'employee',
      entityId: request.employee_id,
    },
    tx,
  )
  return before?.photo_path ?? null
}

export async function listEmployeeChangeRequests(auth: AuthContext, query: EmployeeChangeRequestListQuery) {
  const scope = requestScope(auth)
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

  const plainFields = Object.fromEntries(Object.entries(request.changes).filter(([key]) => key in FIELDS))
  if (decision === 'APPROVED' && Object.keys(plainFields).length > 0) {
    // The ordinary update writes it, so history, audit and every check apply.
    await updateEmployee(
      auth,
      request.employee_id,
      { ...(plainFields as UpdateEmployeeInput), changeReason: request.reason ?? undefined },
      context,
    )
  }

  let replacedPhoto: string | null = null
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
    if (decision === 'APPROVED') replacedPhoto = await applySections(auth, request, context, tx)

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
          // An employee has no employee list; their requests are on their own profile.
          link: request.requested_by === request.employee_user_id ? '/my-profile' : '/employees?view=requests',
          metadata: { employeeChangeRequestId: id },
        },
        tx,
      )
    }
    return (await findRequest(id, auth.organizationId, tx)) as ChangeRequestRow
  })
  await discardFile(decision === 'APPROVED' ? replacedPhoto : photoKey(request))

  return (await presentAll([reviewed], auth))[0]
}

/** The requester withdraws a request that is still open. */
export async function cancelEmployeeChangeRequest(auth: AuthContext, id: string, context: AuditContext) {
  const { data, file } = await withTransaction(async (tx) => {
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
    return { data: (await presentAll([row], auth))[0], file: photoKey(request) }
  })
  await discardFile(file)
  return data
}

/** An address or contact as stored, in the shape the save takes it. */
export function currentAddressValues(row: {
  address_line1: string
  address_line2: string | null
  city: string
  state: string
  country: string
  pincode: string
}): SectionValues {
  return {
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    country: row.country,
    pincode: row.pincode,
  }
}

export function currentContactValues(row: {
  name: string
  relationship: string
  phone: string
  alternate_phone: string | null
  address: string | null
}): SectionValues {
  return {
    name: row.name,
    relationship: row.relationship,
    phone: row.phone,
    alternatePhone: row.alternate_phone,
    address: row.address,
  }
}
