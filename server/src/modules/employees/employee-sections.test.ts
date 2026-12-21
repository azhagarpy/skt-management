import { describe, expect, it } from 'vitest'
import { classifySection, showSectionValue } from './employee-sections.js'

describe('classifySection', () => {
  const pan = { panNumber: 'ABCDE1234F', panName: null }

  it('fills in what is empty', () => {
    expect(classifySection('pan', null, pan)).toBe('FILLS_EMPTY')
    expect(classifySection('pan', pan, { ...pan, panName: 'A KUMAR' })).toBe('FILLS_EMPTY')
  })

  it('sees no change when only blanks differ', () => {
    expect(classifySection('pan', pan, { ...pan, panName: ' ' })).toBe('UNCHANGED')
  })

  it('needs an administrator once a filled detail changes or is cleared', () => {
    expect(classifySection('pan', pan, { panNumber: 'ZZZZZ9999Z', panName: 'A KUMAR' })).toBe('CHANGES_FILLED')
    expect(classifySection('pan', pan, { panNumber: '', panName: null })).toBe('CHANGES_FILLED')
  })

  it('masks identity numbers in what reviewers are shown', () => {
    expect(showSectionValue('pan', 'panNumber', 'ABCDE1234F')).not.toContain('ABCDE')
    expect(showSectionValue('pan', 'panName', null)).toBe('—')
  })
})
