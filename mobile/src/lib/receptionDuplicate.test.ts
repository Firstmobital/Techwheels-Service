import { describe, expect, it } from 'vitest'
import { fillBlanks, parseReceptionDuplicate } from './receptionDuplicate'

describe('receptionDuplicate', () => {
  it('reads the earlier entry from the server error', () => {
    const details = JSON.stringify({ entry_id: 7, message: 'm', sa_name: 'S', can_add_new: false })
    expect(parseReceptionDuplicate({ code: 'RD001', details })).toEqual({ entryId: 7, message: 'm', saName: 'S', canAddNew: false })
  })
  it('ignores other errors and unreadable details', () => {
    expect(parseReceptionDuplicate({ code: '42501', details: '{}' })).toBeNull()
    expect(parseReceptionDuplicate({ code: 'RD001', details: 'x' })).toBeNull()
    expect(parseReceptionDuplicate(null)).toBeNull()
  })
  it('never replaces a saved job card or KM', () => {
    expect(fillBlanks({ km_reading: 5, jc_number: 'JC-1' }, { km_reading: 9, jc_number: 'JC-2' })).toEqual({ km_reading: 5, jc_number: 'JC-1' })
    expect(fillBlanks({ km_reading: null, jc_number: null }, { km_reading: 9, jc_number: ' JC-2 ' })).toEqual({ km_reading: 9, jc_number: 'JC-2' })
  })
})
