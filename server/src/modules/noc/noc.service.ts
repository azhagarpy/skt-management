import { ApiError } from '../../utils/api-error.js'
import { pool, queryOne } from '../../database/pool.js'
import { todayIso } from '../../utils/dates.js'
import { loadLetterhead } from '../../utils/pdf.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { assertCanManageEmployee, resolveScope } from '../employees/employee-access.js'
import type { AuthContext } from '../../types/express.js'
import { assertRelievingLetterVerified } from '../documents/documents.service.js'
import { hasApprovedResignation } from '../resignations/resignations.service.js'
import { renderExperienceCertificatePdf, renderNocPdf, type NocData } from './noc-pdf.js'

/** Everything printed on the certificate comes from the employee's record. */
interface EmployeeForNoc {
  id: string
  employee_code: string
  first_name: string
  middle_name: string | null
  last_name: string | null
  joining_date: string
  exit_date: string | null
  employment_status: string
  department_name: string | null
  designation_name: string | null
}

/** One line, no control characters, capped: the purpose is typed by a person and printed in a sentence. */
export function cleanPurpose(value: string | undefined | null): string | null {
  if (!value) return null
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '')
  return cleaned ? cleaned.slice(0, 200) : null
}

/**
 * What both certificates print.
 *
 * Staff: the caller must be an administrator, or the employee's supervisor or
 * manager, and the employee must have an approved resignation or a relieving
 * letter on file and verified.
 *
 * Self: an employee downloads their own once their resignation is approved.
 */
async function loadCertificate(
  auth: AuthContext,
  employeeId: string,
  mode: 'staff' | 'self' = 'staff',
): Promise<{ data: NocData }> {
  if (mode === 'self') {
    if (!auth.employeeId || auth.employeeId !== employeeId) throw ApiError.forbidden('You can only download your own certificates')
    if (!(await hasApprovedResignation(employeeId))) {
      throw ApiError.businessRule('Your certificates are available once your resignation has been approved')
    }
  } else {
    // A letter issued in the company's name: a supervisor may issue one for their
    // team, but not for themselves.
    const scope = resolveScope(auth, { all: PERMISSIONS.PAYSLIP_VIEW_ALL, team: PERMISSIONS.PAYSLIP_VIEW_TEAM })
    await assertCanManageEmployee(auth, employeeId, scope)
  }

  const employee = await queryOne<EmployeeForNoc>(
    pool,
    `SELECT e.id, e.employee_code, e.first_name, e.middle_name, e.last_name,
            e.joining_date::text AS joining_date, e.exit_date::text AS exit_date,
            e.employment_status::text AS employment_status,
            d.name AS department_name, g.name AS designation_name
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN designations g ON g.id = e.designation_id
      WHERE e.id = $1 AND e.organization_id = $2`,
    [employeeId, auth.organizationId],
  )
  if (!employee) throw ApiError.notFound('Employee')
  if (mode === 'staff' && !(await hasApprovedResignation(employeeId))) await assertRelievingLetterVerified(employeeId)

  const letterhead = await loadLetterhead(auth.organizationId)
  const name = [employee.first_name, employee.middle_name, employee.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ')

  return {
    data: {
      letterhead,
      employeeName: name,
      employeeCode: employee.employee_code,
      designation: employee.designation_name,
      department: employee.department_name,
      joiningDate: employee.joining_date,
      exitDate: employee.exit_date,
      isCurrent: employee.employment_status === 'ACTIVE' || employee.employment_status === 'ON_NOTICE',
      purpose: null,
      issuedOn: todayIso(),
    },
  }
}

/** Generates a No Objection Certificate for one employee. */
export async function generateNoc(
  auth: AuthContext,
  employeeId: string,
  purpose: string | undefined,
  context: AuditContext,
  mode: 'staff' | 'self' = 'staff',
) {
  const { data } = await loadCertificate(auth, employeeId, mode)
  const cleanedPurpose = cleanPurpose(purpose)
  const buffer = await renderNocPdf({ ...data, purpose: cleanedPurpose })

  await recordAudit({
    ...context,
    action: 'NOC_GENERATED',
    entityType: 'employee',
    entityId: employeeId,
    newValues: { employeeCode: data.employeeCode, purpose: cleanedPurpose },
  })

  return { buffer, filename: `noc-${data.employeeCode}.pdf`, mimeType: 'application/pdf' }
}

/** Generates an Experience Certificate for one employee. */
export async function generateExperienceCertificate(
  auth: AuthContext,
  employeeId: string,
  context: AuditContext,
  mode: 'staff' | 'self' = 'staff',
) {
  const { data } = await loadCertificate(auth, employeeId, mode)
  const buffer = await renderExperienceCertificatePdf(data)

  await recordAudit({
    ...context,
    action: 'EXPERIENCE_CERTIFICATE_GENERATED',
    entityType: 'employee',
    entityId: employeeId,
    newValues: { employeeCode: data.employeeCode },
  })

  return { buffer, filename: `experience-certificate-${data.employeeCode}.pdf`, mimeType: 'application/pdf' }
}
