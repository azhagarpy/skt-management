import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Check, Circle, CircleDot, Download, FileText, Minus, Plus, X } from 'lucide-react'
import { download, get, post, upload } from '../../lib/api'
import { formatDate, formatDateTime } from '../../lib/format'
import { useAuth } from '../../app/providers/AuthProvider'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Card, ErrorState, Field, Input, Modal, Select, Spinner, Textarea, type BadgeTone } from '../../components/ui'
import { EmployeeSelector } from '../../components/forms/selectors'
import { ExitTaxDialog, type ExitTaxPreview } from '../tax/ExitTaxDialog'
import type { Resignation, ResignationStatus, ResignationStep } from '../../types/api'

/**
 * Resignation letters on the home dashboard.
 *
 * Staff record a letter; the employee's supervisor verifies it, then their
 * manager, then an administrator approves or rejects it with a comment. Every
 * letter shows where it is in that chain, and whoever is next sees the
 * buttons to act. An employee sees their own letter, and once it is approved,
 * can download their NOC and Experience Certificate here.
 */

const STATUS: Record<ResignationStatus, { label: string; tone: BadgeTone }> = {
  PENDING_SUPERVISOR: { label: 'Waiting for supervisor', tone: 'warning' },
  PENDING_MANAGER: { label: 'Waiting for manager', tone: 'warning' },
  PENDING_ADMIN: { label: 'Waiting for admin', tone: 'info' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
}

const HISTORY_LABEL: Record<string, string> = {
  RECORDED: 'Letter recorded',
  SUPERVISOR_VERIFIED: 'Verified by supervisor',
  MANAGER_VERIFIED: 'Verified by manager',
  APPROVED: 'Approved by admin',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
  STEP_SKIPPED: 'Step skipped',
  DATES_UPDATED: 'Dates changed',
}

const DATE_LABEL: Record<string, string> = { noticeStartDate: 'Notice start', exitDate: 'Exit date' }

type Action = 'verify' | 'reject' | 'approve' | 'withdraw' | 'dates'

/**
 * With `employeeId`, the panel shows only that employee's letters (on their
 * profile) and stays hidden until there is one; the dashboard shows them all.
 */
export default function ResignationsPanel({ employeeId }: { employeeId?: string } = {}) {
  const { can } = useAuth()
  const scoped = Boolean(employeeId)
  const canRecord = !scoped && (can('employee.update') || can('employee.update.team'))
  const [filter, setFilter] = useState<'open' | 'all'>('all')
  const [recording, setRecording] = useState(false)
  const [acting, setActing] = useState<{ action: Action; resignation: Resignation } | null>(null)

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['resignations', employeeId ?? 'dashboard', filter],
    queryFn: () => get<Resignation[]>('/resignations', { status: filter, limit: 50, employeeId }),
  })

  const items = data ?? []
  // An employee with no letter on file has nothing to see here.
  if (!canRecord && !isLoading && !error && items.length === 0) return null

  const waitingOnMe = items.filter((item) => item.canReject).length

  return (
    <Card
      title={
        <span className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
          Resignations
          {waitingOnMe > 0 ? <Badge tone="warning">{waitingOnMe} waiting for you</Badge> : null}
        </span>
      }
      description={
        scoped
          ? 'Verified by the supervisor, then the manager, then approved by an admin.'
          : canRecord
            ? 'Letters are verified by the supervisor, then the manager, then approved by an admin. Uploading a resignation letter under an employee’s documents also starts one.'
            : 'Where your resignation stands.'
      }
      actions={
        <div className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
          {canRecord ? (
            <Select
              aria-label="Which resignations to show"
              value={filter}
              onChange={(event) => setFilter(event.target.value as 'open' | 'all')}
              style={{ width: 'auto' }}
            >
              <option value="all">All recent</option>
              <option value="open">In progress</option>
            </Select>
          ) : null}
          {canRecord ? (
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setRecording(true)}>
              Record resignation
            </Button>
          ) : null}
        </div>
      }
    >
      {isLoading ? <Spinner label="Loading resignations" /> : null}
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : null}
      {!isLoading && !error && items.length === 0 ? (
        <p className="subtle">{filter === 'open' ? 'No resignations in progress.' : 'No resignations recorded yet.'}</p>
      ) : null}

      <div className="stack" style={{ gap: '0.75rem' }}>
        {items.map((item) => (
          <ResignationItem key={item.id} item={item} onAct={(action) => setActing({ action, resignation: item })} />
        ))}
      </div>

      {recording ? <RecordDialog onClose={() => setRecording(false)} /> : null}
      {acting ? <ActionDialog {...acting} onClose={() => setActing(null)} /> : null}
    </Card>
  )
}

function ResignationItem({ item, onAct }: { item: Resignation; onAct: (action: Action) => void }) {
  const toast = useToast()
  const status = STATUS[item.status]

  const fetchFile = async (path: string, filename: string) => {
    try {
      await download(path, filename)
    } catch (error) {
      toast.error('Could not download', (error as Error).message)
    }
  }

  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius)',
        padding: '0.85rem 1rem',
        background: item.canReject ? 'var(--warning-bg)' : 'var(--surface)',
      }}
    >
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div>
          <strong>{item.employeeName}</strong> <span className="subtle">{item.employeeCode}</span>
          {item.departmentName ? <span className="subtle"> · {item.departmentName}</span> : null}
          <p className="subtle" style={{ margin: '0.15rem 0 0' }}>
            Letter dated {formatDate(item.letterDate)}
            {item.requestedLastDay ? ` · Asked to leave on ${formatDate(item.requestedLastDay)}` : ''}
          </p>
          <p style={{ margin: '0.25rem 0 0' }}>
            <span className="subtle">Notice start: </span>
            {item.noticeStartDate ? formatDate(item.noticeStartDate) : <span className="subtle">not set yet</span>}
            <span className="subtle"> · Exit date: </span>
            {item.exitDate ? formatDate(item.exitDate) : <span className="subtle">not set yet</span>}
          </p>
          {item.reason ? (
            <p style={{ margin: '0.35rem 0 0' }}>
              <span className="subtle">Reason: </span>
              {item.reason}
            </p>
          ) : null}
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      <Tracker steps={item.steps} />

      <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
        {item.canVerify ? (
          <Button size="sm" icon={<Check size={14} />} onClick={() => onAct('verify')}>
            Verify
          </Button>
        ) : null}
        {item.canApprove ? (
          <Button size="sm" icon={<Check size={14} />} onClick={() => onAct('approve')}>
            Approve
          </Button>
        ) : null}
        {item.canEditDates ? (
          <Button size="sm" variant="secondary" icon={<CalendarDays size={14} />} onClick={() => onAct('dates')}>
            Change dates
          </Button>
        ) : null}
        {item.canReject ? (
          <Button size="sm" variant="danger" icon={<X size={14} />} onClick={() => onAct('reject')}>
            Reject
          </Button>
        ) : null}
        {item.hasLetter ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<FileText size={14} />}
            onClick={() => void fetchFile(`/resignations/${item.id}/letter`, item.letterFileName ?? `resignation-${item.employeeCode}`)}
          >
            View letter
          </Button>
        ) : null}
        {item.isOwn && item.canDownloadCertificates ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={<Download size={14} />}
              onClick={() => void fetchFile('/noc/mine', `noc-${item.employeeCode}.pdf`)}
            >
              Download NOC
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Download size={14} />}
              onClick={() => void fetchFile('/experience-certificate/mine', `experience-certificate-${item.employeeCode}.pdf`)}
            >
              Download experience letter
            </Button>
          </>
        ) : null}
        {item.canWithdraw ? (
          <Button size="sm" variant="ghost" onClick={() => onAct('withdraw')}>
            Withdraw
          </Button>
        ) : null}
      </div>

      {item.history.length > 0 ? (
        <details style={{ marginTop: '0.6rem' }}>
          <summary className="subtle" style={{ cursor: 'pointer' }}>
            History ({item.history.length})
          </summary>
          <ul style={{ margin: '0.4rem 0 0 1.1rem', padding: 0 }}>
            {item.history.map((event, index) => (
              <li key={index} style={{ marginBottom: '0.25rem' }}>
                <strong>{HISTORY_LABEL[event.action] ?? event.action}</strong>
                {event.stage && (event.action === 'REJECTED' || event.action === 'STEP_SKIPPED')
                  ? ` (${event.stage === 'ADMIN' ? 'admin' : event.stage.toLowerCase()} step)`
                  : ''}
                {event.actorName ? ` by ${event.actorName}` : ''}
                <span className="subtle"> · {formatDateTime(event.at)}</span>
                {Object.entries(event.changes ?? {}).map(([field, change]) => (
                  <p key={field} style={{ margin: '0.1rem 0 0' }}>
                    {DATE_LABEL[field] ?? field}: {change?.from ? formatDate(change.from) : 'not set'} →{' '}
                    <strong>{change?.to ? formatDate(change.to) : 'not set'}</strong>
                  </p>
                ))}
                {event.comment ? <p style={{ margin: '0.1rem 0 0' }}>“{event.comment}”</p> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  )
}

const STEP_ICON: Record<ResignationStep['state'], { icon: typeof Check; colour: string; text: string }> = {
  DONE: { icon: Check, colour: 'var(--success-fg)', text: 'Done' },
  CURRENT: { icon: CircleDot, colour: 'var(--warning-fg)', text: 'Waiting' },
  WAITING: { icon: Circle, colour: 'var(--text-subtle)', text: 'Not yet' },
  SKIPPED: { icon: Minus, colour: 'var(--text-subtle)', text: 'Skipped' },
  REJECTED: { icon: X, colour: 'var(--danger-fg)', text: 'Rejected' },
  CANCELLED: { icon: Minus, colour: 'var(--text-subtle)', text: 'Stopped' },
}

/** The four steps side by side, each with who acted (or must act), when, and their comment. */
function Tracker({ steps }: { steps: ResignationStep[] }) {
  return (
    <ol
      aria-label="Verification progress"
      style={{
        listStyle: 'none',
        margin: '0.75rem 0 0',
        padding: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
        gap: '0.5rem',
      }}
    >
      {steps.map((step) => {
        const look = STEP_ICON[step.state]
        const Icon = look.icon
        const who = step.state === 'DONE' || step.state === 'REJECTED' ? step.actorName : step.assignee
        return (
          <li
            key={step.key}
            style={{
              borderTop: `3px solid ${look.colour}`,
              paddingTop: '0.4rem',
              opacity: step.state === 'WAITING' || step.state === 'CANCELLED' ? 0.7 : 1,
            }}
          >
            <div className="row" style={{ gap: '0.35rem', alignItems: 'center' }}>
              <Icon size={14} color={look.colour} aria-hidden />
              <strong style={{ fontSize: '0.85rem' }}>{step.label}</strong>
            </div>
            <p className="subtle" style={{ margin: '0.1rem 0 0', fontSize: '0.8rem' }}>
              {look.text}
              {who ? ` · ${who}` : step.key === 'SUPERVISOR' || step.key === 'MANAGER' ? ' · none assigned' : ''}
              {step.at ? ` · ${formatDate(step.at)}` : ''}
            </p>
            {step.comment && step.key !== 'RECORDED' ? (
              <p style={{ margin: '0.15rem 0 0', fontSize: '0.8rem' }}>“{step.comment}”</p>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

function useRefreshResignations() {
  const queryClient = useQueryClient()
  return async () => {
    await queryClient.invalidateQueries({ queryKey: ['resignations'] })
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] })
    await queryClient.invalidateQueries({ queryKey: ['employees'] })
  }
}

function RecordDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast()
  const refresh = useRefreshResignations()
  const fileInput = useRef<HTMLInputElement>(null)
  const [employeeId, setEmployeeId] = useState('')
  const [letterDate, setLetterDate] = useState(new Date().toISOString().slice(0, 10))
  const [lastDay, setLastDay] = useState('')
  const [reason, setReason] = useState('')
  const [file, setFile] = useState<File | null>(null)

  const save = useMutation({
    mutationFn: () => {
      const form = new FormData()
      form.append('employeeId', employeeId)
      form.append('letterDate', letterDate)
      if (lastDay) form.append('requestedLastDay', lastDay)
      if (reason.trim()) form.append('reason', reason.trim())
      if (file) form.append('file', file)
      return upload<Resignation>('/resignations', form)
    },
    onSuccess: async (response) => {
      const next = STATUS[response.data.status]
      toast.success('Resignation recorded', next.label)
      await refresh()
      onClose()
    },
    onError: (error: Error) => toast.error('Could not record the resignation', error.message),
  })

  const lastDayInvalid = Boolean(lastDay && letterDate && lastDay < letterDate)

  return (
    <Modal
      open
      title="Record a resignation"
      description="It goes to the employee's supervisor, who sets the notice and exit dates and verifies it, then to their manager, then to an admin for approval."
      onClose={() => (save.isPending ? undefined : onClose())}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            disabled={!employeeId || !letterDate || lastDayInvalid}
            onClick={() => save.mutate()}
          >
            Record
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Employee" htmlFor="resignation-employee" required>
          <EmployeeSelector id="resignation-employee" value={employeeId} onChange={(id) => setEmployeeId(id)} />
        </Field>
        <div className="grid grid-2">
          <Field label="Date of the letter" htmlFor="resignation-letter-date" required hint="The supervisor sets the notice start and exit dates when verifying.">
            <Input id="resignation-letter-date" type="date" value={letterDate} onChange={(event) => setLetterDate(event.target.value)} />
          </Field>
          <Field
            label="Requested last working day"
            htmlFor="resignation-last-day"
            error={lastDayInvalid ? 'Cannot be before the date of the letter' : undefined}
          >
            <Input id="resignation-last-day" type="date" min={letterDate} value={lastDay} onChange={(event) => setLastDay(event.target.value)} />
          </Field>
        </div>
        <Field label="Reason" htmlFor="resignation-reason">
          <Textarea id="resignation-reason" rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        <Field label="Letter" htmlFor="resignation-file" hint="A scan or photo of the signed letter: PDF, JPG or PNG.">
          <div className="row" style={{ gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              ref={fileInput}
              id="resignation-file"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              hidden
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
            <Button variant="secondary" size="sm" icon={<FileText size={14} />} onClick={() => fileInput.current?.click()}>
              {file ? 'Choose a different file' : 'Attach letter'}
            </Button>
            {file ? <span className="subtle">{file.name}</span> : null}
          </div>
        </Field>
      </div>
    </Modal>
  )
}

const ACTION_TEXT: Record<
  Action,
  { title: string; confirm: string; done: string; commentLabel: string; commentRequired: boolean }
> = {
  verify: { title: 'Verify resignation', confirm: 'Verify', done: 'Resignation verified', commentLabel: 'Comment', commentRequired: false },
  reject: { title: 'Reject resignation', confirm: 'Reject', done: 'Resignation rejected', commentLabel: 'Why is it rejected?', commentRequired: true },
  approve: { title: 'Approve resignation', confirm: 'Approve', done: 'Resignation approved', commentLabel: 'Comment', commentRequired: false },
  withdraw: { title: 'Withdraw resignation', confirm: 'Withdraw', done: 'Resignation withdrawn', commentLabel: 'Comment', commentRequired: false },
  dates: { title: 'Change notice and exit dates', confirm: 'Save dates', done: 'Dates updated', commentLabel: 'Why are they changed?', commentRequired: false },
}

/** The actions that carry the notice start and exit dates. */
const WITH_DATES: Action[] = ['verify', 'approve', 'dates']

function ActionDialog({ action, resignation, onClose }: { action: Action; resignation: Resignation; onClose: () => void }) {
  const toast = useToast()
  const { can } = useAuth()
  const refresh = useRefreshResignations()
  const text = ACTION_TEXT[action]
  const [exitTax, setExitTax] = useState<ExitTaxPreview | null>(null)
  const withDates = WITH_DATES.includes(action)
  const [comment, setComment] = useState('')
  // The supervisor starts from the letter: notice from its date, exit on the day the employee asked for.
  const [noticeStartDate, setNoticeStartDate] = useState(resignation.noticeStartDate ?? resignation.letterDate)
  const [exitDate, setExitDate] = useState(resignation.exitDate ?? resignation.requestedLastDay ?? '')

  const submit = useMutation({
    mutationFn: () =>
      post<Resignation>(
        `/resignations/${resignation.id}/${action}`,
        withDates ? { noticeStartDate, exitDate, comment: comment.trim() } : { comment: comment.trim() },
      ),
    onSuccess: async (response) => {
      toast.success(text.done, STATUS[response.data.status].label)
      await refresh()
      // Approval writes the exit date, so offer to take the half-year's P.Tax
      // from the final salary, as saving an exit date on the employee form does.
      if (action === 'approve' && response.data.status === 'APPROVED' && (can('tax.manage') || can('tax.manage.team'))) {
        try {
          const preview = await get<ExitTaxPreview>(`/tax/exit-deductions/${resignation.employeeId}`)
          if (!preview.existing) {
            setExitTax(preview)
            return
          }
        } catch (previewError) {
          toast.error(
            'The resignation was approved, but P.Tax on exit could not be checked',
            previewError instanceof Error ? previewError.message : undefined,
          )
        }
      }
      onClose()
    },
    onError: (error: Error) => toast.error('Could not save', error.message),
  })

  const commentMissing = text.commentRequired && comment.trim().length < 3
  const noticeError =
    withDates && noticeStartDate && noticeStartDate < resignation.joiningDate ? 'Cannot be before the joining date' : undefined
  const exitError = withDates && exitDate && noticeStartDate && exitDate < noticeStartDate ? 'Cannot be before the notice start' : undefined
  const unchanged =
    action === 'dates' && noticeStartDate === (resignation.noticeStartDate ?? '') && exitDate === (resignation.exitDate ?? '')
  const datesInvalid = withDates && (!noticeStartDate || !exitDate || Boolean(noticeError) || Boolean(exitError) || unchanged)

  const nextStep =
    resignation.stage === 'SUPERVISOR' && resignation.managerName
      ? `After you verify, it goes to ${resignation.managerName} (manager), then to an admin. It is read-only to you from then on.`
      : 'After you verify, it goes to an admin for approval. It is read-only to you from then on.'

  if (exitTax) return <ExitTaxDialog preview={exitTax} onDone={onClose} />

  return (
    <Modal
      open
      size="sm"
      title={text.title}
      description={`${resignation.employeeName} (${resignation.employeeCode}), letter dated ${formatDate(resignation.letterDate)}`}
      onClose={() => (submit.isPending ? undefined : onClose())}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submit.isPending}>
            Cancel
          </Button>
          <Button
            variant={action === 'reject' ? 'danger' : 'primary'}
            loading={submit.isPending}
            disabled={commentMissing || datesInvalid}
            onClick={() => submit.mutate()}
          >
            {text.confirm}
          </Button>
        </>
      }
    >
      <div className="stack">
        {withDates ? (
          <>
            <div className="grid grid-2">
              <Field label="Notice start date" htmlFor="resignation-notice" required error={noticeError}>
                <Input
                  id="resignation-notice"
                  type="date"
                  min={resignation.joiningDate}
                  value={noticeStartDate}
                  onChange={(event) => setNoticeStartDate(event.target.value)}
                />
              </Field>
              <Field label="Exit date" htmlFor="resignation-exit" required error={exitError} hint="The last working day.">
                <Input
                  id="resignation-exit"
                  type="date"
                  min={noticeStartDate || resignation.joiningDate}
                  value={exitDate}
                  onChange={(event) => setExitDate(event.target.value)}
                />
              </Field>
            </div>
            {resignation.requestedLastDay ? (
              <p className="subtle" style={{ margin: 0 }}>
                The employee asked to leave on {formatDate(resignation.requestedLastDay)}. Any change to the dates is kept in the history.
              </p>
            ) : (
              <p className="subtle" style={{ margin: 0 }}>Any change to the dates is kept in the history.</p>
            )}
          </>
        ) : null}
        {action === 'approve' ? (
          <p className="subtle" style={{ margin: 0 }}>
            On approval these dates are written to the employee, who becomes On notice (Resigned if the exit date has passed),
            and can then download their NOC and Experience Certificate from their dashboard.
          </p>
        ) : null}
        {action === 'verify' ? <p className="subtle" style={{ margin: 0 }}>{nextStep}</p> : null}
        <Field
          label={text.commentLabel}
          htmlFor="resignation-comment"
          required={text.commentRequired}
          error={text.commentRequired && comment.length > 0 && commentMissing ? 'Write a short reason' : undefined}
        >
          <Textarea id="resignation-comment" rows={3} maxLength={1000} value={comment} onChange={(event) => setComment(event.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}
