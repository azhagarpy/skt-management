import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Award, Check, Download, FileDown, FileSignature, ScrollText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { download, get, post } from '../../lib/api'
import { formatCurrency } from '../../lib/format'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Card, Field, Input, PageHeader, Select, Spinner, StatusBadge } from '../../components/ui'
import { DocumentUploader, EmployeeSelector } from '../../components/forms/selectors'
import type { EmployeeDocument, EmployeeSummary } from '../../types/api'

/**
 * Payslips, No Objection and Experience Certificates and Letters of
 * Appointment, downloaded one employee at a time.
 *
 * Payslips come as a single PDF with a page per month over the chosen range;
 * only months whose payroll has been approved are offered. Neither the NOC nor
 * the appointment letter is tied to a month - both are generated from the
 * employee's current record. The two certificates need the employee's
 * relieving letter on file and verified, which can be done here too.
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

  // Newest first: the latest relieving letter is the one that counts.
  const lettersQuery = useQuery({
    queryKey: ['employee', employeeId, 'relieving-letter'],
    queryFn: () => get<EmployeeDocument[]>(`/employees/${employeeId}/documents`, { category: 'RELIEVING_LETTER' }),
    enabled: Boolean(employeeId),
  })
  const letter = lettersQuery.data?.[0]
  const letterVerified = letter?.verificationStatus === 'VERIFIED'
  const refreshLetter = (): void => void queryClient.invalidateQueries({ queryKey: ['employee', employeeId] })

  const verifyLetterMutation = useMutation({
    mutationFn: (documentId: string) =>
      post(`/employees/${employeeId}/documents/${documentId}/verify`, { status: 'VERIFIED' }),
    onSuccess: () => {
      toast.success('Relieving letter verified')
      refreshLetter()
    },
    onError: (error: Error) => toast.error('Could not verify the letter', error.message),
  })
  const certificateHint = letterVerified ? null : (
    <p className="field-message">Available once the relieving letter is uploaded and verified.</p>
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
        <Card
          title="Relieving letter"
          description="Needed on file and verified before a No Objection Certificate or Experience Certificate is issued."
          actions={
            lettersQuery.isLoading ? null : letter ? (
              <StatusBadge status={letter.verificationStatus} />
            ) : (
              <Badge tone="warning">Not uploaded</Badge>
            )
          }
        >
          {letter ? (
            <div className="row" style={{ alignItems: 'center', gap: '0.5rem' }}>
              <span>{letter.title}</span>
              <Button
                variant="secondary"
                size="sm"
                icon={<Download size={14} />}
                onClick={() =>
                  void download(`/employees/${employeeId}/documents/${letter.id}/file`, letter.originalFilename).catch(
                    (error: unknown) =>
                      toast.error('Could not download the letter', error instanceof Error ? error.message : undefined),
                  )
                }
              >
                Download
              </Button>
              {letterVerified ? null : (
                <Button
                  size="sm"
                  icon={<Check size={14} />}
                  loading={verifyLetterMutation.isPending}
                  onClick={() => verifyLetterMutation.mutate(letter.id)}
                >
                  Verify
                </Button>
              )}
              <Link to={`/employees/${employeeId}`}>Open profile</Link>
            </div>
          ) : null}
          {lettersQuery.isSuccess && !letterVerified ? (
            <div style={{ marginTop: letter ? '1rem' : 0 }}>
              <DocumentUploader
                key={employeeId}
                employeeId={employeeId}
                category="RELIEVING_LETTER"
                label={letter ? 'Upload a new letter' : 'Upload relieving letter'}
                onUploaded={refreshLetter}
              />
            </div>
          ) : null}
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
                  disabled={!letterVerified}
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
                  disabled={!letterVerified}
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
