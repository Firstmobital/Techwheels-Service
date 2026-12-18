import { describe, expect, it } from 'vitest'
import { amountInput, estimateLeft, formatRupees, needsCustomerOk, parseRupees } from './estimateApp'

describe('estimate screen', () => {
  it('parses rupees', () => {
    expect(parseRupees('38,400')).toBe(38400)
    expect(parseRupees('₹ 38400.50')).toBe(38400.5)
    expect(parseRupees('0')).toBeNull()
    expect(parseRupees('')).toBeNull()
    expect(parseRupees('-5')).toBeNull()
    expect(parseRupees('12a')).toBeNull()
    expect(parseRupees('1.234')).toBeNull()
  })
  it('formats rupees with Indian grouping', () => {
    expect(formatRupees(1234567)).toBe('₹12,34,567')
    expect(formatRupees(38400.5)).toBe('₹38,400.50')
    expect(formatRupees(null)).toBe('—')
  })
  it('amount box text', () => {
    expect(amountInput(38400)).toBe('38400')
    expect(amountInput(0)).toBe('')
    expect(amountInput(null)).toBe('')
  })
  it('only cash needs the customer OK', () => {
    expect(needsCustomerOk('cash')).toBe(true)
    expect(needsCustomerOk('insurance')).toBe(false)
    expect(needsCustomerOk('foc')).toBe(false)
    expect(needsCustomerOk(null)).toBe(false)
  })
  it('what is left', () => {
    expect(estimateLeft({ amount: null, hasDoc: false, pt: 'cash', customerOk: false })).toEqual([
      'save the estimate amount', 'upload the estimate document (recommended)', "record the customer's OK",
    ])
    expect(estimateLeft({ amount: 100, hasDoc: true, pt: 'insurance', customerOk: false })).toEqual([])
    expect(estimateLeft({ amount: 100, hasDoc: true, pt: 'cash', customerOk: true })).toEqual([])
  })
})
