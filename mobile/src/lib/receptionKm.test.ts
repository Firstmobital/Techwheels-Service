import { describe, expect, it } from 'vitest'
import { isAccidentKmRequired, parseKmInput } from './receptionKm'

describe('reception accident KM', () => {
  it('is required for a new accident entry only', () => {
    expect(isAccidentKmRequired('Accident', null)).toBe(true)
    expect(isAccidentKmRequired('Paid Service', null)).toBe(false)
    expect(isAccidentKmRequired('', null)).toBe(false)
  })

  it('is required when an entry is changed to accident, and cannot be cleared', () => {
    expect(isAccidentKmRequired('Accident', { service_type: 'Paid Service', km_reading: null })).toBe(true)
    expect(isAccidentKmRequired('Accident', { service_type: 'Accident', km_reading: 1200 })).toBe(true)
  })

  it('does not block edits of old accident entries saved without KM', () => {
    expect(isAccidentKmRequired('Accident', { service_type: 'Accident', km_reading: null })).toBe(false)
  })

  it('reads the typed KM', () => {
    expect(parseKmInput('45,230')).toBe(45230)
    expect(parseKmInput('')).toBeNull()
    expect(parseKmInput('0')).toBe(0)
  })
})
