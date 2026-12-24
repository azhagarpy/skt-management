import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, Eye, ShieldCheck, X } from 'lucide-react'
import { download, get, post, put, type ApiResponse } from '../../lib/api'
import { formatDate, formatFileSize, humanise } from '../../lib/format'
import { useAuth } from '../../app/providers/AuthProvider'
import { useToast } from '../../app/providers/ToastProvider'
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, StatusBadge } from '../../components/ui'
import { DocumentUploader } from '../../components/forms/selectors'
import ResignationsPanel from '../resignations/ResignationsPanel'
import type { EmployeeDocument, IdentityProfile, SentForApproval } from '../../types/api'

/**
 * The identity and financial section of an employee profile
 * (plan sections 12-18).
 *
 * Sensitive numbers arrive masked. Revealing one is a separate, audited request,
 * so a screenshot of this page never leaks a full Aadhaar or account number.
 */
const DOCUMENT_CATEGORIES: [string, string][] = [
  ['OTHER', 'Other'],
  ['RELIEVING_LETTER', 'Relieving letter'],
  ['RESIGNATION_LETTER', 'Resignation letter'],
  ['PAN', 'PAN'],
  ['AADHAAR', 'Aadhaar'],
  ['BANK_PROOF', 'Bank proof'],
  ['PF', 'PF'],
  ['ESI', 'ESI'],
  ['RESUME', 'Resume'],
  ['OFFER_LETTER', 'Offer letter'],
  ['EDUCATION', 'Education'],
  ['EXPERIENCE', 'Experience'],
  ['CONTRACT', 'Contract'],
]

export function IdentitySection({ employeeId, editable }: { employeeId: string; editable: boolean }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { can, user } = useAuth()

  const [editing, setEditing] = useState<null | 'PAN' | 'AADHAAR' | 'BANK' | 'PF' | 'ESI'>(null)
  const [uploadCategory, setUploadCategory] = useState('OTHER')
  const [revealed, setRevealed] = useState<Record<string, string>>({})

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['employee', employeeId, 'identity'],
    queryFn: () => get<IdentityProfile>(`/employees/${employeeId}/identity`),
  })

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['employee', employeeId] })
    await refetch()
  }

  const reveal = async (section: 'PAN' | 'AADHAAR' | 'BANK'): Promise<void> => {
    try {
      const result = await get<{ section: string; value: string }>(`/employees/${employeeId}/sensitive/${section}`)
      setRevealed((current) => ({ ...current, [section]: result.value }))
    } catch (error) {
      toast.error('Unable to reveal', error instanceof Error ? error.message : undefined)
    }
  }

  const verifyMutation = useMutation({
    mutationFn: (input: { section: string; status: 'VERIFIED' | 'REJECTED'; reason?: string }) =>
      post(`/employees/${employeeId}/verify-section`, input),
    onSuccess: async () => {
      toast.success('Verification updated')
      await invalidate()
    },
    onError: (error: Error) => toast.error('Could not update verification', error.message),
  })

  const verifyDocumentMutation = useMutation({
    mutationFn: ({ documentId, ...input }: { documentId: string; status: 'VERIFIED' | 'REJECTED'; reason?: string }) =>
      post(`/employees/${employeeId}/documents/${documentId}/verify`, input),
    onSuccess: async () => {
      toast.success('Verification updated')
      await invalidate()
    },
    onError: (error: Error) => toast.error('Could not update verification', error.message),
  })

  const downloadDocument = (document: EmployeeDocument): void => {
    download(`/employees/${employeeId}/documents/${document.id}/file`, document.originalFilename).catch((error: unknown) =>
      toast.error('Could not download the document', error instanceof Error ? error.message : undefined),
    )
  }

  if (isLoading) return <Spinner />
  if (!data) return null

  // A supervisor verifies their team's documents, never their own.
  const canVerify = can('document.verify') || (can('document.verify.team') && employeeId !== user?.employeeId)
  // Uploading a resignation letter starts a resignation: staff only, never for themselves.
  const canStartResignation =
    (can('employee.update') || can('employee.update.team')) && employeeId !== user?.employeeId

  interface DetailRow {
    label: string
    value: string
    /** Masked by default; revealing it is a separate audited request. */
    sensitive?: boolean
  }

  interface SectionView {
    key: 'PAN' | 'AADHAAR' | 'BANK' | 'PF' | 'ESI'
    title: string
    status: string | null
    rejection: string | null
    rows: DetailRow[] | null
  }

  const sections: SectionView[] = [
    {
      key: 'PAN',
      title: 'PAN',
      status: data.pan?.verificationStatus ?? null,
      rejection: data.pan?.rejectionReason ?? null,
      rows: data.pan
        ? [
            { label: 'PAN number', value: revealed.PAN ?? data.pan.panMasked ?? '—', sensitive: true },
            { label: 'Name on PAN', value: data.pan.panName },
          ]
        : null,
    },
    {
      key: 'AADHAAR',
      title: 'Aadhaar',
      status: data.aadhaar?.verificationStatus ?? null,
      rejection: data.aadhaar?.rejectionReason ?? null,
      rows: data.aadhaar
        ? [
            { label: 'Aadhaar number', value: revealed.AADHAAR ?? data.aadhaar.aadhaarMasked ?? '—', sensitive: true },
            { label: 'Name on Aadhaar', value: data.aadhaar.aadhaarName },
          ]
        : null,
    },
    {
      key: 'BANK',
      title: 'Bank account',
      status: data.bankAccount?.verificationStatus ?? null,
      rejection: data.bankAccount?.rejectionReason ?? null,
      rows: data.bankAccount
        ? [
            { label: 'Account holder', value: data.bankAccount.accountHolderName },
            { label: 'Bank', value: data.bankAccount.bankName },
            { label: 'Account number', value: revealed.BANK ?? data.bankAccount.accountMasked ?? '—', sensitive: true },
            { label: 'IFSC', value: data.bankAccount.ifscCode },
            { label: 'Branch', value: data.bankAccount.branchName ?? '—' },
            { label: 'Type', value: data.bankAccount.accountType },
          ]
        : null,
    },
    {
      key: 'PF',
      title: 'Provident fund',
      status: data.pf?.verificationStatus ?? null,
      rejection: data.pf?.rejectionReason ?? null,
      rows: data.pf
        ? [
            { label: 'PF applicable', value: data.pf.pfApplicable ? 'Yes' : 'No' },
            { label: 'UAN', value: data.pf.uanNumber ?? '—' },
            { label: 'Member ID', value: data.pf.pfMemberId ?? '—' },
            { label: 'Name (as per PF)', value: data.pf.pfName ?? '—' },
            {
              label: 'Pension applicable',
              value: data.pf.pensionApplicable ? 'Yes' : 'No: whole employer share goes to EPF',
            },
          ]
        : null,
    },
    {
      key: 'ESI',
      title: 'ESI',
      status: data.esi?.verificationStatus ?? null,
      rejection: data.esi?.rejectionReason ?? null,
      rows: data.esi
        ? [
            { label: 'ESI applicable', value: data.esi.esiApplicable ? 'Yes' : 'No' },
            { label: 'ESI number', value: data.esi.esiNumber ?? '—' },
            { label: 'Name (as per ESI)', value: data.esi.esiName ?? '—' },
          ]
        : null,
    },
  ]

  // Newest first: the latest upload is the one that counts.
  const relievingLetter = data.documents.find((document) => document.category === 'RELIEVING_LETTER')

  /** Download, and for a reviewer verify or reject. */
  const documentActions = (document: EmployeeDocument) => (
    <span style={{ display: 'inline-flex', gap: '0.25rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => downloadDocument(document)}>
        Download
      </Button>
      {document.category === 'RESIGNATION_LETTER' ? (
        <span className="subtle" style={{ alignSelf: 'center', fontSize: '0.85rem' }}>
          Verified through the resignation steps
        </span>
      ) : null}
      {canVerify && document.category !== 'RESIGNATION_LETTER' && document.verificationStatus !== 'VERIFIED' ? (
        <Button
          variant="ghost"
          size="sm"
          icon={<Check size={14} />}
          disabled={verifyDocumentMutation.isPending}
          onClick={() => verifyDocumentMutation.mutate({ documentId: document.id, status: 'VERIFIED' })}
        >
          Verify
        </Button>
      ) : null}
      {canVerify && document.category !== 'RESIGNATION_LETTER' && document.verificationStatus !== 'REJECTED' ? (
        <Button
          variant="ghost"
          size="sm"
          icon={<X size={14} />}
          disabled={verifyDocumentMutation.isPending}
          onClick={() => {
            const reason = window.prompt('Why is this being rejected?')
            if (reason) verifyDocumentMutation.mutate({ documentId: document.id, status: 'REJECTED', reason })
          }}
        >
          Reject
        </Button>
      ) : null}
    </span>
  )

  return (
    <div className="stack">
      <ResignationsPanel employeeId={employeeId} />
      <Card
        title="Relieving letter"
        description="The relieving letter from the employee's previous employer, kept on file. It is not part of the resignation: the NOC and Experience Certificate follow an approved resignation letter."
        actions={
          relievingLetter ? (
            <StatusBadge status={relievingLetter.verificationStatus} />
          ) : (
            <Badge tone="warning">Not uploaded</Badge>
          )
        }
      >
        {relievingLetter ? (
          <div className="breakdown-row">
            <span>
              {relievingLetter.title}
              <span className="subtle"> · uploaded {formatDate(relievingLetter.createdAt)}</span>
              {relievingLetter.rejectionReason ? (
                <span className="field-message field-message-error"> Rejected: {relievingLetter.rejectionReason}</span>
              ) : null}
            </span>
            {documentActions(relievingLetter)}
          </div>
        ) : null}
        {editable && relievingLetter?.verificationStatus !== 'VERIFIED' ? (
          <div style={{ marginTop: relievingLetter ? '1rem' : 0 }}>
            <DocumentUploader
              employeeId={employeeId}
              category="RELIEVING_LETTER"
              label={relievingLetter ? 'Upload a new letter' : 'Upload relieving letter'}
              onUploaded={() => void invalidate()}
            />
          </div>
        ) : null}
        {!editable && !relievingLetter ? <p className="muted">Not provided yet.</p> : null}
      </Card>

      {sections.map((section) => (
        <Card
          key={section.key}
          title={section.title}
          actions={
            <>
              {section.status ? <StatusBadge status={section.status} /> : <Badge tone="warning">Not provided</Badge>}
              {editable ? (
                <Button variant="secondary" size="sm" onClick={() => setEditing(section.key)}>
                  {section.rows ? 'Update' : 'Add'}
                </Button>
              ) : null}
              {canVerify && section.rows ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Check size={14} />}
                    onClick={() => verifyMutation.mutate({ section: section.key, status: 'VERIFIED' })}
                  >
                    Verify
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<X size={14} />}
                    onClick={() => {
                      const reason = window.prompt('Why is this being rejected?')
                      if (reason) verifyMutation.mutate({ section: section.key, status: 'REJECTED', reason })
                    }}
                  >
                    Reject
                  </Button>
                </>
              ) : null}
            </>
          }
        >
          {section.rows ? (
            <div className="stack" style={{ gap: '0.3rem' }}>
              {section.rows.map((row) => (
                <div key={row.label} className="breakdown-row">
                  <span className="muted">{row.label}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    <span className="mono">{row.value}</span>
                    {row.sensitive && !revealed[section.key] ? (
                      <button
                        type="button"
                        className="icon-button"
                        style={{ width: 26, height: 26 }}
                        onClick={() => void reveal(section.key as 'PAN' | 'AADHAAR' | 'BANK')}
                        aria-label={`Reveal ${row.label}`}
                        title="Revealing is recorded in the audit log"
                      >
                        <Eye size={13} />
                      </button>
                    ) : null}
                  </span>
                </div>
              ))}
              {section.rejection ? (
                <p className="field-message field-message-error">Rejected: {section.rejection}</p>
              ) : null}
            </div>
          ) : (
            <p className="muted">Not provided yet.</p>
          )}
        </Card>
      ))}

      <Card title="Documents" description="PDF, JPG or PNG up to 10 MB. Files are served only to people who may see them.">
        {editable ? (
          <div className="stack" style={{ marginBottom: '1rem' }}>
            <Field
              label="Category"
              htmlFor="document-category"
              hint={
                uploadCategory === 'RESIGNATION_LETTER'
                  ? 'Uploading starts the resignation: the supervisor sets the notice and exit dates and verifies it, then the manager, then an admin approves.'
                  : undefined
              }
            >
              <Select id="document-category" value={uploadCategory} onChange={(event) => setUploadCategory(event.target.value)}>
                {DOCUMENT_CATEGORIES.filter(([value]) => value !== 'RESIGNATION_LETTER' || canStartResignation).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <DocumentUploader
              employeeId={employeeId}
              category={uploadCategory}
              onUploaded={() => {
                void invalidate()
                if (uploadCategory === 'RESIGNATION_LETTER') {
                  void queryClient.invalidateQueries({ queryKey: ['resignations'] })
                  toast.success('Resignation started', 'It is now with the supervisor to set the dates and verify.')
                }
              }}
            />
          </div>
        ) : null}

        {data.documents.length === 0 ? (
          <p className="muted">No documents uploaded yet.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>Category</th>
                <th>Size</th>
                <th>Status</th>
                <th>Uploaded</th>
                <th className="align-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.documents.map((document) => (
                <tr key={document.id}>
                  <td data-label="Document">{document.title}</td>
                  <td data-label="Category">
                    {DOCUMENT_CATEGORIES.find(([value]) => value === document.category)?.[1] ?? humanise(document.category)}
                  </td>
                  <td data-label="Size">{formatFileSize(document.fileSizeBytes)}</td>
                  <td data-label="Status">
                    <StatusBadge status={document.verificationStatus} />
                  </td>
                  <td data-label="Uploaded">{formatDate(document.createdAt)}</td>
                  <td data-label="Actions" className="align-right">
                    {documentActions(document)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <IdentityEditModal
        // A fresh form each time a section opens, so it starts from what is on file.
        key={editing ?? 'closed'}
        employeeId={employeeId}
        section={editing}
        profile={data}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          void invalidate()
        }}
      />
    </div>
  )
}

type Section = 'PAN' | 'AADHAAR' | 'BANK' | 'PF' | 'ESI'

/**
 * What a section's form starts from: the details already on file, so a field
 * left alone is saved as it was rather than cleared. Each save replaces the
 * whole section. The PAN, Aadhaar and account numbers arrive masked, so those
 * three are always typed in again.
 */
function initialValues(section: Section | null, profile: IdentityProfile): Record<string, string> {
  switch (section) {
    case 'PAN':
      return { panNumber: '', panName: profile.pan?.panName ?? '' }
    case 'AADHAAR':
      return { aadhaarNumber: '', aadhaarName: profile.aadhaar?.aadhaarName ?? '' }
    case 'BANK':
      return {
        accountHolderName: profile.bankAccount?.accountHolderName ?? '',
        bankName: profile.bankAccount?.bankName ?? '',
        accountNumber: '',
        confirmAccountNumber: '',
        ifscCode: profile.bankAccount?.ifscCode ?? '',
        branchName: profile.bankAccount?.branchName ?? '',
        accountType: profile.bankAccount?.accountType ?? 'SAVINGS',
      }
    case 'PF':
      return {
        pfApplicable: profile.pf?.pfApplicable === false ? 'false' : 'true',
        uanNumber: profile.pf?.uanNumber ?? '',
        pfMemberId: profile.pf?.pfMemberId ?? '',
        pfName: profile.pf?.pfName ?? '',
        pensionApplicable: profile.pf?.pensionApplicable === false ? 'false' : 'true',
      }
    case 'ESI':
      return {
        esiApplicable: profile.esi?.esiApplicable ? 'true' : 'false',
        esiNumber: profile.esi?.esiNumber ?? '',
        esiName: profile.esi?.esiName ?? '',
      }
    default:
      return {}
  }
}

/** One modal, five shapes: each section posts to its own endpoint. */
function IdentityEditModal({
  employeeId,
  section,
  profile,
  onClose,
  onSaved,
}: {
  employeeId: string
  section: Section | null
  profile: IdentityProfile
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const { can } = useAuth()
  const [values, setValues] = useState<Record<string, string>>(() => initialValues(section, profile))
  const [saving, setSaving] = useState(false)

  const set = (key: string, value: string): void => setValues((current) => ({ ...current, [key]: value }))

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      let response: ApiResponse<SentForApproval> | null = null
      if (section === 'PAN') {
        response = await put<SentForApproval>(`/employees/${employeeId}/pan`, {
          panNumber: values.panNumber ?? '',
          panName: values.panName ?? '',
        })
      } else if (section === 'AADHAAR') {
        response = await put<SentForApproval>(`/employees/${employeeId}/aadhaar`, {
          aadhaarNumber: values.aadhaarNumber ?? '',
          aadhaarName: values.aadhaarName ?? '',
        })
      } else if (section === 'BANK') {
        response = await put<SentForApproval>(`/employees/${employeeId}/bank-account`, {
          accountHolderName: values.accountHolderName ?? '',
          bankName: values.bankName ?? '',
          accountNumber: values.accountNumber ?? '',
          confirmAccountNumber: values.confirmAccountNumber ?? '',
          ifscCode: values.ifscCode ?? '',
          branchName: values.branchName || null,
          accountType: values.accountType || 'SAVINGS',
          isPrimary: true,
        })
      } else if (section === 'PF') {
        response = await put<SentForApproval>(`/employees/${employeeId}/pf`, {
          pfApplicable: values.pfApplicable !== 'false',
          uanNumber: values.uanNumber || null,
          pfMemberId: values.pfMemberId || null,
          pfName: values.pfName || null,
          pensionApplicable: values.pensionApplicable !== 'false',
          // Not on the form; sent back as they are so the save does not clear them.
          employeeContributionPercent: profile.pf?.employeeContributionPercent ?? null,
          employerContributionPercent: profile.pf?.employerContributionPercent ?? null,
        })
      } else if (section === 'ESI') {
        response = await put<SentForApproval>(`/employees/${employeeId}/esi`, {
          esiApplicable: values.esiApplicable === 'true',
          esiNumber: values.esiNumber || null,
          esiName: values.esiName || null,
          employeeContributionPercent: profile.esi?.employeeContributionPercent ?? null,
          employerContributionPercent: profile.esi?.employerContributionPercent ?? null,
        })
      }
      if (response?.data.changeRequest) toast.info('Sent for approval', response.message)
      else toast.success('Saved', 'The details will need to be verified again.')
      onSaved()
    } catch (error) {
      toast.error('Could not save', error instanceof Error ? error.message : undefined)
    } finally {
      setSaving(false)
    }
  }

  if (!section) return null

  const titles: Record<string, string> = {
    PAN: 'PAN details',
    AADHAAR: 'Aadhaar details',
    BANK: 'Bank account',
    PF: 'Provident fund',
    ESI: 'ESI',
  }

  return (
    <Modal
      open
      title={titles[section] ?? 'Details'}
      description={
        can('employee.update')
          ? 'Changing these details resets their verification status.'
          : 'Details already on file are changed by an administrator: your change is sent for approval.'
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} icon={<ShieldCheck size={15} />}>
            Save details
          </Button>
        </>
      }
    >
      <div className="stack">
        {section === 'PAN' ? (
          <>
            <Field label="PAN number" htmlFor="panNumber" required hint="Format: ABCDE1234F">
              <Input
                id="panNumber"
                value={values.panNumber ?? ''}
                maxLength={10}
                style={{ textTransform: 'uppercase' }}
                onChange={(event) => set('panNumber', event.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Name as printed on the PAN" htmlFor="panName" required>
              <Input
                id="panName"
                value={values.panName ?? ''}
                onChange={(event) => set('panName', event.target.value)}
              />
            </Field>
          </>
        ) : null}

        {section === 'AADHAAR' ? (
          <>
            <Field label="Aadhaar number" htmlFor="aadhaarNumber" required hint="12 digits">
              <Input
                id="aadhaarNumber"
                value={values.aadhaarNumber ?? ''}
                inputMode="numeric"
                maxLength={14}
                onChange={(event) => set('aadhaarNumber', event.target.value)}
              />
            </Field>
            <Field label="Name as printed on the Aadhaar" htmlFor="aadhaarName" required>
              <Input
                id="aadhaarName"
                value={values.aadhaarName ?? ''}
                onChange={(event) => set('aadhaarName', event.target.value)}
              />
            </Field>
          </>
        ) : null}

        {section === 'BANK' ? (
          <>
            <Field label="Account holder name" htmlFor="accountHolderName" required>
              <Input
                id="accountHolderName"
                value={values.accountHolderName ?? ''}
                onChange={(event) => set('accountHolderName', event.target.value)}
              />
            </Field>
            <Field label="Bank name" htmlFor="bankName" required>
              <Input
                id="bankName"
                value={values.bankName ?? ''}
                onChange={(event) => set('bankName', event.target.value)}
              />
            </Field>
            <Field label="Account number" htmlFor="accountNumber" required>
              <Input
                id="accountNumber"
                value={values.accountNumber ?? ''}
                inputMode="numeric"
                onChange={(event) => set('accountNumber', event.target.value)}
              />
            </Field>
            <Field label="Confirm account number" htmlFor="confirmAccountNumber" required>
              <Input
                id="confirmAccountNumber"
                value={values.confirmAccountNumber ?? ''}
                inputMode="numeric"
                onChange={(event) => set('confirmAccountNumber', event.target.value)}
              />
            </Field>
            <Field label="IFSC code" htmlFor="ifscCode" required hint="Format: HDFC0001234">
              <Input
                id="ifscCode"
                value={values.ifscCode ?? ''}
                maxLength={11}
                style={{ textTransform: 'uppercase' }}
                onChange={(event) => set('ifscCode', event.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Branch" htmlFor="branchName">
              <Input
                id="branchName"
                value={values.branchName ?? ''}
                onChange={(event) => set('branchName', event.target.value)}
              />
            </Field>
            <Field label="Account type" htmlFor="accountType">
              <Select
                id="accountType"
                value={values.accountType ?? ''}
                onChange={(event) => set('accountType', event.target.value)}
              >
                <option value="SAVINGS">Savings</option>
                <option value="CURRENT">Current</option>
                <option value="OTHER">Other</option>
              </Select>
            </Field>
          </>
        ) : null}

        {section === 'PF' ? (
          <>
            <Field label="PF applicable" htmlFor="pfApplicable">
              <Select
                id="pfApplicable"
                value={values.pfApplicable ?? ''}
                onChange={(event) => set('pfApplicable', event.target.value)}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </Field>
            <Field label="UAN" htmlFor="uanNumber" hint="12 digits">
              <Input
                id="uanNumber"
                value={values.uanNumber ?? ''}
                inputMode="numeric"
                maxLength={12}
                onChange={(event) => set('uanNumber', event.target.value)}
              />
            </Field>
            <Field label="PF member ID" htmlFor="pfMemberId">
              <Input
                id="pfMemberId"
                value={values.pfMemberId ?? ''}
                onChange={(event) => set('pfMemberId', event.target.value)}
              />
            </Field>
            <Field label="Name (as per PF)" htmlFor="pfName">
              <Input
                id="pfName"
                value={values.pfName ?? ''}
                onChange={(event) => set('pfName', event.target.value)}
              />
            </Field>
            <Field
              label="Pension applicable"
              htmlFor="pensionApplicable"
              hint="Whether the employee is in the Pension Scheme (EPS). No: payroll puts the whole employer share into EPF, with no EPS."
            >
              <Select
                id="pensionApplicable"
                value={values.pensionApplicable ?? ''}
                onChange={(event) => set('pensionApplicable', event.target.value)}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </Field>
          </>
        ) : null}

        {section === 'ESI' ? (
          <>
            <Field label="ESI applicable" htmlFor="esiApplicable">
              <Select
                id="esiApplicable"
                value={values.esiApplicable ?? ''}
                onChange={(event) => set('esiApplicable', event.target.value)}
              >
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </Field>
            <Field label="ESI number" htmlFor="esiNumber">
              <Input
                id="esiNumber"
                value={values.esiNumber ?? ''}
                inputMode="numeric"
                onChange={(event) => set('esiNumber', event.target.value)}
              />
            </Field>
            <Field label="Name (as per ESI)" htmlFor="esiName" hint="Only alphabets and spaces">
              <Input
                id="esiName"
                value={values.esiName ?? ''}
                onChange={(event) => set('esiName', event.target.value)}
              />
            </Field>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
