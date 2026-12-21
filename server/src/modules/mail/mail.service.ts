import nodemailer, { type Transporter } from 'nodemailer'
import { env } from '../../config/env.js'
import { logger } from '../../utils/logger.js'

/**
 * Outgoing email.
 *
 * With MAIL_DRIVER=log nothing leaves the server: the log notes that an email
 * would have gone out, without its text, which may carry a reset link.
 */

export interface MailInput {
  to: string
  subject: string
  text: string
}

let transporter: Transporter | null = null

function smtp(): Transporter {
  if (!env.SMTP_HOST || !env.MAIL_FROM) throw new Error('MAIL_DRIVER=smtp needs SMTP_HOST and MAIL_FROM')
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    // Without TLS from the start, insist on STARTTLS when there is a password to protect.
    requireTLS: !env.SMTP_SECURE && Boolean(env.SMTP_USER),
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
  })
  return transporter
}

export async function sendMail(input: MailInput): Promise<void> {
  if (env.MAIL_DRIVER === 'log') {
    logger.warn({ subject: input.subject }, 'Email not sent: MAIL_DRIVER is log')
    return
  }
  await smtp().sendMail({ from: env.MAIL_FROM, to: input.to, subject: input.subject, text: input.text })
}

/** Where the web app is opened, without a trailing slash. */
export function appUrl(): string {
  const url = env.APP_URL || env.CORS_ORIGIN.split(',')[0] || ''
  return url.trim().replace(/\/+$/, '')
}
