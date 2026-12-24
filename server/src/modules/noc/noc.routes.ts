import { Router, type Response } from 'express'
import { z } from 'zod'
import { authenticate, requireAuth } from '../../middleware/authenticate.js'
import { requireAnyPermission } from '../../middleware/authorize.js'
import { validate } from '../../middleware/validate.js'
import { asyncHandler } from '../../utils/async-handler.js'
import { auditContextFrom } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import * as service from './noc.service.js'
import { attachmentDisposition } from '../../utils/files.js'
import { ApiError } from '../../utils/api-error.js'

function sendCertificate(res: Response, file: { buffer: Buffer; filename: string; mimeType: string }): void {
  res.setHeader('Content-Type', file.mimeType)
  res.setHeader('Content-Length', String(file.buffer.length))
  res.setHeader('Content-Disposition', attachmentDisposition(file.filename))
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.send(file.buffer)
}

export const nocRouter = Router()
nocRouter.use(authenticate)

/** The caller's own NOC, available once their resignation is approved. */
nocRouter.get(
  '/mine',
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req)
    if (!auth.employeeId) throw ApiError.businessRule('Your user account is not linked to an employee record')
    sendCertificate(res, await service.generateNoc(auth, auth.employeeId, undefined, auditContextFrom(req), 'self'))
  }),
)

/** A No Objection Certificate as a PDF, streamed and never linked to directly. */
nocRouter.get(
  '/',
  // A supervisor's letters are limited to their team in the service.
  requireAnyPermission(PERMISSIONS.PAYSLIP_VIEW_ALL, PERMISSIONS.PAYSLIP_VIEW_TEAM),
  validate({
    query: z.object({
      employeeId: z.string().uuid(),
      purpose: z.string().max(400).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req)
    const { employeeId, purpose } = req.query as { employeeId: string; purpose?: string }
    const file = await service.generateNoc(auth, employeeId, purpose, auditContextFrom(req))

    sendCertificate(res, file)
  }),
)

export const experienceCertificateRouter = Router()
experienceCertificateRouter.use(authenticate)

/** The caller's own Experience Certificate, under the same rule as their NOC. */
experienceCertificateRouter.get(
  '/mine',
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req)
    if (!auth.employeeId) throw ApiError.businessRule('Your user account is not linked to an employee record')
    sendCertificate(res, await service.generateExperienceCertificate(auth, auth.employeeId, auditContextFrom(req), 'self'))
  }),
)

/** An Experience Certificate as a PDF, under the same rules as the NOC. */
experienceCertificateRouter.get(
  '/',
  requireAnyPermission(PERMISSIONS.PAYSLIP_VIEW_ALL, PERMISSIONS.PAYSLIP_VIEW_TEAM),
  validate({ query: z.object({ employeeId: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { employeeId } = req.query as { employeeId: string }
    sendCertificate(res, await service.generateExperienceCertificate(requireAuth(req), employeeId, auditContextFrom(req)))
  }),
)
