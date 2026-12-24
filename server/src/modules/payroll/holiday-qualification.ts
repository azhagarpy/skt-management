import { pool, queryRows, type Queryable } from '../../database/pool.js'
import type { IsoDate } from '../../utils/dates.js'

/**
 * Holiday pay for new joiners.
 *
 * An employee is paid for a holiday - the holiday pay when they rest on it, the
 * extra pay when they work it - only once they have been present on 30 days
 * since joining, counted before the holiday. Before that a holiday rested on is
 * not paid, and one worked earns the day's wage alone.
 *
 * Attendance has been recorded only since the organisation started using the
 * system, so someone who joined before its first attendance record is taken as
 * qualified: their early days were never recorded here.
 */
export const HOLIDAY_QUALIFYING_PRESENT_DAYS = 30

/** Stands for "qualified before any holiday the system knows about". */
const ALWAYS_QUALIFIED: IsoDate = '0001-01-01'

/**
 * For each employee, the date of their 30th day present since joining: a
 * holiday after it is paid. Null for someone who has not reached 30 days yet.
 */
export async function holidayQualifiedOn(
  organizationId: string,
  employeeIds: string[],
  db: Queryable = pool,
): Promise<Map<string, IsoDate | null>> {
  if (employeeIds.length === 0) return new Map()
  const rows = await queryRows<{ id: string; qualified_on: IsoDate | null }>(
    db,
    `WITH first_record AS (
       SELECT min(attendance_date) AS first_date FROM attendance WHERE organization_id = $1
     )
     SELECT e.id,
            CASE WHEN f.first_date IS NOT NULL AND e.joining_date < f.first_date THEN $4::date
                 ELSE (SELECT a.attendance_date
                         FROM attendance a
                        WHERE a.employee_id = e.id
                          AND a.status = 'PRESENT'
                          AND a.attendance_date >= e.joining_date
                        ORDER BY a.attendance_date
                       OFFSET $3 - 1 LIMIT 1)
            END AS qualified_on
       FROM employees e CROSS JOIN first_record f
      WHERE e.organization_id = $1 AND e.id = ANY($2::uuid[])`,
    [organizationId, employeeIds, HOLIDAY_QUALIFYING_PRESENT_DAYS, ALWAYS_QUALIFIED],
  )
  return new Map(rows.map((row) => [row.id, row.qualified_on]))
}

/**
 * Whether a holiday on `date` is paid to an employee who qualified on
 * `qualifiedOn`. Undefined means the rule was not looked up: qualified.
 */
export function isHolidayQualified(date: IsoDate, qualifiedOn: IsoDate | null | undefined): boolean {
  if (qualifiedOn === undefined) return true
  return qualifiedOn !== null && date > qualifiedOn
}
