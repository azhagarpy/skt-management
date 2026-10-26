import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post } from '../../lib/api'
import { formatDate } from '../../lib/format'
import { useAuth } from '../../app/providers/AuthProvider'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Card, ConfirmDialog, Field, Input, Modal, PageHeader, Select, Textarea } from '../../components/ui'
import { DataTable, type Column } from '../../components/tables/DataTable'
import type { Holiday } from '../../types/api'

/**
 * Holidays (plan section 8): the company holiday list that attendance and
 * payroll both read.
 */
export default function HolidaysPage() {
  const { can } = useAuth()
  return (
    <div className="page">
      <PageHeader title="Holidays" description="The company holiday list. Attendance and payroll both read it." />
      <HolidaysCard canManage={can('holiday.manage')} />
    </div>
  )
}

function HolidaysCard({ canManage }: { canManage: boolean }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const currentYear = new Date().getFullYear()

  const [year, setYear] = useState(currentYear)
  const [adding, setAdding] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Holiday | null>(null)
  const [form, setForm] = useState({ name: '', holidayDate: '', description: '', isOptional: false, isPaid: true, extraPayIfWorked: false })

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['holidays', year],
    queryFn: () => get<Holiday[]>('/holidays', { year }),
  })

  const createMutation = useMutation({
    mutationFn: () =>
      post('/holidays', {
        name: form.name,
        holidayDate: form.holidayDate,
        description: form.description || null,
        isOptional: form.isOptional,
        isPaid: form.isPaid,
        extraPayIfWorked: form.extraPayIfWorked,
      }),
    onSuccess: async () => {
      toast.success('Holiday added')
      setAdding(false)
      setForm({ name: '', holidayDate: '', description: '', isOptional: false, isPaid: true, extraPayIfWorked: false })
      await queryClient.invalidateQueries({ queryKey: ['holidays'] })
    },
    onError: (mutationError: Error) => toast.error('Could not add the holiday', mutationError.message),
  })

  const extraPayMutation = useMutation({
    mutationFn: (holiday: Holiday) => patch(`/holidays/${holiday.id}`, { extraPayIfWorked: !holiday.extraPayIfWorked }),
    onSuccess: async (_response, holiday) => {
      toast.success(
        holiday.extraPayIfWorked ? 'Extra pay turned off' : 'Extra pay turned on',
        'Recalculate any payroll run that covers this date to apply it.',
      )
      await queryClient.invalidateQueries({ queryKey: ['holidays'] })
    },
    onError: (mutationError: Error) => toast.error('Could not update the holiday', mutationError.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (holiday: Holiday) => del(`/holidays/${holiday.id}`),
    onSuccess: async () => {
      toast.success('Holiday removed')
      setDeleteTarget(null)
      await queryClient.invalidateQueries({ queryKey: ['holidays'] })
    },
    onError: (mutationError: Error) => {
      setDeleteTarget(null)
      toast.error('Could not remove the holiday', mutationError.message)
    },
  })

  const columns: Column<Holiday>[] = [
    { key: 'date', header: 'Date', render: (row) => formatDate(row.holidayDate) },
    { key: 'name', header: 'Holiday', render: (row) => <strong>{row.name}</strong> },
    {
      key: 'type',
      header: 'Type',
      render: (row) => (
        <span style={{ display: 'inline-flex', gap: '0.3rem' }}>
          {row.isOptional ? <Badge tone="neutral">Optional</Badge> : <Badge tone="accent">Company holiday</Badge>}
          {row.isPaid ? null : <Badge tone="warning">Unpaid</Badge>}
          {row.extraPayIfWorked ? <Badge tone="success">Extra pay if worked</Badge> : null}
        </span>
      ),
    },
    { key: 'description', header: 'Description', hideOnMobile: true, render: (row) => row.description ?? <span className="subtle">—</span> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            render: (row: Holiday) => (
              <span style={{ display: 'inline-flex', gap: '0.25rem' }}>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={extraPayMutation.isPending && extraPayMutation.variables?.id === row.id}
                  onClick={() => extraPayMutation.mutate(row)}
                >
                  {row.extraPayIfWorked ? 'Turn off extra pay' : 'Turn on extra pay'}
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setDeleteTarget(row)}>
                  Remove
                </Button>
              </span>
            ),
          },
        ]
      : []),
  ]

  const years = Array.from({ length: 5 }, (_, index) => currentYear - 1 + index)

  return (
    <Card
      title="Holidays"
      description="Holidays appear automatically in attendance and are treated as paid days unless marked otherwise."
      actions={
        <>
          <Select value={year} onChange={(event) => setYear(Number(event.target.value))} aria-label="Year">
            {years.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
          {canManage ? (
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
              Add holiday
            </Button>
          ) : null}
        </>
      }
      padded={false}
    >
      <DataTable
        columns={columns}
        rows={data ?? []}
        rowKey={(row) => row.id}
        loading={isFetching}
        error={error}
        onRetry={() => void refetch()}
        emptyTitle={`No holidays configured for ${year}`}
        emptyDescription="Add the holidays your organization observes."
        caption={`Holidays for ${year}`}
      />

      <Modal
        open={adding}
        title="Add holiday"
        onClose={() => setAdding(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button loading={createMutation.isPending} disabled={!form.name || !form.holidayDate} onClick={() => createMutation.mutate()}>
              Add holiday
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="Name" htmlFor="holiday-name" required>
            <Input id="holiday-name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label="Date" htmlFor="holiday-date" required>
            <Input
              id="holiday-date"
              type="date"
              value={form.holidayDate}
              onChange={(event) => setForm({ ...form, holidayDate: event.target.value })}
            />
          </Field>
          <Field label="Description" htmlFor="holiday-description">
            <Textarea
              id="holiday-description"
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
            />
          </Field>
          <label className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
            <input type="checkbox" checked={form.isOptional} onChange={(event) => setForm({ ...form, isOptional: event.target.checked })} />
            <span>Optional holiday (employees may choose to work)</span>
          </label>
          <label className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
            <input type="checkbox" checked={form.isPaid} onChange={(event) => setForm({ ...form, isPaid: event.target.checked })} />
            <span>Paid holiday</span>
          </label>
          <label className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={form.extraPayIfWorked}
              onChange={(event) => setForm({ ...form, extraPayIfWorked: event.target.checked })}
            />
            <span>Double Pay</span>
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove holiday"
        message={`Remove ${deleteTarget?.name}? Attendance already marked as Holiday on that date is not changed.`}
        confirmLabel="Remove"
        tone="danger"
        loading={deleteMutation.isPending}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
      />
    </Card>
  )
}
