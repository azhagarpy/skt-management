import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Undo2, X } from 'lucide-react'
import { get, post } from '../../lib/api'
import { formatDate, formatDateTime } from '../../lib/format'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Field, Modal, Select, StatusBadge, Textarea, type BadgeTone } from '../../components/ui'
import { DataTable, type Column } from '../../components/tables/DataTable'
import { useLeaveTypes } from '../../components/forms/selectors'
import type { AttendanceChangeRequest, AttendanceChangeRequestStatus, AttendanceStatus } from '../../types/api'

/**
 * Attendance change requests.
 *
 * Attendance is marked once. A supervisor or manager who needs a marked day
 * changed asks for it with a reason; an administrator approves (the change is
 * written then) or rejects it.
 */

const STATUS_OPTIONS: { value: AttendanceStatus; label: string }[] = [
  { value: 'PRESENT', label: 'Present' },
  { value: 'ABSENT', label: 'Absent' },
  { value: 'ON_LEAVE', label: 'On leave' },
  { value: 'HALF_DAY_LEAVE', label: 'Half day leave' },
  { value: 'HOLIDAY', label: 'Holiday' },
  { value: 'WEEKLY_OFF', label: 'Weekly off' },
]

const STATUS_LABEL = new Map(STATUS_OPTIONS.map((option) => [option.value, option.label]))

const REQUEST_TONES: Record<AttendanceChangeRequestStatus, BadgeTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  CANCELLED: 'neutral',
}

const REQUEST_LABELS: Record<AttendanceChangeRequestStatus, string> = {
  PENDING: 'Waiting',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Withdrawn',
}

/** Asks an administrator to change one day that is already marked. */
export function RequestChangeModal({
  employee,
  date,
  currentStatus,
  currentLeaveTypeId,
  onClose,
}: {
  employee: { id: string; name: string; code: string }
  date: string
  currentStatus: AttendanceStatus
  currentLeaveTypeId: string | null
  onClose: () => void
}) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { data: leaveTypes } = useLeaveTypes()
  const [status, setStatus] = useState<AttendanceStatus>(currentStatus === 'PRESENT' ? 'ABSENT' : 'PRESENT')
  const [leaveTypeId, setLeaveTypeId] = useState(currentLeaveTypeId ?? '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const needsLeaveType = status === 'ON_LEAVE' || status === 'HALF_DAY_LEAVE'
  const leaveOptions = (leaveTypes ?? []).filter((type) => status !== 'HALF_DAY_LEAVE' || type.allowHalfDay)
  const unchanged = status === currentStatus && (needsLeaveType ? leaveTypeId : '') === (currentLeaveTypeId ?? '')

  const send = useMutation({
    mutationFn: () =>
      post('/attendance/change-requests', {
        employeeId: employee.id,
        attendanceDate: date,
        status,
        leaveTypeId: needsLeaveType ? leaveTypeId : null,
        reason: reason.trim(),
      }),
    onSuccess: async () => {
      toast.success('Change request sent', 'An administrator will approve or reject it.')
      await queryClient.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError: (sendError: Error) => setError(sendError.message),
  })

  return (
    <Modal
      open
      title="Request a change"
      description={`${employee.name} · ${employee.code} · ${formatDate(date)}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button
            loading={send.isPending}
            disabled={unchanged || reason.trim().length < 3}
            onClick={() => {
              setError(null)
              if (needsLeaveType && !leaveTypeId) {
                setError('Choose the leave type.')
                return
              }
              send.mutate()
            }}
          >
            Send request
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="alert alert-info">
          This day is already marked <strong>{STATUS_LABEL.get(currentStatus)?.toLowerCase() ?? currentStatus}</strong>.
          Attendance is marked once; an administrator makes any change after that.
        </div>
        {error ? (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        ) : null}
        <Field label="Change it to" htmlFor="change-status" required>
          <Select id="change-status" value={status} onChange={(event) => setStatus(event.target.value as AttendanceStatus)}>
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        {needsLeaveType ? (
          <Field label="Leave type" htmlFor="change-leave-type" required>
            <Select id="change-leave-type" value={leaveTypeId} onChange={(event) => setLeaveTypeId(event.target.value)}>
              <option value="">Select a leave type</option>
              {leaveOptions.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                  {type.isPaid ? '' : ' (unpaid)'}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Reason" htmlFor="change-reason" required hint="The administrator sees this when deciding.">
          <Textarea id="change-reason" rows={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}

/** The list of change requests: administrators decide them, the person who asked can withdraw one. */
export function ChangeRequestsPanel() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<AttendanceChangeRequestStatus | ''>('PENDING')
  const [rejecting, setRejecting] = useState<AttendanceChangeRequest | null>(null)
  const [note, setNote] = useState('')

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['attendance', 'change-requests', status],
    queryFn: () => get<AttendanceChangeRequest[]>('/attendance/change-requests', { status: status || undefined }),
  })

  const decide = useMutation({
    mutationFn: ({ request, action, text }: { request: AttendanceChangeRequest; action: 'approve' | 'reject' | 'cancel'; text?: string }) =>
      post(`/attendance/change-requests/${request.id}/${action}`, action === 'cancel' ? {} : { note: text || null }),
    onSuccess: async (_response, { action }) => {
      toast.success(action === 'approve' ? 'Change approved and applied' : action === 'reject' ? 'Request rejected' : 'Request withdrawn')
      setRejecting(null)
      setNote('')
      await queryClient.invalidateQueries({ queryKey: ['attendance'] })
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] })
    },
    onError: (decideError: Error) => toast.error('Could not update the request', decideError.message),
  })

  const busy = (request: AttendanceChangeRequest, action: string): boolean =>
    decide.isPending && decide.variables?.request.id === request.id && decide.variables.action === action

  const columns: Column<AttendanceChangeRequest>[] = [
    { key: 'date', header: 'Date', render: (row) => formatDate(row.attendanceDate) },
    {
      key: 'employee',
      header: 'Employee',
      render: (row) => (
        <div>
          <strong>{row.employeeName}</strong>
          <p className="subtle">
            {row.employeeCode}
            {row.departmentName ? ` · ${row.departmentName}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'change',
      header: 'Change',
      render: (row) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
          <StatusBadge status={row.currentStatus} />
          <span aria-label="to">→</span>
          <StatusBadge status={row.requestedStatus} />
          {row.requestedLeaveTypeName ? <span className="subtle">{row.requestedLeaveTypeName}</span> : null}
          {row.status === 'PENDING' && row.liveStatus !== row.currentStatus ? (
            <span className="subtle">(the day is now {STATUS_LABEL.get(row.liveStatus as AttendanceStatus)?.toLowerCase() ?? 'not marked'})</span>
          ) : null}
        </span>
      ),
    },
    { key: 'reason', header: 'Reason', render: (row) => <span className="subtle">{row.reason}</span> },
    {
      key: 'asked',
      header: 'Asked by',
      hideOnMobile: true,
      render: (row) => (
        <div>
          <span>{row.requestedByName ?? '—'}</span>
          <p className="subtle">{formatDateTime(row.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <div>
          <Badge tone={REQUEST_TONES[row.status]}>{REQUEST_LABELS[row.status]}</Badge>
          {row.reviewedByName && row.status !== 'CANCELLED' ? (
            <p className="subtle">
              {row.reviewedByName}
              {row.reviewNote ? `: “${row.reviewNote}”` : ''}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (row) => (
        <span style={{ display: 'inline-flex', gap: '0.25rem' }}>
          {row.canReview ? (
            <>
              <Button
                size="sm"
                icon={<Check size={13} />}
                loading={busy(row, 'approve')}
                disabled={decide.isPending}
                onClick={() => decide.mutate({ request: row, action: 'approve' })}
              >
                Approve
              </Button>
              <Button size="sm" variant="secondary" icon={<X size={13} />} disabled={decide.isPending} onClick={() => setRejecting(row)}>
                Reject
              </Button>
            </>
          ) : null}
          {row.canCancel ? (
            <Button
              size="sm"
              variant="ghost"
              icon={<Undo2 size={13} />}
              loading={busy(row, 'cancel')}
              disabled={decide.isPending}
              onClick={() => decide.mutate({ request: row, action: 'cancel' })}
            >
              Withdraw
            </Button>
          ) : null}
        </span>
      ),
    },
  ]

  return (
    <>
      <div className="filter-bar">
        <Field label="Status" htmlFor="change-request-status">
          <Select
            id="change-request-status"
            value={status}
            onChange={(event) => setStatus(event.target.value as AttendanceChangeRequestStatus | '')}
          >
            <option value="PENDING">Waiting</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
            <option value="CANCELLED">Withdrawn</option>
            <option value="">All</option>
          </Select>
        </Field>
      </div>
      <DataTable
        columns={columns}
        rows={data ?? []}
        rowKey={(row) => row.id}
        loading={isFetching}
        error={error}
        onRetry={() => void refetch()}
        emptyTitle={status === 'PENDING' ? 'No change requests waiting' : 'No change requests'}
        emptyDescription="A day that is already marked can be changed by an administrator. Others ask for the change from the daily sheet or the calendar."
        caption="Attendance change requests"
      />

      <Modal
        open={rejecting !== null}
        title="Reject the change"
        description={rejecting ? `${rejecting.employeeName} · ${formatDate(rejecting.attendanceDate)}` : undefined}
        onClose={() => setRejecting(null)}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={decide.isPending}
              onClick={() => rejecting && decide.mutate({ request: rejecting, action: 'reject', text: note.trim() })}
            >
              Reject
            </Button>
          </>
        }
      >
        <Field label="Note" htmlFor="reject-note" hint="Optional. Sent to the person who asked.">
          <Textarea id="reject-note" rows={2} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </Modal>
    </>
  )
}
