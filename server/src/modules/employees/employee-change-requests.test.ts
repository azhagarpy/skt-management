import { describe, expect, it } from 'vitest'
import { isEmptyValue, splitTeamUpdate } from './employee-change-requests.js'
import type { EmployeeRow } from './employees.repository.js'

const existing = {
  id: 'emp-1',
  first_name: 'Ravi',
  middle_name: null,
  last_name: 'Kumar',
  gender: 'UNDISCLOSED',
  marital_status: 'MARRIED',
  date_of_birth: null,
  mobile_number: '9876543210',
  parent_name: '',
  department_id: 'dept-1',
  designation_id: null,
  location_id: null,
  is_supervisor: false,
  employment_status: 'ACTIVE',
  overtime_rate_override_minor: '15000',
  category_id: null,
  joining_date: '2026-01-05',
} as unknown as EmployeeRow

describe('splitTeamUpdate', () => {
  it('saves what fills an empty detail and asks for what changes a filled one', () => {
    const { direct, requested } = splitTeamUpdate(existing, {
      firstName: 'Ravi',
      lastName: 'Kumaran',
      middleName: 'S',
      dateOfBirth: '1990-04-01',
      mobileNumber: '9000000000',
      designationId: 'sec-1',
      categoryId: 'cat-1',
      changeReason: 'Corrections',
    })
    expect(direct).toEqual({ middleName: 'S', dateOfBirth: '1990-04-01', designationId: 'sec-1', categoryId: 'cat-1', changeReason: 'Corrections' })
    expect(requested).toEqual({ lastName: 'Kumaran', mobileNumber: '9000000000' })
  })

  it('drops fields that do not change, and asks for nothing when only empty details are filled', () => {
    const { direct, requested } = splitTeamUpdate(existing, {
      firstName: 'Ravi',
      departmentId: 'dept-1',
      employmentStatus: 'ACTIVE',
      overtimeRateOverride: 150,
      parentName: 'Mohan',
    })
    expect(direct).toEqual({ parentName: 'Mohan' })
    expect(requested).toBeNull()
  })

  it('treats "prefer not to say" as empty, but clearing a filled detail as a change', () => {
    const { direct, requested } = splitTeamUpdate(existing, { gender: 'MALE', mobileNumber: null, maritalStatus: 'SINGLE' })
    expect(direct).toEqual({ gender: 'MALE' })
    expect(requested).toEqual({ mobileNumber: null, maritalStatus: 'SINGLE' })
  })

  it('asks for a change of status, money or a flag', () => {
    const { direct, requested } = splitTeamUpdate(existing, {
      employmentStatus: 'RESIGNED',
      overtimeRateOverride: 175,
      isSupervisor: true,
    })
    expect(direct).toEqual({})
    expect(requested).toEqual({ employmentStatus: 'RESIGNED', overtimeRateOverride: 175, isSupervisor: true })
  })
})

describe('isEmptyValue', () => {
  it('counts null, blank and undisclosed as empty', () => {
    expect(isEmptyValue('middleName', null)).toBe(true)
    expect(isEmptyValue('middleName', '  ')).toBe(true)
    expect(isEmptyValue('gender', 'UNDISCLOSED')).toBe(true)
    expect(isEmptyValue('employmentStatus', 'ACTIVE')).toBe(false)
  })
})
