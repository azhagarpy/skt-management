import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Undo2, X } from 'lucide-react'
import { fetchBlob, get, post } from '../../lib/api'
import { formatDateTime } from '../../lib/format'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Field, Modal, Select, Textarea, type BadgeTone } from '../../components/ui'
import { DataTable, type Column } from '../../components/tables/DataTable'
import type { EmployeeChangeRequest, EmployeeChangeRequestStatus } from '../../types/api'

/**
 * Employee change requests.
 *
 * Employees, supervisors and managers fill in empty details directly; a detail
 * that already has a value is changed by an administrator. An edit to such a
 * detail arrives here, and an administrator approves it (the change is written
 * then) or rejects it. The person who asked can withdraw it. On an employee's
 * own profile the panel lists just their requests.
 */

const REQUEST_TONES: Record<EmployeeChangeRequestStatus, BadgeTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  CANCELLED: 'neutral',
}

const REQUEST_LABELS: Record<EmployeeChangeRequestStatus, string> = {
  PENDING: 'Waiting',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Withdrawn',
}

/** The new photo a request asks for. It needs the bearer token, so it cannot be a plain image link. */
function RequestedPhoto({ requestId }: { requestId: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const { data } = useQuery({
    queryKey: ['employees', 'change-requests', requestId, 'photo'],
    queryFn: () => fetchBlob(`/employees/change-requests/${requestId}/photo`),
    staleTime: Infinity,
  })
  useEffect(() => {
    if (!data) return undefined
    const objectUrl = URL.createObjectURL(data)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [data])
  return url ? (
    <img src={url} alt="Requested photo" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8 }} />
  ) : null
}

export function EmployeeChangeRequestsPanel({ employeeId }: { employeeId?: string }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<EmployeeChangeRequestStatus | ''>('PENDING')
  const [rejecting, setRejecting] = useState<EmployeeChangeRequest | null>(null)
  const [note, setNote] = useState('')

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['employees', 'change-requests', status, employeeId],
    queryFn: () => get<EmployeeChangeRequest[]>('/employees/change-requests', { status: status || undefined, employeeId }),
  })

  const decide = useMutation({
    mutationFn: ({ request, action, text }: { request: EmployeeChangeRequest; action: 'approve' | 'reject' | 'cancel'; text?: string }) =>
      post(`/employees/change-requests/${request.id}/${action}`, action === 'cancel' ? {} : { note: text || null }),
    onSuccess: async (_response, { action, request }) => {
      toast.success(action === 'approve' ? 'Change approved and applied' : action === 'reject' ? 'Request rejected' : 'Request withdrawn')
      setRejecting(null)
      setNote('')
      await queryClient.invalidateQueries({ queryKey: ['employees'] })
      await queryClient.invalidateQueries({ queryKey: ['employee', request.employeeId] })
    },
    onError: (decideError: Error) => toast.error('Could not update the request', decideError.message),
  })

  const busy = (request: EmployeeChangeRequest, action: string): boolean =>
    decide.isPending && decide.variables?.request.id === request.id && decide.variables.action === action

  const columns: Column<EmployeeChangeRequest>[] = [
    {
      key: 'employee',
      header: 'Employee',
      render: (row) => (
        <div>
          <Link to={`/employees/${row.employeeId}`}>
            <strong>{row.employeeName}</strong>
          </Link>
          <p className="subtle">
            {row.employeeCode}
            {row.departmentName ? ` · ${row.departmentName}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'changes',
      header: 'Change',
      render: (row) => (
        <div className="stack" style={{ gap: '0.2rem' }}>
          {row.changes.map((change) => (
            <span key={change.field}>
              <strong>{change.label}:</strong> <span className="subtle">{change.from}</span> → {change.to}
            </span>
          ))}
          {row.hasPhoto ? <RequestedPhoto requestId={row.id} /> : null}
        </div>
      ),
    },
    { key: 'reason', header: 'Reason', hideOnMobile: true, render: (row) => <span className="subtle">{row.reason ?? '—'}</span> },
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
        <Field label="Status" htmlFor="employee-change-status">
          <Select
            id="employee-change-status"
            value={status}
            onChange={(event) => setStatus(event.target.value as EmployeeChangeRequestStatus | '')}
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
        columns={employeeId ? columns.filter((column) => column.key !== 'employee') : columns}
        rows={data ?? []}
        rowKey={(row) => row.id}
        loading={isFetching}
        error={error}
        onRetry={() => void refetch()}
        emptyTitle={status === 'PENDING' ? 'No change requests waiting' : 'No change requests'}
        emptyDescription="Empty details are filled in directly. A change to a detail that already has a value comes here for an administrator."
        caption="Employee change requests"
      />

      <Modal
        open={rejecting !== null}
        title="Reject the change"
        description={rejecting ? `${rejecting.employeeName} · ${rejecting.employeeCode}` : undefined}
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
        <Field label="Note" htmlFor="employee-reject-note" hint="Optional. Sent to the person who asked.">
          <Textarea id="employee-reject-note" rows={2} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </Modal>
    </>
  )
}
