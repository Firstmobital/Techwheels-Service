import { describe, expect, it } from 'vitest'
import {
  applyTrackerFilter,
  backReasonOk,
  clockText,
  compareTrackerCards,
  formatRegNumber,
  holdText,
  leftLine,
  moveLine,
  nextLine,
  photoStageLabel,
  previousStep,
  STEP_SHORT,
  shortJobCard,
  stepCounts,
  stepPosition,
  stepsFor,
  trackerChip,
  viewCounts,
  type TrackerCard,
} from './trackerApp'

function card(p: Partial<TrackerCard>): TrackerCard {
  return {
    id: 1, regNumber: 'RJ14AB1234', jobCardNo: null, customerName: 'Asha', saName: 'Ravi', saCode: 'GJ1_1',
    step: 5, paymentType: 'insurance', status: 'on_time', usedMinutes: 60, limitMinutes: 600, missing: [{ key: 'a', label: 'Paint done' }],
    holdCode: null, holdNote: null, floor: null, promisedAt: null, ...p,
  }
}

describe('steps per payment type', () => {
  it('cash and FOC skip 3, 4, 6, 8; unknown is insurance', () => {
    expect(stepsFor('cash')).toEqual([1, 2, 5, 7, 9])
    expect(stepsFor('foc')).toEqual([1, 2, 5, 7, 9])
    expect(stepsFor(null)).toHaveLength(9)
  })
  it('position and previous step follow the same list', () => {
    expect(stepPosition(5, 'cash')).toEqual({ index: 3, total: 5 })
    expect(stepPosition(5, 'insurance')).toEqual({ index: 5, total: 9 })
    expect(previousStep(5, 'cash')).toBe(2)
    expect(previousStep(5, 'insurance')).toBe(4)
    expect(previousStep(1, 'insurance')).toBeNull()
    expect(previousStep(7, 'cash')).toBe(5)
    expect(previousStep(7, 'insurance')).toBe(6)
    expect(stepPosition(7, 'cash')).toEqual({ index: 4, total: 5 })
  })
  it('step 6 is re-inspection, step 7 the invoice', () => {
    expect(STEP_SHORT[6]).toBe('Re-inspection')
    expect(STEP_SHORT[7]).toBe('Invoice')
  })
})

describe('formatting', () => {
  it('reg numbers', () => {
    expect(formatRegNumber('rj60ka2140')).toBe('RJ60 KA 2140')
    expect(formatRegNumber('')).toBe('—')
    expect(formatRegNumber('24BH1234A')).toBe('24BH1234A')
  })
  it('job cards', () => {
    expect(shortJobCard('JC-MBTPLT-JP1-2627-011077')).toBe('JC 011077')
    expect(shortJobCard('RJ14AB1234', 'RJ14 AB 1234')).toBeNull()
    expect(shortJobCard(null)).toBeNull()
  })
  it('hold text and clock', () => {
    expect(holdText('parts', 'bumper')).toBe('Parts (bumper)')
    expect(holdText('paint_booth')).toBe('Paint booth not free')
    expect(holdText(null)).toBeNull()
    expect(clockText(null, 600)).toBeNull()
  })
})

describe('list', () => {
  it('chip: hold beats overdue; empty missing is ready', () => {
    expect(trackerChip(card({ holdCode: 'parts', status: 'overdue' })).label).toBe('On hold')
    expect(trackerChip(card({ status: 'overdue' })).tone).toBe('late')
    expect(trackerChip(card({ missing: [] })).label).toBe('Ready to move')
  })
  it('next line', () => {
    expect(nextLine(card({}))).toBe('Next: paint done')
    expect(nextLine(card({ missing: [], floor: 'Floor 2' }))).toBe('Floor 2 · Ready to move on')
    expect(nextLine(card({ holdCode: 'surveyor' }))).toBe('On hold: Surveyor')
    expect(nextLine(card({ step: 2, missing: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }] })))
      .toBe('Missing: a, b +1 more')
  })
  it('sort: overdue first, holds last, then most time used', () => {
    const list = [
      card({ id: 1, holdCode: 'parts', status: 'overdue' }),
      card({ id: 2, status: 'on_time', usedMinutes: 10 }),
      card({ id: 3, status: 'on_time', usedMinutes: 90 }),
      card({ id: 4, status: 'overdue' }),
      card({ id: 5, status: null }),
    ].sort(compareTrackerCards)
    expect(list.map((c) => c.id)).toEqual([4, 3, 2, 5, 1])
  })
  it('filters and counts', () => {
    const me = new Set(['GJ1_1'])
    const cards = [
      card({ id: 1 }),
      card({ id: 2, saCode: 'GJ1_2', status: 'overdue', step: 2 }),
      card({ id: 3, saCode: 'GJ1_2', holdCode: 'parts', status: 'overdue' }),
    ]
    expect(viewCounts(cards, me)).toEqual({ mine: 1, overdue: 1, hold: 1, all: 3 })
    expect(stepCounts(cards)).toEqual({ 2: 1, 5: 2 })
    expect(applyTrackerFilter(cards, { view: 'all', step: 5, query: '', myCodes: me }).map((c) => c.id)).toEqual([1, 3])
    expect(applyTrackerFilter(cards, { view: 'all', step: null, query: 'rj14 ab', myCodes: me })).toHaveLength(3)
    expect(applyTrackerFilter(cards, { view: 'mine', step: null, query: '', myCodes: me }).map((c) => c.id)).toEqual([1])
  })
})

describe('car screen', () => {
  it('left line', () => {
    expect(leftLine([{ key: 'a', label: 'Estimate uploaded', done: false, auto: true }])).toBe('Left: estimate uploaded')
    expect(leftLine([{ key: 'a', label: 'X', done: true, auto: false }])).toMatch(/Everything is done/)
  })
  it('history lines', () => {
    expect(moveLine({ from_step: 2, to_step: 3, direction: 'forward', reason: null, source: 'app' })).toBe('Step 2 → 3 (Insurer) · app')
    expect(moveLine({ from_step: 5, to_step: 4, direction: 'back', reason: 'survey redone', source: 'web' })).toBe('Back to step 4: survey redone · web')
    expect(moveLine({ from_step: null, to_step: 1, direction: 'initial', reason: null, source: 'migration' })).toBe('Started at step 1 · setup')
  })
  it('photo labels and back reason', () => {
    expect(photoStageLabel('receive')).toBe('Receive')
    expect(photoStageLabel('floor', 'painter')).toBe('Painting')
    expect(photoStageLabel('floor', null)).toBe('Floor')
    expect(backReasonOk('  ok  ')).toBe(false)
    expect(backReasonOk('redo paint')).toBe(true)
  })
})
