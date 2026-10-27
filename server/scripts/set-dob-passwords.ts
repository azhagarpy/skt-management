/**
 * One-off data fix: every login except a Super Admin's signs in with the
 * employee's date of birth as DDMMYYYY (born 5 Mar 1990: 05031990), and must
 * change it at the first sign-in. Logins whose employee has no date of birth
 * are left as they are and listed. Run with `tsx scripts/set-dob-passwords.ts`.
 *
 * Like an administrator's password reset, it clears any lockout and signs the
 * user out everywhere. The password bypasses the app's password rules, as the
 * bulk logins' employee-code passwords did.
 */
import 'dotenv/config'
import { pool } from '../src/database/pool.js'
import { withTransaction } from '../src/database/tx.js'
import { hashPassword } from '../src/modules/auth/password.service.js'
import { recordAudit } from '../src/modules/audit/audit.service.js'

interface LoginRow {
  user_id: string
  organization_id: string
  email: string
  employee_code: string | null
  dob: string | null
}

const { rows } = await pool.query<LoginRow>(
  `SELECT u.id AS user_id, u.organization_id, u.email, e.employee_code,
          to_char(e.date_of_birth, 'DDMMYYYY') AS dob
     FROM users u
     LEFT JOIN employees e ON e.user_id = u.id
    WHERE u.role <> 'SUPER_ADMIN'
    ORDER BY e.employee_code NULLS LAST, u.email`,
)

const withDob = rows.filter((row) => row.dob !== null)
const skipped = rows.filter((row) => row.dob === null)

let updated = 0
for (const row of withDob) {
  const hash = await hashPassword(row.dob as string)
  await withTransaction(async (tx) => {
    await tx.query(
      `UPDATE users
          SET password_hash = $2, password_changed_at = now(), must_change_password = true,
              failed_login_attempts = 0, locked_until = NULL
        WHERE id = $1`,
      [row.user_id, hash],
    )
    await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id])
    await recordAudit(
      {
        organizationId: row.organization_id,
        userId: null,
        action: 'USER_PASSWORD_RESET',
        entityType: 'user',
        entityId: row.user_id,
        newValues: { byAdministrator: true, passwordSetTo: 'date of birth (DDMMYYYY)' },
      },
      tx,
    )
  })
  updated += 1
}

console.log(`Set the date of birth as the password for ${updated} login(s).`)
if (skipped.length > 0) {
  console.log(`Left ${skipped.length} login(s) unchanged, with no date of birth on file:`)
  for (const row of skipped) console.log(`  ${row.employee_code ?? '(no employee)'}  ${row.email}`)
}

await pool.end()
