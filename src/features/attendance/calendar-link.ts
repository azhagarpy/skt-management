/**
 * The attendance calendar opened on one employee over a date range - a payroll
 * run's 21st-to-20th cycle, for instance - as a link other pages can follow.
 * AttendancePage reads these parameters back.
 */
export function attendanceCalendarPath(employeeId: string, from: string, to: string): string {
  const params = new URLSearchParams({ view: 'calendar', employee: employeeId, from, to })
  return `/attendance?${params.toString()}`
}
