import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { post } from '../../lib/api'
import { Button, Field, Input } from '../../components/ui'

const schema = z.object({
  identifier: z.string().trim().min(1, 'Enter your username, employee ID or email').max(254),
})

type FormValues = z.infer<typeof schema>

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false)
  // Outside production the API returns the token so the flow can be exercised
  // without an email provider.
  const [devToken, setDevToken] = useState<string | null>(null)

  const [formError, setFormError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { identifier: '' } })

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null)
    try {
      const response = await post<{ resetToken?: string }>('/auth/forgot-password', values)
      setDevToken(response.data?.resetToken ?? null)
      setSent(true)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Unable to send the reset link')
    }
  })

  return (
    <div className="auth-page auth-page-narrow">
      <div className="auth-panel">
        <h1 className="auth-title">Reset your password</h1>

        {sent ? (
          <>
            <p className="auth-subtitle">
              If the account exists, a password reset link has been sent to the email address registered on the employee's
              record. The link expires shortly. If nothing arrives, check your spam folder, or ask your administrator
              whether an email address is registered for you.
            </p>
            {devToken ? (
              <div className="alert alert-info">
                <p>
                  <strong>Development only.</strong> Use this token on the reset screen:
                </p>
                <code className="token-block">{devToken}</code>
                <Link className="auth-links" to={`/reset-password?token=${encodeURIComponent(devToken)}`}>
                  Continue to reset
                </Link>
              </div>
            ) : null}
            <p className="auth-links">
              <Link to="/login">Back to sign in</Link>
            </p>
          </>
        ) : (
          <form onSubmit={onSubmit} className="auth-form" noValidate>
            <p className="auth-subtitle">Enter your username or employee ID and we will send a reset link to your registered email address.</p>

            {formError ? (
              <div className="alert alert-error" role="alert">
                {formError}
              </div>
            ) : null}

            <Field label="Username, employee ID or email" htmlFor="identifier" error={errors.identifier?.message} required>
              <Input id="identifier" autoComplete="username" autoCapitalize="none" autoFocus {...register('identifier')} />
            </Field>

            <Button type="submit" loading={isSubmitting} block>
              Send reset link
            </Button>

            <p className="auth-links">
              <Link to="/login">Back to sign in</Link>
            </p>
          </form>
        )}
      </div>
    </div>
  )
}
