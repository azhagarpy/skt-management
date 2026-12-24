import { ApiError } from '../../utils/api-error.js'
import { buildPaginated, type Paginated } from '../../utils/pagination.js'
import { toMajor, toMinor } from '../../utils/money.js'
import { withTransaction } from '../../database/tx.js'
import { pool, queryOne, queryRows, type Queryable } from '../../database/pool.js'
import { recordAudit, diffValues, type AuditContext } from '../audit/audit.service.js'
import { hashPassword } from '../auth/password.service.js'
import { generatedUsername, initialPassword } from './employee-login.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { exitPayrollMonth, withdrawExitTax } from '../tax/tax-on-exit.js'
import { nextEmployeeCode } from './employee-code.js'
import { buildStorageKey, sniffContentType } from '../../utils/files.js'
import { storage } from '../documents/storage.service.js'
import { logger } from '../../utils/logger.js'
import type { AuthContext } from '../../types/express.js'
import * as repository from './employees.repository.js'
import {
  assertCanManageEmployee,
  assertEmployeeInScope,
  resolveScope,
  scopeClause,
  type EmployeeScope,
} from './employee-access.js'
import {
  changesDirectly,
  createEmployeeChangeRequest,
  currentAddressValues,
  currentContactValues,
  routeSectionChange,
  splitTeamUpdate,
  type EmployeeChangeRequestSummary,
  type PhotoChange,
  type RequestedChanges,
} from './employee-change-requests.js'
import { addressSection, classifySection, type SectionKey, type SectionValues } from './employee-sections.js'
import type {
  AddressInput,
  CreateEmployeeInput,
  EmergencyContactInput,
  EmployeeListQuery,
  JobHistoryInput,
  UpdateEmployeeInput,
  UpdateOwnProfileInput,
} from './employees.validation.js'

// ---------------------------------------------------------------------------
// Profile completion (plan sections 12 and 45)
// ---------------------------------------------------------------------------

export const REQUIRED_PROFILE_SECTIONS = [
  'PERSONAL_INFORMATION',
  'PAN',
  'AADHAAR',
  'BANK_DETAILS',
  'PF_DETAILS',
  'ESI_DETAILS',
  'RELIEVING_LETTER',
] as const

export type ProfileSection = (typeof REQUIRED_PROFILE_SECTIONS)[number]

export interface ProfileCompletion {
  sections: {
    section: ProfileSection
    label: string
    complete: boolean
    verificationStatus: 'PENDING' | 'VERIFIED' | 'REJECTED' | null
  }[]
  completedSections: number
  totalSections: number
  completionPercent: number
  isComplete: boolean
}

const SECTION_LABELS: Record<ProfileSection, string> = {
  PERSONAL_INFORMATION: 'Personal Information',
  PAN: 'PAN',
  AADHAAR: 'Aadhaar',
  BANK_DETAILS: 'Bank Details',
  PF_DETAILS: 'PF Details',
  ESI_DETAILS: 'ESI Details',
  RELIEVING_LETTER: 'Relieving Letter',
}

type VerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED' | null

function asStatus(value: string | null): VerificationStatus {
  if (value === 'PENDING' || value === 'VERIFIED' || value === 'REJECTED') return value
  return null
}

export function buildCompletion(row: repository.CompletionRow): ProfileCompletion {
  const sections: ProfileCompletion['sections'] = [
    {
      section: 'PERSONAL_INFORMATION',
      label: SECTION_LABELS.PERSONAL_INFORMATION,
      complete: row.has_personal,
      verificationStatus: null,
    },
    { section: 'PAN', label: SECTION_LABELS.PAN, complete: row.has_pan, verificationStatus: asStatus(row.pan_status) },
    {
      section: 'AADHAAR',
      label: SECTION_LABELS.AADHAAR,
      complete: row.has_aadhaar,
      verificationStatus: asStatus(row.aadhaar_status),
    },
    {
      section: 'BANK_DETAILS',
      label: SECTION_LABELS.BANK_DETAILS,
      complete: row.has_bank,
      verificationStatus: asStatus(row.bank_status),
    },
    {
      section: 'PF_DETAILS',
      label: SECTION_LABELS.PF_DETAILS,
      complete: row.has_pf,
      verificationStatus: asStatus(row.pf_status),
    },
    {
      section: 'ESI_DETAILS',
      label: SECTION_LABELS.ESI_DETAILS,
      complete: row.has_esi,
      verificationStatus: asStatus(row.esi_status),
    },
    {
      section: 'RELIEVING_LETTER',
      label: SECTION_LABELS.RELIEVING_LETTER,
      complete: row.has_relieving_letter,
      verificationStatus: asStatus(row.relieving_letter_status),
    },
  ]

  const completedSections = sections.filter((section) => section.complete).length
  const totalSections = sections.length
  return {
    sections,
    completedSections,
    totalSections,
    completionPercent: Math.round((completedSections / totalSections) * 100),
    isComplete: completedSections === totalSections,
  }
}

export async function getProfileCompletion(employeeId: string, db: Queryable = pool): Promise<ProfileCompletion> {
  const row = await repository.findCompletion(employeeId, db)
  if (!row) throw ApiError.notFound('Employee')
  return buildCompletion(row)
}

// ---------------------------------------------------------------------------
// Presenters
// ---------------------------------------------------------------------------

export function fullName(row: { first_name: string; middle_name?: string | null; last_name: string | null }): string {
  return [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

export function presentEmployeeSummary(row: repository.EmployeeListRow) {
  return {
    id: row.id,
    employeeCode: row.employee_code,
    firstName: row.first_name,
    middleName: row.middle_name,
    lastName: row.last_name,
    fullName: fullName(row),
    workEmail: row.work_email,
    personalEmail: row.personal_email,
    mobileNumber: row.mobile_number,
    departmentId: row.department_id,
    departmentName: row.department_name,
    designationId: row.designation_id,
    designationName: row.designation_name,
    locationId: row.location_id,
    locationName: row.location_name,
    supervisorId: row.supervisor_id,
    supervisorName: row.supervisor_name,
    isSupervisor: row.is_supervisor,
    managerId: row.manager_id,
    managerName: row.manager_name,
    isManager: row.is_manager,
    employmentType: row.employment_type,
    employmentStatus: row.employment_status,
    salaryBasis: row.salary_basis,
    employeeTypeId: row.employee_type_id,
    employeeTypeName: row.employee_type_name,
    employeeTypeCode: row.employee_type_code,
    plant: row.plant,
    plantName: row.plant_name ?? null,
    categoryId: row.category_id,
    categoryName: row.category_name,
    overtimeRateOverride: row.overtime_rate_override_minor === null ? null : toMajor(row.overtime_rate_override_minor),
    joiningDate: row.joining_date,
    exitDate: row.exit_date,
    userId: row.user_id,
    userEmail: row.user_email,
    userRole: row.user_role,
    userStatus: row.user_status,
  }
}

export function presentEmployeeDetail(
  row: repository.EmployeeListRow,
  extras: {
    addresses: repository.AddressRow[]
    emergencyContacts: repository.EmergencyContactRow[]
    completion: ProfileCompletion
  },
) {
  return {
    ...presentEmployeeSummary(row),
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    maritalStatus: row.marital_status,
    bloodGroup: row.blood_group,
    parentName: row.parent_name,
    skillCategory: row.skill_category,
    duties: row.duties,
    alternateNumber: row.alternate_number,
    confirmationDate: row.confirmation_date,
    noticeStartDate: row.notice_start_date,
    exitReason: row.exit_reason,
    /** The storage key is never sent; the photo is fetched through the permission-checked endpoint. */
    hasPhoto: row.photo_path !== null,
    photoUpdatedAt: row.photo_updated_at ? row.photo_updated_at.toISOString() : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    addresses: extras.addresses.map((address) => ({
      id: address.id,
      addressType: address.address_type,
      addressLine1: address.address_line1,
      addressLine2: address.address_line2,
      city: address.city,
      state: address.state,
      country: address.country,
      pincode: address.pincode,
    })),
    emergencyContacts: extras.emergencyContacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      relationship: contact.relationship,
      phone: contact.phone,
      alternatePhone: contact.alternate_phone,
      address: contact.address,
      isPrimary: contact.is_primary,
    })),
    profileCompletion: extras.completion,
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listEmployees(
  auth: AuthContext,
  filters: EmployeeListQuery,
): Promise<Paginated<ReturnType<typeof presentEmployeeSummary> & { profileCompletionPercent?: number }>> {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_VIEW_ALL,
    team: PERMISSIONS.EMPLOYEE_VIEW_TEAM,
    self: PERMISSIONS.EMPLOYEE_VIEW_SELF,
  })

  const clause = scopeClause(auth, scope, 'e', 1)
  const { rows, total } = await repository.listEmployees(clause, filters)

  const completions = await repository.listCompletion(rows.map((row) => row.id))
  const completionByEmployee = new Map(completions.map((row) => [row.employee_id, buildCompletion(row)]))

  const items = rows.map((row) => ({
    ...presentEmployeeSummary(row),
    profileCompletionPercent: completionByEmployee.get(row.id)?.completionPercent,
  }))

  return buildPaginated(items, total, filters.page, filters.pageSize)
}

export async function getEmployee(auth: AuthContext, employeeId: string) {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_VIEW_ALL,
    team: PERMISSIONS.EMPLOYEE_VIEW_TEAM,
    self: PERMISSIONS.EMPLOYEE_VIEW_SELF,
  })
  await assertEmployeeInScope(auth, employeeId, scope)

  const row = await repository.findEmployeeById(employeeId, auth.organizationId)
  if (!row) throw ApiError.notFound('Employee')

  const [addresses, emergencyContacts, completion] = await Promise.all([
    repository.listAddresses(employeeId),
    repository.listEmergencyContacts(employeeId),
    getProfileCompletion(employeeId),
  ])

  return presentEmployeeDetail(row, { addresses, emergencyContacts, completion })
}

export async function getJobHistory(auth: AuthContext, employeeId: string) {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_VIEW_ALL,
    team: PERMISSIONS.EMPLOYEE_VIEW_TEAM,
    self: PERMISSIONS.EMPLOYEE_VIEW_SELF,
  })
  await assertEmployeeInScope(auth, employeeId, scope)

  const rows = await repository.listJobHistory(employeeId)
  return rows.map((row) => ({
    id: row.id,
    changeType: row.change_type,
    effectiveFrom: row.effective_from,
    departmentId: row.department_id,
    departmentName: row.department_name,
    designationId: row.designation_id,
    designationName: row.designation_name,
    locationId: row.location_id,
    supervisorId: row.supervisor_id,
    supervisorName: row.supervisor_name,
    employmentType: row.employment_type,
    employmentStatus: row.employment_status,
    notes: row.notes,
    createdAt: row.created_at,
  }))
}

// ---------------------------------------------------------------------------
// Photo
// ---------------------------------------------------------------------------

/** Photos are rendered inline on profiles/payslips, so only real images are kept. */
const PHOTO_TYPES = new Set(['image/png', 'image/jpeg'])

export async function readEmployeePhoto(
  auth: AuthContext,
  employeeId: string,
): Promise<{ buffer: Buffer; mimeType: string; updatedAt: Date | null }> {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_VIEW_ALL,
    team: PERMISSIONS.EMPLOYEE_VIEW_TEAM,
    self: PERMISSIONS.EMPLOYEE_VIEW_SELF,
  })
  await assertEmployeeInScope(auth, employeeId, scope)

  const existing = await repository.findEmployeeById(employeeId, auth.organizationId)
  if (!existing) throw ApiError.notFound('Employee')
  if (!existing.photo_path) throw ApiError.notFound('Photo')

  return {
    buffer: await storage.get(existing.photo_path),
    mimeType: existing.photo_mime_type ?? 'application/octet-stream',
    updatedAt: existing.photo_updated_at,
  }
}

export async function uploadEmployeePhoto(
  auth: AuthContext,
  employeeId: string,
  file: { buffer: Buffer; originalname: string },
  context: AuditContext,
) {
  const existing = await repository.findEmployeeById(employeeId, auth.organizationId)
  if (!existing) throw ApiError.notFound('Employee')

  // The browser-declared type is advisory; the magic bytes decide.
  const contentType = sniffContentType(file.buffer)
  if (!contentType || !PHOTO_TYPES.has(contentType)) {
    throw ApiError.badRequest('A photo must be a PNG or JPEG image')
  }

  const key = buildStorageKey({ organizationId: auth.organizationId, employeeId, category: 'photo', contentType })
  await storage.put(key, file.buffer, contentType)

  // The first photo is saved; replacing one needs an administrator.
  if (existing.photo_path && !changesDirectly(auth)) {
    try {
      const changeRequest = await requestPhotoChange(auth, existing, { storageKey: key, contentType }, context)
      return { ...presentPhoto(existing), changeRequest }
    } catch (error) {
      await storage.delete(key).catch(() => undefined)
      throw error
    }
  }

  const updated = await repository.updateEmployee(employeeId, auth.organizationId, {
    photo_path: key,
    photo_mime_type: contentType,
    photo_updated_at: new Date(),
    updated_by: auth.userId,
  })
  if (!updated) throw ApiError.notFound('Employee')

  // Best effort: a stale object is harmless, a failed request is not.
  if (existing.photo_path && existing.photo_path !== key) {
    await storage.delete(existing.photo_path).catch((error: unknown) => {
      logger.warn({ error, key: existing.photo_path }, 'Could not delete the replaced employee photo')
    })
  }

  await recordAudit({
    ...context,
    action: 'EMPLOYEE_PHOTO_UPDATED',
    entityType: 'employee',
    entityId: employeeId,
    newValues: { mimeType: contentType, bytes: file.buffer.length },
  })

  return { ...presentPhoto(updated), changeRequest: null as EmployeeChangeRequestSummary | null }
}

function presentPhoto(row: repository.EmployeeRow) {
  return {
    id: row.id,
    hasPhoto: row.photo_path !== null,
    photoUpdatedAt: row.photo_updated_at ? row.photo_updated_at.toISOString() : null,
  }
}

function requestPhotoChange(
  auth: AuthContext,
  existing: repository.EmployeeRow,
  photo: PhotoChange,
  context: AuditContext,
): Promise<EmployeeChangeRequestSummary> {
  return withTransaction((tx) => createEmployeeChangeRequest(auth, existing, { photo }, null, context, tx))
}

export async function removeEmployeePhoto(
  auth: AuthContext,
  employeeId: string,
  context: AuditContext,
): Promise<EmployeeChangeRequestSummary | null> {
  const existing = await repository.findEmployeeById(employeeId, auth.organizationId)
  if (!existing) throw ApiError.notFound('Employee')
  if (!existing.photo_path) throw ApiError.notFound('Photo')
  if (!changesDirectly(auth)) return requestPhotoChange(auth, existing, { remove: true }, context)

  await repository.updateEmployee(employeeId, auth.organizationId, {
    photo_path: null,
    photo_mime_type: null,
    photo_updated_at: null,
    updated_by: auth.userId,
  })

  await storage.delete(existing.photo_path).catch((error: unknown) => {
    logger.warn({ error, key: existing.photo_path }, 'Could not delete the removed employee photo')
  })

  await recordAudit({
    ...context,
    action: 'EMPLOYEE_PHOTO_REMOVED',
    entityType: 'employee',
    entityId: employeeId,
  })
  return null
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function assertReferencesExist(
  organizationId: string,
  input: {
    departmentId?: string | null
    designationId?: string | null
    locationId?: string | null
    categoryId?: string | null
    supervisorId?: string | null
    managerId?: string | null
    plant?: string | null
  },
  db: Queryable,
): Promise<void> {
  if (input.plant) {
    const plant = await queryOne<{ id: string }>(
      db,
      'SELECT id FROM plants WHERE organization_id = $1 AND code = $2',
      [organizationId, input.plant],
    )
    if (!plant) throw ApiError.badRequest('The selected plant does not exist in this organization')
  }

  const checks: { table: string; id: string | null | undefined; label: string }[] = [
    { table: 'departments', id: input.departmentId, label: 'Department' },
    { table: 'designations', id: input.designationId, label: 'Section' },
    { table: 'locations', id: input.locationId, label: 'Location' },
    { table: 'employee_categories', id: input.categoryId, label: 'Category' },
  ]

  for (const check of checks) {
    if (!check.id) continue
    const row = await queryOne<{ id: string }>(
      db,
      `SELECT id FROM ${check.table} WHERE id = $1 AND organization_id = $2`,
      [check.id, organizationId],
    )
    if (!row) throw ApiError.badRequest(`${check.label} does not exist in this organization`)
  }

  if (input.supervisorId) {
    const supervisor = await queryOne<{ id: string; is_supervisor: boolean }>(
      db,
      'SELECT id, is_supervisor FROM employees WHERE id = $1 AND organization_id = $2',
      [input.supervisorId, organizationId],
    )
    if (!supervisor) throw ApiError.badRequest('The selected supervisor does not exist')
    if (!supervisor.is_supervisor) throw ApiError.businessRule('The selected employee is not marked as a supervisor')
  }

  if (input.managerId) {
    const manager = await queryOne<{ id: string; is_manager: boolean }>(
      db,
      'SELECT id, is_manager FROM employees WHERE id = $1 AND organization_id = $2',
      [input.managerId, organizationId],
    )
    if (!manager) throw ApiError.badRequest('The selected manager does not exist')
    if (!manager.is_manager) throw ApiError.businessRule('The selected employee is not marked as a manager')
  }
}

/**
 * The organization is a hierarchy - department, then section, then location -
 * so an employee's section must be one of their department's, and their
 * location one of their section's. A section or location not yet placed in the
 * hierarchy (data from before it existed) is let through.
 */
export async function assertPlacementConsistent(
  organizationId: string,
  placement: { departmentId: string | null; designationId: string | null; locationId: string | null },
  db: Queryable,
): Promise<void> {
  if (placement.designationId) {
    const section = await queryOne<{ department_id: string | null }>(
      db,
      'SELECT department_id FROM designations WHERE id = $1 AND organization_id = $2',
      [placement.designationId, organizationId],
    )
    if (section?.department_id && section.department_id !== placement.departmentId) {
      throw ApiError.businessRule('The selected section is not in the selected department')
    }
  }
  if (placement.locationId) {
    const location = await queryOne<{ section_id: string | null }>(
      db,
      'SELECT section_id FROM locations WHERE id = $1 AND organization_id = $2',
      [placement.locationId, organizationId],
    )
    if (location?.section_id && location.section_id !== placement.designationId) {
      throw ApiError.businessRule('The selected location is not in the selected section')
    }
  }
}

/**
 * Confirms a team-scoped caller is placing an employee under a supervisor on
 * their own team: themselves, or - for a manager - one of their supervisors.
 */
async function assertSupervisorOnTeam(auth: AuthContext, supervisorId: string, db: Queryable): Promise<void> {
  if (supervisorId === auth.employeeId) return
  const supervisor = await queryOne<{ manager_id: string | null }>(
    db,
    'SELECT manager_id FROM employees WHERE id = $1 AND organization_id = $2',
    [supervisorId, auth.organizationId],
  )
  if (!supervisor || !auth.employeeId || supervisor.manager_id !== auth.employeeId) {
    throw ApiError.forbidden('You can only place employees under yourself or a supervisor assigned to you')
  }
}

/**
 * The login every new employee gets, under the username generated from their
 * employee ID. The password must be changed at the first sign-in.
 */
export async function createEmployeeLogin(
  login: { organizationId: string; employeeCode: string; fullName: string; phone: string | null; role: string; password: string },
  tx: Queryable,
): Promise<string> {
  const username = generatedUsername(login.employeeCode)
  const passwordHash = await hashPassword(login.password)
  const existing = await queryOne<{ id: string; reusable: boolean }>(
    tx,
    `SELECT u.id, u.organization_id = $2 AND u.role = 'EMPLOYEE'
              AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id) AS reusable
       FROM users u WHERE lower(u.email) = lower($1)`,
    [username, login.organizationId],
  )
  if (existing && !existing.reusable) throw ApiError.conflict(`A login named ${username} already exists. Use another employee ID.`)
  if (existing) {
    // Left behind by a deleted employee with the same ID: started afresh for the new one.
    await tx.query(
      `UPDATE users
          SET password_hash = $2, role = $3, full_name = $4, phone = $5, status = 'ACTIVE', must_change_password = TRUE,
              password_changed_at = now(), failed_login_attempts = 0, locked_until = NULL, app_pin_hash = NULL
        WHERE id = $1`,
      [existing.id, passwordHash, login.role, login.fullName, login.phone],
    )
    await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [existing.id])
    return existing.id
  }

  const created = await queryOne<{ id: string }>(
    tx,
    `INSERT INTO users (organization_id, email, password_hash, role, full_name, phone, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE)
     RETURNING id`,
    [login.organizationId, username, passwordHash, login.role, login.fullName, login.phone],
  )
  return (created as { id: string }).id
}

export async function createEmployee(auth: AuthContext, input: CreateEmployeeInput, context: AuditContext) {
  const scope = resolveScope(auth, { all: PERMISSIONS.EMPLOYEE_CREATE, team: PERMISSIONS.EMPLOYEE_CREATE_TEAM })
  if (scope === 'TEAM') {
    if (!auth.employeeId) throw ApiError.forbidden('Your account is not linked to an employee record')
    // A supervisor's new hire joins their own team as an ordinary employee;
    // promotions and logins with more access stay with an administrator.
    input = {
      ...input,
      supervisorId: input.supervisorId ?? auth.employeeId,
      managerId: null,
      isSupervisor: false,
      isManager: false,
      userRole: 'EMPLOYEE',
    }
  }

  return withTransaction(async (tx) => {
    if (scope === 'TEAM') await assertSupervisorOnTeam(auth, input.supervisorId as string, tx)
    await assertReferencesExist(auth.organizationId, input, tx)
    await assertPlacementConsistent(
      auth.organizationId,
      {
        departmentId: input.departmentId ?? null,
        designationId: input.designationId ?? null,
        locationId: input.locationId ?? null,
      },
      tx,
    )

    const duplicate = await repository.findEmployeeByCode(input.employeeCode, auth.organizationId, tx)
    if (duplicate) throw ApiError.conflict('An employee with this code already exists')

    const userId = await createEmployeeLogin(
      {
        organizationId: auth.organizationId,
        employeeCode: input.employeeCode,
        fullName: [input.firstName, input.lastName].filter(Boolean).join(' '),
        phone: input.mobileNumber ?? null,
        role: input.userRole,
        password: input.temporaryPassword ?? initialPassword(input.employeeCode, input.dateOfBirth),
      },
      tx,
    )

    const employee = await repository.insertEmployee(
      {
        organization_id: auth.organizationId,
        user_id: userId,
        employee_code: input.employeeCode,
        first_name: input.firstName,
        middle_name: input.middleName ?? null,
        last_name: input.lastName ?? null,
        gender: input.gender,
        date_of_birth: input.dateOfBirth ?? null,
        marital_status: input.maritalStatus,
        blood_group: input.bloodGroup ?? null,
        parent_name: input.parentName ?? null,
        personal_email: input.personalEmail ?? null,
        work_email: input.workEmail ?? null,
        mobile_number: input.mobileNumber ?? null,
        alternate_number: input.alternateNumber ?? null,
        department_id: input.departmentId ?? null,
        designation_id: input.designationId ?? null,
        location_id: input.locationId ?? null,
        supervisor_id: input.supervisorId ?? null,
        is_supervisor: input.isSupervisor,
        manager_id: input.managerId ?? null,
        is_manager: input.isManager,
        employment_type: input.employmentType,
        employment_status: input.employmentStatus,
        salary_basis: input.salaryBasis,
        employee_type_id: input.employeeTypeId,
        plant: input.plant ?? null,
        skill_category: input.skillCategory ?? null,
        category_id: input.categoryId ?? null,
        duties: input.duties ?? null,
        overtime_rate_override_minor: input.overtimeRateOverride == null ? null : toMinor(input.overtimeRateOverride),
        joining_date: input.joiningDate,
        confirmation_date: input.confirmationDate ?? null,
        notice_start_date: input.noticeStartDate ?? null,
        created_by: auth.userId,
      },
      tx,
    )

    if (input.address) {
      await repository.upsertAddress(
        employee.id,
        {
          address_type: input.address.addressType,
          address_line1: input.address.addressLine1,
          address_line2: input.address.addressLine2 ?? null,
          city: input.address.city,
          state: input.address.state,
          country: input.address.country,
          pincode: input.address.pincode,
        },
        tx,
      )
    }

    if (input.emergencyContact) {
      await repository.replacePrimaryEmergencyContact(
        employee.id,
        {
          name: input.emergencyContact.name,
          relationship: input.emergencyContact.relationship,
          phone: input.emergencyContact.phone,
          alternate_phone: input.emergencyContact.alternatePhone ?? null,
          address: input.emergencyContact.address ?? null,
        },
        tx,
      )
    }

    // The joining row anchors the employment history.
    await repository.insertJobHistory(
      {
        organization_id: auth.organizationId,
        employee_id: employee.id,
        change_type: 'JOINED',
        effective_from: input.joiningDate,
        department_id: input.departmentId ?? null,
        designation_id: input.designationId ?? null,
        location_id: input.locationId ?? null,
        supervisor_id: input.supervisorId ?? null,
        employment_type: input.employmentType,
        employment_status: input.employmentStatus,
        employee_type_id: input.employeeTypeId,
        plant: input.plant ?? null,
        notes: 'Employee onboarded',
        created_by: auth.userId,
      },
      tx,
    )

    await recordAudit(
      {
        ...context,
        action: 'EMPLOYEE_CREATED',
        entityType: 'employee',
        entityId: employee.id,
        newValues: { employeeCode: employee.employee_code, name: fullName(employee), username: generatedUsername(input.employeeCode) },
      },
      tx,
    )

    const detail = await repository.findEmployeeById(employee.id, auth.organizationId, tx)
    return detail ? presentEmployeeSummary(detail) : presentEmployeeSummary(employee as repository.EmployeeListRow)
  })
}

/** Change types worth recording in job history when the corresponding field moves. */
const HISTORY_TRIGGERS: { field: keyof UpdateEmployeeInput; changeType: string }[] = [
  { field: 'departmentId', changeType: 'DEPARTMENT_CHANGE' },
  { field: 'designationId', changeType: 'DESIGNATION_CHANGE' },
  { field: 'locationId', changeType: 'LOCATION_CHANGE' },
  { field: 'supervisorId', changeType: 'SUPERVISOR_CHANGE' },
  { field: 'employmentType', changeType: 'EMPLOYMENT_TYPE_CHANGE' },
  { field: 'employmentStatus', changeType: 'STATUS_CHANGE' },
  { field: 'employeeTypeId', changeType: 'EMPLOYEE_TYPE_CHANGE' },
  { field: 'plant', changeType: 'PLANT_CHANGE' },
]

export async function updateEmployee(
  auth: AuthContext,
  employeeId: string,
  input: UpdateEmployeeInput,
  context: AuditContext,
) {
  const scope = resolveScope(auth, { all: PERMISSIONS.EMPLOYEE_UPDATE, team: PERMISSIONS.EMPLOYEE_UPDATE_TEAM })
  await assertCanManageEmployee(auth, employeeId, scope)

  return withTransaction(async (tx) => {
    const existing = await repository.findEmployeeById(employeeId, auth.organizationId, tx)
    if (!existing) throw ApiError.notFound('Employee')

    // A supervisor or manager fills in what is empty; a detail that already
    // has a value is changed only by an administrator. Those changes are taken
    // out of the update and sent to an administrator as a request.
    let changeRequest: EmployeeChangeRequestSummary | null = null
    if (scope === 'TEAM') {
      const split = splitTeamUpdate(existing, input)
      if (split.requested) {
        // Who leads whom stays an administrator's decision, asked or not.
        const leadership = ['managerId', 'isSupervisor', 'isManager'] as const
        if (leadership.some((field) => field in split.requested!)) {
          throw ApiError.forbidden('Only an administrator can change who is a supervisor or manager')
        }
        changeRequest = await createEmployeeChangeRequest(auth, existing, split.requested, input.changeReason ?? null, context, tx)
      }
      input = split.direct
    }

    if (scope === 'TEAM') {
      // Who someone reports to, and whether they lead others, is decided by an
      // administrator. A manager may still move people between their supervisors.
      const changes = (next: unknown, current: unknown): boolean => next !== undefined && next !== current
      if (
        changes(input.managerId, existing.manager_id) ||
        changes(input.isSupervisor, existing.is_supervisor) ||
        changes(input.isManager, existing.is_manager)
      ) {
        throw ApiError.forbidden('Only an administrator can change who is a supervisor or manager')
      }
      if (changes(input.supervisorId, existing.supervisor_id)) {
        if (!input.supervisorId) throw ApiError.forbidden('You cannot remove an employee from your team')
        await assertSupervisorOnTeam(auth, input.supervisorId, tx)
      }
    }

    if (input.supervisorId && input.supervisorId === employeeId) {
      throw ApiError.businessRule('An employee cannot be their own supervisor')
    }
    if (input.managerId && input.managerId === employeeId) {
      throw ApiError.businessRule('An employee cannot be their own manager')
    }
    await assertReferencesExist(auth.organizationId, input, tx)
    if (input.departmentId !== undefined || input.designationId !== undefined || input.locationId !== undefined) {
      await assertPlacementConsistent(
        auth.organizationId,
        {
          departmentId: input.departmentId === undefined ? existing.department_id : input.departmentId,
          designationId: input.designationId === undefined ? existing.designation_id : input.designationId,
          locationId: input.locationId === undefined ? existing.location_id : input.locationId,
        },
        tx,
      )
    }

    // Taking the manager flag away would silently orphan their supervisors.
    if (input.isManager === false && existing.is_manager) {
      const managed = await repository.listManagedSupervisorIds(employeeId, tx)
      if (managed.length > 0) {
        throw ApiError.businessRule(
          `This employee manages ${managed.length} supervisor(s). Reassign them before removing the manager role.`,
        )
      }
    }

    if (input.exitDate && input.joiningDate && input.exitDate < input.joiningDate) {
      throw ApiError.businessRule('Exit date cannot be before the joining date')
    }
    if (input.exitDate && input.exitDate < existing.joining_date && !input.joiningDate) {
      throw ApiError.businessRule('Exit date cannot be before the joining date')
    }

    const updates = {
      first_name: input.firstName,
      middle_name: input.middleName,
      last_name: input.lastName,
      gender: input.gender,
      date_of_birth: input.dateOfBirth,
      marital_status: input.maritalStatus,
      blood_group: input.bloodGroup,
      parent_name: input.parentName,
      personal_email: input.personalEmail,
      work_email: input.workEmail,
      mobile_number: input.mobileNumber,
      alternate_number: input.alternateNumber,
      department_id: input.departmentId,
      designation_id: input.designationId,
      location_id: input.locationId,
      supervisor_id: input.supervisorId,
      is_supervisor: input.isSupervisor,
      manager_id: input.managerId,
      is_manager: input.isManager,
      employment_type: input.employmentType,
      employment_status: input.employmentStatus,
      salary_basis: input.salaryBasis,
      employee_type_id: input.employeeTypeId,
      plant: input.plant,
      skill_category: input.skillCategory,
      category_id: input.categoryId,
      duties: input.duties,
      overtime_rate_override_minor: input.overtimeRateOverride === undefined ? undefined : (input.overtimeRateOverride === null ? null : toMinor(input.overtimeRateOverride)),
      joining_date: input.joiningDate,
      confirmation_date: input.confirmationDate,
      notice_start_date: input.noticeStartDate,
      exit_date: input.exitDate,
      exit_reason: input.exitReason,
      updated_by: auth.userId,
    }

    const updated = await repository.updateEmployee(employeeId, auth.organizationId, updates, tx)
    if (!updated) throw ApiError.notFound('Employee')

    // P.Tax on exit comes out of the final salary. Once the exit date moves to
    // another payroll month, or is cleared, that salary is no longer the last,
    // so the tax is withdrawn there; it is offered again for the new date.
    let exitTaxWithdrawn = 0
    if (input.exitDate !== undefined && input.exitDate !== existing.exit_date) {
      const final = input.exitDate ? await exitPayrollMonth(auth.organizationId, input.exitDate, tx) : null
      exitTaxWithdrawn = await withdrawExitTax(auth.organizationId, employeeId, final, tx)
    }

    // Record one history row per structural change, so the trail explains itself.
    for (const trigger of HISTORY_TRIGGERS) {
      const nextValue = input[trigger.field]
      if (nextValue === undefined) continue
      const columnMap: Record<string, keyof repository.EmployeeRow> = {
        departmentId: 'department_id',
        designationId: 'designation_id',
        locationId: 'location_id',
        supervisorId: 'supervisor_id',
        employmentType: 'employment_type',
        employmentStatus: 'employment_status',
        employeeTypeId: 'employee_type_id',
        plant: 'plant',
      }
      const column = columnMap[trigger.field as string]
      if (!column) continue
      if (existing[column] === nextValue) continue

      await repository.insertJobHistory(
        {
          organization_id: auth.organizationId,
          employee_id: employeeId,
          change_type: trigger.changeType,
          effective_from: input.exitDate ?? new Date().toISOString().slice(0, 10),
          department_id: updated.department_id,
          designation_id: updated.designation_id,
          location_id: updated.location_id,
          supervisor_id: updated.supervisor_id,
          employment_type: updated.employment_type,
          employment_status: updated.employment_status,
          employee_type_id: updated.employee_type_id,
          plant: updated.plant,
          notes: input.changeReason ?? null,
          created_by: auth.userId,
        },
        tx,
      )
    }

    const diff = diffValues(existing as unknown as Record<string, unknown>, updates as Record<string, unknown>)
    await recordAudit(
      {
        ...context,
        action: input.employmentStatus && input.employmentStatus !== existing.employment_status
          ? 'EMPLOYEE_STATUS_CHANGED'
          : 'EMPLOYEE_UPDATED',
        entityType: 'employee',
        entityId: employeeId,
        oldValues: diff.old,
        newValues: exitTaxWithdrawn > 0 ? { ...diff.new, exitTaxWithdrawn } : diff.new,
      },
      tx,
    )

    const detail = await repository.findEmployeeById(employeeId, auth.organizationId, tx)
    const summary = detail ? presentEmployeeSummary(detail) : presentEmployeeSummary(updated as repository.EmployeeListRow)
    return { ...summary, changeRequest }
  })
}

/**
 * The self-service update path: a strictly narrower field set. What is still
 * empty is saved; a change to a filled detail is sent to an administrator.
 */
export async function updateOwnProfile(
  auth: AuthContext,
  employeeId: string,
  input: UpdateOwnProfileInput,
  context: AuditContext,
) {
  return withTransaction(async (tx) => {
    const existing = await repository.findEmployeeById(employeeId, auth.organizationId, tx)
    if (!existing) throw ApiError.notFound('Employee')

    const { address, emergencyContact, ...plain } = input
    const requested: RequestedChanges = {}
    const sectionsBefore: Partial<Record<SectionKey, SectionValues | null>> = {}
    let fields: UpdateEmployeeInput = plain
    if (!changesDirectly(auth)) {
      const split = splitTeamUpdate(existing, plain)
      fields = split.direct
      Object.assign(requested, split.requested)
    }

    const updates = {
      personal_email: fields.personalEmail,
      mobile_number: fields.mobileNumber,
      alternate_number: fields.alternateNumber,
      gender: fields.gender,
      date_of_birth: fields.dateOfBirth,
      parent_name: fields.parentName,
      marital_status: fields.maritalStatus,
      blood_group: fields.bloodGroup,
      updated_by: auth.userId,
    }

    await repository.updateEmployee(employeeId, auth.organizationId, updates, tx)

    if (address) {
      const section = addressSection(address.addressType)
      const current = await findAddressValues(employeeId, address.addressType, tx)
      const kind = changesDirectly(auth) ? 'FILLS_EMPTY' : classifySection(section, current, address)
      if (kind === 'FILLS_EMPTY') await writeAddress(employeeId, address, context, tx)
      if (kind === 'CHANGES_FILLED') {
        requested[section] = address
        sectionsBefore[section] = current
      }
    }

    if (emergencyContact) {
      const current = await findContactValues(employeeId, tx)
      const kind = changesDirectly(auth) ? 'FILLS_EMPTY' : classifySection('emergencyContact', current, emergencyContact)
      if (kind === 'FILLS_EMPTY') await writeEmergencyContact(employeeId, emergencyContact, context, tx)
      if (kind === 'CHANGES_FILLED') {
        requested.emergencyContact = emergencyContact
        sectionsBefore.emergencyContact = current
      }
    }

    const changeRequest =
      Object.keys(requested).length > 0
        ? await createEmployeeChangeRequest(auth, existing, requested, null, context, tx, sectionsBefore)
        : null

    const diff = diffValues(existing as unknown as Record<string, unknown>, updates as Record<string, unknown>)
    await recordAudit(
      {
        ...context,
        action: 'EMPLOYEE_UPDATED',
        entityType: 'employee',
        entityId: employeeId,
        oldValues: diff.old,
        newValues: { ...diff.new, selfService: true },
      },
      tx,
    )

    const [row, addresses, emergencyContacts, completion] = await Promise.all([
      repository.findEmployeeById(employeeId, auth.organizationId, tx),
      repository.listAddresses(employeeId, tx),
      repository.listEmergencyContacts(employeeId, tx),
      getProfileCompletion(employeeId, tx),
    ])
    if (!row) throw ApiError.notFound('Employee')
    return { ...presentEmployeeDetail(row, { addresses, emergencyContacts, completion }), changeRequest }
  })
}

async function findAddressValues(employeeId: string, addressType: string, db: Queryable): Promise<SectionValues | null> {
  const row = (await repository.listAddresses(employeeId, db)).find((entry) => entry.address_type === addressType)
  return row ? currentAddressValues(row) : null
}

async function findContactValues(employeeId: string, db: Queryable): Promise<SectionValues | null> {
  const row = (await repository.listEmergencyContacts(employeeId, db)).find((entry) => entry.is_primary)
  return row ? currentContactValues(row) : null
}

export async function deleteEmployee(auth: AuthContext, employeeId: string, context: AuditContext) {
  const existing = await repository.findEmployeeById(employeeId, auth.organizationId)
  if (!existing) throw ApiError.notFound('Employee')

  // Financial history must keep its subject; deactivation is the correct action.
  if (await repository.hasFinancialHistory(employeeId)) {
    throw ApiError.businessRule(
      'This employee has payroll or salary history and cannot be deleted. Set their status to INACTIVE instead.',
    )
  }

  const supervises = await repository.listTeamEmployeeIds(employeeId)
  if (supervises.length > 0) {
    throw ApiError.businessRule(
      `This employee supervises ${supervises.length} other employee(s). Reassign them before deleting.`,
    )
  }
  const manages = await repository.listManagedSupervisorIds(employeeId)
  if (manages.length > 0) {
    throw ApiError.businessRule(`This employee manages ${manages.length} supervisor(s). Reassign them before deleting.`)
  }

  await repository.deleteEmployee(employeeId, auth.organizationId)
  await recordAudit({
    ...context,
    action: 'EMPLOYEE_DELETED',
    entityType: 'employee',
    entityId: employeeId,
    oldValues: { employeeCode: existing.employee_code, name: fullName(existing) },
  })
}

/** Saves an address without asking who may; the callers decide that. */
export async function writeAddress(employeeId: string, input: AddressInput, context: AuditContext, db: Queryable = pool) {
  const row = await repository.upsertAddress(
    employeeId,
    {
      address_type: input.addressType,
      address_line1: input.addressLine1,
      address_line2: input.addressLine2 ?? null,
      city: input.city,
      state: input.state,
      country: input.country,
      pincode: input.pincode,
    },
    db,
  )

  await recordAudit(
    {
      ...context,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'employee_address',
      entityId: row.id,
      newValues: { employeeId, addressType: input.addressType },
    },
    db,
  )
  return row
}

export async function upsertAddress(
  auth: AuthContext,
  employeeId: string,
  input: AddressInput,
  context: AuditContext,
): Promise<EmployeeChangeRequestSummary | null> {
  const current = await findAddressValues(employeeId, input.addressType, pool)
  const route = await routeSectionChange(auth, employeeId, addressSection(input.addressType), current, input, context)
  if (route === 'WRITE') await writeAddress(employeeId, input, context)
  return typeof route === 'object' ? route : null
}

/** Saves the emergency contact without asking who may; the callers decide that. */
export async function writeEmergencyContact(
  employeeId: string,
  input: EmergencyContactInput,
  context: AuditContext,
  db: Queryable = pool,
) {
  const row = await repository.replacePrimaryEmergencyContact(
    employeeId,
    {
      name: input.name,
      relationship: input.relationship,
      phone: input.phone,
      alternate_phone: input.alternatePhone ?? null,
      address: input.address ?? null,
    },
    db,
  )

  await recordAudit(
    {
      ...context,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'employee_emergency_contact',
      entityId: row.id,
      newValues: { employeeId },
    },
    db,
  )
  return row
}

export async function upsertEmergencyContact(
  auth: AuthContext,
  employeeId: string,
  input: EmergencyContactInput,
  context: AuditContext,
): Promise<EmployeeChangeRequestSummary | null> {
  const current = await findContactValues(employeeId, pool)
  const route = await routeSectionChange(auth, employeeId, 'emergencyContact', current, input, context)
  if (route === 'WRITE') await writeEmergencyContact(employeeId, input, context)
  return typeof route === 'object' ? route : null
}

export async function addJobHistory(
  auth: AuthContext,
  employeeId: string,
  input: JobHistoryInput,
  context: AuditContext,
) {
  const scope = resolveScope(auth, { all: PERMISSIONS.EMPLOYEE_UPDATE, team: PERMISSIONS.EMPLOYEE_UPDATE_TEAM })
  await assertCanManageEmployee(auth, employeeId, scope)
  await repository.insertJobHistory({
    organization_id: auth.organizationId,
    employee_id: employeeId,
    change_type: input.changeType,
    effective_from: input.effectiveFrom,
    department_id: input.departmentId ?? null,
    designation_id: input.designationId ?? null,
    location_id: input.locationId ?? null,
    supervisor_id: input.supervisorId ?? null,
    employment_type: input.employmentType ?? null,
    employment_status: input.employmentStatus ?? null,
    notes: input.notes ?? null,
    created_by: auth.userId,
  })

  await recordAudit({
    ...context,
    action: 'EMPLOYEE_UPDATED',
    entityType: 'employee_job_history',
    entityId: employeeId,
    newValues: { changeType: input.changeType, effectiveFrom: input.effectiveFrom },
  })

  return getJobHistory(auth, employeeId)
}

/** Lightweight list used by selectors on the client. */
export async function listSupervisors(auth: AuthContext) {
  const scope: EmployeeScope = auth.has(PERMISSIONS.EMPLOYEE_VIEW_ALL) ? 'ALL' : 'TEAM'
  const clause = scopeClause(auth, scope, 'e', 1)
  const { rows } = await repository.listEmployees(clause, {
    page: 1,
    pageSize: 200,
    sortOrder: 'asc',
    isSupervisor: true,
    employmentStatus: 'ACTIVE',
  } as EmployeeListQuery)
  return rows.map(presentEmployeeSummary)
}

/** Lightweight list of managers, for selectors and the Managers page. */
export async function listManagers(auth: AuthContext) {
  const clause = scopeClause(auth, 'ALL', 'e', 1)
  const { rows } = await repository.listEmployees(clause, {
    page: 1,
    pageSize: 200,
    sortOrder: 'asc',
    isManager: true,
    employmentStatus: 'ACTIVE',
  } as EmployeeListQuery)
  return rows.map(presentEmployeeSummary)
}

/**
 * Sets exactly which supervisors a manager oversees: the listed ones are
 * assigned to this manager (moving them from any other), and any supervisor
 * this manager had that is not listed is left without a manager.
 */
export async function setManagedSupervisors(
  auth: AuthContext,
  managerId: string,
  supervisorIds: string[],
  context: AuditContext,
) {
  const ids = [...new Set(supervisorIds)]
  return withTransaction(async (tx) => {
    const manager = await repository.findEmployeeById(managerId, auth.organizationId, tx)
    if (!manager) throw ApiError.notFound('Employee')
    if (!manager.is_manager) throw ApiError.businessRule('This employee is not marked as a manager')
    if (ids.includes(managerId)) throw ApiError.businessRule('A manager cannot manage themselves')

    if (ids.length > 0) {
      const found = await queryRows<{ id: string; is_supervisor: boolean }>(
        tx,
        'SELECT id, is_supervisor FROM employees WHERE id = ANY($1::uuid[]) AND organization_id = $2',
        [ids, auth.organizationId],
      )
      if (found.length !== ids.length) throw ApiError.badRequest('One or more selected supervisors do not exist')
      if (found.some((row) => !row.is_supervisor)) {
        throw ApiError.businessRule('Only employees marked as supervisors can be assigned to a manager')
      }
    }

    const before = await repository.listManagedSupervisorIds(managerId, tx)
    await tx.query(
      'UPDATE employees SET manager_id = NULL, updated_by = $3 WHERE manager_id = $1 AND NOT (id = ANY($2::uuid[]))',
      [managerId, ids, auth.userId],
    )
    if (ids.length > 0) {
      await tx.query(
        `UPDATE employees SET manager_id = $1, updated_by = $4
          WHERE id = ANY($2::uuid[]) AND organization_id = $3 AND manager_id IS DISTINCT FROM $1`,
        [managerId, ids, auth.organizationId, auth.userId],
      )
    }

    await recordAudit(
      {
        ...context,
        action: 'MANAGER_SUPERVISORS_ASSIGNED',
        entityType: 'employee',
        entityId: managerId,
        oldValues: { supervisorIds: before },
        newValues: { supervisorIds: ids },
      },
      tx,
    )

    const clause = scopeClause(auth, 'ALL', 'e', 1)
    const { rows } = await repository.listEmployees(
      clause,
      { page: 1, pageSize: 500, sortOrder: 'asc', managerId } as EmployeeListQuery,
      tx,
    )
    return rows.map(presentEmployeeSummary)
  })
}

/**
 * The code to offer on a blank employee form: the highest in use plus one.
 *
 * A suggestion only - the unique index on (organization_id, employee_code) is
 * what actually prevents a clash if two people create an employee at once.
 */
export async function suggestNextEmployeeCode(organizationId: string): Promise<{ nextCode: string }> {
  const rows = await queryRows<{ employee_code: string }>(
    pool,
    'SELECT employee_code FROM employees WHERE organization_id = $1',
    [organizationId],
  )
  return { nextCode: nextEmployeeCode(rows.map((row) => row.employee_code)) }
}
