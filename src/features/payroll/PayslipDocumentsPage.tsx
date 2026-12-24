import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Award, FileDown, FileSignature, ScrollText } from 'lucide-react'
import { download, get } from '../../lib/api'
import { formatCurrency } from '../../lib/format'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Card, Field, Input, PageHeader, Select, Spinner } from '../../components/ui'
import { DocumentUploader, EmployeeSelector } from '../../components/forms/selectors'
import { useAuth } from '../../app/providers/AuthProvider'
import ResignationsPanel from '../resignations/ResignationsPanel'
import type { EmployeeSummary, Resignation } from '../../types/api'

/**
 * Payslips, No Objection and Experience Certificates and Letters of
 * Appointment, downloaded one employee at a time.
 *
 * Payslips come as a single PDF with a page per month over the chosen range;
 * only months whose payroll has been approved are offered. Neither the NOC nor
 * the appointment letter is tied to a month - both are generated from the
 * employee's current record. The two certificates are issued only once the
 * employee's resignation letter has been verified by their supervisor and
 * manager and approved by an administrator.
 */

interface PayslipMonth {
  year: number
  month: number
  /** YYYY-MM */
  value: string
  monthLabel: string
  netSalary: number
}

export default function PayslipDocumentsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()

  const [employeeId, setEmployeeId] = useState('')
  const [employee, setEmployee] = useState<EmployeeSummary | undefined>()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [purpose, setPurpose] = useState('')
  const [otherInformation, setOtherInformation] = useState('')

  const monthsQuery = useQuery({
    queryKey: ['payslips', 'months', employeeId],
    queryFn: () => get<PayslipMonth[]>('/payslips/months', { employeeId }),
    enabled: Boolean(employeeId),
  })

  // Oldest first, so a range reads left to right.
  const months = useMemo(() => [...(monthsQuery.data ?? [])].reverse(), [monthsQuery.data])

  // A new employee starts on their most recent payslip.
  useEffect(() => {
    const latest = months[months.length - 1]?.value ?? ''
    setFrom(latest)
    setTo(latest)
  }, [months])

  const monthsInRange = months.filter((month) => month.value >= from && month.value <= to)

  const changeFrom = (value: string): void => {
    setFrom(value)
    if (to < value) setTo(value)
  }

  const payslipMutation = useMutation({
    mutationFn: () => {
      const name =
        from === to
          ? `payslip-${employee?.employeeCode ?? 'employee'}-${from}.pdf`
          : `payslips-${employee?.employeeCode ?? 'employee'}-${from}_to_${to}.pdf`
      return download('/payslips/range', name, { employeeId, from, to })
    },
    onError: (error: Error) => toast.error('Could not download the payslips', error.message),
  })

  const nocMutation = useMutation({
    mutationFn: () =>
      download('/noc', `noc-${employee?.employeeCode ?? 'employee'}.pdf`, {
        employeeId,
        purpose: purpose.trim() || undefined,
      }),
    onError: (error: Error) => toast.error('Could not create the certificate', error.message),
  })

  const experienceMutation = useMutation({
    mutationFn: () =>
      download('/experience-certificate', `experience-certificate-${employee?.employeeCode ?? 'employee'}.pdf`, { employeeId }),
    onError: (error: Error) => toast.error('Could not create the certificate', error.message),
  })

  // The certificates follow the resignation: only an approved one unlocks them.
  const { can } = useAuth()
  const resignationsQuery = useQuery({
    queryKey: ['resignations', employeeId, 'all'],
    queryFn: () => get<Resignation[]>('/resignations', { status: 'all', limit: 50, employeeId }),
    enabled: Boolean(employeeId),
  })
  const resignations = resignationsQuery.data ?? []
  const approved = resignations.some((item) => item.status === 'APPROVED')
  const inProgress = resignations.some((item) => item.stage !== null)
  const canStartResignation = can('employee.update') || can('employee.update.team')
  const refreshResignations = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['resignations'] })
    void queryClient.invalidateQueries({ queryKey: ['employee', employeeId] })
  }
  const certificateHint = approved ? null : (
    <p className="field-message">
      Available once the employee's resignation letter is verified by their supervisor and manager and approved by an admin.
    </p>
  )

  const appointmentMutation = useMutation({
    mutationFn: () =>
      download('/appointment-letter', `appointment-letter-${employee?.employeeCode ?? 'employee'}.pdf`, {
        employeeId,
        otherInformation: otherInformation.trim() || undefined,
      }),
    onError: (error: Error) => toast.error('Could not create the appointment letter', error.message),
  })

  const noMonths = Boolean(employeeId) && !monthsQuery.isLoading && months.length === 0

  return (
    <div className="page">
      <PageHeader
        title="Payslips & letters"
        description="Download an employee's payslips, No Objection Certificate, Experience Certificate or Letter of Appointment as a PDF."
      />

      <Card title="Employee" description="Choose whose documents to prepare.">
        <Field label="Employee" htmlFor="documents-employee">
          <EmployeeSelector
            id="documents-employee"
            value={employeeId}
            includeFormer
            onChange={(id, selected) => {
              setEmployeeId(id)
              setEmployee(selected)
            }}
          />
        </Field>
      </Card>

      {employeeId ? (
        resignations.length > 0 ? (
          <ResignationsPanel employeeId={employeeId} />
        ) : (
          <Card
            title="Resignation"
            description="The certificates are issued once a resignation letter is verified by the supervisor and manager and approved by an admin."
            actions={resignationsQuery.isLoading ? null : <Badge tone="warning">No resignation letter</Badge>}
          >
            {resignationsQuery.isLoading ? <Spinner /> : null}
            {resignationsQuery.isSuccess && canStartResignation ? (
              <DocumentUploader
                key={employeeId}
                employeeId={employeeId}
                category="RESIGNATION_LETTER"
                label="Upload resignation letter"
                onUploaded={refreshResignations}
              />
            ) : null}
          </Card>
        )
      ) : null}
      {employeeId && resignations.length > 0 && !inProgress && !approved && canStartResignation ? (
        <Card title="New resignation letter" description="The last letter was rejected or withdrawn. Uploading a new one starts again.">
          <DocumentUploader
            key={`${employeeId}-again`}
            employeeId={employeeId}
            category="RESIGNATION_LETTER"
            label="Upload resignation letter"
            onUploaded={refreshResignations}
          />
        </Card>
      ) : null}

      <div className="grid grid-2">
        <Card
          title="Payslips"
          description="One PDF with a page for each month in the range. Only approved payroll months can be chosen."
        >
          {!employeeId ? (
            <p className="muted">Choose an employee first.</p>
          ) : monthsQuery.isLoading ? (
            <Spinner label="Finding payslips" />
          ) : noMonths ? (
            <p className="muted">This employee has no approved payslips yet.</p>
          ) : (
            <div className="stack">
              <div className="grid grid-2">
                <Field label="From month" htmlFor="payslip-from">
                  <Select id="payslip-from" value={from} onChange={(event) => changeFrom(event.target.value)}>
                    {months.map((month) => (
                      <option key={month.value} value={month.value}>
                        {month.monthLabel}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="To month" htmlFor="payslip-to">
                  <Select id="payslip-to" value={to} onChange={(event) => setTo(event.target.value)}>
                    {months
                      .filter((month) => month.value >= from)
                      .map((month) => (
                        <option key={month.value} value={month.value}>
                          {month.monthLabel}
                        </option>
                      ))}
                  </Select>
                </Field>
              </div>

              <p className="subtle">
                {monthsInRange.length} payslip{monthsInRange.length === 1 ? '' : 's'} · net{' '}
                {formatCurrency(monthsInRange.reduce((sum, month) => sum + month.netSalary, 0))}
              </p>

              <div>
                <Button
                  icon={<FileDown size={15} />}
                  loading={payslipMutation.isPending}
                  disabled={monthsInRange.length === 0}
                  onClick={() => payslipMutation.mutate()}
                >
                  Download payslips
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card
          title="No Objection Certificate"
          description="A one page certificate on the company letterhead, confirming the employee's employment. It is not tied to any month."
        >
          {!employeeId ? (
            <p className="muted">Choose an employee first.</p>
          ) : (
            <div className="stack">
              <Field
                label="Purpose"
                htmlFor="noc-purpose"
                hint="Optional. Completes the sentence 'issued at the request of the employee for the purpose of ...', for example: availing a bank loan."
              >
                <Input
                  id="noc-purpose"
                  maxLength={200}
                  value={purpose}
                  placeholder="e.g. availing a bank loan"
                  onChange={(event) => setPurpose(event.target.value)}
                />
              </Field>
              <div>
                <Button
                  icon={<ScrollText size={15} />}
                  loading={nocMutation.isPending}
                  disabled={!approved}
                  onClick={() => nocMutation.mutate()}
                >
                  Download NOC
                </Button>
              </div>
              {certificateHint}
            </div>
          )}
        </Card>

        <Card
          title="Experience Certificate"
          description="A one page certificate on the company letterhead, stating the employee's section, department, dates and length of service."
        >
          {!employeeId ? (
            <p className="muted">Choose an employee first.</p>
          ) : (
            <div className="stack">
              <div>
                <Button
                  icon={<Award size={15} />}
                  loading={experienceMutation.isPending}
                  disabled={!approved}
                  onClick={() => experienceMutation.mutate()}
                >
                  Download experience certificate
                </Button>
              </div>
              {certificateHint}
            </div>
          )}
        </Card>

        <Card
          title="Letter of Appointment"
          description="The statutory letter under the Code on Social Security, 2020. Its sixteen particulars are filled from the employee's record, so check the profile, Aadhaar, PF and ESI details and the current salary are up to date before issuing it."
        >
          {!employeeId ? (
            <p className="muted">Choose an employee first.</p>
          ) : (
            <div className="stack">
              <Field
                label="Any other information"
                htmlFor="appointment-other"
                hint="Optional. Printed as the last particular of the letter."
              >
                <Input
                  id="appointment-other"
                  maxLength={300}
                  value={otherInformation}
                  placeholder="e.g. subject to a three month probation"
                  onChange={(event) => setOtherInformation(event.target.value)}
                />
              </Field>
              <div>
                <Button
                  icon={<FileSignature size={15} />}
                  loading={appointmentMutation.isPending}
                  onClick={() => appointmentMutation.mutate()}
                >
                  Download appointment letter
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
