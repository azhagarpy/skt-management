import { Router } from 'express'
import { z } from 'zod'
import { authenticate, requireAuth } from '../../middleware/authenticate.js'
import { requireAnyPermission } from '../../middleware/authorize.js'
import { validate } from '../../middleware/validate.js'
import { uploadSingleDocument } from '../../middleware/upload.js'
import { asyncHandler } from '../../utils/async-handler.js'
import { sendCreated, sendSuccess } from '../../utils/http.js'
import { attachmentDisposition } from '../../utils/files.js'
import { auditContextFrom } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { isoDateSchema } from '../employees/employees.validation.js'
import * as service from './resignations.service.js'

const idParam = z.object({ id: z.string().uuid('A valid id is required') })
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : null))

const listQuery = z.object({
  status: z.enum(['open', 'closed', 'all']).optional().default('all'),
  employeeId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

/** Multipart form fields arrive as strings; an empty optional date means "none". */
const recordBody = z.object({
  employeeId: z.string().uuid('Choose the employee who resigned'),
  letterDate: isoDateSchema,
  requestedLastDay: z
    .union([isoDateSchema, z.literal('')])
    .optional()
    .transform((value) => (value ? value : null)),
  reason: optionalText(1000),
})

const commentBody = z.object({ comment: optionalText(1000) })
const rejectBody = z.object({
  comment: z.string().trim().min(3, 'Say why the letter is rejected').max(1000),
})
/** The notice start and exit dates; an omitted date keeps its value. */
const datesBody = z.object({
  noticeStartDate: isoDateSchema.optional(),
  exitDate: isoDateSchema.optional(),
  comment: optionalText(1000),
})

export const resignationRouter = Router()
resignationRouter.use(authenticate)

const canView = requireAnyPermission(
  PERMISSIONS.EMPLOYEE_VIEW_ALL,
  PERMISSIONS.EMPLOYEE_VIEW_TEAM,
  PERMISSIONS.EMPLOYEE_VIEW_SELF,
)

resignationRouter.get(
  '/',
  canView,
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as z.infer<typeof listQuery>
    return sendSuccess(res, await service.listResignations(requireAuth(req), query))
  }),
)

resignationRouter.post(
  '/',
  requireAnyPermission(PERMISSIONS.EMPLOYEE_UPDATE, PERMISSIONS.EMPLOYEE_UPDATE_TEAM),
  uploadSingleDocument,
  validate({ body: recordBody }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof recordBody>
    const data = await service.recordResignation(requireAuth(req), body, req.file, auditContextFrom(req))
    return sendCreated(res, data, 'Resignation recorded')
  }),
)

resignationRouter.get(
  '/:id',
  canView,
  validate({ params: idParam }),
  asyncHandler(async (req, res) => sendSuccess(res, await service.getResignation(requireAuth(req), req.params.id as string))),
)

/** The scanned letter, streamed and never linked to directly. */
resignationRouter.get(
  '/:id/letter',
  canView,
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    const file = await service.readLetter(requireAuth(req), req.params.id as string)
    res.setHeader('Content-Type', file.mimeType)
    res.setHeader('Content-Length', String(file.buffer.length))
    res.setHeader('Content-Disposition', attachmentDisposition(file.filename))
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.send(file.buffer)
  }),
)

/** The current step's holder changes the dates without deciding yet. */
resignationRouter.post(
  '/:id/dates',
  canView,
  validate({ params: idParam, body: datesBody }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof datesBody>
    const data = await service.updateResignationDates(requireAuth(req), req.params.id as string, body, auditContextFrom(req))
    return sendSuccess(res, data, 'Dates updated')
  }),
)

resignationRouter.post(
  '/:id/verify',
  canView,
  validate({ params: idParam, body: datesBody }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof datesBody>
    const data = await service.verifyResignation(requireAuth(req), req.params.id as string, body, auditContextFrom(req))
    return sendSuccess(res, data, 'Resignation verified')
  }),
)

resignationRouter.post(
  '/:id/reject',
  canView,
  validate({ params: idParam, body: rejectBody }),
  asyncHandler(async (req, res) => {
    const { comment } = req.body as z.infer<typeof rejectBody>
    const data = await service.rejectResignation(requireAuth(req), req.params.id as string, comment, auditContextFrom(req))
    return sendSuccess(res, data, 'Resignation rejected')
  }),
)

resignationRouter.post(
  '/:id/approve',
  requireAnyPermission(PERMISSIONS.EMPLOYEE_UPDATE),
  validate({ params: idParam, body: datesBody }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof datesBody>
    const data = await service.approveResignation(requireAuth(req), req.params.id as string, body, auditContextFrom(req))
    return sendSuccess(res, data, 'Resignation approved')
  }),
)

resignationRouter.post(
  '/:id/withdraw',
  requireAnyPermission(PERMISSIONS.EMPLOYEE_UPDATE, PERMISSIONS.EMPLOYEE_UPDATE_TEAM),
  validate({ params: idParam, body: commentBody }),
  asyncHandler(async (req, res) => {
    const { comment } = req.body as z.infer<typeof commentBody>
    const data = await service.withdrawResignation(requireAuth(req), req.params.id as string, comment, auditContextFrom(req))
    return sendSuccess(res, data, 'Resignation withdrawn')
  }),
)
