import { afterEach, describe, expect, it } from 'vitest'
import {
  draftFromStatus,
  floorLabel,
  floorOptions,
  onFloor,
  slotPeople,
  TEAM_SLOTS,
  teamChanges,
  teamSlotsFor,
  waitingCrew,
  waitingForTeam,
  waitingNext,
  waitingTime,
  waitingWho,
  type FloorBoardRow,
  type FloorJob,
  type FloorStatus,
} from './waitingTeam'
import {
  floorJobOrderFromRubbingStep,
  floorJobOrderText,
  resolveActivePipelineRoles,
  setFloorJobOrder,
} from '../bodyshopFloorWork/pipeline'
import { floorDetailStepOrder } from '../bodyshopFloorWork/floorFlowSteps'

function job(key: FloorJob['key'], over: Partial<FloorJob> = {}): FloorJob {
  return { key, label: key, status: 'not_assigned', worker: null, helper: null, has_helper: key === 'denting' || key === 'painting',
    used_minutes: null, limit_minutes: null, timing: null, ...over }
}

function status(over: Partial<FloorStatus> = {}, jobs: Partial<Record<FloorJob['key'], Partial<FloorJob>>> = {}): FloorStatus {
  return {
    column: 'waiting_team', current_job: 'assign', on_hold: false, hold_reason: null, hold_note: null, incharge: null,
    damage_size: null, damage_size_missing: true, crew: { workers: 0, not_needed: 0, to_assign: 5 },
    jobs: (['assign', 'denting', 'painting', 'fitting', 'rubbing', 'qc'] as const).map((k) => job(k, jobs[k])),
    ...over,
  }
}

const row = (id: number, st: FloorStatus): FloorBoardRow => ({ repair_card_id: id, reception_entry_id: null, reg_number: 'RJ60CG8657', job_card_no: null, bodyshop_floor: 'Floor 3', branch: null, status: st })

describe('waiting for a team', () => {
  it('lists only cars waiting for a team, overdue and longest waiting first', () => {
    const rows = [
      row(1, status({}, { assign: { timing: 'on_time', used_minutes: 60, limit_minutes: 240 } })),
      row(2, status({}, { assign: { timing: 'overdue', used_minutes: 3000, limit_minutes: 240 } })),
      row(3, status({ column: 'denting' })),
      row(4, status({}, { assign: { timing: 'overdue', used_minutes: 400, limit_minutes: 240 } })),
    ]
    expect(waitingForTeam(rows).map((r) => r.repair_card_id)).toEqual([2, 4, 1])
  })

  it('uses the board wording', () => {
    const st = status({}, { assign: { timing: 'overdue', used_minutes: 3000, limit_minutes: 240 } })
    expect(waitingWho(st)).toBe('No team yet')
    expect(waitingNext(st)).toBe('Next: pick the floor incharge')
    expect(waitingCrew(st)).toBe('0 of 4 jobs assigned')
    expect(waitingTime(st)).toEqual({ text: '5d (limit 4h)', timing: 'overdue' })
    const withInc = status({ incharge: { code: 'E1', name: 'SHARMA, KEDAR' } }, {
      denting: { status: 'waiting', worker: { code: 'D1', name: 'Ravi' } },
      rubbing: { status: 'not_needed', not_needed_reason: 'no paint' },
      assign: { timing: 'on_time', used_minutes: 110, limit_minutes: 240 },
    })
    expect(waitingWho(withInc)).toBe('Incharge: Kedar')
    expect(waitingNext(withInc)).toBe('Next: pick painter')
    expect(waitingCrew(withInc)).toBe('1 of 3 jobs assigned · 1 not needed')
    expect(waitingTime(withInc).text).toBe('1h 50m of 4h')
    const painted = status({ incharge: { code: 'E1', name: 'SHARMA, KEDAR' } }, {
      denting: { status: 'waiting', worker: { code: 'D1', name: 'Ravi' } },
      painting: { status: 'waiting', worker: { code: 'P1', name: 'Mukesh' } },
    })
    expect(waitingNext(painted)).toBe('Next: pick technician')
  })

  it('starts the form from the car and sends only what changed, in job order', () => {
    const st = status({ incharge: null, damage_size: 'medium' }, { denting: { status: 'waiting', worker: { code: 'd1', name: 'RAVI NAYAK' } } })
    const before = draftFromStatus(st, null)
    const after = draftFromStatus(st, { code: 'e9', name: 'Ashish Choudhary' })
    expect(after.slots.incharge).toEqual({ kind: 'person', code: 'E9', name: 'Ashish Choudhary' })
    expect(after.slots['denting:worker']).toEqual({ kind: 'person', code: 'D1', name: 'Ravi Nayak' })
    after.slots['painting:worker'] = { kind: 'person', code: 'P1', name: 'Mukesh' }
    after.slots['rubbing:worker'] = { kind: 'not_needed', reason: 'No paint near trims' }
    after.slots['fitting:worker'] = { kind: 'person', code: 'T1', name: 'Dinesh' }
    const { changes, problems } = teamChanges(before, after)
    expect(problems).toEqual([])
    expect(changes.map((c) => (c.kind === 'assign' ? `${c.job}:${c.part}:${c.code ?? 'nn'}` : c.kind))).toEqual([
      'assign:worker:E9', 'painting:worker:P1', 'fitting:worker:T1', 'rubbing:worker:nn',
    ])
  })

  it('blocks a missing size, incharge or not-needed reason', () => {
    const st = status()
    const d = draftFromStatus(st, null)
    d.slots['fitting:worker'] = { kind: 'not_needed', reason: ' ' }
    const { problems } = teamChanges(draftFromStatus(st, null), d)
    expect(problems).toEqual([
      'Pick the damage size.',
      'Pick the floor incharge.',
      'Technician (fitting & electrical): give a short reason why it is not needed.',
    ])
  })

  it('keeps the helper when the worker is not needed (worker and helper are separate)', () => {
    const st = status({ incharge: { code: 'E1', name: 'X' }, damage_size: 'minor' })
    const before = draftFromStatus(st, null)
    const after = draftFromStatus(st, null)
    after.slots['painting:worker'] = { kind: 'not_needed', reason: 'No paint work' }
    after.slots['painting:helper'] = { kind: 'person', code: 'H1', name: 'H' }
    const { changes } = teamChanges(before, after)
    expect(changes).toHaveLength(2)
    expect(changes).toContainEqual(expect.objectContaining({ job: 'painting', part: 'worker', code: null, reason: 'No paint work' }))
    expect(changes).toContainEqual(expect.objectContaining({ job: 'painting', part: 'helper', code: 'H1' }))
  })

  it('fitting & electrical has a denter helper slot, after the technician', () => {
    const slots = TEAM_SLOTS.map((d) => d.slot)
    expect(slots.indexOf('fitting:helper')).toBe(slots.indexOf('fitting:worker') + 1)
    expect(TEAM_SLOTS.find((d) => d.slot === 'fitting:helper')).toEqual({
      slot: 'fitting:helper', job: 'fitting', part: 'helper', label: 'Denter helper (fitting & electrical)', role: 'DENTOR_HELPER',
    })
    // shown only when the database says fitting has a helper slot
    expect(teamSlotsFor(status()).map((d) => d.slot)).not.toContain('fitting:helper')
    expect(teamSlotsFor(status({}, { fitting: { has_helper: true } })).map((d) => d.slot)).toContain('fitting:helper')
    expect(teamSlotsFor(status()).map((d) => d.slot)).toContain('denting:helper')
  })

  it('fitting helper: read from the car, sent when picked or removed', () => {
    const st = status({ incharge: { code: 'E1', name: 'X' }, damage_size: 'minor' }, {
      denting: { status: 'waiting', worker: { code: 'D1', name: 'Ravi' }, helper: { code: 'DH1', name: 'TILAK RAJ' } },
      fitting: { status: 'waiting', worker: { code: 'T1', name: 'Dinesh' }, helper: { code: 'dh2', name: 'BHAG CHAND' }, has_helper: true },
    })
    const before = draftFromStatus(st, null)
    expect(before.slots['fitting:helper']).toEqual({ kind: 'person', code: 'DH2', name: 'Bhag Chand' })
    expect(before.slots['denting:helper']).toEqual({ kind: 'person', code: 'DH1', name: 'Tilak Raj' })
    const swap = draftFromStatus(st, null)
    swap.slots['fitting:helper'] = { kind: 'person', code: 'DH3', name: 'Kailash' }
    expect(teamChanges(before, swap).changes).toEqual([
      { kind: 'assign', job: 'fitting', part: 'helper', code: 'DH3', reason: null, label: 'Denter helper (fitting & electrical)' },
    ])
    const remove = draftFromStatus(st, null)
    remove.slots['fitting:helper'] = { kind: 'none' }
    expect(teamChanges(before, remove).changes).toEqual([
      { kind: 'assign', job: 'fitting', part: 'helper', code: null, reason: null, label: 'Denter helper (fitting & electrical)' },
    ])
    // nothing changed: nothing sent, the denting helper is untouched
    expect(teamChanges(before, draftFromStatus(st, null)).changes).toEqual([])
  })

  it('puts the usual staff for a job first', () => {
    const staff = [
      { employee_code: 'A', employee_name: 'Zed Painter', role: 'PAINTER', roles: ['PAINTER' as const] },
      { employee_code: 'B', employee_name: 'Amit Denter', role: 'DENTOR', roles: ['DENTOR' as const] },
    ]
    expect(slotPeople(staff, 'PAINTER')).toEqual({ usual: [staff[0]], other: [staff[1]] })
    expect(slotPeople(staff, 'FLOOR_INCHARGE').other).toEqual([])
    expect(slotPeople(staff, 'PAINTER', 'amit').usual).toEqual([])
  })

  it('filters by floor like the web board', () => {
    const at = (id: number, floor: string | null) => ({ ...row(id, status()), bodyshop_floor: floor })
    const rows = [at(1, 'Floor 3'), at(2, 'FLOOR 2'), at(3, null), at(4, ' floor3 '), at(5, 'Paint booth')]
    expect(floorLabel('f2')).toBe('Floor 2')
    expect(floorLabel('  ')).toBe('No floor')
    expect(floorOptions(rows)).toEqual([
      { id: 'all', label: 'All', count: 5 },
      { id: 'Floor 2', label: 'Floor 2', count: 1 },
      { id: 'Floor 3', label: 'Floor 3', count: 2 },
      { id: 'Paint booth', label: 'Paint booth', count: 1 },
      { id: 'No floor', label: 'No floor', count: 1 },
    ])
    expect(floorOptions([]).map((o) => o.label)).toEqual(['All', 'Floor 2', 'Floor 3'])
    expect(onFloor(rows, 'Floor 3').map((r) => r.repair_card_id)).toEqual([1, 4])
    expect(onFloor(rows, 'No floor').map((r) => r.repair_card_id)).toEqual([3])
    expect(onFloor(rows, 'all')).toHaveLength(5)
  })
})

describe('floor job order', () => {
  afterEach(() => setFloorJobOrder('classic'))
  const row2: Record<string, unknown> = {
    dentor_employee_code: 'D1', dentor_work_status: 'completed',
    dentor_helper_employee_code: 'H1', dentor_helper_work_status: 'completed',
    painter_employee_code: 'P1', painter_work_status: 'completed',
    painter_helper_employee_code: '', painter_helper_work_status: null,
    technician_employee_code: 'T1', technician_work_status: 'work_inprocess',
    rubbing_employee_code: 'R1', rubbing_work_status: 'work_inprocess',
  }

  it('reads the order from the server', () => {
    expect(floorJobOrderFromRubbingStep(5)).toBe('classic')
    expect(floorJobOrderFromRubbingStep(4)).toBe('v2')
    expect(floorJobOrderFromRubbingStep(3)).toBe('v2_rubbing_first')
    expect(floorJobOrderFromRubbingStep(null)).toBe('classic')
  })

  it('classic and v2: technician before rubbing; v2 as first released: rubbing before fitting', () => {
    expect(resolveActivePipelineRoles(row2)).toEqual(['TECHNICIAN'])
    setFloorJobOrder('v2')
    expect(resolveActivePipelineRoles(row2)).toEqual(['TECHNICIAN'])
    expect(floorJobOrderText()).toBe('Denting → Painting → Fitting & electrical → Rubbing & polish')
    expect(floorDetailStepOrder().slice(5, 7)).toEqual(['TECHNICIAN', 'RUBBING'])
    setFloorJobOrder('v2_rubbing_first')
    expect(resolveActivePipelineRoles(row2)).toEqual(['RUBBING'])
    expect(floorJobOrderText()).toBe('Denting → Painting → Rubbing & polish → Fitting & electrical')
    expect(floorDetailStepOrder().slice(5, 7)).toEqual(['RUBBING', 'TECHNICIAN'])
  })

  it('v2: rubbing waits for fitting, then is the last job', () => {
    setFloorJobOrder('v2')
    const fitted = { ...row2, technician_work_status: 'completed' }
    expect(resolveActivePipelineRoles(fitted)).toEqual(['RUBBING'])
  })

  it('v2: denter and helper work at the same time', () => {
    setFloorJobOrder('v2')
    const r = { ...row2, dentor_work_status: 'work_inprocess', dentor_helper_work_status: 'work_inprocess' }
    expect(resolveActivePipelineRoles(r)).toEqual(['DENTOR', 'DENTOR_HELPER'])
  })
})
