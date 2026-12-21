import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler } from '../../utils/async-handler.js'
import { sendSuccess } from '../../utils/http.js'
import { requireAuth } from '../../middleware/authenticate.js'
import { auditContextFrom } from '../audit/audit.service.js'
import * as changeRequests from './employee-change-requests.js'
import { authenticate } from '../../middleware/authenticate.js'
import { requireAnyPermission, requirePermissions } from '../../middleware/authorize.js'
import { uploadAttendanceSheet, uploadSingleImage } from '../../middleware/upload.js'
import { validate } from '../../middleware/validate.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { documentRouter } from '../documents/documents.routes.js'
import { employeeSalaryRouter } from '../salary/salary.routes.js'
import * as controller from './employees.controller.js'
import {
  addressUpsertSchema,
  createEmployeeSchema,
  emergencyContactUpsertSchema,
  employeeIdParam,
  employeeChangeRequestDecisionSchema,
  employeeChangeRequestListQuerySchema,
  employeeListQuerySchema,
  type EmployeeChangeRequestListQuery,
  jobHistorySchema,
  managedSupervisorsSchema,
  updateEmployeeSchema,
  uuidIdParam,
  updateOwnProfileSchema,
} from './employees.validation.js'

export const employeeRouter = Router()
employeeRouter.use(authenticate)

/**
 * `EMPLOYEE_VIEW_SELF` is enough to reach the list endpoint, but the service
 * narrows the query to the caller's own row - an employee calling
 * `GET /employees` receives only themselves (plan section 38).
 */
const canViewEmployees = requireAnyPermission(
  PERMISSIONS.EMPLOYEE_VIEW_ALL,
  PERMISSIONS.EMPLOYEE_VIEW_TEAM,
  PERMISSIONS.EMPLOYEE_VIEW_SELF,
)

/** Team permissions are narrowed to the caller's team in the service. */
const canCreateEmployees = requireAnyPermission(PERMISSIONS.EMPLOYEE_CREATE, PERMISSIONS.EMPLOYEE_CREATE_TEAM)
const canUpdateEmployees = requireAnyPermission(PERMISSIONS.EMPLOYEE_UPDATE, PERMISSIONS.EMPLOYEE_UPDATE_TEAM)
const canEditDetails = requireAnyPermission(
  PERMISSIONS.EMPLOYEE_UPDATE,
  PERMISSIONS.EMPLOYEE_UPDATE_TEAM,
  PERMISSIONS.EMPLOYEE_UPDATE_SELF,
)

employeeRouter.get('/', canViewEmployees, validate({ query: employeeListQuerySchema }), controller.listEmployees)

/**
 * Bulk upload, in the Employee Master export layout.
 *
 * Preview first: it reports every bad row at once so the sheet can be fixed in
 * one pass. The commit refuses unless the file is clean, so an import is all
 * or nothing.
 */
employeeRouter.get('/next-code', canCreateEmployees, controller.suggestEmployeeCode)
employeeRouter.post(
  '/import/preview',
  requirePermissions(PERMISSIONS.EMPLOYEE_CREATE),
  uploadAttendanceSheet,
  controller.previewEmployeeImport,
)
employeeRouter.post(
  '/import',
  requirePermissions(PERMISSIONS.EMPLOYEE_CREATE),
  uploadAttendanceSheet,
  controller.commitEmployeeImport,
)
/**
 * Change requests: an employee, supervisor or manager asks for a detail that
 * already has a value to be changed; an administrator (employee.update)
 * approves or rejects. The service narrows the list to whom the caller may see.
 */
employeeRouter.get(
  '/change-requests',
  canEditDetails,
  validate({ query: employeeChangeRequestListQuerySchema }),
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req)
    const query = req.query as unknown as EmployeeChangeRequestListQuery
    return sendSuccess(res, await changeRequests.listEmployeeChangeRequests(auth, query))
  }),
)
for (const [action, decision] of [
  ['approve', 'APPROVED'],
  ['reject', 'REJECTED'],
] as const) {
  employeeRouter.post(
    `/change-requests/:id/${action}`,
    requirePermissions(PERMISSIONS.EMPLOYEE_UPDATE),
    validate({ params: z.object({ id: z.string().uuid() }), body: employeeChangeRequestDecisionSchema }),
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req)
      const { note } = req.body as { note?: string | null }
      const data = await changeRequests.reviewEmployeeChangeRequest(
        auth,
        req.params.id as string,
        decision,
        note ?? null,
        auditContextFrom(req),
      )
      return sendSuccess(res, data, decision === 'APPROVED' ? 'Change approved and applied' : 'Change request rejected')
    }),
  )
}
employeeRouter.get(
  '/change-requests/:id/photo',
  canEditDetails,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const photo = await changeRequests.readRequestedPhoto(requireAuth(req), req.params.id as string)
    res.setHeader('Content-Type', photo.mimeType)
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Disposition', 'inline')
    res.send(photo.buffer)
  }),
)
employeeRouter.post(
  '/change-requests/:id/cancel',
  canEditDetails,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req)
    const data = await changeRequests.cancelEmployeeChangeRequest(auth, req.params.id as string, auditContextFrom(req))
    return sendSuccess(res, data, 'Change request withdrawn')
  }),
)

employeeRouter.get('/supervisors', canViewEmployees, controller.listSupervisors)
employeeRouter.get('/managers', requirePermissions(PERMISSIONS.EMPLOYEE_VIEW_ALL), controller.listManagers)

employeeRouter.post(
  '/',
  canCreateEmployees,
  validate({ body: createEmployeeSchema }),
  controller.createEmployee,
)

// Self-service routes are declared before `/:id` so `me` is never treated as a uuid.
employeeRouter.get('/me/profile-completion', canViewEmployees, controller.getProfileCompletion)
employeeRouter.patch(
  '/me',
  requirePermissions(PERMISSIONS.EMPLOYEE_UPDATE_SELF),
  validate({ body: updateOwnProfileSchema }),
  controller.updateOwnProfile,
)
employeeRouter.get('/me', canViewEmployees, controller.getEmployee)

employeeRouter.get('/:id', canViewEmployees, validate({ params: employeeIdParam }), controller.getEmployee)
employeeRouter.get(
  '/:id/profile-completion',
  canViewEmployees,
  validate({ params: employeeIdParam }),
  controller.getProfileCompletion,
)
employeeRouter.get(
  '/:id/job-history',
  canViewEmployees,
  validate({ params: employeeIdParam }),
  controller.getJobHistory,
)
employeeRouter.post(
  '/:id/job-history',
  canUpdateEmployees,
  validate({ params: employeeIdParam, body: jobHistorySchema }),
  controller.addJobHistory,
)
employeeRouter.patch(
  '/:id',
  canUpdateEmployees,
  validate({ params: employeeIdParam, body: updateEmployeeSchema }),
  controller.updateEmployee,
)
employeeRouter.put(
  '/:id/managed-supervisors',
  requirePermissions(PERMISSIONS.SUPERVISOR_MANAGE),
  validate({ params: uuidIdParam, body: managedSupervisorsSchema }),
  controller.setManagedSupervisors,
)
employeeRouter.delete(
  '/:id',
  requirePermissions(PERMISSIONS.EMPLOYEE_DELETE),
  validate({ params: employeeIdParam }),
  controller.deleteEmployee,
)

employeeRouter.put(
  '/:id/address',
  canEditDetails,
  validate({ params: employeeIdParam, body: addressUpsertSchema }),
  controller.upsertAddress,
)
employeeRouter.put(
  '/:id/emergency-contact',
  canEditDetails,
  validate({ params: employeeIdParam, body: emergencyContactUpsertSchema }),
  controller.upsertEmergencyContact,
)

employeeRouter.get('/:id/photo', canViewEmployees, validate({ params: employeeIdParam }), controller.getEmployeePhoto)
employeeRouter.post(
  '/:id/photo',
  canEditDetails,
  validate({ params: employeeIdParam }),
  uploadSingleImage,
  controller.uploadEmployeePhoto,
)
employeeRouter.delete(
  '/:id/photo',
  canEditDetails,
  validate({ params: employeeIdParam }),
  controller.removeEmployeePhoto,
)

// Document, identity and financial sub-routes hang off each employee.
employeeRouter.use('/:id', documentRouter)
employeeRouter.use('/:id', employeeSalaryRouter)
