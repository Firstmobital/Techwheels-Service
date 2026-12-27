import { describe, expect, it } from 'vitest'
import { cleanPlate } from '../../../supabase/functions/gate-plate-read/plate'

describe('cleanPlate', () => {
  it('cleans spaces and case', () => {
    expect(cleanPlate({ plate: 'rj 14-ca 1234', clear: true })).toEqual({ reg_number: 'RJ14CA1234', clear: true })
    expect(cleanPlate({ plate: '22 BH 1234 AA', clear: true })).toEqual({ reg_number: '22BH1234AA', clear: true })
  })
  it('never calls an odd or doubtful reading clear', () => {
    expect(cleanPlate({ plate: 'RJ14CA12O4', clear: true })).toEqual({ reg_number: 'RJ14CA12O4', clear: false })
    expect(cleanPlate({ plate: 'RJ14CA1234', clear: 'yes' }).clear).toBe(false)
  })
  it('gives no number for junk', () => {
    for (const raw of [null, 'x', {}, { plate: null }, { plate: 'RJ' }, { plate: 'CALL NOW 9999999999' }, { plate: 14 }]) {
      expect(cleanPlate(raw)).toEqual({ reg_number: null, clear: false })
    }
  })
})
