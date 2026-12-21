import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Pencil, Plus, Trash2 } from 'lucide-react'
import { ApiError, del, get, post, put } from '../../lib/api'
import { formatCurrency, formatDate, formatMonth, humanise, todayIso } from '../../lib/format'
import { useAuth } from '../../app/providers/AuthProvider'
import { useToast } from '../../app/providers/ToastProvider'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  Tabs,
} from '../../components/ui'
import { DataTable, type Column } from '../../components/tables/DataTable'
import { DepartmentMultiSelector, LocationMultiSelector, SectionMultiSelector, SupplyTypeMultiSelector, useSalaryStructures } from '../../components/forms/selectors'
import type {
  AssignmentAction,
  AssignmentPreview,
  EmployeeSalaryAssignment,
  SalaryComponent,
  SalaryStructure,
  StatutoryRatePeriod,
} from '../../types/api'

/**
 * Salary configuration: components, structures, and assigning a salary to an
 * employee. PF and ESI rates, the PF wage ceiling and the ESI wage limit belong
 * to each structure as dated periods - there is no separate statutory rule
 * engine or payroll policy to configure.
 */
export default function SalaryPage() {
  const { can } = useAuth()
  const [tab, setTab] = useState('structures')
  const canManageStructures = can('salary.structure.manage')

  const tabs = [
    { key: 'structures', label: 'Structures' },
    { key: 'components', label: 'Components' },
    ...(can('salary.manage') || can('salary.manage.team') ? [{ key: 'assign', label: 'Assign salary' }] : []),
    ...(canManageStructures ? [{ key: 'pf-esi', label: 'PF, ESI & policy' }] : []),
  ]

  return (
    <div className="page">
      <PageHeader
        title="Salary"
        description="Structures define the shape of a salary; each employee's amount and effective dates are assigned on top."
      />

      <Tabs tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'structures' ? <StructuresTab canManage={canManageStructures} /> : null}
      {tab === 'components' ? <ComponentsTab canManage={canManageStructures} /> : null}
      {tab === 'assign' ? <AssignTab /> : null}
      {tab === 'pf-esi' && canManageStructures ? <PfEsiTab /> : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Structures
// ---------------------------------------------------------------------------

interface StructureForm {
  name: string
  code: string
  salaryBasis: 'MONTHLY' | 'DAILY'
  isActive: boolean
  rows: { salaryComponentId: string; amount: string }[]
  pfEmployeeRate: string
  pfEmployerRate: string
  pfWageCeiling: string
  pfEpsRate: string
  esiEmployeeRate: string
  esiEmployerRate: string
  esiWageLimit: string
}

function emptyStructureForm(): StructureForm {
  return {
    name: '',
    code: '',
    salaryBasis: 'MONTHLY',
    isActive: true,
    rows: [{ salaryComponentId: '', amount: '' }],
    pfEmployeeRate: '12',
    pfEmployerRate: '12',
    pfWageCeiling: '15000',
    pfEpsRate: '8.33',
    esiEmployeeRate: '0.75',
    esiEmployerRate: '3.25',
    esiWageLimit: '21000',
  }
}

/** A server validation message that has no single `Field` to sit under. */
function FormError({ message }: { message: string }) {
  return (
    <p className="field-message field-message-error" role="alert">
      <AlertCircle size={12} aria-hidden /> {message}
    </p>
  )
}

function StructuresTab({ canManage }: { canManage: boolean }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<SalaryStructure | null>(null)
  const [creating, setCreating] = useState(false)

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['salary-structures', 'all'],
    queryFn: () => get<SalaryStructure[]>('/salary/structures', { activeOnly: 'false' }),
  })

  const { data: components } = useQuery({
    queryKey: ['salary-components', 'all'],
    queryFn: () => get<SalaryComponent[]>('/salary/components', { activeOnly: 'true' }),
  })

  const [form, setForm] = useState<StructureForm>(emptyStructureForm())
  // Validation lives on the server; its per-field messages are shown here,
  // keyed by form field (component rows as `rows.<index>.<field>`).
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const updateForm = (changes: Partial<StructureForm>, ...clear: string[]): void => {
    setForm({ ...form, ...changes })
    if (clear.some((key) => fieldErrors[key])) {
      setFieldErrors((current) => {
        const next = { ...current }
        for (const key of clear) delete next[key]
        return next
      })
    }
  }

  const openCreate = (): void => {
    setForm(emptyStructureForm())
    setFieldErrors({})
    setCreating(true)
  }

  // A structure's PF and ESI rates are dated periods, edited in the PF, ESI &
  // policy tab; the form sets them only for a new structure's first period.
  const openEdit = (structure: SalaryStructure): void => {
    setForm({
      ...emptyStructureForm(),
      name: structure.name,
      code: structure.code,
      salaryBasis: structure.salaryBasis,
      isActive: structure.isActive,
      rows: structure.components.map((component) => ({
        salaryComponentId: component.salaryComponentId,
        amount: String(component.amount),
      })),
    })
    setFieldErrors({})
    setEditing(structure)
  }

  // Empty component rows are not sent, so payload positions are mapped back to
  // form rows when the server reports an error on `components.<n>`.
  const sentRowIndexes = form.rows.flatMap((row, index) => (row.salaryComponentId ? [index] : []))

  const toFormField = (field: string): string => {
    const match = /^components\.(\d+)(?:\.(\w+))?$/.exec(field)
    if (!match) return field
    const rowIndex = sentRowIndexes[Number(match[1])]
    return rowIndex === undefined ? 'components' : `rows.${rowIndex}.${match[2] ?? 'salaryComponentId'}`
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      setFieldErrors({})
      const payload = {
        name: form.name,
        code: form.code.toUpperCase(),
        // Not on the form: an edit keeps the description it has.
        description: editing?.description ?? null,
        salaryBasis: form.salaryBasis,
        currencyCode: 'INR',
        isActive: form.isActive,
        ...(editing
          ? {}
          : {
              pfEmployeeRate: Number(form.pfEmployeeRate) || 0,
              pfEmployerRate: Number(form.pfEmployerRate) || 0,
              pfWageCeiling: Number(form.pfWageCeiling) || 0,
              pfEpsRate: Number(form.pfEpsRate) || 0,
              esiEmployeeRate: Number(form.esiEmployeeRate) || 0,
              esiEmployerRate: Number(form.esiEmployerRate) || 0,
              esiWageLimit: Number(form.esiWageLimit) || 0,
            }),
        components: form.rows
          .filter((row) => row.salaryComponentId)
          .map((row, index) => ({
            salaryComponentId: row.salaryComponentId,
            calculationType: 'FIXED' as const,
            amount: Number(row.amount) || 0,
            percentage: 0,
            displayOrder: index,
          })),
      }
      return editing ? put(`/salary/structures/${editing.id}`, payload) : post('/salary/structures', payload)
    },
    onSuccess: async () => {
      toast.success('Salary structure saved')
      setCreating(false)
      setEditing(null)
      await queryClient.invalidateQueries({ queryKey: ['salary-structures'] })
    },
    onError: (mutationError: Error) => {
      if (mutationError instanceof ApiError && mutationError.details.length > 0) {
        const errors: Record<string, string> = {}
        for (const detail of mutationError.details) {
          const key = detail.field ? toFormField(detail.field) : 'form'
          errors[key] ??= detail.message
        }
        setFieldErrors(errors)
        toast.error('Could not save the structure', mutationError.details.map((detail) => detail.message).join('. '))
        return
      }
      toast.error('Could not save the structure', mutationError.message)
    },
  })

  const columns: Column<SalaryStructure>[] = [
    {
      key: 'name',
      header: 'Structure',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <p className="subtle">{row.code}</p>
        </div>
      ),
    },
    { key: 'basis', header: 'Basis', render: (row) => <Badge tone="info">{humanise(row.salaryBasis)}</Badge> },
    { key: 'components', header: 'Components', align: 'right', render: (row) => row.components.length },
    {
      key: 'gross',
      header: 'Gross',
      align: 'right',
      render: (row) => (
        <span className="numeric">
          {formatCurrency(row.summary.fixedGross)}
          <span className="subtle">{row.salaryBasis === 'DAILY' ? ' / day' : ' / month'}</span>
        </span>
      ),
    },
    { key: 'status', header: 'Status', render: (row) => <StatusBadge status={row.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            render: (row: SalaryStructure) => (
              <Button size="sm" variant="ghost" onClick={() => openEdit(row)}>
                Edit
              </Button>
            ),
          },
        ]
      : []),
  ]

  const total = form.rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)

  return (
    <Card
      title="Salary structures"
      description="A structure is a template; the per-employee amount is set when the salary is assigned."
      actions={
        canManage ? (
          <Button size="sm" icon={<Plus size={14} />} onClick={openCreate}>
            Add structure
          </Button>
        ) : null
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
        emptyTitle="No salary structures yet"
        emptyDescription="Create one before assigning salaries."
        caption="Salary structures"
      />

      <Modal
        open={creating || editing !== null}
        title={editing ? `Edit ${editing.name}` : 'Add salary structure'}
        description="Amounts here are the full-period entitlement, before attendance is applied."
        size="lg"
        onClose={() => {
          setCreating(false)
          setEditing(null)
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setCreating(false)
                setEditing(null)
              }}
            >
              Cancel
            </Button>
            <Button loading={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              Save structure
            </Button>
          </>
        }
      >
        <div className="stack">
          {fieldErrors.form ? <FormError message={fieldErrors.form} /> : null}
          <div className="grid grid-2">
            <Field label="Name" htmlFor="structure-name" required error={fieldErrors.name}>
              <Input id="structure-name" value={form.name} onChange={(event) => updateForm({ name: event.target.value }, 'name')} />
            </Field>
            <Field
              label="Code"
              htmlFor="structure-code"
              required
              error={fieldErrors.code}
              hint="Up to 24 letters, digits, hyphens or underscores - no spaces."
            >
              <Input
                id="structure-code"
                value={form.code}
                disabled={Boolean(editing)}
                style={{ textTransform: 'uppercase' }}
                onChange={(event) => updateForm({ code: event.target.value.toUpperCase() }, 'code')}
              />
            </Field>
            <Field
              label="Salary basis"
              htmlFor="structure-basis"
              error={fieldErrors.salaryBasis}
              hint="Daily structures hold per-day amounts multiplied by paid days."
            >
              <Select
                id="structure-basis"
                value={form.salaryBasis}
                disabled={Boolean(editing)}
                onChange={(event) => updateForm({ salaryBasis: event.target.value as 'MONTHLY' | 'DAILY' }, 'salaryBasis')}
              >
                <option value="MONTHLY">Monthly</option>
                <option value="DAILY">Daily</option>
              </Select>
            </Field>
          </div>

          <div>
            <p className="field-label">Components</p>
            {fieldErrors.components ? <FormError message={fieldErrors.components} /> : null}
            <div className="stack" style={{ gap: '0.5rem', marginTop: '0.4rem' }}>
              {form.rows.map((row, index) => (
                <div key={index}>
                  <div className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
                    <Select
                      value={row.salaryComponentId}
                      aria-label={`Component ${index + 1}`}
                      onChange={(event) => {
                        const rows = [...form.rows]
                        rows[index] = { ...(rows[index] as { salaryComponentId: string; amount: string }), salaryComponentId: event.target.value }
                        updateForm({ rows }, `rows.${index}.salaryComponentId`, 'components')
                      }}
                    >
                      <option value="">Select a component</option>
                      {(components ?? []).map((component) => (
                        <option key={component.id} value={component.id}>
                          {component.name}
                        </option>
                      ))}
                    </Select>

                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      style={{ maxWidth: 160 }}
                      placeholder="Amount"
                      aria-label={`Amount for component ${index + 1}`}
                      value={row.amount}
                      onChange={(event) => {
                        const rows = [...form.rows]
                        rows[index] = { ...(rows[index] as { salaryComponentId: string; amount: string }), amount: event.target.value }
                        updateForm({ rows }, `rows.${index}.amount`)
                      }}
                    />

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setForm({ ...form, rows: form.rows.filter((_, position) => position !== index) })
                        // Row positions shift, so stale row errors no longer line up.
                        setFieldErrors((current) =>
                          Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('rows.'))),
                        )
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                  {fieldErrors[`rows.${index}.salaryComponentId`] ? (
                    <FormError message={fieldErrors[`rows.${index}.salaryComponentId`] as string} />
                  ) : null}
                  {fieldErrors[`rows.${index}.amount`] ? (
                    <FormError message={`Amount: ${fieldErrors[`rows.${index}.amount`] as string}`} />
                  ) : null}
                </div>
              ))}

              <Button
                variant="secondary"
                size="sm"
                icon={<Plus size={13} />}
                onClick={() => updateForm({ rows: [...form.rows, { salaryComponentId: '', amount: '' }] }, 'components')}
              >
                Add component
              </Button>
            </div>
          </div>

          <div className="breakdown-total">
            <span>Total</span>
            <span className="numeric">
              {formatCurrency(total)}
              {form.salaryBasis === 'DAILY' ? ' per day' : ' per month'}
            </span>
          </div>

          {editing ? (
            <p className="subtle">
              PF and ESI rates change by date: add or edit them in the <strong>PF, ESI &amp; policy</strong> tab.
            </p>
          ) : (
            <div>
              <p className="field-label">PF and ESI rates</p>
              <p className="subtle" style={{ marginTop: '0.2rem' }}>
                The starting rates, with the statutory PF wage ceiling (Rs 15,000) and ESI wage limit (Rs 21,000). To
                change any of them from a date, add a rate change in the PF, ESI &amp; policy tab.
              </p>
              <div className="grid grid-2" style={{ marginTop: '0.4rem' }}>
                <Field label="PF - employee %" htmlFor="pf-employee-rate" error={fieldErrors.pfEmployeeRate}>
                  <Input
                    id="pf-employee-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={form.pfEmployeeRate}
                    onChange={(event) => updateForm({ pfEmployeeRate: event.target.value }, 'pfEmployeeRate')}
                  />
                </Field>
                <Field label="PF - employer %" htmlFor="pf-employer-rate" error={fieldErrors.pfEmployerRate}>
                  <Input
                    id="pf-employer-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={form.pfEmployerRate}
                    onChange={(event) => updateForm({ pfEmployerRate: event.target.value }, 'pfEmployerRate')}
                  />
                </Field>
                <Field label="ESI - employee %" htmlFor="esi-employee-rate" error={fieldErrors.esiEmployeeRate}>
                  <Input
                    id="esi-employee-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={form.esiEmployeeRate}
                    onChange={(event) => updateForm({ esiEmployeeRate: event.target.value }, 'esiEmployeeRate')}
                  />
                </Field>
                <Field label="ESI - employer %" htmlFor="esi-employer-rate" error={fieldErrors.esiEmployerRate}>
                  <Input
                    id="esi-employer-rate"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={form.esiEmployerRate}
                    onChange={(event) => updateForm({ esiEmployerRate: event.target.value }, 'esiEmployerRate')}
                  />
                </Field>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const emptyComponentForm = { name: '', code: '', isActive: true, holidayExtraPay: true }

function ComponentsTab({ canManage }: { canManage: boolean }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<SalaryComponent | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<SalaryComponent | null>(null)
  const [form, setForm] = useState(emptyComponentForm)

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['salary-components', 'all'],
    queryFn: () => get<SalaryComponent[]>('/salary/components', { activeOnly: 'false' }),
  })

  const closeModal = () => {
    setModalOpen(false)
    setEditing(null)
    setForm(emptyComponentForm)
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name,
        code: form.code.toUpperCase(),
        isActive: form.isActive,
        holidayExtraPay: form.holidayExtraPay,
      }
      return editing ? put(`/salary/components/${editing.id}`, payload) : post('/salary/components', payload)
    },
    onSuccess: async () => {
      toast.success(editing ? 'Component updated' : 'Component created')
      closeModal()
      await queryClient.invalidateQueries({ queryKey: ['salary-components'] })
    },
    onError: (mutationError: Error) =>
      toast.error(editing ? 'Could not update the component' : 'Could not create the component', mutationError.message),
  })

  const deleteMutation = useMutation({
    mutationFn: (component: SalaryComponent) => del(`/salary/components/${component.id}`),
    onSuccess: async () => {
      toast.success('Component deleted')
      setDeleteTarget(null)
      await queryClient.invalidateQueries({ queryKey: ['salary-components'] })
    },
    onError: (mutationError: Error) => {
      setDeleteTarget(null)
      toast.error('Could not delete the component', mutationError.message)
    },
  })

  const openEdit = (component: SalaryComponent) => {
    setEditing(component)
    setForm({
      name: component.name,
      code: component.code,
      isActive: component.isActive,
      holidayExtraPay: component.holidayExtraPay,
    })
    setModalOpen(true)
  }

  const columns: Column<SalaryComponent>[] = [
    {
      key: 'name',
      header: 'Component',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <p className="subtle">{row.code}</p>
        </div>
      ),
    },
    {
      key: 'holidayExtraPay',
      header: 'Holiday pay',
      render: (row) => (row.holidayExtraPay ? 'Included' : <span className="subtle">Not included</span>),
    },
    { key: 'status', header: 'Status', render: (row) => <StatusBadge status={row.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right' as const,
            render: (row: SalaryComponent) => (
              <div className="row" style={{ gap: '0.4rem', justifyContent: 'flex-end' }}>
                <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => openEdit(row)}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setDeleteTarget(row)}>
                  Delete
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ]

  return (
    <Card
      title="Salary components"
      description="A component is a fixed, prorated earning, such as Basic or HRA. Every component counts toward a structure's PF and ESI wage; the PF, ESI & policy tab sets the ceiling and limit that cap it."
      actions={
        canManage ? (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setModalOpen(true)}>
            Add component
          </Button>
        ) : null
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
        emptyTitle="No components yet"
        caption="Salary components"
      />

      <Modal
        open={modalOpen}
        title={editing ? 'Edit salary component' : 'Add salary component'}
        onClose={closeModal}
        footer={
          <>
            <Button variant="secondary" onClick={closeModal}>
              Cancel
            </Button>
            <Button loading={saveMutation.isPending} disabled={!form.name || !form.code} onClick={() => saveMutation.mutate()}>
              {editing ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        <div className="stack">
          <div className="grid grid-2">
            <Field label="Name" htmlFor="component-name" required>
              <Input id="component-name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </Field>
            <Field label="Code" htmlFor="component-code" required>
              <Input
                id="component-code"
                value={form.code}
                style={{ textTransform: 'uppercase' }}
                onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })}
              />
            </Field>
          </div>

          <Field
            label="Holiday pay"
            htmlFor="component-holiday-extra-pay"
            hint="Untick to leave this component out of holiday pay: it is not paid for a holiday the employee rests on, nor in the extra day's pay for working one. It is still paid for every day worked - a worked holiday included - and for paid leave."
          >
            <label className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
              <input
                id="component-holiday-extra-pay"
                type="checkbox"
                checked={form.holidayExtraPay}
                onChange={(event) => setForm({ ...form, holidayExtraPay: event.target.checked })}
              />
              <span>Include in holiday pay</span>
            </label>
          </Field>

          {editing ? (
            <label className="row" style={{ gap: '0.5rem', alignItems: 'center' }}>
              <input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} />
              <span>Active</span>
            </label>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete salary component"
        message={`Delete "${deleteTarget?.name}"? This only works if it is not used by any salary structure - otherwise, deactivate it instead.`}
        confirmLabel="Delete"
        tone="danger"
        loading={deleteMutation.isPending}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
      />
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Assigning a salary
// ---------------------------------------------------------------------------

interface AssignForm {
  salaryStructureId: string
  effectiveFrom: string
  overrideAmount: string
  notes: string
}

const emptyAssignForm: AssignForm = { salaryStructureId: '', effectiveFrom: '', overrideAmount: '', notes: '' }

/** "Skilled - Daily, 01 Apr 2026 → 30 Sep 2026" or "… → ongoing". */
function periodText(name: string | null, from: string, to: string | null): string {
  return `${name ?? 'Unknown structure'}, ${formatDate(from)} → ${to ? formatDate(to) : 'ongoing'}`
}

const ACTION_LABEL: Record<AssignmentAction, { label: string; tone: 'info' | 'warning' | 'success' | 'neutral' }> = {
  NEW: { label: 'New', tone: 'success' },
  REPLACE: { label: 'Replaces', tone: 'warning' },
  SPLIT: { label: 'Changes from date', tone: 'info' },
  UNCHANGED: { label: 'No change', tone: 'neutral' },
}

/**
 * Assigns a structure, from a date, to any number of employees at once: tick
 * them in the table, choose the structure and date, then confirm what will
 * change. A date that already starts an employee's assignment changes that
 * assignment; any other date starts a new one that runs until their next
 * change (assignment-plan.ts on the server).
 */
function AssignTab() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { data: structures } = useSalaryStructures()

  const [form, setForm] = useState<AssignForm>(emptyAssignForm)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [departmentIds, setDepartmentIds] = useState<string[]>([])
  const [sectionIds, setSectionIds] = useState<string[]>([])
  const [locationIds, setLocationIds] = useState<string[]>([])
  const [supplyTypeIds, setSupplyTypeIds] = useState<string[]>([])
  const [structureFilter, setStructureFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'CURRENT' | 'ALL'>('CURRENT')
  const [preview, setPreview] = useState<AssignmentPreview | null>(null)
  const [historyFor, setHistoryFor] = useState<EmployeeSalaryAssignment | null>(null)

  // The table shows the structure each employee has on the chosen date, or today.
  const onDate = form.effectiveFrom || todayIso()

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['salary-assignments', onDate],
    queryFn: () => get<EmployeeSalaryAssignment[]>('/salary/assignments', { date: onDate }),
    placeholderData: (previous) => previous,
  })

  const { data: history, isFetching: historyLoading } = useQuery({
    queryKey: ['employee', historyFor?.employeeId, 'salary'],
    queryFn: () =>
      get<{
        assignments: {
          id: string
          effectiveFrom: string
          effectiveTo: string | null
          structureName: string | null
          overrideAmount: number | null
          notes: string | null
        }[]
      }>(`/employees/${historyFor?.employeeId}/salary`),
    enabled: Boolean(historyFor),
  })

  const query = search.trim().toLowerCase()
  const rows = (data ?? []).filter((row) => {
    if (statusFilter === 'CURRENT' && row.employmentStatus !== 'ACTIVE' && row.employmentStatus !== 'ON_NOTICE') return false
    if (departmentIds.length > 0 && !departmentIds.includes(row.departmentId ?? '')) return false
    if (sectionIds.length > 0 && !sectionIds.includes(row.designationId ?? '')) return false
    if (locationIds.length > 0 && !locationIds.includes(row.locationId ?? '')) return false
    if (supplyTypeIds.length > 0 && !supplyTypeIds.includes(row.employeeTypeId ?? '')) return false
    if (structureFilter === 'NONE' && row.assignment) return false
    if (structureFilter && structureFilter !== 'NONE' && row.assignment?.salaryStructureId !== structureFilter) return false
    if (query && !row.employeeName.toLowerCase().includes(query) && !row.employeeCode.toLowerCase().includes(query)) return false
    return true
  })

  const toggle = (employeeId: string): void =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(employeeId)) next.delete(employeeId)
      else next.add(employeeId)
      return next
    })
  const allShownSelected = rows.length > 0 && rows.every((row) => selected.has(row.employeeId))
  const toggleAllShown = (): void =>
    setSelected((current) => {
      const next = new Set(current)
      for (const row of rows) {
        if (allShownSelected) next.delete(row.employeeId)
        else next.add(row.employeeId)
      }
      return next
    })

  const selectedStructure = structures?.find((structure) => structure.id === form.salaryStructureId)
  const payload = () => ({
    employeeIds: [...selected],
    salaryStructureId: form.salaryStructureId,
    effectiveFrom: form.effectiveFrom,
    overrideAmount: form.overrideAmount ? Number(form.overrideAmount) : null,
    notes: form.notes.trim() || null,
  })

  // Nothing is saved until the admin has seen, and confirmed, what changes.
  const previewMutation = useMutation({
    mutationFn: async () => (await post<AssignmentPreview>('/salary/assignments/preview', payload())).data,
    onSuccess: setPreview,
    onError: (mutationError: Error) => toast.error('Could not check the assignment', errorText(mutationError)),
  })

  const assignMutation = useMutation({
    mutationFn: () => post<{ assigned: number; unchanged: number }>('/salary/assignments', payload()),
    onSuccess: async (response) => {
      const { assigned, unchanged } = response.data
      toast.success(
        `Salary assigned to ${assigned} employee${assigned === 1 ? '' : 's'}`,
        unchanged > 0 ? `${unchanged} already had this structure and were left as they were.` : undefined,
      )
      setPreview(null)
      setSelected(new Set())
      await queryClient.invalidateQueries({ queryKey: ['salary-assignments'] })
      await queryClient.invalidateQueries({ queryKey: ['employee'] })
    },
    onError: (mutationError: Error) => toast.error('Could not assign the salary', errorText(mutationError)),
  })

  const columns: Column<EmployeeSalaryAssignment>[] = [
    {
      key: 'select',
      header: '',
      width: '40px',
      render: (row) => (
        <input
          type="checkbox"
          checked={selected.has(row.employeeId)}
          aria-label={`Select ${row.employeeName}`}
          onClick={(event) => event.stopPropagation()}
          onChange={() => toggle(row.employeeId)}
        />
      ),
    },
    {
      key: 'employee',
      header: 'Employee',
      render: (row) => (
        <div>
          <strong>{row.employeeName}</strong>
          <p className="subtle">
            {row.employeeCode}
            {row.employmentStatus !== 'ACTIVE' ? ` · ${humanise(row.employmentStatus)}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'department',
      header: 'Department',
      hideOnMobile: true,
      render: (row) => row.departmentName ?? <span className="subtle">—</span>,
    },
    {
      key: 'structure',
      header: `Structure on ${formatDate(onDate)}`,
      render: (row) =>
        row.assignment ? (
          <div>
            {row.assignment.structureName}
            <p className="subtle">
              {formatDate(row.assignment.effectiveFrom)} → {row.assignment.effectiveTo ? formatDate(row.assignment.effectiveTo) : 'ongoing'}
              {row.assignment.overrideAmount !== null ? ` · ${formatCurrency(row.assignment.overrideAmount)}` : ''}
            </p>
          </div>
        ) : (
          <span className="subtle">Not assigned</span>
        ),
    },
    {
      key: 'history',
      header: '',
      align: 'right',
      render: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={(event) => {
            event.stopPropagation()
            setHistoryFor(row)
          }}
        >
          History
        </Button>
      ),
    },
  ]

  const changes = preview?.employees.filter((employee) => employee.action !== 'UNCHANGED') ?? []
  const counts = (preview?.employees ?? []).reduce<Partial<Record<AssignmentAction, number>>>(
    (sum, employee) => ({ ...sum, [employee.action]: (sum[employee.action] ?? 0) + 1 }),
    {},
  )
  const ready = selected.size > 0 && Boolean(form.salaryStructureId) && Boolean(form.effectiveFrom)

  return (
    <div className="stack">
      <Card
        title="Assign a salary structure"
        description="Tick the employees below, then choose the structure and the date it starts. A date on which an employee's assignment already starts changes that assignment; any other date starts a new one that runs until their next change."
      >
        <div className="stack">
          <div className="grid grid-2">
            <Field label="Salary structure" htmlFor="assign-structure" required>
              <Select
                id="assign-structure"
                value={form.salaryStructureId}
                onChange={(event) => setForm({ ...form, salaryStructureId: event.target.value })}
              >
                <option value="">Select a structure</option>
                {(structures ?? []).map((structure) => (
                  <option key={structure.id} value={structure.id}>
                    {structure.name} ({humanise(structure.salaryBasis)})
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Effective from" htmlFor="assign-from" required hint="Any date, past or future.">
              <Input
                id="assign-from"
                type="date"
                value={form.effectiveFrom}
                onChange={(event) => setForm({ ...form, effectiveFrom: event.target.value })}
              />
            </Field>

            <Field
              label={selectedStructure?.salaryBasis === 'DAILY' ? 'Daily rate (optional)' : 'Monthly gross (optional)'}
              htmlFor="assign-amount"
              hint={
                selectedStructure
                  ? `Leave blank to use the structure's total of ${formatCurrency(selectedStructure.summary.fixedGross)}. Applies to every selected employee.`
                  : "Leave blank to use the structure's total."
              }
            >
              <Input
                id="assign-amount"
                type="number"
                step="0.01"
                min="0"
                value={form.overrideAmount}
                onChange={(event) => setForm({ ...form, overrideAmount: event.target.value })}
              />
            </Field>

            <Field label="Notes" htmlFor="assign-notes">
              <Input id="assign-notes" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
            </Field>
          </div>

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span className="muted">
              {selected.size === 0
                ? 'No employees selected yet.'
                : `${selected.size} employee${selected.size === 1 ? '' : 's'} selected.`}
            </span>
            <Button loading={previewMutation.isPending} disabled={!ready} onClick={() => previewMutation.mutate()}>
              Review and assign
            </Button>
          </div>
        </div>
      </Card>

      <Card title="Employees" padded={false}>
        <div className="filter-bar">
          <SearchInput value={search} onChange={setSearch} placeholder="Employee name or code" />
          <Field label="Department" htmlFor="assign-department">
            <DepartmentMultiSelector id="assign-department" value={departmentIds} onChange={setDepartmentIds} />
          </Field>
          <Field label="Section" htmlFor="assign-section">
            <SectionMultiSelector departmentIds={departmentIds} id="assign-section" value={sectionIds} onChange={setSectionIds} />
          </Field>
          <Field label="Location" htmlFor="assign-location">
            <LocationMultiSelector departmentIds={departmentIds} sectionIds={sectionIds} id="assign-location" value={locationIds} onChange={setLocationIds} />
          </Field>
          <Field label="Supply type" htmlFor="assign-supply-type">
            <SupplyTypeMultiSelector id="assign-supply-type" value={supplyTypeIds} onChange={setSupplyTypeIds} />
          </Field>
          <Field label={`Structure on ${formatDate(onDate)}`} htmlFor="assign-structure-filter">
            <Select id="assign-structure-filter" value={structureFilter} onChange={(event) => setStructureFilter(event.target.value)}>
              <option value="">Any structure</option>
              <option value="NONE">Not assigned</option>
              {(structures ?? []).map((structure) => (
                <option key={structure.id} value={structure.id}>
                  {structure.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Employees" htmlFor="assign-status-filter">
            <Select
              id="assign-status-filter"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as 'CURRENT' | 'ALL')}
            >
              <option value="CURRENT">Current employees</option>
              <option value="ALL">Everyone</option>
            </Select>
          </Field>
          <div className="filter-bar-actions">
            <Button variant="secondary" size="sm" disabled={rows.length === 0} onClick={toggleAllShown}>
              {allShownSelected ? `Unselect the ${rows.length} shown` : `Select the ${rows.length} shown`}
            </Button>
            {selected.size > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                Clear selection ({selected.size})
              </Button>
            ) : null}
          </div>
        </div>

        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.employeeId}
          loading={isFetching}
          error={error}
          onRetry={() => void refetch()}
          onRowClick={(row) => toggle(row.employeeId)}
          emptyTitle="No employees match"
          emptyDescription="Change the filters above to see more employees."
          caption="Employees and their salary structure"
        />
      </Card>

      <Modal
        open={preview !== null}
        title="Confirm salary assignment"
        size="lg"
        onClose={() => !assignMutation.isPending && setPreview(null)}
        footer={
          <>
            <Button variant="secondary" disabled={assignMutation.isPending} onClick={() => setPreview(null)}>
              Cancel
            </Button>
            <Button loading={assignMutation.isPending} disabled={changes.length === 0} onClick={() => assignMutation.mutate()}>
              {changes.length === 0
                ? 'Nothing to change'
                : `Assign to ${changes.length} employee${changes.length === 1 ? '' : 's'}`}
            </Button>
          </>
        }
      >
        {preview ? (
          <div className="stack">
            <p>
              <strong>{preview.structure.name}</strong> from <strong>{formatDate(preview.effectiveFrom)}</strong>
              {preview.overrideAmount !== null
                ? ` at ${formatCurrency(preview.overrideAmount)} ${preview.structure.salaryBasis === 'DAILY' ? 'per day' : 'per month'}`
                : ''}
              .
            </p>

            <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
              {(Object.keys(ACTION_LABEL) as AssignmentAction[])
                .filter((action) => counts[action])
                .map((action) => (
                  <Badge key={action} tone={ACTION_LABEL[action].tone}>
                    {ACTION_LABEL[action].label}: {counts[action]}
                  </Badge>
                ))}
            </div>

            {preview.payroll.toRecalculate.length > 0 ? (
              <p className="alert alert-warning">
                Payroll for {preview.payroll.toRecalculate.map((run) => formatMonth(run.year, run.month)).join(', ')} is
                not approved yet: calculate it again to apply this change.
              </p>
            ) : null}
            {preview.payroll.approved.length > 0 ? (
              <p className="alert alert-info">
                Payroll for {preview.payroll.approved.map((run) => formatMonth(run.year, run.month)).join(', ')} is already
                approved and keeps the figures it was approved with.
              </p>
            ) : null}

            <div className="breakdown-list" style={{ maxHeight: '22rem', overflowY: 'auto' }}>
              {preview.employees.map((employee) => (
                <div key={employee.employeeId} className="breakdown-row">
                  <span>
                    <strong>{employee.employeeName}</strong> <span className="subtle">{employee.employeeCode}</span>
                    <p className="subtle">
                      {employee.action === 'UNCHANGED'
                        ? `Already on ${employee.current?.structureName ?? preview.structure.name} on this date.`
                        : employee.action === 'REPLACE' && employee.current
                          ? `Now: ${periodText(employee.current.structureName, employee.current.effectiveFrom, employee.current.effectiveTo)} — changed to ${preview.structure.name}.`
                          : employee.action === 'SPLIT' && employee.current && employee.currentEndsOn
                            ? `Now: ${periodText(employee.current.structureName, employee.current.effectiveFrom, employee.current.effectiveTo)} — ends ${formatDate(employee.currentEndsOn)}, then ${periodText(preview.structure.name, preview.effectiveFrom, employee.effectiveTo)}.`
                            : `No structure on this date — ${periodText(preview.structure.name, preview.effectiveFrom, employee.effectiveTo)}.`}
                    </p>
                  </span>
                  <Badge tone={ACTION_LABEL[employee.action].tone}>{ACTION_LABEL[employee.action].label}</Badge>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={historyFor !== null}
        title={historyFor ? `Salary history — ${historyFor.employeeName}` : ''}
        onClose={() => setHistoryFor(null)}
      >
        {historyLoading && !history ? (
          <p className="muted">Loading…</p>
        ) : history && history.assignments.length > 0 ? (
          <div className="breakdown-list">
            {history.assignments.map((assignment) => (
              <div key={assignment.id} className="breakdown-row">
                <span>
                  {formatDate(assignment.effectiveFrom)} → {assignment.effectiveTo ? formatDate(assignment.effectiveTo) : 'ongoing'}
                  <p className="subtle">
                    {assignment.structureName}
                    {assignment.notes ? ` · ${assignment.notes}` : ''}
                  </p>
                </span>
                <span className="numeric">
                  {assignment.overrideAmount === null ? 'Structure default' : formatCurrency(assignment.overrideAmount)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">No salary assigned yet.</p>
        )}
      </Modal>
    </div>
  )
}

// ---------------------------------------------------------------------------
// PF, ESI & policy
// ---------------------------------------------------------------------------

interface RateForm {
  /** The period being edited; null for a new rate change. */
  rateId: string | null
  /** The first period has no start date: it covers every date before the next change. */
  isFirst: boolean
  effectiveFrom: string
  pfEmployeeRate: string
  pfEmployerRate: string
  pfWageCeiling: string
  pfEpsRate: string
  esiEmployeeRate: string
  esiEmployerRate: string
  esiWageLimit: string
}

function rateFormFrom(rate: StatutoryRatePeriod, changes: Partial<RateForm> = {}): RateForm {
  return {
    rateId: rate.id,
    isFirst: rate.effectiveFrom === null,
    effectiveFrom: rate.effectiveFrom ?? '',
    pfEmployeeRate: String(rate.pfEmployeeRate),
    pfEmployerRate: String(rate.pfEmployerRate),
    pfWageCeiling: String(rate.pfWageCeiling),
    pfEpsRate: String(rate.pfEpsRate),
    esiEmployeeRate: String(rate.esiEmployeeRate),
    esiEmployerRate: String(rate.esiEmployerRate),
    esiWageLimit: String(rate.esiWageLimit),
    ...changes,
  }
}

/** "01 Apr 2026 → 30 Sep 2026", with the first period starting at "Start" and the latest running "onwards". */
function periodLabel(rate: StatutoryRatePeriod): string {
  return `${rate.effectiveFrom ? formatDate(rate.effectiveFrom) : 'Start'} → ${
    rate.effectiveTo ? formatDate(rate.effectiveTo) : 'onwards'
  }`
}

function errorText(error: Error): string {
  return error instanceof ApiError && error.details.length > 0
    ? error.details.map((detail) => detail.message).join('. ')
    : error.message
}

/**
 * PF is deducted, on both sides, on the wage up to the PF wage ceiling; ESI
 * applies, on both sides, only when the structure's gross is at or below the
 * ESI wage limit. Rates, ceiling and limit change over time, so each structure
 * keeps them as periods: each is in force from its date until the next one
 * starts, and payroll uses the period in force on the last day of the run.
 */
function PfEsiTab() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [structureId, setStructureId] = useState<string | null>(null)
  const [rateForm, setRateForm] = useState<RateForm | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<StatutoryRatePeriod | null>(null)

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['salary-structures', 'all'],
    queryFn: () => get<SalaryStructure[]>('/salary/structures', { activeOnly: 'false' }),
  })

  const structure = data?.find((row) => row.id === structureId) ?? null

  const closeModal = (): void => {
    setStructureId(null)
    setRateForm(null)
    setDeleteTarget(null)
  }

  const saveMutation = useMutation({
    mutationFn: (values: RateForm) => {
      const payload = {
        effectiveFrom: values.isFirst ? null : values.effectiveFrom,
        pfEmployeeRate: Number(values.pfEmployeeRate) || 0,
        pfEmployerRate: Number(values.pfEmployerRate) || 0,
        pfWageCeiling: Number(values.pfWageCeiling) || 0,
        pfEpsRate: Number(values.pfEpsRate) || 0,
        esiEmployeeRate: Number(values.esiEmployeeRate) || 0,
        esiEmployerRate: Number(values.esiEmployerRate) || 0,
        esiWageLimit: Number(values.esiWageLimit) || 0,
      }
      return values.rateId
        ? put(`/salary/structures/${structureId}/statutory-rates/${values.rateId}`, payload)
        : post(`/salary/structures/${structureId}/statutory-rates`, payload)
    },
    onSuccess: async (_, values) => {
      toast.success(values.rateId ? 'PF and ESI rates updated' : 'Rate change added')
      setRateForm(null)
      await queryClient.invalidateQueries({ queryKey: ['salary-structures'] })
    },
    onError: (mutationError: Error) => toast.error('Could not save the rates', errorText(mutationError)),
  })

  const deleteMutation = useMutation({
    mutationFn: (rate: StatutoryRatePeriod) => del(`/salary/structures/${structureId}/statutory-rates/${rate.id}`),
    onSuccess: async () => {
      toast.success('Rate change removed')
      setDeleteTarget(null)
      await queryClient.invalidateQueries({ queryKey: ['salary-structures'] })
    },
    onError: (mutationError: Error) => toast.error('Could not remove the rate change', errorText(mutationError)),
  })

  const columns: Column<SalaryStructure>[] = [
    {
      key: 'name',
      header: 'Structure',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <p className="subtle">{row.code}</p>
        </div>
      ),
    },
    {
      key: 'pf',
      header: 'PF (employee / employer)',
      align: 'right',
      render: (row) =>
        row.currentStatutoryRate ? (
          <span className="numeric">
            {row.currentStatutoryRate.pfEmployeeRate}% / {row.currentStatutoryRate.pfEmployerRate}%
            <p className="subtle">Ceiling {formatCurrency(row.currentStatutoryRate.pfWageCeiling)}</p>
          </span>
        ) : (
          <span className="subtle">Not set</span>
        ),
    },
    {
      key: 'esi',
      header: 'ESI (employee / employer)',
      align: 'right',
      render: (row) =>
        row.currentStatutoryRate ? (
          <span className="numeric">
            {row.currentStatutoryRate.esiEmployeeRate}% / {row.currentStatutoryRate.esiEmployerRate}%
            <p className="subtle">Limit {formatCurrency(row.currentStatutoryRate.esiWageLimit)}</p>
          </span>
        ) : (
          <span className="subtle">Not set</span>
        ),
    },
    {
      key: 'period',
      header: 'In force',
      hideOnMobile: true,
      render: (row) => {
        const current = row.currentStatutoryRate
        const next = current ? row.statutoryRates[row.statutoryRates.findIndex((rate) => rate.id === current.id) + 1] : undefined
        return (
          <div>
            {current?.effectiveFrom ? `Since ${formatDate(current.effectiveFrom)}` : 'From the start'}
            {next?.effectiveFrom ? <p className="subtle">Changes on {formatDate(next.effectiveFrom)}</p> : null}
          </div>
        )
      },
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (row) => (
        <Button size="sm" variant="ghost" onClick={() => setStructureId(row.id)}>
          Rates
        </Button>
      ),
    },
  ]

  const rateColumns: Column<StatutoryRatePeriod>[] = [
    {
      key: 'period',
      header: 'Period',
      render: (rate) => (
        <div>
          {periodLabel(rate)}
          {rate.id === structure?.currentStatutoryRate?.id ? (
            <p>
              <Badge tone="success">In force</Badge>
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'pf',
      header: 'PF',
      align: 'right',
      render: (rate) => (
        <span className="numeric">
          {rate.pfEmployeeRate}% / {rate.pfEmployerRate}%
          <p className="subtle">
            Ceiling {formatCurrency(rate.pfWageCeiling)} · EPS {rate.pfEpsRate}%
          </p>
        </span>
      ),
    },
    {
      key: 'esi',
      header: 'ESI',
      align: 'right',
      render: (rate) => (
        <span className="numeric">
          {rate.esiEmployeeRate}% / {rate.esiEmployerRate}%
          <p className="subtle">Limit {formatCurrency(rate.esiWageLimit)}</p>
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (rate) => (
        <div className="row" style={{ gap: '0.4rem', justifyContent: 'flex-end' }}>
          <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => setRateForm(rateFormFrom(rate))}>
            Edit
          </Button>
          {rate.effectiveFrom ? (
            <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setDeleteTarget(rate)}>
              Remove
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  // A new rate change starts from the latest period's values.
  const latest = structure?.statutoryRates[structure.statutoryRates.length - 1]
  const updateRate = (changes: Partial<RateForm>): void => setRateForm(rateForm ? { ...rateForm, ...changes } : null)

  return (
    <Card
      title="PF, ESI & policy"
      description="PF is deducted, on both sides, on the wage up to the PF wage ceiling. ESI applies, on both sides, only when a structure's monthly gross (26 days' pay for a daily structure) is at or below the ESI wage limit, and is deducted on the wage up to that limit. Rates change by date: each period is in force from its date until the next one starts, and payroll uses the period in force on the last day of the run."
      padded={false}
    >
      <DataTable
        columns={columns}
        rows={data ?? []}
        rowKey={(row) => row.id}
        loading={isFetching}
        error={error}
        onRetry={() => void refetch()}
        emptyTitle="No salary structures yet"
        emptyDescription="Create a structure in the Structures tab first."
        caption="PF and ESI rates in force today, by structure"
      />

      <Modal
        open={structure !== null}
        title={
          structure
            ? deleteTarget
              ? `Remove rate change — ${structure.name}`
              : rateForm
                ? `${rateForm.rateId ? 'Edit rates' : 'Add a rate change'} — ${structure.name}`
                : `PF and ESI rates — ${structure.name}`
            : ''
        }
        description={
          rateForm || deleteTarget
            ? undefined
            : 'Approved payroll keeps the rates it was calculated with; a run not yet approved picks up a change when it is calculated again.'
        }
        size="lg"
        onClose={closeModal}
        footer={
          deleteTarget ? (
            <>
              <Button variant="secondary" disabled={deleteMutation.isPending} onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={deleteMutation.isPending} onClick={() => deleteMutation.mutate(deleteTarget)}>
                Remove
              </Button>
            </>
          ) : rateForm ? (
            <>
              <Button variant="secondary" onClick={() => setRateForm(null)}>
                Back
              </Button>
              <Button
                loading={saveMutation.isPending}
                disabled={!rateForm.isFirst && !rateForm.effectiveFrom}
                onClick={() => saveMutation.mutate(rateForm)}
              >
                Save
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={closeModal}>
                Close
              </Button>
              <Button
                icon={<Plus size={14} />}
                disabled={!latest}
                onClick={() => latest && setRateForm(rateFormFrom(latest, { rateId: null, isFirst: false, effectiveFrom: '' }))}
              >
                Add rate change
              </Button>
            </>
          )
        }
      >
        {deleteTarget ? (
          <p className="confirm-message">
            Remove the rates starting {formatDate(deleteTarget.effectiveFrom)}? The period before it runs on in its place.
            Approved payroll keeps the rates it was calculated with.
          </p>
        ) : null}

        {structure && !rateForm && !deleteTarget ? (
          <DataTable
            columns={rateColumns}
            rows={structure.statutoryRates}
            rowKey={(rate) => rate.id}
            emptyTitle="No PF and ESI rates yet"
            caption={`PF and ESI rate periods for ${structure.name}`}
          />
        ) : null}

        {rateForm ? (
          <div className="stack">
            {rateForm.isFirst ? (
              <p className="subtle">
                This is the first period: it covers every date before the next rate change, so it has no start date.
              </p>
            ) : (
              <Field
                label="Effective from"
                htmlFor="rate-effective-from"
                required
                hint="These rates apply from this date until the next rate change; the period before ends the day before."
              >
                <Input
                  id="rate-effective-from"
                  type="date"
                  value={rateForm.effectiveFrom}
                  onChange={(event) => updateRate({ effectiveFrom: event.target.value })}
                />
              </Field>
            )}
            <div className="grid grid-2">
              <Field label="PF - employee %" htmlFor="rate-pf-employee">
                <Input
                  id="rate-pf-employee"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={rateForm.pfEmployeeRate}
                  onChange={(event) => updateRate({ pfEmployeeRate: event.target.value })}
                />
              </Field>
              <Field label="PF - employer %" htmlFor="rate-pf-employer">
                <Input
                  id="rate-pf-employer"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={rateForm.pfEmployerRate}
                  onChange={(event) => updateRate({ pfEmployerRate: event.target.value })}
                />
              </Field>
              <Field
                label="PF wage ceiling"
                htmlFor="rate-pf-ceiling"
                hint="Both sides are calculated on the wage up to this amount. 0 means no ceiling."
              >
                <Input
                  id="rate-pf-ceiling"
                  type="number"
                  step="0.01"
                  min="0"
                  value={rateForm.pfWageCeiling}
                  onChange={(event) => updateRate({ pfWageCeiling: event.target.value })}
                />
              </Field>
              <Field
                label="PF employer - EPS share %"
                htmlFor="rate-pf-eps"
                hint="Out of the employer %, how much goes to the Pension Scheme (EPS); the rest goes to EPF."
              >
                <Input
                  id="rate-pf-eps"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={rateForm.pfEpsRate}
                  onChange={(event) => updateRate({ pfEpsRate: event.target.value })}
                />
              </Field>
              <Field label="ESI - employee %" htmlFor="rate-esi-employee">
                <Input
                  id="rate-esi-employee"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={rateForm.esiEmployeeRate}
                  onChange={(event) => updateRate({ esiEmployeeRate: event.target.value })}
                />
              </Field>
              <Field label="ESI - employer %" htmlFor="rate-esi-employer">
                <Input
                  id="rate-esi-employer"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={rateForm.esiEmployerRate}
                  onChange={(event) => updateRate({ esiEmployerRate: event.target.value })}
                />
              </Field>
              <Field
                label="ESI wage limit"
                htmlFor="rate-esi-limit"
                hint="ESI applies only when the structure's monthly gross (26 days' pay for a daily structure) is at or below this amount, and is deducted on the month's wage up to it. 0 means always applies, uncapped."
              >
                <Input
                  id="rate-esi-limit"
                  type="number"
                  step="0.01"
                  min="0"
                  value={rateForm.esiWageLimit}
                  onChange={(event) => updateRate({ esiWageLimit: event.target.value })}
                />
              </Field>
            </div>
          </div>
        ) : null}
      </Modal>

    </Card>
  )
}
