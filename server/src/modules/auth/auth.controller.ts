import type { Request, Response } from 'express'
import { env, isProduction } from '../../config/env.js'
import { ApiError } from '../../utils/api-error.js'
import { sendSuccess } from '../../utils/http.js'
import { asyncHandler } from '../../utils/async-handler.js'
import { requireAuth } from '../../middleware/authenticate.js'
import { auditContextFrom } from '../audit/audit.service.js'
import { durationToMs } from './token.service.js'
import * as service from './auth.service.js'
import type {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  RefreshInput,
  RemovePinInput,
  ResetPasswordInput,
  SetPinInput,
  UnlockPinInput,
} from './auth.validation.js'

const REFRESH_COOKIE = 'refresh_token'

/**
 * The refresh token is delivered as an httpOnly cookie so it is never readable
 * by page scripts (plan section 53). It is also returned in the body for
 * non-browser clients; browsers should keep using the cookie.
 */
function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: durationToMs(env.REFRESH_TOKEN_EXPIRES_IN),
  })
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/' })
}

/** The page's current access token, if it sent one - see `refreshNeedsPin`. */
function readBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization
  return header?.startsWith('Bearer ') ? header.slice(7).trim() || undefined : undefined
}

function readRefreshToken(req: Request): string | undefined {
  const body = req.body as RefreshInput | undefined
  const cookies = req.cookies as Record<string, string> | undefined
  return body?.refreshToken ?? cookies?.[REFRESH_COOKIE]
}

export const login = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as LoginInput
  const result = await service.login(input, auditContextFrom(req))
  setRefreshCookie(res, result.refreshToken)
  return sendSuccess(
    res,
    {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      refreshTokenExpiresAt: result.refreshTokenExpiresAt,
      appLocked: result.appLocked,
    },
    'Signed in successfully',
  )
})

export const refresh = asyncHandler(async (req: Request, res: Response) => {
  const token = readRefreshToken(req)
  if (!token) throw ApiError.unauthenticated('No refresh token supplied')
  const result = await service.refresh(
    token,
    { userAgent: req.get('user-agent'), ipAddress: req.ip },
    readBearerToken(req),
  )
  setRefreshCookie(res, result.refreshToken)
  return sendSuccess(
    res,
    {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      refreshTokenExpiresAt: result.refreshTokenExpiresAt,
      appLocked: result.appLocked,
    },
    'Session refreshed',
  )
})

export const logout = asyncHandler(async (req: Request, res: Response) => {
  await service.logout(readRefreshToken(req), auditContextFrom(req))
  clearRefreshCookie(res)
  return sendSuccess(res, null, 'Signed out successfully')
})

export const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const { identifier } = req.body as ForgotPasswordInput
  // The token is handed back only where no email is sent and nobody real signs in.
  const result = await service.forgotPassword(identifier, !isProduction && env.MAIL_DRIVER === 'log')
  return sendSuccess(
    res,
    result,
    'If the account exists and has a registered email address, a password reset link has been sent to it',
  )
})

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const { token, password } = req.body as ResetPasswordInput
  await service.resetPassword(token, password, auditContextFrom(req))
  clearRefreshCookie(res)
  return sendSuccess(res, null, 'Password reset successfully, please sign in')
})

export const changePassword = asyncHandler(async (req: Request, res: Response) => {
  const auth = requireAuth(req)
  const input = req.body as ChangePasswordInput
  await service.changePassword(auth.userId, input, auditContextFrom(req))
  clearRefreshCookie(res)
  return sendSuccess(res, null, 'Password changed successfully, please sign in again')
})

export const unlockPin = asyncHandler(async (req: Request, res: Response) => {
  const auth = requireAuth(req)
  const { pin } = req.body as UnlockPinInput
  try {
    const result = await service.unlockWithPin(auth.userId, pin, readRefreshToken(req), auditContextFrom(req))
    return sendSuccess(res, result, 'Unlocked')
  } catch (error) {
    // Too many wrong PINs revoked this session; drop its cookie too.
    if (error instanceof ApiError && error.statusCode === 401) clearRefreshCookie(res)
    throw error
  }
})

export const setPin = asyncHandler(async (req: Request, res: Response) => {
  const auth = requireAuth(req)
  const user = await service.setAppPin(auth.userId, req.body as SetPinInput, auditContextFrom(req))
  return sendSuccess(res, user, 'App lock PIN saved')
})

export const removePin = asyncHandler(async (req: Request, res: Response) => {
  const auth = requireAuth(req)
  const user = await service.removeAppPin(auth.userId, req.body as RemovePinInput, auditContextFrom(req))
  return sendSuccess(res, user, 'App lock turned off')
})

export const me = asyncHandler(async (req: Request, res: Response) => {
  const auth = requireAuth(req)
  const user = await service.currentUser(auth.userId)
  return sendSuccess(res, user)
})
