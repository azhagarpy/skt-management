import { ApiError } from '../../utils/api-error.js'
import { withAdvisoryLock, withTransaction, type TxClient } from '../../database/tx.js'
import { buildPaginated, type Paginated } from '../../utils/pagination.js'
import {
  addDays,
  datesBetween,
  monthLabel,
  payCycleFor,
  PAYROLL_CYCLE_CUTOFF_DAY,
  type IsoDate,
} from '../../utils/dates.js'
import { toMajor, toMinor, toNumericString } from '../../utils/money.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import {
  assertCanManageEmployee,
  assertEmployeeInScope,
  resolveScope,
  scopeClause,
  type EmployeeScope,
  type ScopeClause,
} from '../employees/employee-access.js'
import { buildCalendarContext, type CalendarContext } from '../calendar/calendar.service.js'
import * as attendanceRepository from '../attendance/attendance.repository.js'
import * as leaveRepository from '../leave/leave.repository.js'
import * as salaryRepository from '../salary/salary.repository.js'
import { periodInForce, withEffectiveTo } from '../salary/statutory-rates.js'
import * as overtimeRepository from '../overtime/overtime.repository.js'
import { listTaxDeductionsForPeriod } from '../tax/tax.module.js'
import { loadSlabs } from '../tax/tax-report.js'
import { priorHalfYearWages, recordExitTaxCalculated } from '../tax/tax-on-exit.js'
import { listLwfForPeriod, recordLwfDeducted } from '../lwf/lwf.module.js'
import { holidayQualifiedOn, isHolidayQualified } from './holiday-qualification.js'
import { notifyRole, notifyUserForEmployee } from '../notifications/notifications.service.js'
import type { AuthContext } from '../../types/express.js'
import * as repository from './payroll.repository.js'
import {
  calculatePayrollItem,
  forfeitedHolidayDates,
  type AdjustmentInput,
  type ExitTaxInput,
  type TaxInput,
  type LwfInput,
  type AttendanceStatus,
  type CalculatorInput,
  type CalculatorOutput,
  type ComponentInput,
  type DayInput,
  type PfSegmentInput,
  type PolicyInput,
  type StructurePartInput,
} from './payroll.calculator.js'
import type {
  CreateRunInput,
  RunListQuery,
  ItemListQuery,
  AdjustmentCreateInput,
  UpdateRunPeriodInput,
} from './payroll.validation.js'

/**
 * Fixed defaults for how paid days and half days are valued. This used to be
 * a per-organization payroll policy; it is now the same for everyone, which
 * is what "remove the complex logic from the salary module" means in practice.
 *
 * A weekly off is not paid: the day is counted in the calendar-day basis (the
 * denominator) but earns nothing, so pay follows the days actually worked.
 * Holidays stay paid, which is what makes the sandwich rule in leave.service.ts
 * worth anything - a holiday charged as leave is a paid day turned into one
 * that costs the employee a day of balance.
 */
const DEFAULT_POLICY: PolicyInput = {
  paidDaysBasis: 'CALENDAR_DAYS',
  halfDayPaidFraction: 1,
  halfDayUnpaidFraction: 0.5,
  countHolidaysAsPaid: true,
  countWeeklyOffAsPaid: false,
  prorateOnJoining: true,
  prorateOnExit: true,
  netRoundingDecimals: 2,
}

/** Days read either side of a payroll period to judge the holidays at its edges. */
export const HOLIDAY_CONTEXT_DAYS = 7

/** Approved leave, by employee and date: whether the leave on that date is paid. */
export function indexLeavePaid(
  leaveRows: { employee_id: string; from_date: IsoDate; to_date: IsoDate; is_paid: boolean }[],
  dates: IsoDate[],
): Map<string, Map<IsoDate, boolean>> {
  const byEmployee = new Map<string, Map<IsoDate, boolean>>()
  for (const leave of leaveRows) {
    const byDate = byEmployee.get(leave.employee_id) ?? new Map<IsoDate, boolean>()
    for (const date of dates) {
      if (date >= leave.from_date && date <= leave.to_date) byDate.set(date, leave.is_paid)
    }
    byEmployee.set(leave.employee_id, byDate)
  }
  return byEmployee
}

/**
 * One employee's days as the calculator reads them, with each holiday lost to
 * the sandwich rule flagged (forfeitedHolidayDates), and each holiday before
 * the employee qualified for holiday pay flagged too (holiday-qualification.ts;
 * leave `holiday_qualified_on` out to skip that rule). `dates` must be
 * consecutive and should reach a few days beyond the dates that matter, so a
 * holiday at either edge is judged by the days around it.
 */
export function employeeDays(
  dates: IsoDate[],
  calendar: CalendarContext,
  employee: {
    id: string
    department_id: string | null
    location_id: string | null
    joining_date: IsoDate
    exit_date: IsoDate | null
    /** The 30th day present since joining; null before it; undefined to skip the rule. */
    holiday_qualified_on?: IsoDate | null
  },
  attendanceByDate: Map<IsoDate, { status: string }>,
  leavePaidByDate: Map<IsoDate, boolean>,
  policy: PolicyInput = DEFAULT_POLICY,
): DayInput[] {
  const scope = { departmentId: employee.department_id, locationId: employee.location_id, employeeId: employee.id }

  const days: DayInput[] = dates.map((date) => {
    const calendarDay = calendar.dayFor(date, scope)
    const record = attendanceByDate.get(date)

    // Employment window, honouring the policy's proration switches: when
    // proration is off, the full month is treated as employed.
    const beforeJoining = date < employee.joining_date
    const afterExit = employee.exit_date !== null && date > employee.exit_date
    const isEmployed = (!beforeJoining || !policy.prorateOnJoining) && (!afterExit || !policy.prorateOnExit)

    const status = (record?.status as AttendanceStatus | undefined) ?? null
    const leaveIsPaid =
      status === 'ON_LEAVE' || status === 'HALF_DAY_LEAVE' ? (leavePaidByDate.get(date) ?? false) : null

    const notQualified =
      calendarDay.kind === 'HOLIDAY' && !isHolidayQualified(date, employee.holiday_qualified_on)

    return {
      date,
      dayKind: calendarDay.kind,
      status,
      leaveIsPaid,
      isEmployed,
      holidayExtraPay: calendarDay.holidayExtraPay,
      holidayName: calendarDay.holidayName,
      paidOff: calendarDay.isPaidOff,
      ...(notQualified ? { holidayNotQualified: true } : {}),
    }
  })

  const forfeited = forfeitedHolidayDates(days)
  return days.map((day) => (forfeited.has(day.date) ? { ...day, holidayForfeited: true } : day))
}

// ---------------------------------------------------------------------------
// Presenters
// ---------------------------------------------------------------------------

export function presentRun(row: repository.PayrollRunRow) {
  return {
    id: row.id,
    year: row.year,
    month: row.month,
    monthLabel: monthLabel(row.year, row.month),
    name: row.name,
    status: row.status,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    totalEmployees: row.total_employees,
    totalGross: Number(row.total_gross),
    totalDeductions: Number(row.total_deductions),
    totalOvertime: Number(row.total_overtime),
    totalCredits: Number(row.total_credits),
    totalNet: Number(row.total_net),
    totalPaid: Number(row.total_paid),
    totalPending: Number(row.total_pending),
    notes: row.notes,
    createdByName: row.created_by_name ?? null,
    approvedByName: row.approved_by_name ?? null,
    createdAt: row.created_at,
    calculatedAt: row.calculated_at,
    approvedAt: row.approved_at,
    lockedAt: row.locked_at,
    isEditable: row.status === 'DRAFT' || row.status === 'CALCULATED' || row.status === 'UNDER_REVIEW',
    isLocked: row.status === 'LOCKED',
    // Null when the run has nothing due for the scheme.
    pfPaymentStatus: row.pf_payment_status ?? null,
    esiPaymentStatus: row.esi_payment_status ?? null,
  }
}

export function presentItem(row: repository.PayrollItemRow) {
  return {
    id: row.id,
    payrollRunId: row.payroll_run_id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeName: row.employee_name,
    departmentName: row.department_name,
    designationName: row.designation_name,
    supervisorName: row.supervisor_name,
    salaryBasis: row.salary_basis,
    salaryStructureName: row.salary_structure_name,
    // Which structure paid which days: more than one part when the salary
    // changed mid-period, none on items calculated before parts were kept.
    structureParts: (row.structure_parts ?? []).map((part) => ({ ...part, earnings: Number(part.earnings) })),
    attendance: {
      calendarDays: Number(row.calendar_days),
      workingDays: Number(row.working_days),
      presentDays: Number(row.present_days),
      absentDays: Number(row.absent_days),
      leaveDays: Number(row.leave_days),
      paidLeaveDays: Number(row.paid_leave_days),
      unpaidLeaveDays: Number(row.unpaid_leave_days),
      halfDayLeaveDays: Number(row.half_day_leave_days),
      holidayDays: Number(row.holiday_days),
      weeklyOffDays: Number(row.weekly_off_days),
      paidOffDays: Number(row.paid_off_days),
      unmarkedDays: Number(row.unmarked_days),
      paidDays: Number(row.paid_days),
      payableDaysBasis: Number(row.payable_days_basis),
    },
    grossEarnings: Number(row.gross_earnings),
    totalDeductions: Number(row.total_deductions),
    totalOvertime: Number(row.total_overtime),
    totalCredits: Number(row.total_credits),
    employerContributions: Number(row.employer_contributions),
    pfWage: Number(row.pf_wage),
    pfWageCeiling: Number(row.pf_wage_ceiling),
    esiWage: Number(row.esi_wage),
    netSalary: Number(row.net_salary),
    paidAmount: Number(row.paid_amount),
    pendingAmount: Number(row.pending_amount),
    paymentStatus: row.payment_status,
    remarks: row.remarks,
    runStatus: row.run_status ?? null,
    runYear: row.run_year ?? null,
    runMonth: row.run_month ?? null,
    runPeriodStart: row.run_period_start ?? null,
    runPeriodEnd: row.run_period_end ?? null,
    contributions: presentContributions(row),
  }
}

/**
 * PF and ESI split out of the deductions and employer contributions, for the
 * run's item table. Only present where the query summed the components; other
 * callers (payroll history, item detail) read the full component list instead.
 * `otherDeductions` is whatever the total deductions hold besides PF and ESI.
 */
function presentContributions(row: repository.PayrollItemRow) {
  if (row.pf_employee === undefined) return undefined
  const pfEmployee = Number(row.pf_employee)
  const esiEmployee = Number(row.esi_employee)
  const pfEmployerEpf = Number(row.pf_employer_epf)
  const pfEmployerEps = Number(row.pf_employer_eps)
  return {
    pfEmployee,
    esiEmployee,
    otherDeductions: Math.max(0, Math.round((Number(row.total_deductions) - pfEmployee - esiEmployee) * 100) / 100),
    pfEmployerEpf,
    pfEmployerEps,
    pfEmployer: Math.round((pfEmployerEpf + pfEmployerEps) * 100) / 100,
    esiEmployer: Number(row.esi_employer),
  }
}

export function presentComponent(row: repository.PayrollItemComponentRow) {
  return {
    id: row.id,
    code: row.component_code,
    name: row.component_name,
    componentType: row.component_type,
    calculationType: row.calculation_type,
    source: row.source,
    fullAmount: Number(row.full_amount),
    amount: Number(row.amount),
    percentage: row.percentage === null ? null : Number(row.percentage),
    taxable: row.taxable,
    displayOrder: row.display_order,
    notes: row.notes,
  }
}

// ---------------------------------------------------------------------------
// Input assembly
// ---------------------------------------------------------------------------

export function toComponentInputs(structure: salaryRepository.SalaryStructureWithComponents): ComponentInput[] {
  return structure.components.map((component) => ({
    code: component.code,
    name: component.name,
    componentType: component.component_type,
    calculationType: component.calculation_type,
    amountMinor: toMinor(component.amount),
    percentage: Number(component.percentage),
    percentageBase: (component.percentage_base as ComponentInput['percentageBase']) ?? null,
    baseComponentCode: component.base_component_code,
    taxable: component.taxable,
    prorate: component.prorate,
    holidayExtraPay: component.holiday_extra_pay,
    displayOrder: component.display_order,
  }))
}

/**
 * The structures paying a period, by part, and the PF settings of each part.
 *
 * `assignments` are the employee's assignments in force inside the period,
 * oldest first, with `structures` index-aligned. Each part starts on its
 * assignment's first day (the first part on the period's) and runs until the
 * next. Each part's days take their PF rates and ceiling from that part's own
 * structure, so its PF periods reaching into the part become PF segments.
 */
export function structurePartsForPeriod(
  periodStart: IsoDate,
  periodEnd: IsoDate,
  assignments: salaryRepository.SalaryAssignmentRow[],
  structures: salaryRepository.SalaryStructureWithComponents[],
  pensionApplicable: boolean,
): { structureParts: StructurePartInput[]; pfSegments: PfSegmentInput[] } {
  const structureParts: StructurePartInput[] = assignments.map((assignment, index) => {
    const structure = structures[index] as salaryRepository.SalaryStructureWithComponents
    return {
      from: index === 0 || assignment.effective_from < periodStart ? periodStart : assignment.effective_from,
      structureId: structure.id,
      structureName: structure.name,
      salaryBasis: structure.salary_basis,
      components: toComponentInputs(structure),
      overrideTotalMinor: assignment.override_amount === null ? null : toMinor(assignment.override_amount),
    }
  })

  const pfSegments = structureParts.flatMap((part, index) => {
    const next = structureParts[index + 1]
    const partEnd = next ? addDays(next.from, -1) : periodEnd
    const structure = structures[index] as salaryRepository.SalaryStructureWithComponents
    return withEffectiveTo(structure.statutory_rates)
      .filter(
        ({ period, effectiveTo }) =>
          (period.effective_from ?? '') <= partEnd && (effectiveTo === null || effectiveTo >= part.from),
      )
      .map(({ period }) => ({
        from: period.effective_from !== null && period.effective_from > part.from ? period.effective_from : part.from,
        employeeRate: Number(period.pf_employee_rate),
        employerRate: Number(period.pf_employer_rate),
        wageLimitMinor: toMinor(period.pf_wage_ceiling),
        epsRate: pensionApplicable ? Number(period.pf_eps_rate) : 0,
      }))
  })

  return { structureParts, pfSegments }
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/**
 * A run's totals cover the whole company. A caller who sees only their team
 * gets them recomputed over that team, so the header matches the items they
 * can open and reveals nothing about anyone else's pay.
 */
async function withVisibleTotals(
  auth: AuthContext,
  rows: repository.PayrollRunRow[],
): Promise<repository.PayrollRunRow[]> {
  if (auth.has(PERMISSIONS.PAYROLL_VIEW_ALL) || rows.length === 0) return rows
  const clause = scopeClause(auth, 'TEAM', 'e', 1)
  const totals = await repository.scopedRunTotals(
    clause,
    rows.map((row) => row.id),
  )
  const none: repository.RunTotals = {
    total_employees: 0,
    total_gross: '0',
    total_deductions: '0',
    total_overtime: '0',
    total_credits: '0',
    total_net: '0',
    total_paid: '0',
    total_pending: '0',
  }
  return rows.map((row) => ({ ...row, ...(totals.get(row.id) ?? none) }))
}

export async function listRuns(auth: AuthContext, filters: RunListQuery) {
  const { rows, total } = await repository.listRuns(auth.organizationId, filters)
  const visible = await withVisibleTotals(auth, rows)
  return buildPaginated(visible.map(presentRun), total, filters.page, filters.pageSize)
}

export async function getRun(auth: AuthContext, id: string) {
  const row = await repository.findRun(id, auth.organizationId)
  if (!row) throw ApiError.notFound('Payroll run')
  const [visible] = await withVisibleTotals(auth, [row])
  return presentRun(visible as repository.PayrollRunRow)
}

export async function createRun(auth: AuthContext, input: CreateRunInput, context: AuditContext) {
  const existing = await repository.findRunByPeriod(auth.organizationId, input.year, input.month)
  if (existing) {
    throw ApiError.conflict(`A payroll run already exists for ${monthLabel(input.year, input.month)}`)
  }

  // The standard cycle is the 21st of the previous month through the 20th of the
  // named month; the dates can be changed when the run is created or afterwards.
  const standard = payCycleFor(input.year, input.month, PAYROLL_CYCLE_CUTOFF_DAY)
  const periodStart = input.periodStart ?? standard.start
  const periodEnd = input.periodEnd ?? standard.end
  await assertNoOverlap(auth.organizationId, periodStart, periodEnd, null)

  const row = await repository.insertRun({
    organization_id: auth.organizationId,
    year: input.year,
    month: input.month,
    name: input.name ?? `${monthLabel(input.year, input.month)} Payroll`,
    period_start: periodStart,
    period_end: periodEnd,
    notes: input.notes ?? null,
    created_by: auth.userId,
  })

  await recordAudit({
    ...context,
    action: 'PAYROLL_RUN_CREATED',
    entityType: 'payroll_run',
    entityId: row.id,
    newValues: { year: input.year, month: input.month, periodStart, periodEnd },
  })

  return presentRun(row)
}

/**
 * Two runs covering the same day would pay that day twice, so a period may not
 * overlap another run's.
 */
async function assertNoOverlap(
  organizationId: string,
  start: IsoDate,
  end: IsoDate,
  excludeRunId: string | null,
): Promise<void> {
  const clash = await repository.findOverlappingRun(organizationId, start, end, excludeRunId)
  if (clash) {
    throw ApiError.conflict(
      `These dates overlap the ${monthLabel(clash.year, clash.month)} payroll (${clash.period_start} to ${clash.period_end}). Two runs cannot cover the same day.`,
    )
  }
}

/**
 * Changes the dates a run covers.
 *
 * Allowed until the run is approved. A run that was already calculated no longer
 * matches its dates, so it goes back to DRAFT and has to be calculated again
 * before it can be reviewed - the old figures stay visible until then.
 */
export async function updateRunPeriod(
  auth: AuthContext,
  runId: string,
  input: UpdateRunPeriodInput,
  context: AuditContext,
) {
  const run = await repository.findRun(runId, auth.organizationId)
  if (!run) throw ApiError.notFound('Payroll run')

  if (run.status === 'APPROVED' || run.status === 'LOCKED') {
    throw ApiError.payroll(
      `This payroll run is ${run.status.toLowerCase()}, so its dates can no longer be changed. Raise an adjustment instead.`,
    )
  }
  if (input.periodStart === run.period_start && input.periodEnd === run.period_end) return presentRun(run)

  await assertNoOverlap(auth.organizationId, input.periodStart, input.periodEnd, runId)

  const updated = await repository.updateRun(runId, auth.organizationId, {
    period_start: input.periodStart,
    period_end: input.periodEnd,
    status: 'DRAFT',
  })
  if (!updated) throw ApiError.notFound('Payroll run')

  await recordAudit({
    ...context,
    action: 'PAYROLL_RUN_UPDATED',
    entityType: 'payroll_run',
    entityId: runId,
    oldValues: { periodStart: run.period_start, periodEnd: run.period_end, status: run.status },
    newValues: { periodStart: input.periodStart, periodEnd: input.periodEnd, status: 'DRAFT' },
  })

  return presentRun(updated)
}

export interface CalculationSummary {
  run: ReturnType<typeof presentRun>
  employeesProcessed: number
  skipped: { employeeId: string; employeeCode: string; reason: string }[]
  warnings: { employeeCode: string; warnings: string[] }[]
}

/**
 * Calculates every payroll item in the run.
 *
 * The whole calculation is one transaction (plan section 56): either the run is
 * fully recalculated or nothing changes. Recalculating a DRAFT or CALCULATED run
 * discards the previous items first, so repeating the operation is safe.
 *
 * All input for the period is loaded in a handful of batch queries rather than
 * per employee, which is what keeps a 250-person payroll off the N+1 path
 * (plan section 59).
 */
export async function calculateRun(
  auth: AuthContext,
  runId: string,
  context: AuditContext,
): Promise<CalculationSummary> {
  return withTransaction(async (tx) => {
    // Serialise concurrent calculations of the same run.
    return withAdvisoryLock(tx, `payroll-run:${runId}`, async () => {
      const run = await repository.findRunForUpdate(runId, auth.organizationId, tx)
      if (!run) throw ApiError.notFound('Payroll run')

      if (run.status === 'APPROVED' || run.status === 'LOCKED') {
        throw ApiError.payroll(
          `This payroll run is ${run.status.toLowerCase()} and can no longer be recalculated. Raise an adjustment instead.`,
        )
      }

      const periodStart = run.period_start
      const periodEnd = run.period_end

      // --- Load everything the calculator needs, in batches. ----------------
      const employees = await repository.listEmployeesForPeriod(auth.organizationId, periodStart, periodEnd, tx)
      if (employees.length === 0) {
        throw ApiError.payroll('There are no active employees for this payroll period')
      }
      const employeeIds = employees.map((employee) => employee.id)

      const policy = DEFAULT_POLICY

      // Attendance, leave and the calendar are read a little beyond the period,
      // so a holiday at either edge can be judged by the days around it
      // (forfeitedHolidayDates).
      const contextStart = addDays(periodStart, -HOLIDAY_CONTEXT_DAYS)
      const contextEnd = addDays(periodEnd, HOLIDAY_CONTEXT_DAYS)

      // Release the adjustments a previous calculation of this run applied
      // before reading the pending ones. Read first, they would still count as
      // applied and drop out, so every other recalculation would lose them.
      await repository.clearAppliedAdjustmentsForRun(runId, tx)

      const [calendar, attendanceRows, leaveRows, assignments, taxDeductions, lwfContributions, qualifiedOn, adjustments, overtimeByEmployee] =
        await Promise.all([
          buildCalendarContext(auth.organizationId, contextStart, contextEnd, tx),
          attendanceRepository.listAttendanceForEmployees(employeeIds, contextStart, contextEnd, tx),
          leaveRepository.listApprovedLeaveForPeriod(employeeIds, contextStart, contextEnd, tx),
          salaryRepository.findAssignmentsOverlapping(employeeIds, periodStart, periodEnd, tx),
          listTaxDeductionsForPeriod(employeeIds, run.year, run.month, tx),
          listLwfForPeriod(employeeIds, run.year, run.month, tx),
          holidayQualifiedOn(auth.organizationId, employeeIds, tx),
          repository.listPendingAdjustments(auth.organizationId, run.year, run.month, employeeIds, tx),
          overtimeRepository.sumOvertimeHoursByRate(employeeIds, periodStart, periodEnd, tx),
        ])

      // Structures are shared, so each distinct one is fetched once.
      const structureCache = new Map<string, salaryRepository.SalaryStructureWithComponents>()
      for (const assignment of assignments) {
        if (structureCache.has(assignment.salary_structure_id)) continue
        const structure = await salaryRepository.findStructure(
          assignment.salary_structure_id,
          auth.organizationId,
          tx,
        )
        if (structure) structureCache.set(assignment.salary_structure_id, structure)
      }

      // --- Index the loaded data by employee. -------------------------------
      // Oldest first; more than one when the salary changed inside the period.
      const assignmentsByEmployee = new Map<string, salaryRepository.SalaryAssignmentRow[]>()
      for (const row of assignments) {
        assignmentsByEmployee.set(row.employee_id, [...(assignmentsByEmployee.get(row.employee_id) ?? []), row])
      }

      const attendanceByEmployee = new Map<string, Map<IsoDate, attendanceRepository.AttendanceRow>>()
      for (const row of attendanceRows) {
        const byDate = attendanceByEmployee.get(row.employee_id) ?? new Map()
        byDate.set(row.attendance_date, row)
        attendanceByEmployee.set(row.employee_id, byDate)
      }

      const contextDates = datesBetween(contextStart, contextEnd)

      // Leave paid/unpaid per date, so the calculator can value each leave day.
      const leavePaidByEmployeeDate = indexLeavePaid(leaveRows, contextDates)

      // Tax on exit is worked out by the calculator from the half-year's wages,
      // this month's included; the earlier months' come from their payroll.
      const exitTaxEntries = taxDeductions.filter((entry) => entry.on_exit)
      const priorWages = await priorHalfYearWages(
        auth.organizationId,
        exitTaxEntries.map((entry) => entry.employee_id),
        run.year,
        run.month,
        tx,
      )
      const slabs = exitTaxEntries.length > 0 ? await loadSlabs(auth.organizationId, tx) : []
      const slabsMinor = slabs.map((slab) => ({
        upToMinor: slab.upTo === null ? null : toMinor(slab.upTo),
        taxMinor: toMinor(slab.taxAmount),
      }))

      const taxByEmployee = new Map<string, TaxInput>()
      const exitTaxByEmployee = new Map<string, ExitTaxInput>()
      for (const entry of taxDeductions) {
        if (entry.on_exit) {
          exitTaxByEmployee.set(entry.employee_id, {
            id: entry.id,
            priorWagesMinor: toMinor(priorWages.get(entry.employee_id) ?? 0),
            slabs: slabsMinor,
            periodFrom: entry.period_from,
            periodTo: entry.period_to,
          })
          continue
        }
        taxByEmployee.set(entry.employee_id, {
          id: entry.id,
          amountMinor: toMinor(entry.tax_amount),
          note: `On wages ${entry.wage_base} for ${entry.period_from} to ${entry.period_to}`,
        })
      }

      const lwfByEmployee = new Map<string, LwfInput>()
      for (const entry of lwfContributions) {
        lwfByEmployee.set(entry.employee_id, {
          id: entry.id,
          amountMinor: toMinor(entry.employee_amount),
          note: `Labour Welfare Fund for ${entry.contribution_year}`,
        })
      }

      const adjustmentsByEmployee = new Map<string, AdjustmentInput[]>()
      for (const adjustment of adjustments) {
        const list = adjustmentsByEmployee.get(adjustment.employee_id) ?? []
        list.push({
          id: adjustment.id,
          code: adjustment.component_code,
          name: adjustment.component_name,
          componentType: adjustment.component_type,
          amountMinor: toMinor(adjustment.amount),
          reason: adjustment.reason,
        })
        adjustmentsByEmployee.set(adjustment.employee_id, list)
      }

      // --- Replace any previous calculation. --------------------------------
      await repository.deleteRunItems(runId, tx)

      const skipped: CalculationSummary['skipped'] = []
      const warnings: CalculationSummary['warnings'] = []
      const appliedAdjustmentIds: string[] = []
      const itemIdByAdjustment = new Map<string, string>()
      let processed = 0

      for (const employee of employees) {
        // The assignment in force on the period's last day; any earlier one in
        // the period pays the days before it took over.
        const periodAssignments = assignmentsByEmployee.get(employee.id) ?? []
        const assignment = periodAssignments[periodAssignments.length - 1]
        if (!assignment || (assignment.effective_to !== null && assignment.effective_to < periodEnd)) {
          skipped.push({
            employeeId: employee.id,
            employeeCode: employee.employee_code,
            reason: 'No salary structure is effective for this period',
          })
          continue
        }

        const structure = structureCache.get(assignment.salary_structure_id)
        const partStructures = periodAssignments.map((row) => structureCache.get(row.salary_structure_id))
        if (!structure || partStructures.some((partStructure) => !partStructure)) {
          skipped.push({
            employeeId: employee.id,
            employeeCode: employee.employee_code,
            reason: 'The assigned salary structure could not be loaded',
          })
          continue
        }

        // PF and ESI rates change over time: the run uses the period in force on
        // its last day, the same date that picked the salary assignment.
        const rates = periodInForce(structure.statutory_rates, periodEnd)
        if (!rates) {
          skipped.push({
            employeeId: employee.id,
            employeeCode: employee.employee_code,
            reason: `${structure.name} has no PF and ESI rates for ${periodEnd}`,
          })
          continue
        }

        const days = employeeDays(
          contextDates,
          calendar,
          { ...employee, holiday_qualified_on: qualifiedOn.get(employee.id) ?? null },
          attendanceByEmployee.get(employee.id) ?? new Map(),
          leavePaidByEmployeeDate.get(employee.id) ?? new Map(),
          policy,
        ).filter((day) => day.date >= periodStart && day.date <= periodEnd)

        const employeeAdjustments = adjustmentsByEmployee.get(employee.id) ?? []

        // Paid-hourly overtime is money; off-in-lieu overtime earns paid offs
        // instead (overtime.service.ts) and never reaches payroll at all. Each
        // entry carries the rate it was recorded at: one day's salary / n hours
        // (worked out by the calculator) or a custom amount per hour.
        const overtime: CalculatorInput['overtime'] =
          employee.overtime_handling === 'PAID_HOURLY' ? (overtimeByEmployee.get(employee.id) ?? []) : []

        // A salary changed inside the period pays each part by its own
        // structure, and takes each part's PF settings from that structure.
        const { structureParts, pfSegments } = structurePartsForPeriod(
          periodStart,
          periodEnd,
          periodAssignments,
          partStructures as salaryRepository.SalaryStructureWithComponents[],
          employee.pension_applicable !== false,
        )

        const calculatorInput: CalculatorInput = {
          period: { year: run.year, month: run.month, start: periodStart, end: periodEnd },
          employee: {
            id: employee.id,
            code: employee.employee_code,
            name: [employee.first_name, employee.middle_name, employee.last_name].filter(Boolean).join(' '),
            salaryBasis: structure.salary_basis,
          },
          days,
          components: toComponentInputs(structure),
          overrideTotalMinor: assignment.override_amount === null ? null : toMinor(assignment.override_amount),
          structureParts,
          overtime,
          tax: taxByEmployee.get(employee.id) ?? null,
          exitTax: exitTaxByEmployee.get(employee.id) ?? null,
          lwf: lwfByEmployee.get(employee.id) ?? null,
          adjustments: employeeAdjustments,
          // PF and ESI rates, and their wage ceiling/limit, come from the
          // structure's period in force, not from the employee or a separate
          // statutory rule; only whether the employee is enrolled at all stays a
          // per-employee flag.
          pf: {
            applicable: employee.pf_applicable ?? false,
            employeeRate: Number(rates.pf_employee_rate),
            employerRate: Number(rates.pf_employer_rate),
            wageLimitMinor: toMinor(rates.pf_wage_ceiling),
            // A member outside the Pension Scheme ("Pension applicable: No" on
            // their PF details) has no EPS: the whole employer share goes to EPF.
            epsRate: employee.pension_applicable === false ? 0 : Number(rates.pf_eps_rate),
          },
          // PF settings can change inside the run - a 25,000 ceiling from 17 Sep
          // in a 21 Aug - 20 Sep run, or another structure from the 5th - so every
          // period reaching into it becomes a part of it: each part's wages are
          // capped at that part's own ceiling (pfWageParts). ESI takes the period
          // in force on the run's last day.
          pfSegments,
          esi: {
            applicable: employee.esi_applicable ?? false,
            employeeRate: Number(rates.esi_employee_rate),
            employerRate: Number(rates.esi_employer_rate),
            wageLimitMinor: toMinor(rates.esi_wage_limit),
          },
          policy,
        }

        const result: CalculatorOutput = calculatePayrollItem(calculatorInput)

        if (result.warnings.length > 0) {
          warnings.push({ employeeCode: employee.employee_code, warnings: result.warnings })
        }

        const item = await repository.insertItem(
          {
            organization_id: auth.organizationId,
            payroll_run_id: runId,
            employee_id: employee.id,
            employee_code: employee.employee_code,
            employee_name: calculatorInput.employee.name,
            department_name: employee.department_name,
            designation_name: employee.designation_name,
            supervisor_name: employee.supervisor_name,
            salary_basis: structure.salary_basis,
            salary_structure_id: structure.id,
            salary_structure_name: structure.name,
            salary_assignment_id: assignment.id,
            calendar_days: result.attendance.calendarDays,
            working_days: result.attendance.workingDays,
            present_days: result.attendance.presentDays,
            absent_days: result.attendance.absentDays,
            leave_days: result.attendance.leaveDays,
            paid_leave_days: result.attendance.paidLeaveDays,
            unpaid_leave_days: result.attendance.unpaidLeaveDays,
            half_day_leave_days: result.attendance.halfDayLeaveDays,
            holiday_days: result.attendance.holidayDays,
            weekly_off_days: result.attendance.weeklyOffDays,
            paid_off_days: result.attendance.paidOffDays,
            // Which structure paid which days; one part unless the salary changed mid-period.
            structure_parts: result.structureParts.map((part) => ({
              from: part.from,
              to: part.to,
              structureId: part.structureId,
              structureName: part.structureName,
              salaryBasis: part.salaryBasis,
              days: part.days,
              paidDays: part.paidDays,
              earnings: toNumericString(part.earningsMinor),
            })),
            unmarked_days: result.attendance.unmarkedDays,
            paid_days: result.attendance.paidDays,
            payable_days_basis: result.attendance.payableDaysBasis,
            gross_earnings: toNumericString(result.grossEarningsMinor),
            total_deductions: toNumericString(result.totalDeductionsMinor),
            total_overtime: toNumericString(result.totalOvertimeMinor),
            total_credits: toNumericString(result.totalCreditsMinor),
            employer_contributions: toNumericString(result.employerContributionsMinor),
            pf_wage: toNumericString(result.pfWageMinor),
            pf_wage_ceiling: toNumericString(result.pfWageCeilingMinor),
            esi_wage: toNumericString(result.esiWageMinor),
            net_salary: toNumericString(result.netSalaryMinor),
            paid_amount: '0',
            // Nothing is payable when the net is zero (or negative), so the item is
            // settled from the start rather than left pending forever.
            pending_amount: toNumericString(Math.max(result.netSalaryMinor, 0)),
            payment_status: result.netSalaryMinor <= 0 ? 'PAID' : 'PENDING',
            remarks: result.warnings.length > 0 ? result.warnings.join(' ') : null,
            // The snapshot explains the run later, without re-deriving anything.
            calculation_snapshot: {
              policy,
              statutory: {
                // Which of the structure's PF and ESI periods was used.
                rateId: rates.id,
                ratesEffectiveFrom: rates.effective_from,
                pf: calculatorInput.pf,
                // How the PF wage was made up, part by part (one part unless the
                // PF settings changed inside the run).
                pfParts: result.pfParts,
                esi: calculatorInput.esi,
              },
              assignment: {
                id: assignment.id,
                structureId: assignment.salary_structure_id,
                effectiveFrom: assignment.effective_from,
                overrideAmount: assignment.override_amount,
              },
              // Every assignment that paid part of the period, oldest first.
              assignments: periodAssignments.map((row) => ({
                id: row.id,
                structureId: row.salary_structure_id,
                effectiveFrom: row.effective_from,
                overrideAmount: row.override_amount,
              })),
              days,
              warnings: result.warnings,
              calculatedAt: new Date().toISOString(),
            },
          },
          tx,
        )

        await repository.insertItemComponents(
          auth.organizationId,
          item.id,
          result.components.map((component) => ({
            code: component.code,
            name: component.name,
            componentType: component.componentType,
            calculationType: component.calculationType,
            source: component.source,
            fullAmount: toNumericString(component.fullAmountMinor),
            amount: toNumericString(component.amountMinor),
            percentage: component.percentage,
            taxable: component.taxable,
            displayOrder: component.displayOrder,
            referenceId: component.referenceId,
            notes: component.notes,
          })),
          tx,
        )

        if (result.exitTax) {
          await recordExitTaxCalculated(
            result.exitTax.id,
            toNumericString(result.exitTax.wageBaseMinor),
            toNumericString(result.exitTax.amountMinor),
            tx,
          )
        }

        if (result.lwf) await recordLwfDeducted(result.lwf.id, result.lwf.deducted, tx)

        for (const adjustment of employeeAdjustments) {
          appliedAdjustmentIds.push(adjustment.id)
          itemIdByAdjustment.set(adjustment.id, item.id)
        }

        processed += 1
      }

      if (processed === 0) {
        throw ApiError.payroll(
          'No payroll items could be calculated. Check that employees have an effective salary assignment.',
        )
      }

      await repository.markAdjustmentsApplied(appliedAdjustmentIds, itemIdByAdjustment, tx)
      await repository.refreshRunTotals(runId, tx)

      const updated = await repository.updateRun(
        runId,
        auth.organizationId,
        { status: 'CALCULATED', calculated_at: new Date(), calculated_by: auth.userId },
        tx,
      )

      await recordAudit(
        {
          ...context,
          action: 'PAYROLL_CALCULATED',
          entityType: 'payroll_run',
          entityId: runId,
          newValues: {
            employeesProcessed: processed,
            skipped: skipped.length,
            totalNet: updated ? Number(updated.total_net) : null,
          },
        },
        tx,
      )

      return {
        run: presentRun(updated as repository.PayrollRunRow),
        employeesProcessed: processed,
        skipped,
        warnings,
      }
    })
  })
}

/** Deletes a run that was created but never calculated - nothing downstream depends on it yet. */
export async function deleteRun(auth: AuthContext, runId: string, context: AuditContext) {
  const run = await repository.findRun(runId, auth.organizationId)
  if (!run) throw ApiError.notFound('Payroll run')

  if (run.status !== 'DRAFT') {
    throw ApiError.payroll(
      `This payroll run is ${run.status.toLowerCase()} and has already been processed. Only a draft run that has not been calculated can be removed.`,
    )
  }

  await repository.deleteRun(runId, auth.organizationId)

  await recordAudit({
    ...context,
    action: 'PAYROLL_RUN_DELETED',
    entityType: 'payroll_run',
    entityId: runId,
    oldValues: { year: run.year, month: run.month, status: run.status },
  })

  return { id: runId }
}

/** Moves a calculated run into review. */
export async function submitForReview(auth: AuthContext, runId: string, context: AuditContext) {
  const run = await repository.findRun(runId, auth.organizationId)
  if (!run) throw ApiError.notFound('Payroll run')
  if (run.status !== 'CALCULATED') {
    throw ApiError.payroll('Only a calculated payroll run can be submitted for review')
  }

  const updated = await repository.updateRun(runId, auth.organizationId, { status: 'UNDER_REVIEW' })
  await recordAudit({
    ...context,
    action: 'PAYROLL_SUBMITTED_FOR_REVIEW',
    entityType: 'payroll_run',
    entityId: runId,
  })
  return presentRun(updated as repository.PayrollRunRow)
}

export async function approveRun(auth: AuthContext, runId: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const run = await repository.findRunForUpdate(runId, auth.organizationId, tx)
    if (!run) throw ApiError.notFound('Payroll run')

    if (run.status !== 'CALCULATED' && run.status !== 'UNDER_REVIEW') {
      throw ApiError.payroll(`A payroll run in ${run.status} status cannot be approved`)
    }
    if (run.total_employees === 0) {
      throw ApiError.payroll('This payroll run has no items to approve')
    }

    const updated = await repository.updateRun(
      runId,
      auth.organizationId,
      { status: 'APPROVED', approved_at: new Date(), approved_by: auth.userId },
      tx,
    )

    await recordAudit(
      {
        ...context,
        action: 'PAYROLL_APPROVED',
        entityType: 'payroll_run',
        entityId: runId,
        oldValues: { status: run.status },
        newValues: { status: 'APPROVED', totalNet: Number(run.total_net) },
      },
      tx,
    )

    await notifyRole(
      auth.organizationId,
      ['SUPER_ADMIN'],
      {
        organizationId: auth.organizationId,
        type: 'PAYROLL_APPROVED',
        title: 'Payroll approved',
        body: `${monthLabel(run.year, run.month)} payroll has been approved.`,
        link: `/payroll/runs/${runId}`,
      },
      tx,
    )

    return presentRun(updated as repository.PayrollRunRow)
  })
}

/**
 * Locks the run and the attendance it consumed.
 *
 * After this, salary, components and attendance for the period are
 * read-only; corrections go through an adjustment (plan section 33).
 */
export async function lockRun(auth: AuthContext, runId: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const run = await repository.findRunForUpdate(runId, auth.organizationId, tx)
    if (!run) throw ApiError.notFound('Payroll run')
    if (run.status !== 'APPROVED') {
      throw ApiError.payroll('Only an approved payroll run can be locked')
    }

    const lockedRows = await attendanceRepository.lockAttendanceForPeriod(
      auth.organizationId,
      runId,
      run.period_start,
      run.period_end,
      tx,
    )
    await overtimeRepository.lockOvertimeForPeriod(auth.organizationId, runId, run.period_start, run.period_end, tx)

    const updated = await repository.updateRun(
      runId,
      auth.organizationId,
      { status: 'LOCKED', locked_at: new Date(), locked_by: auth.userId },
      tx,
    )

    await recordAudit(
      {
        ...context,
        action: 'PAYROLL_LOCKED',
        entityType: 'payroll_run',
        entityId: runId,
        oldValues: { status: 'APPROVED' },
        newValues: { status: 'LOCKED', attendanceRowsLocked: lockedRows },
      },
      tx,
    )

    return presentRun(updated as repository.PayrollRunRow)
  })
}

/**
 * Unlocks an approved or locked run so it can be corrected: the run goes back
 * to CALCULATED, with its figures intact, and the attendance and overtime it
 * locked can be edited again. It is recalculated if anything changed, and
 * approved again, before payments, payslips or PF / ESI challans can be added.
 *
 * Refused while salary payments are recorded against it, because
 * recalculating rebuilds the run's items and would delete them; they are
 * reversed first. PF and ESI challans belong to the run and are kept.
 */
export async function unlockRun(auth: AuthContext, runId: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const run = await repository.findRunForUpdate(runId, auth.organizationId, tx)
    if (!run) throw ApiError.notFound('Payroll run')
    if (run.status !== 'APPROVED' && run.status !== 'LOCKED') {
      throw ApiError.payroll('Only an approved or locked payroll run can be unlocked')
    }

    const livePayments = await repository.countLivePayments(runId, tx)
    if (livePayments > 0) {
      throw ApiError.payroll(
        `${livePayments} salary payment${livePayments === 1 ? ' is' : 's are'} recorded against this run. Reverse ${
          livePayments === 1 ? 'it' : 'them'
        } on the Payments page before unlocking it.`,
      )
    }

    const attendanceRowsReleased = await attendanceRepository.unlockAttendanceForRun(runId, tx)
    const overtimeRowsReleased = await overtimeRepository.unlockOvertimeForRun(runId, tx)

    const updated = await repository.updateRun(
      runId,
      auth.organizationId,
      { status: 'CALCULATED', approved_at: null, approved_by: null, locked_at: null, locked_by: null },
      tx,
    )

    await recordAudit(
      {
        ...context,
        action: 'PAYROLL_UNLOCKED',
        entityType: 'payroll_run',
        entityId: runId,
        oldValues: { status: run.status },
        newValues: { status: 'CALCULATED', attendanceRowsReleased, overtimeRowsReleased },
      },
      tx,
    )

    return presentRun(updated as repository.PayrollRunRow)
  })
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/** A supervisor with team payroll access sees only their team's items. */
function itemScope(auth: AuthContext): ((startIndex: number) => ScopeClause) | undefined {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.PAYROLL_VIEW_ALL,
    team: PERMISSIONS.PAYROLL_VIEW_TEAM,
    self: PERMISSIONS.PAYROLL_VIEW_SELF,
  })
  return scope === 'ALL' ? undefined : (startIndex) => scopeClause(auth, scope, 'e', startIndex)
}

export async function listItems(
  auth: AuthContext,
  runId: string,
  filters: ItemListQuery,
): Promise<Paginated<ReturnType<typeof presentItem>> & { totals: Record<keyof repository.PayrollItemTotalsRow, number> }> {
  const run = await repository.findRun(runId, auth.organizationId)
  if (!run) throw ApiError.notFound('Payroll run')

  const { rows, total, totals } = await repository.listItems(runId, auth.organizationId, filters, itemScope(auth))
  return {
    ...buildPaginated(rows.map(presentItem), total, filters.page, filters.pageSize),
    totals: {
      gross: Number(totals.gross),
      deductions: Number(totals.deductions),
      overtime: Number(totals.overtime),
      credits: Number(totals.credits),
      net: Number(totals.net),
      paid: Number(totals.paid),
      pending: Number(totals.pending),
    },
  }
}

/**
 * Every item matching the list's filters that still has something to pay, on
 * every page - what "select all" picks on the payments screen.
 */
export async function listOutstandingItems(auth: AuthContext, runId: string, filters: ItemListQuery) {
  const run = await repository.findRun(runId, auth.organizationId)
  if (!run) throw ApiError.notFound('Payroll run')

  const rows = await repository.listOutstandingItems(runId, auth.organizationId, filters, itemScope(auth))
  return rows.map((row) => ({ id: row.id, pendingAmount: Number(row.pending_amount) }))
}

export async function getItem(auth: AuthContext, itemId: string) {
  const item = await repository.findItem(itemId, auth.organizationId)
  if (!item) throw ApiError.notFound('Payroll item')

  const scope = resolveScope(auth, {
    all: PERMISSIONS.PAYROLL_VIEW_ALL,
    team: PERMISSIONS.PAYROLL_VIEW_TEAM,
    self: PERMISSIONS.PAYROLL_VIEW_SELF,
  })
  await assertEmployeeInScope(auth, item.employee_id, scope)

  // An employee must not see their own figures before the run is approved.
  if (scope === 'SELF' && item.run_status !== 'APPROVED' && item.run_status !== 'LOCKED') {
    throw ApiError.forbidden('This payroll has not been published yet')
  }

  const components = await repository.listItemComponents(itemId)

  return {
    ...presentItem(item),
    components: components.map(presentComponent),
    earnings: components.filter((component) => component.component_type === 'EARNING').map(presentComponent),
    deductions: components.filter((component) => component.component_type === 'DEDUCTION').map(presentComponent),
    // Overtime and Other Credits, added to net pay after the deductions.
    credits: components.filter((component) => component.component_type === 'CREDIT').map(presentComponent),
    // Named distinctly from the numeric total on the item itself.
    employerContributionComponents: components
      .filter((component) => component.component_type === 'EMPLOYER_CONTRIBUTION')
      .map(presentComponent),
  }
}

/** An employee's own payroll history, used by the employee dashboard. */
export async function listMyPayroll(auth: AuthContext, employeeId: string, year: number | undefined, limit: number) {
  const scope = resolveScope(auth, {
    all: PERMISSIONS.PAYROLL_VIEW_ALL,
    team: PERMISSIONS.PAYROLL_VIEW_TEAM,
    self: PERMISSIONS.PAYROLL_VIEW_SELF,
  })
  await assertEmployeeInScope(auth, employeeId, scope)

  const rows = await repository.listItemsForEmployee(employeeId, auth.organizationId, { year, limit })
  return rows.map(presentItem)
}

// ---------------------------------------------------------------------------
// Adjustments
// ---------------------------------------------------------------------------

/** Other deductions and credits: an administrator reaches everyone, a supervisor their team. */
function adjustmentScope(auth: AuthContext): EmployeeScope {
  return resolveScope(auth, { all: PERMISSIONS.PAYROLL_ADJUST, team: PERMISSIONS.PAYROLL_ADJUST_TEAM })
}

export async function createAdjustment(auth: AuthContext, input: AdjustmentCreateInput, context: AuditContext) {
  await assertCanManageEmployee(auth, input.employeeId, adjustmentScope(auth))

  // The target month must not already be closed.
  const targetRun = await repository.findRunByPeriod(auth.organizationId, input.applyYear, input.applyMonth)
  if (targetRun && (targetRun.status === 'APPROVED' || targetRun.status === 'LOCKED')) {
    throw ApiError.payroll(
      `Payroll for ${monthLabel(input.applyYear, input.applyMonth)} is already ${targetRun.status.toLowerCase()}. Apply the adjustment to a later month.`,
    )
  }

  const row = await repository.insertAdjustment({
    organization_id: auth.organizationId,
    employee_id: input.employeeId,
    source_payroll_item_id: input.sourcePayrollItemId ?? null,
    adjustment_type: input.adjustmentType,
    component_code: input.componentCode,
    component_name: input.componentName,
    component_type: input.componentType,
    amount: input.amount,
    apply_year: input.applyYear,
    apply_month: input.applyMonth,
    reason: input.reason,
    created_by: auth.userId,
  })

  await recordAudit({
    ...context,
    action: 'PAYROLL_ADJUSTMENT_CREATED',
    entityType: 'payroll_adjustment',
    entityId: row.id,
    newValues: {
      employeeId: input.employeeId,
      amount: input.amount,
      applyPeriod: `${input.applyYear}-${input.applyMonth}`,
      reason: input.reason,
    },
  })

  await notifyUserForEmployee(input.employeeId, {
    organizationId: auth.organizationId,
    type: 'GENERAL',
    title: 'Payroll adjustment raised',
    body: `An adjustment of ${input.amount} will be applied in ${monthLabel(input.applyYear, input.applyMonth)}.`,
    link: '/my-salary',
  })

  return {
    id: row.id,
    employeeId: row.employee_id,
    adjustmentType: row.adjustment_type,
    componentCode: row.component_code,
    componentName: row.component_name,
    componentType: row.component_type,
    amount: Number(row.amount),
    applyYear: row.apply_year,
    applyMonth: row.apply_month,
    reason: row.reason,
    appliedAt: row.applied_at,
  }
}

function presentAdjustment(row: repository.PayrollAdjustmentRow) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code ?? null,
    employeeName: [row.first_name, row.last_name].filter(Boolean).join(' ') || null,
    adjustmentType: row.adjustment_type,
    componentCode: row.component_code,
    componentName: row.component_name,
    componentType: row.component_type,
    amount: Number(row.amount),
    applyYear: row.apply_year,
    applyMonth: row.apply_month,
    reason: row.reason,
    appliedAt: row.applied_at,
    /** The apply month's payroll run status; null when no run exists. Removal stops once it is approved. */
    runStatus: row.run_status ?? null,
  }
}

export async function listAdjustments(
  auth: AuthContext,
  filters: { employeeId?: string; year?: number; month?: number; appliedOnly?: boolean; componentCodePrefix?: string },
) {
  const scope = auth.has(PERMISSIONS.PAYROLL_VIEW_ALL) ? 'ALL' : adjustmentScope(auth)
  const rows = await repository.listAdjustments(scopeClause(auth, scope, 'e', 1), filters)
  return rows.map(presentAdjustment)
}

/**
 * An adjustment can be removed until the payroll month it applies to is
 * approved.
 *
 * One already calculated into that month's run is on a payslip, so the run goes
 * back to DRAFT, as when its dates change: it must be calculated again before
 * it can be approved, and the old figures stay visible until then. Returns the
 * run sent back, if any.
 */
export async function deleteAdjustment(
  auth: AuthContext,
  id: string,
  context: AuditContext,
): Promise<{ runReturnedToDraft: { id: string; year: number; month: number } | null }> {
  const scope = adjustmentScope(auth)
  return withTransaction(async (tx) => {
    const existing = await repository.findAdjustment(id, auth.organizationId, tx)
    if (!existing) throw ApiError.notFound('Payroll adjustment')
    await assertCanManageEmployee(auth, existing.employee_id, scope, tx)

    const month = monthLabel(existing.apply_year, existing.apply_month)
    const found = await repository.findRunByPeriod(auth.organizationId, existing.apply_year, existing.apply_month, tx)
    // Wait out a calculation of that run, so it cannot apply the adjustment
    // after it is gone, then read the run as the calculation left it.
    const run = found
      ? await withAdvisoryLock(tx, `payroll-run:${found.id}`, () =>
          repository.findRunForUpdate(found.id, auth.organizationId, tx),
        )
      : null
    if (run && (run.status === 'APPROVED' || run.status === 'LOCKED')) {
      throw ApiError.payroll(
        `Payroll for ${month} is already ${run.status.toLowerCase()}, so this can no longer be removed. Raise a reversing adjustment in a later month instead.`,
      )
    }

    await repository.deleteAdjustment(id, auth.organizationId, tx)

    const sendBack = run !== null && existing.applied_at !== null && run.status !== 'DRAFT'
    if (sendBack) await repository.updateRun(run.id, auth.organizationId, { status: 'DRAFT' }, tx)

    await recordAudit(
      {
        ...context,
        action: 'PAYROLL_ADJUSTMENT_DELETED',
        entityType: 'payroll_adjustment',
        entityId: id,
        oldValues: presentAdjustment(existing),
        newValues: sendBack ? { payrollRun: run.id, runStatus: 'DRAFT' } : undefined,
      },
      tx,
    )

    return { runReturnedToDraft: sendBack ? { id: run.id, year: run.year, month: run.month } : null }
  })
}

export type { TxClient }
