import { ApiError } from '../../utils/api-error.js'
import { withTransaction } from '../../database/tx.js'
import { pool, queryOne, queryRows, type Queryable } from '../../database/pool.js'
import { buildStorageKey, sanitiseFilename, sniffContentType } from '../../utils/files.js'
import { todayIso, type IsoDate } from '../../utils/dates.js'
import { logger } from '../../utils/logger.js'
import { recordAudit, type AuditContext } from '../audit/audit.service.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { storage } from '../documents/storage.service.js'
import { assertCanManageEmployee, assertEmployeeInScope, resolveScope, scopeClause } from '../employees/employee-access.js'
import { updateEmployee } from '../employees/employees.service.js'
import { notifyRole, notifyUser, notifyUserForEmployee } from '../notifications/notifications.service.js'
import type { AuthContext } from '../../types/express.js'

/**
 * Resignation letters.
 *
 * Staff record a letter for an employee. It then passes through three steps,
 * strictly in order:
 *
 *   1. The employee's supervisor sets the notice start date and the exit date
 *      (last working day) and verifies the letter, or rejects it.
 *   2. Their manager may change those dates, then verifies or rejects.
 *   3. An administrator may change them again, then approves or rejects.
 *
 * Only whoever holds the current step can change the dates or decide; once
 * they have acted the letter is read-only to them. Every change of a date is
 * written to the history with its old and new value. Who verifies is fixed
 * when the letter is recorded; a step whose person is missing, or has no
 * active login to act with, is skipped and the skip is written to the history.
 *
 * Approval writes the dates to the employee (On notice, or Resigned when the
 * exit date has passed), and from then on the employee can download their No
 * Objection Certificate and Experience Certificate themselves.
 */

export type ResignationStatus =
  | 'PENDING_SUPERVISOR'
  | 'PENDING_MANAGER'
  | 'PENDING_ADMIN'
  | 'APPROVED'
  | 'REJECTED'
  | 'WITHDRAWN'

type Stage = 'SUPERVISOR' | 'MANAGER' | 'ADMIN'

const OPEN_STATUSES: ResignationStatus[] = ['PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN']

const STAGE_OF: Partial<Record<ResignationStatus, Stage>> = {
  PENDING_SUPERVISOR: 'SUPERVISOR',
  PENDING_MANAGER: 'MANAGER',
  PENDING_ADMIN: 'ADMIN',
}

/** The events that settle a step, as opposed to a date change made along the way. */
const DECISIVE_ACTIONS = new Set(['SUPERVISOR_VERIFIED', 'MANAGER_VERIFIED', 'APPROVED', 'REJECTED', 'STEP_SKIPPED'])

interface ResignationRow {
  id: string
  organization_id: string
  employee_id: string
  employee_code: string
  employee_name: string
  employee_user_id: string | null
  employee_joining_date: IsoDate
  department_name: string | null
  letter_date: IsoDate
  requested_last_day: IsoDate | null
  notice_start_date: IsoDate | null
  exit_date: IsoDate | null
  reason: string | null
  letter_storage_key: string | null
  letter_mime_type: string | null
  letter_file_name: string | null
  /** The employee document the letter was uploaded as, when it started from Documents. */
  document_id: string | null
  supervisor_id: string | null
  supervisor_name: string | null
  manager_id: string | null
  manager_name: string | null
  status: ResignationStatus
  created_by: string | null
  created_by_name: string | null
  created_at: Date
  updated_at: Date
}

type DateField = 'noticeStartDate' | 'exitDate'
type DateChanges = Partial<Record<DateField, { from: IsoDate | null; to: IsoDate | null }>>

interface EventRow {
  id: string
  resignation_id: string
  action: string
  stage: Stage | null
  comment: string | null
  changes: DateChanges
  actor_name: string | null
  created_at: Date
}

const SELECT = `
  SELECT r.*,
         e.employee_code,
         trim(e.first_name || ' ' || coalesce(e.last_name, '')) AS employee_name,
         e.user_id AS employee_user_id,
         e.joining_date AS employee_joining_date,
         d.name AS department_name,
         CASE WHEN s.id IS NULL THEN NULL ELSE trim(s.first_name || ' ' || coalesce(s.last_name, '')) END AS supervisor_name,
         CASE WHEN m.id IS NULL THEN NULL ELSE trim(m.first_name || ' ' || coalesce(m.last_name, '')) END AS manager_name,
         u.full_name AS created_by_name
    FROM resignations r
    JOIN employees e ON e.id = r.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN employees s ON s.id = r.supervisor_id
    LEFT JOIN employees m ON m.id = r.manager_id
    LEFT JOIN users u ON u.id = r.created_by`

async function findResignation(id: string, organizationId: string, db: Queryable = pool): Promise<ResignationRow | null> {
  return queryOne<ResignationRow>(db, `${SELECT} WHERE r.id = $1 AND r.organization_id = $2`, [id, organizationId])
}

async function loadEvents(ids: string[], db: Queryable = pool): Promise<Map<string, EventRow[]>> {
  const byId = new Map<string, EventRow[]>()
  if (ids.length === 0) return byId
  const rows = await queryRows<EventRow>(
    db,
    `SELECT id, resignation_id, action, stage, comment, changes, actor_name, created_at
       FROM resignation_events WHERE resignation_id = ANY($1::uuid[]) ORDER BY seq ASC`,
    [ids],
  )
  for (const row of rows) {
    const list = byId.get(row.resignation_id) ?? []
    list.push(row)
    byId.set(row.resignation_id, list)
  }
  return byId
}

async function addEvent(
  tx: Queryable,
  resignationId: string,
  event: {
    action: string
    stage: Stage | null
    comment?: string | null
    changes?: DateChanges
    actorUserId?: string | null
    actorName?: string | null
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO resignation_events (resignation_id, action, stage, comment, changes, actor_user_id, actor_name)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    [
      resignationId,
      event.action,
      event.stage,
      event.comment ?? null,
      JSON.stringify(event.changes ?? {}),
      event.actorUserId ?? null,
      event.actorName ?? null,
    ],
  )
}

// ---------------------------------------------------------------------------
// Presentation: the tracker the dashboard draws
// ---------------------------------------------------------------------------

type StepState = 'DONE' | 'CURRENT' | 'WAITING' | 'SKIPPED' | 'REJECTED' | 'CANCELLED'

interface Step {
  key: 'RECORDED' | Stage
  label: string
  /** Who acts at this step: a name, or "Administrator". */
  assignee: string | null
  state: StepState
  actorName: string | null
  at: Date | null
  comment: string | null
}

const STAGE_ORDER: Stage[] = ['SUPERVISOR', 'MANAGER', 'ADMIN']
const STAGE_LABEL: Record<Stage, string> = {
  SUPERVISOR: 'Supervisor verification',
  MANAGER: 'Manager verification',
  ADMIN: 'Admin approval',
}

function buildSteps(row: ResignationRow, events: EventRow[]): Step[] {
  const recorded = events.find((event) => event.action === 'RECORDED')
  const steps: Step[] = [
    {
      key: 'RECORDED',
      label: 'Letter recorded',
      assignee: null,
      state: 'DONE',
      actorName: recorded?.actor_name ?? row.created_by_name,
      at: recorded?.created_at ?? row.created_at,
      comment: null,
    },
  ]
  const current = STAGE_OF[row.status]
  const assignees: Record<Stage, string | null> = {
    SUPERVISOR: row.supervisor_name,
    MANAGER: row.manager_name,
    ADMIN: 'Administrator',
  }

  for (const stage of STAGE_ORDER) {
    const last = [...events].reverse().find((event) => event.stage === stage && DECISIVE_ACTIONS.has(event.action))
    let state: StepState
    if (last?.action === 'STEP_SKIPPED') state = 'SKIPPED'
    else if (last?.action === 'REJECTED') state = 'REJECTED'
    else if (last) state = 'DONE'
    else if (stage === current) state = 'CURRENT'
    else if (row.status === 'REJECTED' || row.status === 'WITHDRAWN') state = 'CANCELLED'
    else state = 'WAITING'

    steps.push({
      key: stage,
      label: STAGE_LABEL[stage],
      assignee: assignees[stage],
      state,
      actorName: state === 'DONE' || state === 'REJECTED' ? (last?.actor_name ?? null) : null,
      at: last?.created_at ?? null,
      comment: last?.comment ?? null,
    })
  }
  return steps
}

function canActAt(auth: AuthContext, row: ResignationRow): boolean {
  const stage = STAGE_OF[row.status]
  if (stage === 'SUPERVISOR') return auth.employeeId !== null && auth.employeeId === row.supervisor_id
  if (stage === 'MANAGER') return auth.employeeId !== null && auth.employeeId === row.manager_id
  if (stage === 'ADMIN') return auth.has(PERMISSIONS.EMPLOYEE_UPDATE) && auth.employeeId !== row.employee_id
  return false
}

/**
 * An administrator may withdraw a letter while it is open. Whoever recorded
 * it may too, but only until someone has verified it: after that it is no
 * longer theirs to take back.
 */
function canWithdraw(auth: AuthContext, row: ResignationRow, events: EventRow[]): boolean {
  if (!OPEN_STATUSES.includes(row.status)) return false
  if (auth.has(PERMISSIONS.EMPLOYEE_UPDATE) && auth.employeeId !== row.employee_id) return true
  const verified = events.some((event) => event.action.endsWith('_VERIFIED'))
  return row.created_by === auth.userId && !verified
}

function present(row: ResignationRow, events: EventRow[], auth: AuthContext) {
  const stage = STAGE_OF[row.status] ?? null
  const myTurn = canActAt(auth, row)
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeCode: row.employee_code,
    employeeName: row.employee_name,
    departmentName: row.department_name,
    joiningDate: row.employee_joining_date,
    letterDate: row.letter_date,
    requestedLastDay: row.requested_last_day,
    noticeStartDate: row.notice_start_date,
    exitDate: row.exit_date,
    reason: row.reason,
    hasLetter: row.letter_storage_key !== null,
    letterFileName: row.letter_file_name,
    documentId: row.document_id,
    status: row.status,
    stage,
    supervisorName: row.supervisor_name,
    managerName: row.manager_name,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    steps: buildSteps(row, events),
    history: events.map((event) => ({
      action: event.action,
      stage: event.stage,
      comment: event.comment,
      changes: event.changes,
      actorName: event.actor_name,
      at: event.created_at,
    })),
    /** Only whoever holds the current step may change the dates or decide; for everyone else it is read-only. */
    canEditDates: myTurn,
    canVerify: myTurn && (stage === 'SUPERVISOR' || stage === 'MANAGER'),
    canApprove: myTurn && stage === 'ADMIN',
    canReject: myTurn,
    canWithdraw: canWithdraw(auth, row, events),
    /** The employee themselves: an approved letter lets them download their certificates. */
    isOwn: auth.employeeId !== null && auth.employeeId === row.employee_id,
    canDownloadCertificates: row.status === 'APPROVED',
  }
}

async function presentAll(rows: ResignationRow[], auth: AuthContext, db: Queryable = pool) {
  const events = await loadEvents(rows.map((row) => row.id), db)
  return rows.map((row) => present(row, events.get(row.id) ?? [], auth))
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export interface DateInput {
  noticeStartDate?: IsoDate | null
  exitDate?: IsoDate | null
}

/**
 * Applies the dates the current step's holder sent, checks them against each
 * other and the employee's joining date, and returns what changed (old and new
 * value). An omitted date keeps its value.
 */
async function applyDates(tx: Queryable, row: ResignationRow, input: DateInput): Promise<DateChanges> {
  const next = {
    noticeStartDate: input.noticeStartDate === undefined ? row.notice_start_date : input.noticeStartDate,
    exitDate: input.exitDate === undefined ? row.exit_date : input.exitDate,
  }
  if (next.noticeStartDate && next.noticeStartDate < row.employee_joining_date) {
    throw ApiError.badRequest('The notice start date cannot be before the employee joined')
  }
  if (next.noticeStartDate && next.exitDate && next.exitDate < next.noticeStartDate) {
    throw ApiError.badRequest('The exit date cannot be before the notice start date')
  }

  const changes: DateChanges = {}
  if (next.noticeStartDate !== row.notice_start_date) changes.noticeStartDate = { from: row.notice_start_date, to: next.noticeStartDate }
  if (next.exitDate !== row.exit_date) changes.exitDate = { from: row.exit_date, to: next.exitDate }
  if (Object.keys(changes).length > 0) {
    await tx.query('UPDATE resignations SET notice_start_date = $2, exit_date = $3 WHERE id = $1', [
      row.id,
      next.noticeStartDate,
      next.exitDate,
    ])
    row.notice_start_date = next.noticeStartDate
    row.exit_date = next.exitDate
  }
  return changes
}

function assertDatesSet(row: ResignationRow): void {
  if (!row.notice_start_date || !row.exit_date) {
    throw ApiError.badRequest('Set the notice start date and the exit date before verifying')
  }
}

// ---------------------------------------------------------------------------
// Routing between steps
// ---------------------------------------------------------------------------

interface Verifier {
  id: string
  name: string
  hasLogin: boolean
}

async function loadVerifier(employeeId: string | null, db: Queryable): Promise<Verifier | null> {
  if (!employeeId) return null
  const row = await queryOne<{ id: string; name: string; has_login: boolean }>(
    db,
    `SELECT e.id, trim(e.first_name || ' ' || coalesce(e.last_name, '')) AS name,
            (u.id IS NOT NULL AND u.status = 'ACTIVE') AS has_login
       FROM employees e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.id = $1`,
    [employeeId],
  )
  return row ? { id: row.id, name: row.name, hasLogin: row.has_login } : null
}

/**
 * Moves an open letter on from `after` to the next step that has someone to
 * act, writing a STEP_SKIPPED event for any step passed over, and tells
 * whoever is next.
 */
async function advance(tx: Queryable, row: ResignationRow, after: 'RECORDED' | 'SUPERVISOR' | 'MANAGER'): Promise<ResignationStatus> {
  const order: ('SUPERVISOR' | 'MANAGER')[] = ['SUPERVISOR', 'MANAGER']
  const start = after === 'RECORDED' ? 0 : order.indexOf(after) + 1

  for (const stage of order.slice(start)) {
    const verifierId = stage === 'SUPERVISOR' ? row.supervisor_id : row.manager_id
    const verifier = await loadVerifier(verifierId, tx)
    if (!verifier) {
      await addEvent(tx, row.id, { action: 'STEP_SKIPPED', stage, comment: `The employee has no ${stage.toLowerCase()} assigned.` })
      continue
    }
    if (!verifier.hasLogin) {
      await addEvent(tx, row.id, { action: 'STEP_SKIPPED', stage, comment: `${verifier.name} has no active login to verify with.` })
      continue
    }
    const status: ResignationStatus = stage === 'SUPERVISOR' ? 'PENDING_SUPERVISOR' : 'PENDING_MANAGER'
    await setStatus(tx, row.id, status)
    await notifyUserForEmployee(
      verifier.id,
      {
        organizationId: row.organization_id,
        type: 'RESIGNATION_PENDING',
        title: 'Resignation to verify',
        body:
          stage === 'SUPERVISOR'
            ? `${row.employee_name} (${row.employee_code}) has resigned. As their supervisor, set the notice and exit dates and verify the letter.`
            : `The resignation of ${row.employee_name} (${row.employee_code}) was verified by their supervisor. As their manager, check the dates and verify it.`,
        link: '/',
        metadata: { resignationId: row.id },
      },
      tx,
    )
    return status
  }

  await setStatus(tx, row.id, 'PENDING_ADMIN')
  await notifyRole(
    row.organization_id,
    ['SUPER_ADMIN'],
    {
      organizationId: row.organization_id,
      type: 'RESIGNATION_PENDING',
      title: 'Resignation ready for approval',
      body: `The resignation of ${row.employee_name} (${row.employee_code}) has been verified and is waiting for your approval.`,
      link: '/',
      metadata: { resignationId: row.id },
    },
    tx,
  )
  return 'PENDING_ADMIN'
}

async function setStatus(tx: Queryable, id: string, status: ResignationStatus): Promise<void> {
  await tx.query('UPDATE resignations SET status = $2 WHERE id = $1', [id, status])
}

/** Tells whoever recorded the letter, and the employee, how it ended. */
async function notifyOutcome(tx: Queryable, row: ResignationRow, title: string, body: string, employeeBody: string) {
  const input = {
    organizationId: row.organization_id,
    type: 'RESIGNATION_DECIDED' as const,
    title,
    body,
    link: '/',
    metadata: { resignationId: row.id },
  }
  if (row.created_by) await notifyUser(row.created_by, input, tx)
  if (row.employee_user_id && row.employee_user_id !== row.created_by) {
    await notifyUser(row.employee_user_id, { ...input, body: employeeBody }, tx)
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

function viewScope(auth: AuthContext) {
  return resolveScope(auth, {
    all: PERMISSIONS.EMPLOYEE_VIEW_ALL,
    team: PERMISSIONS.EMPLOYEE_VIEW_TEAM,
    self: PERMISSIONS.EMPLOYEE_VIEW_SELF,
  })
}

export interface ResignationListQuery {
  status?: 'open' | 'closed' | 'all'
  employeeId?: string
  limit?: number
}

/**
 * Letters the caller may see: everyone's for an administrator, their team's for
 * a supervisor or manager - plus any they were named to verify - and their own
 * for an employee. Letters waiting on the caller come first.
 */
export async function listResignations(auth: AuthContext, query: ResignationListQuery) {
  const scope = viewScope(auth)
  const clause = scopeClause(auth, scope, 'e', 1)
  const params: unknown[] = [...clause.params]
  let visible = `(${clause.sql})`
  if (auth.employeeId && scope !== 'ALL') {
    params.push(auth.employeeId)
    visible = `(${visible} OR r.supervisor_id = $${params.length} OR r.manager_id = $${params.length})`
  }
  params.push(auth.organizationId)
  const conditions = [visible, `r.organization_id = $${params.length}`]

  if (query.status === 'open') conditions.push(`r.status IN ('PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN')`)
  if (query.status === 'closed') conditions.push(`r.status IN ('APPROVED', 'REJECTED', 'WITHDRAWN')`)
  if (query.employeeId) {
    params.push(query.employeeId)
    conditions.push(`r.employee_id = $${params.length}`)
  }
  params.push(Math.min(Math.max(query.limit ?? 50, 1), 200))

  const rows = await queryRows<ResignationRow>(
    pool,
    `${SELECT} WHERE ${conditions.join(' AND ')}
      ORDER BY (r.status IN ('PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN')) DESC, r.updated_at DESC
      LIMIT $${params.length}`,
    params,
  )
  const presented = await presentAll(rows, auth)
  // The caller's own pending actions first, keeping the order otherwise.
  return presented.sort((a, b) => Number(b.canReject) - Number(a.canReject))
}

async function loadVisible(auth: AuthContext, id: string, db: Queryable = pool): Promise<ResignationRow> {
  const row = await findResignation(id, auth.organizationId, db)
  if (!row) throw ApiError.notFound('Resignation')
  const named = auth.employeeId !== null && (auth.employeeId === row.supervisor_id || auth.employeeId === row.manager_id)
  if (!named) await assertEmployeeInScope(auth, row.employee_id, viewScope(auth), db)
  return row
}

export async function getResignation(auth: AuthContext, id: string) {
  const row = await loadVisible(auth, id)
  return (await presentAll([row], auth))[0]
}

export async function readLetter(auth: AuthContext, id: string) {
  const row = await loadVisible(auth, id)
  if (!row.letter_storage_key || !row.letter_mime_type) throw ApiError.notFound('Resignation letter')
  return {
    buffer: await storage.get(row.letter_storage_key),
    mimeType: row.letter_mime_type,
    filename: row.letter_file_name ?? `resignation-${row.employee_code}`,
  }
}

/** Whether the employee has an approved resignation: what unlocks their certificates. */
export async function hasApprovedResignation(employeeId: string, db: Queryable = pool): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    db,
    `SELECT id FROM resignations WHERE employee_id = $1 AND status = 'APPROVED' LIMIT 1`,
    [employeeId],
  )
  return row !== null
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface RecordResignationInput {
  employeeId: string
  letterDate: IsoDate
  requestedLastDay?: IsoDate | null
  reason?: string | null
}

interface Letter {
  key: string
  mimeType: string
  fileName: string
}

/**
 * Who may start a resignation for this employee, and whether one can start:
 * an administrator, or the employee's supervisor or manager with a team login;
 * not for someone who has already left or has a letter in progress. Returns
 * the verifiers the letter will go to.
 */
export async function assertCanStartResignation(
  auth: AuthContext,
  employeeId: string,
  letterDate: IsoDate,
  db: Queryable = pool,
): Promise<{ supervisorId: string | null; managerId: string | null }> {
  if (!auth.hasAny(PERMISSIONS.EMPLOYEE_UPDATE, PERMISSIONS.EMPLOYEE_UPDATE_TEAM)) {
    throw ApiError.forbidden(
      'Only an administrator, or the employee’s supervisor or manager, can record a resignation letter',
    )
  }
  const scope = resolveScope(auth, { all: PERMISSIONS.EMPLOYEE_UPDATE, team: PERMISSIONS.EMPLOYEE_UPDATE_TEAM })
  await assertCanManageEmployee(auth, employeeId, scope, db)

  const employee = await queryOne<{
    id: string
    joining_date: IsoDate
    employment_status: string
    supervisor_id: string | null
    manager_id: string | null
    supervisor_manager_id: string | null
  }>(
    db,
    `SELECT e.id, e.joining_date, e.employment_status::text AS employment_status,
            e.supervisor_id, e.manager_id, s.manager_id AS supervisor_manager_id
       FROM employees e LEFT JOIN employees s ON s.id = e.supervisor_id
      WHERE e.id = $1 AND e.organization_id = $2`,
    [employeeId, auth.organizationId],
  )
  if (!employee) throw ApiError.notFound('Employee')
  if (employee.employment_status === 'RESIGNED' || employee.employment_status === 'TERMINATED') {
    throw ApiError.businessRule('This employee has already left the organization')
  }
  if (letterDate < employee.joining_date) {
    throw ApiError.badRequest('The letter cannot be dated before the employee joined')
  }
  const open = await queryOne<{ id: string }>(
    db,
    `SELECT id FROM resignations
      WHERE employee_id = $1 AND status IN ('PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN')`,
    [employeeId],
  )
  if (open) throw ApiError.conflict('This employee already has a resignation waiting for verification')

  // The verifiers: their supervisor, then their manager - their own, or else
  // the one their supervisor reports to. Never the employee themselves.
  const supervisorId = employee.supervisor_id !== employee.id ? employee.supervisor_id : null
  const managerCandidate = employee.manager_id ?? employee.supervisor_manager_id
  const managerId =
    managerCandidate && managerCandidate !== employee.id && managerCandidate !== supervisorId ? managerCandidate : null
  return { supervisorId, managerId }
}

/** Writes the letter, its first event, and sends it to the first verifier. */
async function createResignation(
  tx: Queryable,
  auth: AuthContext,
  input: RecordResignationInput,
  letter: Letter | null,
  documentId: string | null,
  context: AuditContext,
): Promise<string> {
  const { supervisorId, managerId } = await assertCanStartResignation(auth, input.employeeId, input.letterDate, tx)

  const inserted = await queryOne<{ id: string }>(
    tx,
    `INSERT INTO resignations
       (organization_id, employee_id, letter_date, requested_last_day, reason,
        letter_storage_key, letter_mime_type, letter_file_name, document_id,
        supervisor_id, manager_id, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'PENDING_SUPERVISOR', $12)
     RETURNING id`,
    [
      auth.organizationId,
      input.employeeId,
      input.letterDate,
      input.requestedLastDay ?? null,
      input.reason ?? null,
      letter?.key ?? null,
      letter?.mimeType ?? null,
      letter?.fileName ?? null,
      documentId,
      supervisorId,
      managerId,
      auth.userId,
    ],
  )
  const id = (inserted as { id: string }).id
  await addEvent(tx, id, {
    action: 'RECORDED',
    stage: null,
    comment: input.reason ?? null,
    actorUserId: auth.userId,
    actorName: auth.fullName,
  })

  const row = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
  await advance(tx, row, 'RECORDED')

  await recordAudit(
    {
      ...context,
      action: 'RESIGNATION_RECORDED',
      entityType: 'resignation',
      entityId: id,
      newValues: {
        employeeId: input.employeeId,
        letterDate: input.letterDate,
        requestedLastDay: input.requestedLastDay ?? null,
        documentId,
      },
    },
    tx,
  )
  return id
}

/** Staff record a resignation letter from the dashboard; it goes to the first verifier. */
export async function recordResignation(
  auth: AuthContext,
  input: RecordResignationInput,
  file: Express.Multer.File | undefined,
  context: AuditContext,
) {
  await assertCanStartResignation(auth, input.employeeId, input.letterDate)
  if (input.requestedLastDay && input.requestedLastDay < input.letterDate) {
    throw ApiError.badRequest('The last working day cannot be before the date of the letter')
  }

  let letter: Letter | null = null
  if (file) {
    const contentType = sniffContentType(file.buffer)
    if (!contentType) throw ApiError.upload('Only PDF, JPG and PNG files are accepted')
    const key = buildStorageKey({
      organizationId: auth.organizationId,
      employeeId: input.employeeId,
      category: 'resignation-letter',
      contentType,
    })
    await storage.put(key, file.buffer, contentType)
    letter = { key, mimeType: contentType, fileName: sanitiseFilename(file.originalname || 'resignation-letter') }
  }

  try {
    return await withTransaction(async (tx) => {
      const id = await createResignation(tx, auth, input, letter, null, context)
      const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
      return (await presentAll([fresh], auth, tx))[0]
    })
  } catch (error) {
    if (letter) {
      await storage.delete(letter.key).catch((err: unknown) => logger.warn({ err, key: letter?.key }, 'Could not delete an unused letter'))
    }
    throw error
  }
}

/**
 * A resignation letter uploaded as an employee document starts the
 * resignation. The letter is the document's own file; it is dated the day it
 * was uploaded, and the supervisor sets the notice and exit dates.
 */
export async function startResignationFromDocument(
  auth: AuthContext,
  employeeId: string,
  document: { id: string; storageKey: string; mimeType: string; fileName: string; title: string },
  context: AuditContext,
  db: Queryable,
): Promise<string> {
  return createResignation(
    db,
    auth,
    { employeeId, letterDate: todayIso(), reason: null },
    { key: document.storageKey, mimeType: document.mimeType, fileName: document.fileName },
    document.id,
    context,
  )
}

/**
 * The letter's document takes the resignation's outcome: verified on
 * approval, rejected (with the reason) on rejection or withdrawal.
 */
async function settleDocument(
  tx: Queryable,
  row: ResignationRow,
  status: 'VERIFIED' | 'REJECTED',
  userId: string,
  reason: string | null,
): Promise<void> {
  if (!row.document_id) return
  await tx.query(
    `UPDATE employee_documents
        SET verification_status = $2, verified_by = $3, verified_at = now(), rejection_reason = $4
      WHERE id = $1`,
    [row.document_id, status, userId, status === 'REJECTED' ? reason : null],
  )
}

/** Whether a document is the letter of a resignation still in progress (it may not be removed then). */
export async function documentHasOpenResignation(documentId: string, db: Queryable = pool): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    db,
    `SELECT id FROM resignations
      WHERE document_id = $1 AND status IN ('PENDING_SUPERVISOR', 'PENDING_MANAGER', 'PENDING_ADMIN')`,
    [documentId],
  )
  return row !== null
}

/** A removed document takes its file with it; the resignation keeps its history but no longer has a letter to show. */
export async function detachDocument(documentId: string, db: Queryable = pool): Promise<void> {
  await db.query(
    `UPDATE resignations SET letter_storage_key = NULL, letter_mime_type = NULL, letter_file_name = NULL
      WHERE document_id = $1`,
    [documentId],
  )
}

function assertMyTurn(auth: AuthContext, row: ResignationRow): void {
  if (canActAt(auth, row)) return
  const stage = STAGE_OF[row.status]
  throw ApiError.forbidden(
    stage === 'SUPERVISOR'
      ? `This letter is with ${row.supervisor_name ?? 'the employee’s supervisor'} now; it is read-only to you`
      : stage === 'MANAGER'
        ? `This letter is with ${row.manager_name ?? 'the employee’s manager'} now; it is read-only to you`
        : 'This letter is with an administrator now; it is read-only to you',
  )
}

/** The current step's holder changes the dates without deciding yet. */
export async function updateResignationDates(
  auth: AuthContext,
  id: string,
  input: DateInput & { comment?: string | null },
  context: AuditContext,
) {
  return withTransaction(async (tx) => {
    const row = await lockOpen(auth, id, tx)
    assertMyTurn(auth, row)
    const stage = STAGE_OF[row.status] as Stage
    const changes = await applyDates(tx, row, input)
    if (Object.keys(changes).length === 0) throw ApiError.badRequest('The dates are unchanged')

    await addEvent(tx, id, {
      action: 'DATES_UPDATED',
      stage,
      comment: input.comment ?? null,
      changes,
      actorUserId: auth.userId,
      actorName: auth.fullName,
    })
    await recordAudit(
      { ...context, action: 'RESIGNATION_UPDATED', entityType: 'resignation', entityId: id, newValues: { stage, changes } },
      tx,
    )
    const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
    return (await presentAll([fresh], auth, tx))[0]
  })
}

/**
 * The supervisor or manager confirms the letter at their step, with the
 * notice start and exit dates (the supervisor sets them; the manager may
 * change them). Both dates must be set to verify.
 */
export async function verifyResignation(
  auth: AuthContext,
  id: string,
  input: DateInput & { comment?: string | null },
  context: AuditContext,
) {
  return withTransaction(async (tx) => {
    const row = await lockOpen(auth, id, tx)
    const stage = STAGE_OF[row.status]
    if (stage !== 'SUPERVISOR' && stage !== 'MANAGER') {
      throw ApiError.businessRule('This letter is waiting for an administrator, who approves or rejects it')
    }
    assertMyTurn(auth, row)
    const changes = await applyDates(tx, row, input)
    assertDatesSet(row)

    await addEvent(tx, id, {
      action: `${stage}_VERIFIED`,
      stage,
      comment: input.comment ?? null,
      changes,
      actorUserId: auth.userId,
      actorName: auth.fullName,
    })
    await advance(tx, row, stage)
    await recordAudit(
      {
        ...context,
        action: 'RESIGNATION_VERIFIED',
        entityType: 'resignation',
        entityId: id,
        newValues: { stage, comment: input.comment ?? null, changes },
      },
      tx,
    )
    const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
    return (await presentAll([fresh], auth, tx))[0]
  })
}

/** Whoever holds the current step turns the letter down. A comment is required. */
export async function rejectResignation(auth: AuthContext, id: string, comment: string, context: AuditContext) {
  return withTransaction(async (tx) => {
    const row = await lockOpen(auth, id, tx)
    assertMyTurn(auth, row)
    const stage = STAGE_OF[row.status] as Stage

    await addEvent(tx, id, { action: 'REJECTED', stage, comment, actorUserId: auth.userId, actorName: auth.fullName })
    await setStatus(tx, id, 'REJECTED')
    await settleDocument(tx, row, 'REJECTED', auth.userId, comment)
    await recordAudit(
      { ...context, action: 'RESIGNATION_REJECTED', entityType: 'resignation', entityId: id, newValues: { stage, comment } },
      tx,
    )
    const by = `${auth.fullName} (${stage === 'ADMIN' ? 'administrator' : stage.toLowerCase()})`
    await notifyOutcome(
      tx,
      row,
      'Resignation rejected',
      `The resignation of ${row.employee_name} (${row.employee_code}) was rejected by ${by}: ${comment}`,
      `Your resignation was rejected by ${by}: ${comment}`,
    )
    const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
    return (await presentAll([fresh], auth, tx))[0]
  })
}

/**
 * The administrator's approval, the last step. They may change the dates
 * first. The employee goes on notice: notice date and exit date as set here
 * (Resigned instead when the exit date has already passed).
 */
export async function approveResignation(
  auth: AuthContext,
  id: string,
  input: DateInput & { comment?: string | null },
  context: AuditContext,
) {
  const row = await loadVisible(auth, id)
  if (row.status !== 'PENDING_ADMIN') {
    throw ApiError.businessRule(
      OPEN_STATUSES.includes(row.status)
        ? 'The supervisor and manager must verify this letter before an administrator can approve it'
        : 'This letter has already been decided or withdrawn',
    )
  }
  if (!canActAt(auth, row)) throw ApiError.forbidden('Only an administrator can approve a resignation')

  // Check the final dates before touching the employee.
  const noticeStartDate = input.noticeStartDate === undefined ? row.notice_start_date : input.noticeStartDate
  const exitDate = input.exitDate === undefined ? row.exit_date : input.exitDate
  if (!noticeStartDate || !exitDate) throw ApiError.badRequest('Set the notice start date and the exit date before approving')
  if (noticeStartDate < row.employee_joining_date) throw ApiError.badRequest('The notice start date cannot be before the employee joined')
  if (exitDate < noticeStartDate) throw ApiError.badRequest('The exit date cannot be before the notice start date')

  // The employee record goes through the ordinary update, so its history,
  // audit and exit rules (such as P.Tax on exit) all apply.
  await updateEmployee(
    auth,
    row.employee_id,
    {
      employmentStatus: exitDate < todayIso() ? 'RESIGNED' : 'ON_NOTICE',
      noticeStartDate,
      exitDate,
      exitReason: row.reason ? `Resigned: ${row.reason}`.slice(0, 500) : 'Resigned',
      changeReason: 'Resignation approved',
    },
    context,
  )

  return withTransaction(async (tx) => {
    const locked = await lockOpen(auth, id, tx)
    if (locked.status !== 'PENDING_ADMIN') throw ApiError.conflict('This letter has already been decided or withdrawn')
    const changes = await applyDates(tx, locked, { noticeStartDate, exitDate })
    await setStatus(tx, id, 'APPROVED')
    await settleDocument(tx, locked, 'VERIFIED', auth.userId, null)
    await addEvent(tx, id, {
      action: 'APPROVED',
      stage: 'ADMIN',
      comment: input.comment ?? null,
      changes,
      actorUserId: auth.userId,
      actorName: auth.fullName,
    })
    await recordAudit(
      {
        ...context,
        action: 'RESIGNATION_APPROVED',
        entityType: 'resignation',
        entityId: id,
        newValues: { noticeStartDate, exitDate, comment: input.comment ?? null, changes },
      },
      tx,
    )
    await notifyOutcome(
      tx,
      row,
      'Resignation approved',
      `The resignation of ${row.employee_name} (${row.employee_code}) was approved. Notice from ${noticeStartDate}, last working day ${exitDate}.`,
      `Your resignation was approved. Your notice started on ${noticeStartDate} and your last working day is ${exitDate}. You can now download your No Objection Certificate and Experience Certificate from the dashboard.`,
    )
    const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
    return (await presentAll([fresh], auth, tx))[0]
  })
}

/** An administrator, or the person who recorded it before anyone verified it, takes back an open letter. */
export async function withdrawResignation(auth: AuthContext, id: string, comment: string | null, context: AuditContext) {
  return withTransaction(async (tx) => {
    const row = await lockOpen(auth, id, tx)
    const events = (await loadEvents([id], tx)).get(id) ?? []
    if (!canWithdraw(auth, row, events)) {
      throw ApiError.forbidden(
        'Only an administrator can withdraw this letter now. Whoever recorded it can withdraw it only until it is verified.',
      )
    }
    await addEvent(tx, id, { action: 'WITHDRAWN', stage: null, comment, actorUserId: auth.userId, actorName: auth.fullName })
    await setStatus(tx, id, 'WITHDRAWN')
    await settleDocument(tx, row, 'REJECTED', auth.userId, comment ? `Withdrawn: ${comment}` : 'Withdrawn')
    await recordAudit(
      { ...context, action: 'RESIGNATION_WITHDRAWN', entityType: 'resignation', entityId: id, newValues: { comment } },
      tx,
    )
    const fresh = (await findResignation(id, auth.organizationId, tx)) as ResignationRow
    return (await presentAll([fresh], auth, tx))[0]
  })
}

/** Loads a letter that is still in progress, locked against a concurrent decision. */
async function lockOpen(auth: AuthContext, id: string, tx: Queryable): Promise<ResignationRow> {
  const locked = await queryOne<{ status: ResignationStatus }>(
    tx,
    'SELECT status FROM resignations WHERE id = $1 AND organization_id = $2 FOR UPDATE',
    [id, auth.organizationId],
  )
  if (!locked) throw ApiError.notFound('Resignation')
  const row = await loadVisible(auth, id, tx)
  if (!OPEN_STATUSES.includes(row.status)) throw ApiError.conflict('This letter has already been decided or withdrawn')
  return row
}
