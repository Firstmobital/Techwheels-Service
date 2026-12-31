import { describe, expect, it } from 'vitest'
import {
  riPhotosBy,
  checkReasons,
  checkRiExtras,
  customerPaymentText,
  finishStepOf,
  finishStepsFor,
  invoiceNeedsReason,
  isInsuranceCar,
  isMe,
  lineAmount,
  matchesDms,
  normaliseRiType,
  RI_FLOOR_INCHARGES,
  riDoneByName,
  riDoneEnabled,
  riDoneMissing,
  riFloorInchargeByName,
  safeFileName,
  shortAmount,
  shortReasonLabel,
} from './finishApp'

describe('finishStepOf', () => {
  it('only steps 6–9 of active cars', () => {
    expect(finishStepOf(6, 'active')).toBe(6)
    expect(finishStepOf(9, 'active')).toBe(9)
    expect(finishStepOf(5, 'active')).toBeNull()
    expect(finishStepOf(8, 'delivered')).toBeNull()
    expect(finishStepOf(null, 'active')).toBeNull()
  })
})

describe('finishStepsFor', () => {
  it('insurance 6 (re-inspection), 7 (invoice), 8, 9; cash / FOC skip 6 and 8', () => {
    expect(finishStepsFor('insurance')).toEqual([6, 7, 8, 9])
    expect(finishStepsFor(null)).toEqual([6, 7, 8, 9])
    expect(finishStepsFor('cash')).toEqual([7, 9])
    expect(finishStepsFor('foc')).toEqual([7, 9])
  })
})

describe('checkRiExtras (step 6 parts entry and labour)', () => {
  it('needs parts entry done and both labour amounts, 0 or more', () => {
    expect(checkRiExtras(true, '0', '4500')).toEqual({ ok: true, customer: 0, insurance: 4500, problem: null })
    expect(checkRiExtras(true, '0', '0').ok).toBe(true)
    expect(checkRiExtras(true, '₹ 1,234.50', '20000')).toEqual({ ok: true, customer: 1234.5, insurance: 20000, problem: null })
    expect(checkRiExtras(true, '', '4500').ok).toBe(false)
    expect(checkRiExtras(true, '0', '').problem).toMatch(/from the customer and from the insurance/i)
    expect(checkRiExtras(true, '-5', '1').ok).toBe(false)
    expect(checkRiExtras(true, '1', 'abc').insurance).toBeNull()
    expect(checkRiExtras(true, '12.345', '1').ok).toBe(false)
    expect(checkRiExtras(false, '0', '4500')).toMatchObject({ ok: true, insurance: 4500 })
    expect(checkRiExtras(false, '0', '4500').problem).toMatch(/Parts entry done/)
  })
})

describe('isInsuranceCar', () => {
  it('null counts as insurance', () => {
    expect(isInsuranceCar(null)).toBe(true)
    expect(isInsuranceCar('insurance')).toBe(true)
    expect(isInsuranceCar('cash')).toBe(false)
    expect(isInsuranceCar('foc')).toBe(false)
  })
})

describe('invoice vs DMS', () => {
  it('reason needed above ₹0.50', () => {
    expect(invoiceNeedsReason(1000, 1000.5)).toBe(false)
    expect(invoiceNeedsReason(1000, 1000.51)).toBe(true)
    expect(invoiceNeedsReason(1000, null)).toBe(false)
    expect(invoiceNeedsReason(null, 1000)).toBe(false)
  })
  it('matches within ₹1', () => {
    expect(matchesDms(1000, 1000.99)).toBe(true)
    expect(matchesDms(1000, 1001)).toBe(false)
    expect(matchesDms(null, 1000)).toBeNull()
  })
})

describe('short payment', () => {
  it('invoice − DO', () => {
    expect(shortAmount(50000, 42000.5)).toBe(7999.5)
    expect(shortAmount(50000, null)).toBeNull()
  })
  it('reads amounts', () => {
    expect(lineAmount('₹ 1,234.50')).toBe(1234.5)
    expect(lineAmount('')).toBe(0)
    expect(lineAmount('12a')).toBeNaN()
  })
  it('reasons must add up within ₹1', () => {
    const ok = checkReasons(8000, [
      { code: 'depreciation', amount: '5000', note: '' },
      { code: 'excess', amount: '2999.5', note: '' },
    ])
    expect(ok.ok).toBe(true)
    expect(ok.total).toBe(7999.5)
    const left = checkReasons(8000, [{ code: 'depreciation', amount: '5000', note: '' }])
    expect(left.ok).toBe(false)
    expect(left.gap).toBe(3000)
    expect(left.problem).toMatch(/still to explain/)
    const over = checkReasons(1000, [{ code: 'salvage', amount: '1500', note: '' }])
    expect(over.problem).toMatch(/more than/)
  })
  it('checks lines', () => {
    expect(checkReasons(100, [{ code: null, amount: '100', note: '' }]).problem).toMatch(/Choose a reason/)
    expect(checkReasons(100, [{ code: 'other', amount: '100', note: ' ' }]).problem).toMatch(/note/)
    expect(checkReasons(100, [{ code: 'excess', amount: 'x', note: '' }]).problem).toMatch(/numbers/)
    expect(checkReasons(null, []).ok).toBe(false)
  })
  it('nothing short is fine with no reasons', () => {
    expect(checkReasons(0, []).ok).toBe(true)
    expect(checkReasons(0.4, [{ code: null, amount: '', note: '' }]).ok).toBe(true)
    expect(checkReasons(-200, [{ code: 'excess', amount: '50', note: '' }]).ok).toBe(false)
  })
  it('labels', () => {
    expect(shortReasonLabel('excess')).toBe('Compulsory excess / deductible')
    expect(shortReasonLabel(null)).toBe('Choose reason')
  })
})

describe('re-inspection done by', () => {
  it('names like the old Floor screen', () => {
    expect(riDoneByName('floor_incharge', '', null)).toBe('Floor Incharge')
    expect(riDoneByName('surveyor', '', ' Mr Shah ')).toBe('Mr Shah')
    expect(riDoneByName('surveyor', '', null)).toBe('Surveyor')
    expect(riDoneByName('other', '', 'X')).toBeNull()
    expect(riDoneByName('other', ' Ravi ', null)).toBe('Ravi')
  })
  it('normalises old values', () => {
    expect(normaliseRiType('Floor Incharge')).toBe('floor_incharge')
    expect(normaliseRiType('surveyor')).toBe('surveyor')
    expect(normaliseRiType('x')).toBeNull()
  })
})

describe('re-inspection by the floor incharge (name + photos)', () => {
  it('lists exactly the two floor incharges', () => {
    expect(RI_FLOOR_INCHARGES.map((p) => [p.name, p.code, p.hint])).toEqual([
      ['PRATEEK MAMODIA', 'PM2_3000840', '3rd floor'],
      ['RAM PRASAD', 'PRP1_3000840', '2nd floor'],
    ])
  })
  it('marks the signed-in person by employee code', () => {
    const [prateek, ram] = RI_FLOOR_INCHARGES
    expect(isMe(prateek, ' pm2_3000840 ')).toBe(true)
    expect(isMe(ram, 'PM2_3000840')).toBe(false)
    expect(isMe(prateek, null)).toBe(false)
    expect(isMe(prateek, '')).toBe(false)
  })
  it('finds a saved name in the list', () => {
    expect(riFloorInchargeByName(' ram  prasad ')?.code).toBe('PRP1_3000840')
    expect(riFloorInchargeByName('Floor Incharge')).toBeNull()
    expect(riFloorInchargeByName(null)).toBeNull()
  })
  it('floor incharge needs a picked name and at least 1 photo', () => {
    expect(riDoneEnabled('floor_incharge', null, 3, '')).toBe(false)
    expect(riDoneEnabled('floor_incharge', 'PRATEEK MAMODIA', 0, '')).toBe(false)
    expect(riDoneEnabled('floor_incharge', 'PRATEEK MAMODIA', 1, '')).toBe(true)
    expect(riDoneEnabled('floor_incharge', 'SOMEONE ELSE', 5, '')).toBe(false)
    expect(riDoneMissing('floor_incharge', null, 0)).toBe('Pick your name first.')
    expect(riDoneMissing('floor_incharge', 'RAM PRASAD', 0)).toBe('Add at least 1 photo.')
    expect(riDoneMissing('floor_incharge', 'RAM PRASAD', 2)).toBeNull()
  })
  it('surveyor and other work as before, no photos', () => {
    expect(riDoneEnabled('surveyor', null, 0, '')).toBe(true)
    expect(riDoneEnabled('other', null, 0, '  ')).toBe(false)
    expect(riDoneEnabled('other', null, 0, 'Ravi')).toBe(true)
    expect(riDoneMissing('surveyor', null, 0)).toBeNull()
    expect(riDoneMissing('other', null, 0)).toBeNull()
  })
})

describe('customerPaymentText', () => {
  it('done when received or nothing to collect', () => {
    expect(customerPaymentText('received', 'due').done).toBe(true)
    expect(customerPaymentText('pending', 'none').done).toBe(true)
    expect(customerPaymentText('partial', 'due')).toEqual({ text: expect.stringMatching(/Part payment/), done: false })
    expect(customerPaymentText('pending', 'refund').text).toMatch(/Refund not given/)
  })
})

describe('safeFileName', () => {
  it('cleans names', () => {
    expect(safeFileName('DO copy (1).pdf', 'x')).toBe('DO_copy_1_.pdf')
    expect(safeFileName('', 'delivery.jpg')).toBe('delivery.jpg')
  })
})

describe('re-inspection photos count only under the picked name', () => {
  it('counts photos added by the picked person, case-insensitive', () => {
    const photos = [{ uploaded_by_name: 'PRATEEK MAMODIA' }, { uploaded_by_name: 'ram prasad' }, { uploaded_by_name: null }]
    expect(riPhotosBy(photos, 'Prateek Mamodia')).toHaveLength(1)
    expect(riPhotosBy(photos, 'RAM PRASAD')).toHaveLength(1)
    expect(riPhotosBy(photos, null)).toHaveLength(0)
  })
})
