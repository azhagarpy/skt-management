/** Shared API types, mirroring the server's response shapes. */

export type RoleKey = 'SUPER_ADMIN' | 'MANAGER' | 'SUPERVISOR' | 'EMPLOYEE'

export type VerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED'

export type EmploymentStatus = 'ACTIVE' | 'INACTIVE' | 'ON_NOTICE' | 'RESIGNED' | 'TERMINATED'

export type EmploymentType = 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'TEMPORARY' | 'INTERN'

export type SalaryBasis = 'MONTHLY' | 'DAILY'

export type OvertimeHandling = 'OFF_IN_LIEU' | 'PAID_HOURLY'

/** A managed supply type. The overtime rule it carries is what payroll branches on. */
export interface EmployeeType {
  id: string
  name: string
  code: string
  description: string | null
  overtimeHandling: OvertimeHandling
  displayOrder: number
  isActive: boolean
  employeeCount?: number
}

/** A plant's code; plants are a list managed under Organization. */
export type PlantType = string

/** An employee category from the list an administrator manages; printed as the Designation on the Letter of Appointment. */
export interface EmployeeCategory {
  id: string
  name: string
  code: string
  description: string | null
  displayOrder: number
  isActive: boolean
  employeeCount?: number
}

/** Money totals of every payroll item a list's filters match, across all pages. */
export interface PayrollItemTotals {
  gross: number
  deductions: number
  overtime: number
  credits: number
  net: number
  paid: number
  pending: number
}

export type EmployeeChangeRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

/** What a save returns when part of it had to go to an administrator. */
export interface SentForApproval {
  changeRequest?: { id: string; fields: string[] } | null
}

/** A request to change an employee detail that already has a value. */
export interface EmployeeChangeRequest {
  id: string
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  changes: { field: string; label: string; from: string; to: string }[]
  /** The new photo it asks for can be looked at before deciding. */
  hasPhoto: boolean
  reason: string | null
  status: EmployeeChangeRequestStatus
  requestedByName: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  reviewNote: string | null
  createdAt: string
  canReview: boolean
  canCancel: boolean
}

export type AttendanceStatus =
  | 'PRESENT'
  | 'ABSENT'
  | 'ON_LEAVE'
  | 'HALF_DAY_LEAVE'
  | 'HOLIDAY'
  | 'WEEKLY_OFF'

export type LeaveRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type PayrollRunStatus = 'DRAFT' | 'CALCULATED' | 'UNDER_REVIEW' | 'APPROVED' | 'LOCKED'

export type PaymentStatus = 'PENDING' | 'PARTIALLY_PAID' | 'PAID'

export type PaymentMethod = 'BANK_TRANSFER' | 'CASH' | 'CHEQUE' | 'UPI' | 'OTHER'

export interface SessionUser {
  id: string
  email: string
  fullName: string
  role: RoleKey
  organizationId: string
  employeeId: string | null
  employeeCode: string | null
  mustChangePassword: boolean
  permissions: string[]
  lastLoginAt: string | null
  /** An app lock PIN is set, so the site asks for it each time it is opened. */
  appPinEnabled: boolean
}

export interface AuthResult {
  user: SessionUser
  accessToken: string
  refreshToken: string
  refreshTokenExpiresAt: string
  /** The session is waiting for the app lock PIN. */
  appLocked: boolean
}

export interface OrganizationProfile {
  id: string
  name: string
  legalName: string | null
  code: string
  email: string | null
  phone: string | null
  website: string | null
  addressLine1: string | null
  city: string | null
  state: string | null
  pincode: string | null
  pfNumber: string | null
  esiNumber: string | null
  labourIdentificationNumber: string | null
  /** The logo key is never sent; it is fetched from /organization/logo. */
  hasLogo: boolean
  /** Doubles as the client's cache key for the logo. */
  logoUpdatedAt: string | null
  themeColor: string
  currencyCode: string
  timezone: string
}

export interface Department {
  id: string
  name: string
  code: string
  description: string | null
  parentDepartmentId: string | null
  headEmployeeId: string | null
  isActive: boolean
  employeeCount?: number
}

export interface Designation {
  id: string
  name: string
  code: string
  description: string | null
  /** The department the section is in. */
  departmentId: string | null
  departmentName: string | null
  level: number | null
  isActive: boolean
  employeeCount?: number
}

export interface Location {
  id: string
  name: string
  code: string
  /** The section the location is in; the section is in a department. */
  sectionId: string | null
  sectionName: string | null
  departmentId: string | null
  departmentName: string | null
  city: string | null
  state: string | null
  isActive: boolean
  employeeCount?: number
}

export interface Plant {
  id: string
  name: string
  code: string
  addressLine1: string | null
  city: string | null
  state: string | null
  description: string | null
  isActive: boolean
  employeeCount?: number
}

export interface EmployeeSummary {
  id: string
  employeeCode: string
  firstName: string
  middleName: string | null
  lastName: string | null
  fullName: string
  workEmail: string | null
  personalEmail: string | null
  mobileNumber: string | null
  departmentId: string | null
  departmentName: string | null
  designationId: string | null
  designationName: string | null
  locationId: string | null
  locationName: string | null
  supervisorId: string | null
  supervisorName: string | null
  isSupervisor: boolean
  /** For a supervisor: the manager who oversees them. */
  managerId: string | null
  managerName: string | null
  isManager: boolean
  employmentType: EmploymentType
  employmentStatus: EmploymentStatus
  salaryBasis: SalaryBasis
  employeeTypeId: string
  employeeTypeName: string | null
  employeeTypeCode: string | null
  plant: PlantType | null
  /** The plant's name, for display; `plant` holds its code. */
  plantName: string | null
  categoryId: string | null
  categoryName: string | null
  overtimeRateOverride: number | null
  joiningDate: string
  exitDate: string | null
  userId: string | null
  userEmail: string | null
  userRole: RoleKey | null
  userStatus: string | null
  profileCompletionPercent?: number
}

export interface ProfileCompletionSection {
  section: string
  label: string
  complete: boolean
  verificationStatus: VerificationStatus | null
}

export interface ProfileCompletion {
  sections: ProfileCompletionSection[]
  completedSections: number
  totalSections: number
  completionPercent: number
  isComplete: boolean
}

export interface EmployeeAddress {
  id: string
  addressType: 'CURRENT' | 'PERMANENT'
  addressLine1: string
  addressLine2: string | null
  city: string
  state: string
  country: string
  pincode: string
}

export interface EmergencyContact {
  id: string
  name: string
  relationship: string
  phone: string
  alternatePhone: string | null
  address: string | null
  isPrimary: boolean
}

export interface EmployeeDetail extends EmployeeSummary {
  gender: string
  dateOfBirth: string | null
  maritalStatus: string
  bloodGroup: string | null
  parentName: string | null
  skillCategory: string | null
  duties: string | null
  alternateNumber: string | null
  confirmationDate: string | null
  noticeStartDate: string | null
  exitReason: string | null
  hasPhoto: boolean
  photoUpdatedAt: string | null
  addresses: EmployeeAddress[]
  emergencyContacts: EmergencyContact[]
  profileCompletion: ProfileCompletion
}

export interface EmployeeDocument {
  id: string
  employeeId: string
  category: string
  title: string
  originalFilename: string
  mimeType: string
  fileSizeBytes: number
  verificationStatus: VerificationStatus
  verifiedAt: string | null
  rejectionReason: string | null
  createdAt: string
  downloadPath: string
}

export interface IdentityProfile {
  pan: {
    id: string
    panNumber: string | null
    panMasked: string | null
    panName: string
    verificationStatus: VerificationStatus
    rejectionReason: string | null
  } | null
  aadhaar: {
    id: string
    aadhaarNumber: string | null
    aadhaarMasked: string | null
    aadhaarLast4: string
    aadhaarName: string
    verificationStatus: VerificationStatus
    rejectionReason: string | null
  } | null
  bankAccount: {
    id: string
    accountHolderName: string
    bankName: string
    accountNumber: string | null
    accountMasked: string | null
    accountLast4: string
    ifscCode: string
    branchName: string | null
    accountType: string
    verificationStatus: VerificationStatus
    rejectionReason: string | null
  } | null
  pf: {
    id: string
    pfApplicable: boolean
    uanNumber: string | null
    pfMemberId: string | null
    pfName: string | null
    pensionApplicable: boolean
    employeeContributionPercent: number | null
    employerContributionPercent: number | null
    verificationStatus: VerificationStatus
    rejectionReason: string | null
  } | null
  esi: {
    id: string
    esiApplicable: boolean
    esiNumber: string | null
    esiName: string | null
    employeeContributionPercent: number | null
    employerContributionPercent: number | null
    verificationStatus: VerificationStatus
    rejectionReason: string | null
  } | null
  documents: EmployeeDocument[]
  sensitiveVisible: boolean
}

export interface Shift {
  id: string
  name: string
  code: string
  startTime: string | null
  endTime: string | null
  breakMinutes: number
  isNightShift: boolean
  isActive: boolean
}

export interface DailySheetEmployee {
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentId: string | null
  departmentName: string | null
  designationName: string | null
  supervisorId: string | null
  supervisorName: string | null
  attendanceId: string | null
  status: AttendanceStatus | null
  statusCode: string | null
  leaveTypeId: string | null
  leaveTypeName: string | null
  shiftId: string | null
  shiftCode: string | null
  shiftName: string | null
  remarks: string | null
  isLocked: boolean
  /** Someone marked the day (not just the calendar filling in a holiday or weekly off). */
  isMarked: boolean
  pendingChangeRequestId: string | null
  dayKind: 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY'
  holidayName: string | null
  suggestedStatus: AttendanceStatus
}

export interface DailySheet {
  date: string
  canManage: boolean
  /** Without this a day already marked cannot be changed, only asked to change. */
  canChangeMarked: boolean
  summary: {
    total: number
    marked: number
    unmarked: number
    present: number
    absent: number
    onLeave: number
    halfDay: number
    holiday: number
    weeklyOff: number
  }
  employees: DailySheetEmployee[]
}

export type AttendanceImportFormat = 'MUSTER' | 'DAILY_PRESENT'
export type AttendanceImportConflictMode = 'OVERRIDE' | 'KEEP'

export interface AttendanceImportPreview {
  fileName: string
  format: AttendanceImportFormat
  sheetFrom: string
  sheetTo: string
  sheetDates: number
  peopleInSheet: number
  selectedFrom: string
  selectedTo: string
  /** ALL for an admin, TEAM for a supervisor (only their own reports are touched). */
  scope: 'ALL' | 'TEAM'
  summary: {
    create: number
    conflicts: number
    unchanged: number
    notEmployed: number
    locked: number
    protectedLeave: number
    /** Days already marked that only an administrator may change. */
    alreadyMarked: number
    unrecognisedCodes: number
    /** Absent marks on a paid holiday or weekly off, recorded as that day off. */
    absentAsDayOff: number
  }
  byDate: { date: string; create: number; conflict: number; unchanged: number }[]
  conflicts: {
    employeeCode: string
    employeeName: string
    date: string
    currentStatus: AttendanceStatus
    sheetStatus: AttendanceStatus
  }[]
  /** Every day the import leaves alone, one row each, with its reason. */
  skippedRecords: { total: number; items: AttendanceImportSkippedRecord[] }
  unknownEmployees: { total: number; items: { personId: string; name: string }[] }
  outOfScope: { total: number; items: { personId: string; name: string }[] }
  duplicates: number
}

export type AttendanceImportSkipReason = 'notEmployed' | 'locked' | 'protectedLeave' | 'alreadyMarked' | 'unrecognisedCode'

export interface AttendanceImportSkippedRecord {
  reason: AttendanceImportSkipReason
  employeeCode: string
  employeeName: string
  date: string
  /** What the sheet says for the day; for an unrecognised code, the raw code. */
  sheetValue: string
  currentStatus: AttendanceStatus | null
  joiningDate: string | null
  exitDate: string | null
}

export interface AttendanceImportResult {
  created: number
  overridden: number
  keptExisting: number
  unchanged: number
  skipped: {
    notEmployed: number
    locked: number
    protectedLeave: number
    alreadyMarked: number
    unrecognisedCodes: number
    unknownEmployees: number
    outOfScope: number
  }
  from: string
  to: string
}

export interface MonthlyCalendarDay {
  date: string
  status: AttendanceStatus | null
  statusCode: string | null
  isMarked: boolean
  isEmployed: boolean
  dayKind: 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY'
  holidayName: string | null
  leaveTypeId: string | null
  remarks: string | null
  isLocked: boolean
}

export interface MonthlyCalendar {
  employee: { id: string; employeeCode: string; name: string }
  year: number
  month: number
  monthLabel: string
  from: string
  to: string
  workingDays: number
  counts: {
    present: number
    absent: number
    onLeave: number
    halfDayLeave: number
    holiday: number
    weeklyOff: number
    unmarked: number
  }
  days: MonthlyCalendarDay[]
}

/** A day's status on the attendance calendar; UNMARKED is a working day nobody marked yet. */
export type CalendarStatus = AttendanceStatus | 'UNMARKED'

export interface AttendanceCalendarDay {
  date: string
  holidayName: string | null
  counts: {
    present: number
    absent: number
    onLeave: number
    halfDay: number
    holiday: number
    weeklyOff: number
    unmarked: number
    employed: number
  }
  /** Index-aligned with `AttendanceCalendar.employees`; null when not employed that day. */
  statuses: (CalendarStatus | null)[]
  /** Single-employee view only: the day's attendance record, or null when nothing was marked. */
  record?: {
    id: string
    status: AttendanceStatus
    leaveTypeId: string | null
    remarks: string | null
    source: string
    fromLeaveRequest: boolean
    isLocked: boolean
    isMarked: boolean
  } | null
  /** Single-employee view only: a change to this day waiting for an administrator. */
  pendingChange?: { id: string; requestedStatus: AttendanceStatus; reason: string } | null
}

export interface AttendanceCalendar {
  from: string
  to: string
  /** The viewer may mark attendance (the server still checks scope on save). */
  canEdit: boolean
  /** The viewer may also change a day already marked; otherwise they ask for the change. */
  canChangeMarked: boolean
  employees: {
    id: string
    employeeCode: string
    name: string
    departmentName: string | null
    designationName: string | null
    supervisorName: string | null
  }[]
  days: AttendanceCalendarDay[]
}

export type AttendanceChangeRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export interface AttendanceChangeRequest {
  id: string
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  attendanceDate: string
  /** The day when the request was raised. */
  currentStatus: AttendanceStatus | null
  /** The day now. */
  liveStatus: AttendanceStatus | null
  requestedStatus: AttendanceStatus
  requestedLeaveTypeId: string | null
  requestedLeaveTypeName: string | null
  reason: string
  status: AttendanceChangeRequestStatus
  requestedByName: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  reviewNote: string | null
  createdAt: string
  canReview: boolean
  canCancel: boolean
}

export interface LeaveType {
  id: string
  name: string
  code: string
  description: string | null
  annualLimit: number | null
  isPaid: boolean
  requiresApproval: boolean
  allowHalfDay: boolean
  excludeWeeklyOff: boolean
  excludeHolidays: boolean
  sandwichHolidays: boolean
  maxConsecutiveDays: number | null
  requiresAttachment: boolean
  isActive: boolean
}

export interface LeaveBalance {
  id: string
  leaveTypeId: string
  leaveTypeName: string | null
  leaveTypeCode: string | null
  isPaid: boolean | null
  year: number
  entitled: number
  used: number
  pending: number
  available: number
}

export interface LeaveRequest {
  id: string
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  leaveTypeId: string
  leaveTypeName: string
  leaveTypeCode: string
  isPaid: boolean
  fromDate: string
  toDate: string
  dayPortion: 'FULL_DAY' | 'HALF_DAY'
  totalDays: number
  reason: string
  status: LeaveRequestStatus
  attachmentId: string | null
  decidedByName: string | null
  decidedAt: string | null
  decisionComment: string | null
  createdAt: string
  approvals?: { id: string; action: string; comment: string | null; created_at: string; approver_name: string | null }[]
}

export interface Holiday {
  id: string
  calendarId: string | null
  calendarName: string | null
  name: string
  holidayDate: string
  description: string | null
  isOptional: boolean
  isPaid: boolean
  /** Working this holiday earns one extra day's pay on top of the paid holiday. */
  extraPayIfWorked: boolean
}

export interface WeeklyOffRule {
  id: string
  name: string
  description: string | null
  departmentId: string | null
  locationId: string | null
  effectiveFrom: string
  effectiveTo: string | null
  priority: number
  isActive: boolean
  days: { weekday: string; occurrences: number[] | null; includeLast: boolean; isHalfDay: boolean }[]
}

export interface OvertimeEntry {
  id: string
  employeeId: string
  employeeCode?: string
  employeeName?: string
  departmentName?: string | null
  workDate: string
  hours: number
  remarks: string | null
  rateBasis: OvertimeRateBasis
  /** The n in "one day's salary / n", for DAY_SALARY. */
  dayDivisor: number | null
  /** Rupees per hour, for CUSTOM. */
  ratePerHour: number | null
  overtimeHandling?: OvertimeHandling
  isLocked: boolean
  /** Supply overtime whose paid off has been given a date: it can no longer be deleted. */
  paidOffScheduled?: boolean
  updatedAt: string
}

/** What an overtime hour is paid at: one day's salary / n hours, or a custom amount. */
export type OvertimeRateBasis = 'DAY_SALARY' | 'CUSTOM'

/** How an employee's overtime is handled, and the rate a new entry for them starts at. */
export interface OvertimeEmployeeSettings {
  overtimeHandling: OvertimeHandling
  rateBasis: OvertimeRateBasis
  dayDivisor: number | null
  ratePerHour: number | null
  /** One day's salary on the entry's date; null when no salary structure is assigned. */
  daySalary: number | null
}

/** A Supply employee's week of overtime, the paid offs it earns, and their paid-off balance. */
export interface OvertimeWeekSummary {
  weekStart: string
  weekEnd: string
  totalHours: number
  paidOffsEarned: number
  balance: { earned: number; scheduled: number; available: number }
  warnings: string[]
}

/** One day for one employee, as the paid-off date picker shows it. */
export interface PaidOffDay {
  date: string
  /** The employee's calendar for the day, paid offs and other extra offs included. */
  kind: 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY'
  /** For a weekly off, what made it one. */
  offSource: 'WEEKLY' | 'EXTRA' | 'OVERTIME' | 'PAID_OFF' | null
  isHalfWeeklyOff: boolean
  holidayName: string | null
  attendance: AttendanceStatus | null
  /** A leave request covering the day, approved or still waiting for a decision. */
  leave: { typeName: string; status: 'APPROVED' | 'PENDING'; halfDay: boolean } | null
  employed: boolean
  /** The payroll month holding the day is approved or locked. */
  payrollClosed: boolean
  paidOffId: string | null
  /** A paid off can be scheduled on it; when not, `reason` says why. */
  selectable: boolean
  reason: string | null
}

/** GET /overtime/paid-offs/calendar */
export interface PaidOffCalendar {
  employeeId: string
  employeeName: string
  employeeCode: string
  available: number
  days: PaidOffDay[]
}

/** GET /overtime/paid-offs - one Supply employee's paid offs. */
export interface PaidOffEmployee {
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  earned: number
  /** Overtime turned into unpaid extra weekly offs before paid offs; used up all the same. */
  convertedBefore: number
  available: number
  /** Paid offs given a date. A locked one is in an approved payroll and can no longer be removed. */
  scheduled: { id: string; date: string; locked: boolean }[]
  /** The overtime behind the paid offs, latest first. Each can be deleted until its paid off is scheduled. */
  overtime: { id: string; date: string; hours: number; locked: boolean; paidOffScheduled: boolean }[]
}

export interface WeeklyOffCalendarDay {
  date: string
  weekday: string
  isWeeklyOff: boolean
}

export interface WeeklyOffCalendarEmployee {
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentId: string | null
  departmentName: string | null
  supervisorId: string | null
  supervisorName: string | null
  days: WeeklyOffCalendarDay[]
}

export interface WeeklyOffCalendar {
  weekStart: string
  dates: string[]
  employees: WeeklyOffCalendarEmployee[]
}

export interface SalaryComponent {
  id: string
  name: string
  code: string
  isActive: boolean
  /** False leaves the component out of the extra day earned by working a holiday. */
  holidayExtraPay: boolean
}

/** An employee with the salary assignment in force on the date asked about. */
export interface EmployeeSalaryAssignment {
  employeeId: string
  employeeCode: string
  employeeName: string
  employmentStatus: string
  departmentId: string | null
  departmentName: string | null
  designationId: string | null
  designationName: string | null
  locationId: string | null
  employeeTypeId: string | null
  assignment: {
    id: string
    salaryStructureId: string
    structureName: string | null
    salaryBasis: SalaryBasis | null
    effectiveFrom: string
    effectiveTo: string | null
    overrideAmount: number | null
  } | null
}

/**
 * What an assignment does to an employee: REPLACE changes the assignment that
 * already starts on the date, SPLIT ends the one in force the day before, NEW
 * starts a period where there was none, UNCHANGED means they already have it.
 */
export type AssignmentAction = 'NEW' | 'REPLACE' | 'SPLIT' | 'UNCHANGED'

export interface AssignmentPreview {
  structure: { id: string; name: string; salaryBasis: SalaryBasis }
  effectiveFrom: string
  overrideAmount: number | null
  employees: {
    employeeId: string
    employeeCode: string
    employeeName: string
    action: AssignmentAction
    /** The new assignment's last day; null while ongoing. */
    effectiveTo: string | null
    current: { structureName: string | null; effectiveFrom: string; effectiveTo: string | null; overrideAmount: number | null } | null
    /** For a split: the day the current assignment now ends. */
    currentEndsOn: string | null
  }[]
  payroll: {
    toRecalculate: { year: number; month: number; status: string }[]
    approved: { year: number; month: number; status: string }[]
  }
}

/**
 * One period of a structure's PF and ESI settings, in force from
 * `effectiveFrom` until `effectiveTo`.
 */
export interface StatutoryRatePeriod {
  id: string
  /** Null for the first period, which covers every date before the next one. */
  effectiveFrom: string | null
  /** The last day in force; null while no later period has started. */
  effectiveTo: string | null
  pfEmployeeRate: number
  pfEmployerRate: number
  pfWageCeiling: number
  pfEpsRate: number
  esiEmployeeRate: number
  esiEmployerRate: number
  esiWageLimit: number
}

export interface SalaryStructure {
  id: string
  name: string
  code: string
  description: string | null
  salaryBasis: SalaryBasis
  currencyCode: string
  isActive: boolean
  /** PF and ESI periods, oldest first. */
  statutoryRates: StatutoryRatePeriod[]
  /** The PF and ESI period in force today. */
  currentStatutoryRate: StatutoryRatePeriod | null
  components: {
    id: string
    salaryComponentId: string
    name: string
    code: string
    componentType: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION'
    calculationType: 'FIXED' | 'PERCENTAGE'
    amount: number
    percentage: number
    displayOrder: number
  }[]
  summary: {
    fixedGross: number
    fixedDeductions: number
    fixedNet: number
    hasPercentageComponents: boolean
  }
}

export interface SalaryAssignment {
  id: string
  employeeId: string
  salaryStructureId: string
  structureName: string | null
  structureCode: string | null
  salaryBasis: SalaryBasis | null
  effectiveFrom: string
  effectiveTo: string | null
  status: string
  overrideAmount: number | null
  notes: string | null
  createdAt: string
}

export interface SalaryHistory {
  assignments: SalaryAssignment[]
  current: SalaryAssignment | null
  currentStructure: SalaryStructure | null
}

export interface PayrollRun {
  id: string
  year: number
  month: number
  monthLabel: string
  name: string | null
  status: PayrollRunStatus
  periodStart: string
  periodEnd: string
  totalEmployees: number
  totalGross: number
  totalDeductions: number
  /** Overtime, added to net pay outside gross. */
  totalOvertime: number
  /** Other Credits, added to net pay outside gross. */
  totalCredits: number
  totalNet: number
  totalPaid: number
  totalPending: number
  notes: string | null
  createdByName: string | null
  approvedByName: string | null
  createdAt: string
  calculatedAt: string | null
  approvedAt: string | null
  lockedAt: string | null
  isEditable: boolean
  isLocked: boolean
  /** Whether the run's PF / ESI challans cover what is due; null when nothing is due. */
  pfPaymentStatus: 'PAID' | 'PARTIALLY_PAID' | 'PENDING' | null
  esiPaymentStatus: 'PAID' | 'PARTIALLY_PAID' | 'PENDING' | null
}

/** A run's PF and ESI: what is due, and the challans that paid it. */
export interface StatutoryPayments {
  runId: string
  monthLabel: string
  /** Challans can be recorded only against an approved or locked run. */
  isPayable: boolean
  schemes: StatutoryScheme[]
}

export interface StatutoryScheme {
  scheme: 'PF' | 'ESI'
  label: string
  employees: number
  employeeShare: number
  employerShare: number
  totalDue: number
  /** The challans' total. */
  totalPaid: number
  /** What is still to pay, never below zero. */
  balance: number
  status: 'PAID' | 'PARTIALLY_PAID' | 'PENDING' | 'NOT_DUE'
  challans: StatutoryChallan[]
}

export interface StatutoryChallan {
  id: string
  amount: number
  paidOn: string
  challanNumber: string | null
  notes: string | null
  proofFilename: string
  uploadedByName: string | null
  createdAt: string
}

export interface PayrollAttendance {
  calendarDays: number
  workingDays: number
  presentDays: number
  absentDays: number
  leaveDays: number
  paidLeaveDays: number
  unpaidLeaveDays: number
  halfDayLeaveDays: number
  holidayDays: number
  weeklyOffDays: number
  /** Paid offs earned with overtime: days off that are paid. */
  paidOffDays: number
  unmarkedDays: number
  paidDays: number
  payableDaysBasis: number
}

export interface PayrollStructurePart {
  from: string
  to: string
  structureId: string | null
  structureName: string | null
  salaryBasis: SalaryBasis
  /** Days of the part the employee was employed. */
  days: number
  paidDays: number
  /** The structure's earnings for the part, before holiday work pay. */
  earnings: number
}

export interface PayrollItem {
  id: string
  payrollRunId: string
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  designationName: string | null
  supervisorName: string | null
  salaryBasis: SalaryBasis
  salaryStructureName: string | null
  /**
   * Which salary structure paid which days of the period: two or more parts
   * when the employee's salary changed inside it, one otherwise, none on an
   * item calculated before this was recorded.
   */
  structureParts: PayrollStructurePart[]
  attendance: PayrollAttendance
  grossEarnings: number
  totalDeductions: number
  /**
   * Overtime, added to net pay outside gross. 0 on an item calculated before
   * overtime moved out of gross, whose overtime is an earning instead.
   */
  totalOvertime: number
  /** Other Credits, added to net pay outside gross. */
  totalCredits: number
  employerContributions: number
  pfWage: number
  pfWageCeiling: number
  esiWage: number
  netSalary: number
  paidAmount: number
  pendingAmount: number
  paymentStatus: PaymentStatus
  remarks: string | null
  runStatus: PayrollRunStatus | null
  runYear: number | null
  runMonth: number | null
  /** The run's dates; present on an item read on its own or in a payroll history, not on a run's item list. */
  runPeriodStart?: string | null
  runPeriodEnd?: string | null
  /** PF/ESI split, present only on a run's item list. */
  contributions?: {
    pfEmployee: number
    esiEmployee: number
    /** Deductions other than PF and ESI (advances, fines, ...). */
    otherDeductions: number
    pfEmployerEpf: number
    pfEmployerEps: number
    /** EPF + EPS. */
    pfEmployer: number
    esiEmployer: number
  }
}

export interface PayrollComponent {
  id: string
  code: string
  name: string
  componentType: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION' | 'CREDIT'
  calculationType: 'FIXED' | 'PERCENTAGE'
  source: string
  fullAmount: number
  amount: number
  percentage: number | null
  taxable: boolean
  displayOrder: number
  notes: string | null
}

export interface PayrollItemDetail extends PayrollItem {
  components: PayrollComponent[]
  earnings: PayrollComponent[]
  deductions: PayrollComponent[]
  /** Other Credits: added to net pay after the deductions, not part of gross. */
  credits: PayrollComponent[]
  /** Named distinctly from the numeric total on PayrollItem. */
  employerContributionComponents: PayrollComponent[]
}

export interface PaymentTransaction {
  id: string
  payrollItemId: string
  paymentDate: string
  amount: number
  paymentMethod: PaymentMethod
  referenceNumber: string | null
  notes: string | null
  isReversed: boolean
  reversedAt: string | null
  reversalReason: string | null
  /** The storage key is never sent; the file is fetched from /payments/:id/proof. */
  hasProof: boolean
  proofFilename: string | null
  proofUploadedAt: string | null
  createdByName: string | null
  createdAt: string
}

export interface PaymentLedger {
  payrollItemId: string
  employeeCode: string
  employeeName: string
  netSalary: number
  paidAmount: number
  pendingAmount: number
  paymentStatus: PaymentStatus
  payments: PaymentTransaction[]
}

export interface Payslip {
  id: string
  payrollItemId: string
  year: number
  month: number
  monthLabel: string
  netSalary: number
  paymentStatus: PaymentStatus
  fileSizeBytes: number
  generatedAt: string
  downloadPath: string
}

/** How something paid outside salary (a bonus, a PL Wages credit) was paid. */
export interface Payout {
  paidOn: string | null
  paymentMethod: string | null
  referenceNumber: string | null
  paymentNotes: string | null
  hasProof: boolean
  proofFilename: string | null
}

export interface Bonus extends Payout {
  id: string
  employeeId: string
  employeeCode: string | null
  employeeName: string | null
  departmentName: string | null
  bonusName: string
  amount: number
  bonusDate: string
  /** The month the bonus belongs to. It is paid separately, not through payroll. */
  payrollYear: number
  payrollMonth: number
  reason: string | null
  status: 'PENDING' | 'APPROVED' | 'PAID' | 'CANCELLED'
  wagePercentage: number | null
  wageBase: number | null
  manDays: number | null
  wagePeriodFrom: string | null
  wagePeriodTo: string | null
}

export interface PayrollAdjustment {
  id: string
  employeeId: string
  employeeCode: string | null
  employeeName: string | null
  adjustmentType: string
  componentCode: string
  componentName: string
  componentType: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION' | 'CREDIT'
  amount: number
  applyYear: number
  applyMonth: number
  reason: string
  appliedAt: string | null
  /** The apply month's payroll run status; null when no run exists. It can be removed until that run is approved. */
  runStatus: PayrollRunStatus | null
}

/** DELETE /payroll/adjustments/:id - the calculated run that removing it sent back to draft, if any. */
export interface AdjustmentRemoved {
  runReturnedToDraft: { id: string; year: number; month: number } | null
}

export interface LwfContribution {
  id: string
  employeeId: string
  employeeCode: string | null
  employeeName: string | null
  departmentName: string | null
  contributionYear: number
  employeeAmount: number
  employerAmount: number
  totalAmount: number
  payrollYear: number
  payrollMonth: number
  /** Whether payroll took the employee's share; null until that month is calculated. */
  deducted: boolean | null
  status: 'PENDING' | 'PAID'
  paidOn: string | null
  referenceNumber: string | null
  hasProof: boolean
  proofFilename: string | null
}

export interface PlWagesCredit extends Payout {
  id: string
  employeeId: string
  employeeCode: string | null
  employeeName: string | null
  departmentName: string | null
  creditYear: number
  qualifyingMonths: number
  totalDaysWorked: number
  eligibleDays: number
  dailyWageRate: number
  creditAmount: number
  status: 'NOT_ELIGIBLE' | 'PENDING' | 'APPROVED' | 'PAID'
  /** Set only on a credit paid through salary, before PL Wages were paid separately. */
  payrollYear: number | null
  payrollMonth: number | null
}

export interface NotificationItem {
  id: string
  type: string
  title: string
  body: string
  link: string | null
  metadata: Record<string, unknown>
  isRead: boolean
  readAt: string | null
  createdAt: string
}

export interface AuditLogEntry {
  id: string
  action: string
  entityType: string
  entityId: string | null
  oldValues: unknown
  newValues: unknown
  ipAddress: string | null
  userName: string | null
  userEmail: string | null
  createdAt: string
}

export interface ReportColumn {
  key: string
  label: string
  /** A flag is 1 or 0 on a row (Yes or blank); its total is a count. */
  format: 'flag' | 'text' | 'number' | 'currency' | 'amount' | 'date' | 'days' | 'percent'
  total?: boolean
}

export interface OrganizationDocument {
  id: string
  title: string
  note: string | null
  originalFilename: string
  mimeType: string
  fileSizeBytes: number
  uploadedByName: string | null
  createdAt: string
}

export interface ReportDescriptor {
  key: string
  name: string
  description: string
  category: string
  columns: ReportColumn[]
  filters: string[]
  requiredFilters: string[]
}

export interface SuperAdminDashboard {
  role: 'SUPER_ADMIN'
  date: string
  headcount: { totalEmployees: number; activeEmployees: number; supervisors: number; onNotice: number }
  attendanceToday: { present: number; absent: number; onLeave: number; halfDay: number; holiday: number; weeklyOff: number }
  pendingLeaveRequests: number
  documents: { pendingVerification: number; employeesWithIncompleteProfiles: number }
  currentPayroll: {
    id: string
    year: number
    month: number
    monthLabel: string
    status: PayrollRunStatus
    totalEmployees: number
    grossSalary: number
    netSalary: number
    paid: number
    pending: number
    byPaymentStatus: Record<string, { count: number; amount: number }>
  } | null
  recentPayrollRuns: {
    id: string
    year: number
    month: number
    monthLabel: string
    status: PayrollRunStatus
    netSalary: number
    paid: number
    pending: number
  }[]
}

export interface SupervisorDashboard {
  /** A manager gets the same team dashboard, over their supervisors' teams too. */
  role: 'SUPERVISOR' | 'MANAGER'
  date: string
  team: { totalEmployees: number; activeEmployees: number }
  attendanceToday: { present: number; absent: number; onLeave: number; halfDay: number; holiday: number; weeklyOff: number }
  pendingLeaveRequests: number
  teamMembers: {
    id: string
    employeeCode: string
    name: string
    designationName: string | null
    todayStatus: AttendanceStatus | null
  }[]
  /** The supervisors assigned to a manager; empty for a supervisor. */
  supervisors: { id: string; employeeCode: string; name: string; teamSize: number }[]
}

export interface EmployeeDashboard {
  role: 'EMPLOYEE'
  date: string
  todayStatus: AttendanceStatus | null
  currentMonth: {
    year: number
    month: number
    monthLabel: string
    present: number
    absent: number
    onLeave: number
    halfDay: number
    holiday: number
    weeklyOff: number
  }
  leaveBalances: { leaveTypeName: string; entitled: number; used: number; pending: number; available: number }[]
  pendingLeaveRequests: number
  latestPayroll: {
    payrollItemId: string
    year: number
    month: number
    monthLabel: string
    netSalary: number
    paidAmount: number
    pendingAmount: number
    paymentStatus: PaymentStatus
  } | null
  latestPayslip: {
    id: string
    year: number
    month: number
    monthLabel: string
    generatedAt: string
    downloadPath: string
  } | null
  profileCompletion: ProfileCompletion
  unreadNotifications: number
}

export type DashboardData = SuperAdminDashboard | SupervisorDashboard | EmployeeDashboard

export type ResignationStatus =
  | 'PENDING_SUPERVISOR'
  | 'PENDING_MANAGER'
  | 'PENDING_ADMIN'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN'

export type ResignationStage = 'SUPERVISOR' | 'MANAGER' | 'ADMIN'

export interface ResignationStep {
  key: 'RECORDED' | ResignationStage
  label: string
  /** Who acts at this step: a person's name, or "Administrator". */
  assignee: string | null
  state: 'DONE' | 'CURRENT' | 'WAITING' | 'SKIPPED' | 'REJECTED' | 'CANCELLED'
  actorName: string | null
  at: string | null
  comment: string | null
}

export interface Resignation {
  id: string
  employeeId: string
  employeeCode: string
  employeeName: string
  departmentName: string | null
  joiningDate: string
  letterDate: string
  requestedLastDay: string | null
  /** As the verifiers set them; written to the employee on approval. */
  noticeStartDate: string | null
  exitDate: string | null
  reason: string | null
  hasLetter: boolean
  letterFileName: string | null
  /** The employee document the letter was uploaded as, when it started from Documents. */
  documentId: string | null
  status: ResignationStatus
  stage: ResignationStage | null
  supervisorName: string | null
  managerName: string | null
  createdByName: string | null
  createdAt: string
  updatedAt: string
  steps: ResignationStep[]
  history: {
    action: string
    stage: ResignationStage | null
    comment: string | null
    /** Date changes made with this event, old and new. */
    changes: Partial<Record<'noticeStartDate' | 'exitDate', { from: string | null; to: string | null }>>
    actorName: string | null
    at: string
  }[]
  /** Only whoever holds the current step may change the dates or decide. */
  canEditDates: boolean
  canVerify: boolean
  canApprove: boolean
  canReject: boolean
  canWithdraw: boolean
  isOwn: boolean
  canDownloadCertificates: boolean
}
