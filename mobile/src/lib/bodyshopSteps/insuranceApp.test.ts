import { describe, expect, it } from 'vitest'
import {
  ALL_CUSTOMER_DOC_KEYS,
  approvalCopyState,
  claimNoProblem,
  cleanClaimNo,
  cleanPartsList,
  customerDocList,
  isFirmCustomer,
  isPlaceholderClaimNo,
  partsCount,
  phoneOk,
  shareSuggestion,
} from './insuranceApp'

describe('step 3: claim no.', () => {
  it('rejects the same placeholders as the database', () => {
    for (const v of ['BY MAIL', 'by e-mail', 'N/A', 'NA', 'tba', 'Pending', 'NIL', '', '  ']) expect(isPlaceholderClaimNo(v)).toBe(true)
    expect(isPlaceholderClaimNo('CLM/2026/001234')).toBe(false)
  })
  it('problems in plain words', () => {
    expect(claimNoProblem('')).toBe('Type the claim intimation no.')
    expect(claimNoProblem('by mail')).toMatch(/not a claim no/)
    expect(claimNoProblem('AB12')).toMatch(/too short/)
    expect(claimNoProblem('ABCDEFG')).toMatch(/too short/)
    expect(claimNoProblem(' clm/2026/ 001234 ')).toBeNull()
    expect(cleanClaimNo(' clm/2026/   001234 ')).toBe('CLM/2026/ 001234')
  })
})

describe('step 4', () => {
  it('surveyor phone', () => {
    expect(phoneOk('98290 12345')).toBe(true)
    expect(phoneOk('+91 9829012345')).toBe(true)
    expect(phoneOk('09829012345')).toBe(true)
    expect(phoneOk('12345')).toBe(false)
  })
  it('share suggestion', () => {
    expect(shareSuggestion(38400, 32200)).toBe(6200)
    expect(shareSuggestion(30000, 32200)).toBe(0)
    expect(shareSuggestion(null, 32200)).toBeNull()
    expect(shareSuggestion(38400, 0)).toBeNull()
  })
  it('approval copy state', () => {
    expect(approvalCopyState({ hasDoc: false, docFlag: false, customerStatus: null })).toBe('none')
    expect(approvalCopyState({ hasDoc: true, docFlag: false, customerStatus: 'pending' })).toBe('waiting_customer')
    expect(approvalCopyState({ hasDoc: true, docFlag: false, customerStatus: 'rejected' })).toBe('rejected')
    expect(approvalCopyState({ hasDoc: true, docFlag: true, customerStatus: 'pending' })).toBe('approved')
    expect(approvalCopyState({ hasDoc: false, docFlag: false, customerStatus: 'Approved' })).toBe('approved')
  })
  it('parts list', () => {
    expect(cleanPartsList(' Front bumper \n\nhead lamp LH; Front  bumper\nBonnet ')).toBe('Front bumper\nhead lamp LH\nBonnet')
    expect(partsCount('a\nb\n\nA')).toBe(2)
    expect(partsCount(null)).toBe(0)
  })
})

describe('step 4: customer documents', () => {
  const individual = ['doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_dl', 'doc_dl_back', 'doc_insurance', 'doc_aadhaar', 'doc_aadhaar_back', 'doc_pan']

  it('lists the individual documents in screen order', () => {
    expect(customerDocList('individual').map((d) => d.key)).toEqual(individual)
    expect(customerDocList(null).map((d) => d.key)).toEqual(individual)
    expect(customerDocList('').map((d) => d.key)).toEqual(individual)
  })

  it('adds GST, company PAN and bank details for a firm', () => {
    expect(customerDocList(' Firm ').map((d) => d.key)).toEqual([...individual, 'doc_gst', 'doc_company_pan', 'doc_bank_detail'])
  })

  it('reads firm types like the customer app does', () => {
    expect(isFirmCustomer('firm')).toBe(true)
    expect(isFirmCustomer('Company')).toBe(true)
    expect(isFirmCustomer('individual')).toBe(false)
    expect(isFirmCustomer(undefined)).toBe(false)
  })

  it('every listed key is one the screen loads', () => {
    for (const d of customerDocList('firm')) expect(ALL_CUSTOMER_DOC_KEYS).toContain(d.key)
    expect(new Set(customerDocList('firm').map((d) => d.label)).size).toBe(12)
  })
})
