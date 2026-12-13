import { describe, expect, it } from 'vitest'
import { STEP_MODULES, carsAtStep, countAtStep, parseStepModuleStep } from './stepModules'
import type { TrackerCard } from './trackerApp'

function card(p: Partial<TrackerCard>): TrackerCard {
  return {
    id: 1, regNumber: 'RJ14AB1234', jobCardNo: null, customerName: 'Asha', saName: 'Ravi', saCode: 'E1',
    step: 1, paymentType: 'insurance', status: 'on_time', usedMinutes: 10, limitMinutes: 120, missing: [],
    holdCode: null, holdNote: null, floor: null, promisedAt: null, ...p,
  }
}

describe('step modules', () => {
  const cards = [
    card({ id: 1, step: 1 }),
    card({ id: 2, step: 1, saCode: 'E2', status: 'overdue', usedMinutes: 300 }),
    card({ id: 3, step: 2 }),
    card({ id: 4, step: 4, regNumber: 'RJ60CA0045' }),
  ]
  const mine = new Set(['E1'])

  it('lists only the cars at that step, overdue first', () => {
    expect(carsAtStep(cards, 1, { mineOnly: false, query: '', myCodes: mine }).map((c) => c.id)).toEqual([2, 1])
    expect(carsAtStep(cards, 2, { mineOnly: false, query: '', myCodes: mine }).map((c) => c.id)).toEqual([3])
    expect(carsAtStep(cards, 3, { mineOnly: false, query: '', myCodes: mine })).toEqual([])
  })
  it('a car that moves on leaves the list and shows in the next one', () => {
    const moved = cards.map((c) => (c.id === 3 ? { ...c, step: 3 } : c))
    expect(carsAtStep(moved, 2, { mineOnly: false, query: '', myCodes: mine })).toEqual([])
    expect(carsAtStep(moved, 3, { mineOnly: false, query: '', myCodes: mine }).map((c) => c.id)).toEqual([3])
  })
  it('mine and search', () => {
    expect(carsAtStep(cards, 1, { mineOnly: true, query: '', myCodes: mine }).map((c) => c.id)).toEqual([1])
    expect(carsAtStep(cards, 4, { mineOnly: false, query: 'ca 0045', myCodes: mine }).map((c) => c.id)).toEqual([4])
    expect(countAtStep(cards, 1, mine)).toEqual({ all: 2, mine: 1 })
  })
  it('steps 1–4 open their own screens', () => {
    expect(STEP_MODULES[1].pathname).toBe('/bodyshop-receive/[id]')
    expect(STEP_MODULES[2].pathname).toBe('/bodyshop-estimate/[id]')
    expect(STEP_MODULES[3].pathname).toBe('/bodyshop-insurance/[id]')
    expect(STEP_MODULES[4].pathname).toBe('/bodyshop-insurance/[id]')
    expect(parseStepModuleStep('3')).toBe(3)
    expect(parseStepModuleStep('5')).toBeNull()
  })
})
