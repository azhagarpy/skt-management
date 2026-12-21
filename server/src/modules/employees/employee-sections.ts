import { maskAadhaar, maskAccountNumber, maskPan } from '../../utils/mask.js'

/**
 * The parts of an employee's record that are saved as a whole, not field by
 * field: an address, the emergency contact, and the identity and bank details.
 * Along with the plain fields in employee-change-requests.ts they follow one
 * rule: anyone allowed may fill in what is empty, and only an administrator
 * changes what is filled.
 */

export type SectionKey =
  | 'currentAddress'
  | 'permanentAddress'
  | 'emergencyContact'
  | 'pan'
  | 'aadhaar'
  | 'bankAccount'
  | 'pf'
  | 'esi'

export type SectionValues = Record<string, unknown>

interface SectionField {
  label: string
  /** How the value is shown; an identity or account number is masked. */
  show?: (value: string) => string | null
}

export const SECTIONS: Record<SectionKey, { label: string; fields: Record<string, SectionField> }> = {
  currentAddress: { label: 'Current address', fields: addressFields() },
  permanentAddress: { label: 'Permanent address', fields: addressFields() },
  emergencyContact: {
    label: 'Emergency contact',
    fields: {
      name: { label: 'Name' },
      relationship: { label: 'Relationship' },
      phone: { label: 'Phone' },
      alternatePhone: { label: 'Alternate phone' },
      address: { label: 'Address' },
    },
  },
  pan: {
    label: 'PAN',
    fields: { panNumber: { label: 'Number', show: maskPan }, panName: { label: 'Name' } },
  },
  aadhaar: {
    label: 'Aadhaar',
    fields: { aadhaarNumber: { label: 'Number', show: maskAadhaar }, aadhaarName: { label: 'Name' } },
  },
  bankAccount: {
    label: 'Bank account',
    fields: {
      accountHolderName: { label: 'Account holder' },
      bankName: { label: 'Bank' },
      accountNumber: { label: 'Account number', show: maskAccountNumber },
      ifscCode: { label: 'IFSC' },
      branchName: { label: 'Branch' },
      accountType: { label: 'Account type' },
    },
  },
  pf: {
    label: 'PF',
    fields: {
      pfApplicable: { label: 'Applicable' },
      uanNumber: { label: 'UAN' },
      pfMemberId: { label: 'Member ID' },
      pfName: { label: 'Name' },
      pensionApplicable: { label: 'Pension applicable' },
      employeeContributionPercent: { label: 'Employee contribution %' },
      employerContributionPercent: { label: 'Employer contribution %' },
    },
  },
  esi: {
    label: 'ESI',
    fields: {
      esiApplicable: { label: 'Applicable' },
      esiNumber: { label: 'Number' },
      esiName: { label: 'Name' },
      employeeContributionPercent: { label: 'Employee contribution %' },
      employerContributionPercent: { label: 'Employer contribution %' },
    },
  },
}

function addressFields(): Record<string, SectionField> {
  return {
    addressLine1: { label: 'Line 1' },
    addressLine2: { label: 'Line 2' },
    city: { label: 'City' },
    state: { label: 'State' },
    country: { label: 'Country' },
    pincode: { label: 'Pincode' },
  }
}

export function isSectionKey(key: string): key is SectionKey {
  return key in SECTIONS
}

export function addressSection(addressType: 'CURRENT' | 'PERMANENT'): SectionKey {
  return addressType === 'PERMANENT' ? 'permanentAddress' : 'currentAddress'
}

/** One comparable form: blank is null, and a percentage read as text equals its number. */
function normalise(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (text === '') return null
  return /^\d+\.\d+$/.test(text) ? String(Number(text)) : text
}

/** The fields a save would change. */
export function changedSectionFields(section: SectionKey, current: SectionValues | null, next: SectionValues): string[] {
  return Object.keys(SECTIONS[section].fields).filter((field) => normalise(current?.[field]) !== normalise(next[field]))
}

/**
 * What saving a section means for someone who may only fill in empty details:
 * nothing changes, it only fills in what is empty, or it changes something
 * already filled and needs an administrator.
 */
export function classifySection(
  section: SectionKey,
  current: SectionValues | null,
  next: SectionValues,
): 'UNCHANGED' | 'FILLS_EMPTY' | 'CHANGES_FILLED' {
  if (!current) return 'FILLS_EMPTY'
  const changed = changedSectionFields(section, current, next)
  if (changed.length === 0) return 'UNCHANGED'
  return changed.some((field) => normalise(current[field]) !== null) ? 'CHANGES_FILLED' : 'FILLS_EMPTY'
}

export function showSectionValue(section: SectionKey, field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return SECTIONS[section].fields[field]?.show?.(String(value)) ?? String(value)
}
