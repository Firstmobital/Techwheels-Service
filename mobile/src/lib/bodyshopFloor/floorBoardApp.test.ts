import { describe, expect, it } from 'vitest'
import {
  backToOptions,
  boardSections,
  boardTiles,
  canMarkJobDone,
  cardNext,
  cardWho,
  defaultBackTo,
  edpNamed,
  reinspectionRows,
  holdText,
  jobRow,
  markJobDoneUpdate,
  qcClosedText,
  qcFailReady,
  qcOpen,
  rowMatches,
  timeText,
  type FloorBoardRow,
  type FloorJob,
  type FloorJobKey,
  type FloorStatus,
} from './floorBoardApp'

const N: Record<FloorJobKey, number> = { assign: 0, denting: 1, painting: 2, rubbing: 3, fitting: 4, qc: 6 }

function job(key: FloorJobKey, p: Partial<FloorJob> = {}): FloorJob {
  return {
    key, n: N[key], label: key, status: 'waiting', worker: null, helper: null, has_helper: false,
    started_at: null, done_at: null, limit_minutes: 240, used_minutes: null, timing: null, ...p,
  }
}

function status(p: Partial<FloorStatus> = {}, jobs: Partial<Record<FloorJobKey, Partial<FloorJob>>> = {}): FloorStatus {
  return {
    repair_card_id: 1, assignment_id: 10, column: 'denting', current_job: 'denting',
    jobs: (Object.keys(N) as FloorJobKey[]).map((k) => job(k, jobs[k])),
    on_hold: false, hold_reason: null, hold_note: null, incharge: { code: 'E1', name: 'SHARMA, KEDAR' },
    damage_size: 'medium', floor_done: false, crew: { workers: 2, not_needed: 0, to_assign: 0 }, ...p,
  }
}

function row(id: number, st: FloorStatus, reg = 'RJ14AB1234'): FloorBoardRow {
  return { repair_card_id: id, reg_number: reg, job_card_no: null, bodyshop_floor: 'Floor 2', status: { ...st, repair_card_id: id } }
}

const ravi = { role: 'DENTOR', code: 'D1', name: 'ravi nayak', status: 'work_inprocess' }

describe('board rows', () => {
  it('who and next', () => {
    expect(cardWho(status({ column: 'waiting_team', current_job: 'assign' }))).toBe('Incharge: Kedar')
    expect(cardWho(status({ column: 'waiting_team', incharge: null }))).toBe('No team yet')
    const st = status({}, { denting: { status: 'in_progress', worker: ravi }, painting: { worker: { code: 'P1', name: 'Bharat Mali' } } })
    expect(cardWho(st)).toBe('Ravi Nayak')
    expect(cardNext(st)).toBe('Next: painting by Bharat Mali')
    expect(cardNext(status({ column: 'qc', current_job: 'qc' }))).toBe('Next: QC pass or fail')
    // DBL-0269: re-inspection (step 6) before the invoice (step 7); cash / FOC skip step 6
    const done = status({ column: 'ready_ri', current_job: null, floor_done: true })
    expect(cardNext(done, 'insurance')).toBe('Next: surveyor re-inspection (step 6), then invoice (step 7)')
    expect(cardNext(done, 'cash')).toBe('Next: invoice (step 7)')
    expect(cardNext(done, 'foc')).toBe('Next: invoice (step 7)')
  })
  it('QC fail shows on the row that has to redo it', () => {
    const st = status({ column: 'painting', current_job: 'painting' }, {
      qc: { last_check: { result: 'fail', defect: 'orange_peel', back_to: 'painting', note: null, at: '2026-12-13T10:00:00Z', by: null } },
    })
    expect(cardNext(st)).toBe('QC failed: orange peel · redo painting')
  })
  it('hold text', () => {
    expect(holdText(status())).toBeNull()
    expect(holdText(status({ on_hold: true, hold_reason: 'paint_booth' }))).toBe('Paint booth busy')
    expect(holdText(status({ waiting_extra_approval: true }))).toBe('Extra approval')
  })
  it('time text', () => {
    expect(timeText(190, 240, 'on_time')).toBe('3h 10m of 4h')
    expect(timeText(320, 240, 'overdue')).toBe('5h 20m (limit 4h)')
    expect(timeText(null, 240, null)).toBe('')
  })
  it('sections, tiles and filters', () => {
    const rows = [
      row(1, status({}, { denting: { status: 'in_progress', timing: 'on_time', used_minutes: 10 } })),
      row(2, status({}, { denting: { status: 'in_progress', timing: 'overdue', used_minutes: 500 } })),
      row(3, status({ column: 'qc', current_job: 'qc' })),
      row(4, status({ column: 'waiting_team', current_job: 'assign', on_hold: true, hold_reason: 'parts' })),
      row(5, status({ column: 'ready_ri', current_job: null, floor_done: true })),
    ]
    expect(boardSections(rows).map((s) => [s.key, s.rows.map((r) => r.repair_card_id)])).toEqual([
      ['waiting_team', [4]], ['denting', [2, 1]], ['qc', [3]], ['ready_ri', [5]],
    ])
    expect(boardTiles(rows)).toEqual({ total: 4, waiting: 1, qc: 1, late: 1, hold: 1, passed: 1 })
    expect(rows.filter((r) => rowMatches(r, 'late', '', null)).map((r) => r.repair_card_id)).toEqual([2])
    expect(rows.filter((r) => rowMatches(r, 'mine', '', 'e1'))).toHaveLength(5)
    expect(rows.filter((r) => rowMatches(r, 'mine', '', null))).toHaveLength(0)
    expect(rowMatches(rows[0], 'all', 'rj14 ab', null)).toBe(true)
    expect(rowMatches(rows[0], 'all', 'zz99', null)).toBe(false)
  })
})

describe('car on the floor', () => {
  it('job rows', () => {
    const st = status({}, { denting: { status: 'in_progress', worker: ravi, used_minutes: 190, limit_minutes: 240, timing: 'on_time' }, rubbing: { status: 'not_needed', not_needed_reason: 'no polish area' } })
    expect(jobRow(st, jobOf(st, 'denting'))).toEqual({ status: 'In progress', tone: 'info', sub: 'Ravi Nayak · 3h 10m of 4h' })
    expect(jobRow(st, jobOf(st, 'painting')).status).toBe('After denting')
    expect(jobRow(st, jobOf(st, 'rubbing'))).toMatchObject({ status: 'Not needed', sub: '"no polish area"' })
    expect(jobRow(status({}, { painting: { status: 'not_assigned' } }), job('painting', { status: 'not_assigned' })).sub).toBe('Pick painter')
  })
  it('QC open / closed and fail form', () => {
    const atQc = status({ column: 'qc', current_job: 'qc' }, { qc: { status: 'in_progress' }, denting: { status: 'done' }, painting: { status: 'done' } })
    expect(qcOpen(atQc)).toBe(true)
    expect(backToOptions(atQc)).toEqual(['denting', 'painting'])
    expect(defaultBackTo('denting_finish', ['denting', 'painting'])).toBe('denting')
    expect(defaultBackTo('dust', ['denting', 'painting'])).toBe('painting')
    expect(defaultBackTo('fitting_gap', ['denting', 'painting'])).toBe('painting')
    expect(defaultBackTo('dust', [])).toBeNull()
    expect(qcOpen(status())).toBe(false)
    expect(qcClosedText(status({}, { denting: { status: 'in_progress' }, painting: { status: 'waiting' }, rubbing: { status: 'not_needed' }, fitting: { status: 'not_needed' } }))).toBe('Opens after painting is done.')
    expect(qcClosedText(status({ floor_done: true }))).toBe('Passed. Floor work is done.')
    expect(qcFailReady('dust', 'painting', '')).toBe(true)
    expect(qcFailReady('other', 'painting', 'x')).toBe(false)
    expect(qcFailReady('dust', null, '')).toBe(false)
  })
  it('mark done: only the job in progress with someone on it; skips people already done', () => {
    const st = status({}, { denting: { status: 'in_progress', worker: ravi, helper: { role: 'DENTOR_HELPER', code: 'H1', name: 'Tilak', status: 'completed' } } })
    expect(canMarkJobDone(st, jobOf(st, 'denting'))).toBe(true)
    expect(canMarkJobDone(st, jobOf(st, 'painting'))).toBe(false)
    expect(canMarkJobDone({ ...st, assignment_id: null }, jobOf(st, 'denting'))).toBe(false)
    expect(markJobDoneUpdate(jobOf(st, 'denting'), 'a@b', 'T')).toEqual({ dentor_work_status: 'completed', dentor_out_ts: 'T', dentor_completed_by: 'a@b' })
  })

  it('mark done on fitting writes the technician and the denter helper (fitting_helper_*)', () => {
    const fit = job('fitting', {
      status: 'in_progress',
      worker: { role: 'TECHNICIAN', code: 'T1', name: 'T', status: 'work_inprocess' },
      helper: { role: 'FITTING_HELPER', code: 'DH2', name: 'B', status: 'work_inprocess' },
    })
    expect(markJobDoneUpdate(fit, 'a@b', 'T')).toEqual({
      technician_work_status: 'completed', technician_out_ts: 'T', technician_completed_by: 'a@b',
      fitting_helper_work_status: 'completed', fitting_helper_out_ts: 'T', fitting_helper_completed_by: 'a@b',
    })
    // helper already done: only the technician is written
    expect(Object.keys(markJobDoneUpdate({ ...fit, helper: { ...fit.helper!, status: 'completed' } }, null, 'T')))
      .toEqual(['technician_work_status', 'technician_out_ts', 'technician_completed_by'])
  })
})

function jobOf(st: FloorStatus, k: FloorJobKey): FloorJob {
  return st.jobs.find((j) => j.key === k)!
}

describe('DBL-0304: QC pass needs a name in EDP', () => {
  it('a person in EDP opens QC pass', () => {
    expect(edpNamed({ edp: { status: 'in_progress', code: 'PM2_3000840', name: 'PRATEEK MAMODIYA' } })).toBe(true)
    expect(edpNamed({ edp: { status: 'done', code: 'PM2_3000840', name: null } })).toBe(true)
  })
  it('empty, "not needed" or a missing EDP keeps pass off', () => {
    expect(edpNamed({ edp: { status: 'not_assigned', code: null, name: null } })).toBe(false)
    expect(edpNamed({ edp: { status: 'not_needed', code: 'NOT_REQUIRED', name: null } })).toBe(false)
    expect(edpNamed({ edp: null })).toBe(false)
    expect(edpNamed({})).toBe(false)
  })
})

describe('Ready for re-inspection: step 6 cars', () => {
  const car = (id: number, reg: string, floor: string | null, status: string | null) =>
    ({ id, reg_number: reg, job_card_no: `JC-${id}`, customer_name: null, bodyshop_floor: floor, reinspection_status: status, reinspection_by: null, reinspection_at: null })
  const cars = [car(1, 'RJ14AB1111', 'Floor 3', 'completed'), car(2, 'RJ14AB2222', 'Floor 1', null), car(3, 'RJ14AB3333', null, 'pending')]
  it('waiting cars first, re-inspected ones after', () => {
    expect(reinspectionRows(cars, '', null).map((c) => c.id)).toEqual([2, 3, 1])
  })
  it('a floor-locked incharge sees his floor and cars with no floor', () => {
    expect(reinspectionRows(cars, '', 'Floor 3').map((c) => c.id)).toEqual([3, 1])
  })
  it('search by reg no. ignores spaces and case', () => {
    expect(reinspectionRows(cars, 'rj14 ab 2222', null).map((c) => c.id)).toEqual([2])
  })
})
