/**
 * Bodyshop Floor v2 board harness (no DB). The statuses below have the same shape as
 * bodyshop_floor_status_of (supabase/tests/bodyshop_steps/20_floor.test.sql covers the rules).
 * Run: npx tsx scripts/bodyshop-floor.harness.ts
 */
import assert from 'node:assert/strict'
import {
  cardNext,
  cardView,
  cardWho,
  columnLimitLine,
  compareFloorCards,
  crewLine,
  DEFAULT_FLOOR_LIMITS,
  floorLimitsFrom,
  floorTiles,
  holdText,
  inchargeTiles,
  jobCell,
  matches,
  NO_INCHARGE,
  notNeededReasons,
  personName,
  type FloorBoardRow,
  type FloorJob,
  type FloorJobKey,
  type FloorStatus,
} from '../src/lib/bodyshopFloor/board.ts'
import { floorExportRows } from '../src/pages/bodyshopFloor/floorExport.ts'
import { filterGroups, matchesPerson, otherPeople, pickGroups } from '../src/lib/bodyshopFloor/people.ts'
import {
  backToOptions,
  canChangeJob,
  qcPassMissing,
  canMarkJobDone,
  crewSummary,
  defaultBackTo,
  isExtraDamageNote,
  jobRowText,
  markJobDoneUpdate,
  nowNext,
  qcClosedText,
  qcOpen,
  edpNamed,
  EXTRA_HELPER_JOBS,
  JOB_ROLES,
  jobHasHelper,
} from '../src/lib/bodyshopFloor/car.ts'
import { floorLoadFrom, inchargeLoad, nextLine, teamMatches, teamRows } from '../src/lib/bodyshopFloor/team.ts'
import { DEFAULT_CALENDAR } from '../src/lib/bodyshopSteps/clock.ts'
import {
  floorJobOrderFromRubbingStep,
  pipelineStepLabel,
  resolveActivePipelineLane,
  resolveActivePipelineRoles,
  setFloorJobOrder,
} from '../src/lib/bodyshopFloorWork/pipeline.ts'
import { classifyFloorWorkPipelineStage } from '../src/lib/bodyshopFloorWork/pipelineStageFilter.ts'

let n = 0
function check(name: string, fn: () => void) {
  fn()
  n++
  console.log(`ok  ${name}`)
}

const LABEL: Record<FloorJobKey, string> = {
  assign: 'Assign a team', denting: 'Denting', painting: 'Painting', rubbing: 'Rubbing & polish',
  fitting: 'Fitting & electrical', qc: 'Quality check',
}
const KEYS: FloorJobKey[] = ['assign', 'denting', 'painting', 'fitting', 'rubbing', 'qc']

function job(key: FloorJobKey, patch: Partial<FloorJob> = {}): FloorJob {
  return {
    key, n: KEYS.indexOf(key), label: LABEL[key], status: 'not_assigned', worker: null, helper: null,
    has_helper: key === 'denting' || key === 'painting' || key === 'fitting', extra: [], started_at: null, done_at: null,
    limit_minutes: null, used_minutes: null, timing: null, ...patch,
  }
}
const p = (name: string, code = name.slice(0, 3).toUpperCase()) => ({ code, name })

function status(patch: Partial<FloorStatus>, jobs: Partial<Record<FloorJobKey, Partial<FloorJob>>> = {}): FloorStatus {
  return {
    repair_card_id: 1, assignment_id: 1, column: 'waiting_team', current_job: 'assign', current_job_label: 'Assign a team',
    jobs: KEYS.map((k) => job(k, jobs[k])),
    edp: { status: 'not_assigned', code: null, name: null },
    on_hold: false, hold_reason: null, hold_note: null, waiting_extra_approval: false,
    incharge: null, damage_size: 'medium', damage_size_missing: false, arrived_at: '2026-12-14T03:30:00Z',
    floor_done: false, left_floor_at: null, reopened_count: 0,
    crew: { workers: 0, not_needed: 0, to_assign: 5 }, step5: null, has_assignment: true,
    ...patch,
  }
}
function row(id: number, st: FloorStatus, extra: Partial<FloorBoardRow> = {}): FloorBoardRow {
  return {
    repair_card_id: id, reception_entry_id: null, reg_number: 'RJ60KD3964', job_card_no: 'JC-MBTPLT-JP1-2627-011069',
    customer_name: 'TEST', sa_name: 'SA', payment_type: 'insurance', bodyshop_floor: 'Floor 2', branch: 'JP1', location: null,
    received_at: '2026-12-10T04:30:00Z', promised_delivery_at: null, step: 5, status: { ...st, repair_card_id: id }, ...extra,
  }
}

const waitingNoTeam = status({}, { assign: { status: 'not_assigned', used_minutes: 110, limit_minutes: 240, timing: 'on_time' } })
const waitingWithInc = status(
  { incharge: p('SHARMA, KEDAR', 'KS1'), crew: { workers: 1, not_needed: 0, to_assign: 4 } },
  { assign: { status: 'in_progress', used_minutes: 200, limit_minutes: 240, timing: 'due_soon' }, denting: { status: 'waiting', worker: p('Sahid Qureshi') } },
)
const denting = status(
  { column: 'denting', current_job: 'denting', incharge: p('Prateek Mamodia', 'PM1'), crew: { workers: 3, not_needed: 2, to_assign: 0 } },
  {
    assign: { status: 'done' },
    denting: { status: 'in_progress', worker: p('Ravi Nayak'), helper: p('Tilak Raj'), used_minutes: 300, limit_minutes: 480, timing: 'on_time' },
    painting: { status: 'waiting', worker: p('Bharat Mali') },
    rubbing: { status: 'not_needed', not_needed_reason: 'No paint near trims' },
    fitting: { status: 'not_needed', not_needed_reason: null },
  },
)
const heldFitting = status(
  { column: 'fitting', current_job: 'fitting', incharge: p('Ashish Choudhary', 'AC1'), on_hold: true, hold_reason: 'parts', hold_note: 'tail lamp' },
  { assign: { status: 'done' }, denting: { status: 'done' }, painting: { status: 'done' }, rubbing: { status: 'done' },
    fitting: { status: 'on_hold', worker: p('Amit Bairwa'), used_minutes: 700, limit_minutes: 240, timing: 'overdue' } },
)
const qcFailBack = status(
  { column: 'painting', current_job: 'painting', incharge: p('Ashish Choudhary', 'AC1'), reopened_count: 1 },
  { assign: { status: 'done' }, denting: { status: 'done' },
    painting: { status: 'in_progress', worker: p('Bharat Mali'), used_minutes: 30, limit_minutes: 600, timing: 'on_time' },
    qc: { status: 'waiting', last_check: { result: 'fail', defect: 'orange_peel', back_to: 'painting', note: null, at: '2026-12-14T08:00:00Z', by: 'AC1' } } },
)
const done = status(
  { column: 'ready_ri', current_job: null, floor_done: true, left_floor_at: '2026-12-14T08:45:00Z', incharge: p('Prateek Mamodia', 'PM1') },
  { qc: { status: 'done' } },
)

check('names: "SHARMA, KEDAR" reads as "Kedar Sharma"', () => {
  assert.equal(personName('SHARMA, KEDAR'), 'Kedar Sharma')
  assert.equal(personName('ashish  choudhary'), 'Ashish Choudhary')
})

check('waiting for a team: wording', () => {
  assert.equal(cardWho(waitingNoTeam), 'No team yet')
  assert.equal(cardNext(waitingNoTeam), 'Next: pick the floor incharge')
  assert.equal(cardWho(waitingWithInc), 'Incharge: Kedar')
  assert.equal(cardNext(waitingWithInc), 'Next: pick painter')
})

check('denting: workers together, next job with its person', () => {
  assert.equal(cardWho(denting), 'Ravi Nayak + Tilak Raj')
  assert.equal(cardNext(denting), 'Next: painting by Bharat Mali')
})

check('crew line never counts "not needed" as assigned', () => {
  assert.equal(crewLine(denting), '3 workers · 2 not needed')
  assert.equal(crewLine(waitingNoTeam), 'No one assigned yet · 5 to assign')
  assert.equal(crewLine(waitingWithInc), '1 worker · 4 to assign')
})

check('hold: reason label and note as the next line', () => {
  assert.equal(holdText(heldFitting), 'Waiting for parts')
  assert.equal(cardNext(heldFitting), 'Waiting: tail lamp')
  assert.equal(holdText({ ...denting, waiting_extra_approval: true }), 'Extra approval')
  assert.equal(holdText({ ...denting, on_hold: true, hold_reason: 'paint_booth' }), 'Paint booth busy')
})

check('QC fail: card says what to redo', () => {
  assert.equal(cardNext(qcFailBack), 'QC failed: orange peel — redo painting')
})

check('ready for re-inspection: passed time, no clock', () => {
  const v = cardView(row(6, done), null)
  assert.match(v.who, /^Passed QC 14 Dec, 2:15 pm$/)
  assert.equal(v.timing, null)
  assert.equal(v.time, 'Floor done')
})

check('card view: reg, job card, size, time text', () => {
  const v = cardView(row(1, denting), 'Nexon EV', DEFAULT_CALENDAR)
  assert.equal(v.reg, 'RJ60 KD 3964')
  assert.equal(v.meta, 'Nexon EV · JC 011069 · Medium')
  assert.equal(v.time, '5h of 8h')
  const late = cardView(row(2, heldFitting), null)
  assert.equal(late.time, '1d 1h (limit 4h)')
  assert.equal(late.timing, 'overdue')
})

const rows = [row(1, denting), row(2, heldFitting, { bodyshop_floor: 'Floor 3' }), row(3, waitingNoTeam, { bodyshop_floor: null, reg_number: 'RJ45CX3895' }),
  row(4, waitingWithInc), row(5, qcFailBack), row(6, done)]
const views = rows.map((r) => cardView(r, null))
const all = { floor: 'all', incharge: 'all', show: 'all' as const, q: '' }

check('tiles: on the floor leaves out cars that passed QC', () => {
  const t = floorTiles(views)
  assert.equal(t.total, 5)
  assert.equal(t.passed, 1)
  assert.equal(t.waiting, 2)
  assert.equal(t.late, 1)
  assert.equal(t.hold, 1)
  assert.deepEqual(t.byFloor, [['Floor 2', 3], ['Floor 3', 1], ['No floor', 1]])
})

check('filters: floor, incharge, show, search by worker or compact reg', () => {
  assert.equal(views.filter((v) => matches(v, { ...all, floor: 'Floor 3' })).length, 1)
  assert.equal(views.filter((v) => matches(v, { ...all, incharge: 'AC1' })).length, 2)
  assert.equal(views.filter((v) => matches(v, { ...all, incharge: NO_INCHARGE })).length, 1)
  assert.equal(views.filter((v) => matches(v, { ...all, show: 'hold' })).length, 1)
  assert.equal(views.filter((v) => matches(v, { ...all, show: 'soon' })).length, 1)
  assert.equal(views.filter((v) => matches(v, { ...all, q: 'tilak' })).length, 1)
  assert.equal(views.filter((v) => matches(v, { ...all, q: 'rj45 cx 3895' })).length, 1)
})

check('incharge tiles come from the team data, "No incharge yet" last', () => {
  const t = inchargeTiles(rows)
  assert.deepEqual(t.map((x) => [x.name, x.cars, x.late]), [
    ['Ashish Choudhary', 2, 1], ['Kedar Sharma', 1, 0], ['Prateek Mamodia', 1, 0], ['No incharge yet', 1, 0],
  ])
})

check('column order: overdue first inside a column', () => {
  const late = row(7, { ...denting, jobs: denting.jobs.map((j) => (j.key === 'denting' ? { ...j, timing: 'overdue' as const } : j)) })
  assert.deepEqual([row(1, denting), late].sort(compareFloorCards).map((r) => r.repair_card_id), [7, 1])
})

check('limits: settings override the defaults; column lines', () => {
  const l = floorLimitsFrom({ assign: 180, denting: { minor: 120 } })
  assert.equal(l.assign, 180)
  assert.equal(l.denting.minor, 120)
  assert.equal(l.denting.medium, DEFAULT_FLOOR_LIMITS.denting.medium)
  assert.equal(columnLimitLine('waiting_team', DEFAULT_FLOOR_LIMITS), 'Assign within 4 working hours')
  assert.equal(columnLimitLine('denting', DEFAULT_FLOOR_LIMITS), 'Minor 4h · Medium 8h · Major 16h')
  assert.equal(columnLimitLine('fitting', DEFAULT_FLOOR_LIMITS), 'Technician · 4h')
})

check('export: job cells, not-needed reasons and the new columns', () => {
  assert.equal(notNeededReasons(denting), 'Fitting & electrical: no reason given; Rubbing & polish: No paint near trims')
  assert.equal(jobCell(denting.jobs[1]), 'Ravi Nayak + Tilak Raj — In progress')
  const [r] = floorExportRows([row(2, heldFitting)], new Map([[2, 'Safari']]), DEFAULT_CALENDAR)
  assert.equal(r['Current job'], 'Fitting & electrical')
  assert.equal(r['Job status'], 'On hold')
  assert.equal(r['Job timing'], 'Overdue')
  assert.equal(r['Hold reason'], 'Waiting for parts')
  assert.equal(r.Model, 'Safari')
  for (const k of ['Floor Incharge', 'Denting', 'Painting', 'Rubbing', 'Fitting / Technician', 'EDP', 'Days on floor', 'Step 5 status', 'Not needed reasons']) {
    assert.ok(k in r, `export has ${k}`)
  }
})

// ── car screen ────────────────────────────────────────────────────────────────
const atQc = status(
  { column: 'qc', current_job: 'qc', incharge: p('Prateek Mamodia', 'PM1'), crew: { workers: 3, not_needed: 2, to_assign: 0 } },
  { assign: { status: 'done' }, denting: { status: 'done', used_minutes: 400 }, painting: { status: 'done' },
    rubbing: { status: 'not_needed', not_needed_reason: 'No polish needed', not_needed_by: 'PM1' }, fitting: { status: 'done' },
    qc: { status: 'in_progress', used_minutes: 40, limit_minutes: 120, timing: 'on_time' } },
)

check('car: now / next line', () => {
  assert.deepEqual(nowNext(denting), { now: 'Denting by Ravi Nayak + Tilak Raj, 5h of 8h.', next: 'Painting by Bharat Mali.' })
  assert.deepEqual(nowNext(atQc), { now: 'Quality check by Prateek Mamodia, 40m of 2h.', next: null })
  assert.equal(nowNext(waitingNoTeam).now, 'Waiting for a floor incharge.')
  assert.equal(nowNext(done).now, 'Floor work done, passed quality check.')
})

check('car: job row wording (status, time, due soon at 75%)', () => {
  const d = jobRowText(denting, denting.jobs[1])
  assert.equal(d.status, 'In progress')
  assert.equal(d.time, '5h of 8h')
  assert.equal(d.timeSub, 'Due soon at 6h')
  assert.equal(jobRowText(denting, denting.jobs[2]).status, 'Waiting for denting')
  const skipped = jobRowText(atQc, atQc.jobs[4])   // rubbing is job 4 since DBL-0238
  assert.equal(skipped.status, 'Skipped')
  assert.equal(skipped.sub, '"No polish needed" · PM1')
  assert.equal(jobRowText(atQc, atQc.jobs[1]).time, 'Took 6h 40m')
  assert.equal(jobRowText(denting, { ...denting.jobs[5], status: 'waiting' }).status, 'After painting')
  assert.equal(jobRowText(waitingNoTeam, waitingNoTeam.jobs[1]).status, 'Not assigned')
})

check('car: crew summary', () => {
  assert.equal(crewSummary(denting), '3 workers · 2 jobs not needed')
  assert.equal(crewSummary(waitingWithInc), '1 worker · 4 jobs to assign')
})

check('car: QC opens only at the QC job; fail goes back to a done job', () => {
  assert.equal(qcOpen(atQc), true)
  assert.equal(qcOpen(denting), false)
  assert.equal(qcClosedText(denting), 'Opens after painting is done.')
  assert.equal(qcClosedText(heldFitting), 'The car is on hold.')
  assert.deepEqual(backToOptions(atQc), ['denting', 'painting', 'fitting'])
  assert.equal(defaultBackTo('orange_peel'), 'painting')
  assert.equal(defaultBackTo('denting_finish'), 'denting')
  assert.equal(defaultBackTo('fitting_gap'), 'fitting')
})

check('car: done jobs and finished floors cannot be changed', () => {
  assert.equal(canChangeJob(atQc, atQc.jobs[1]), false)
  assert.equal(canChangeJob(denting, denting.jobs[2]), true)
  assert.equal(canChangeJob(done, done.jobs[2]), false)
  // an admin can correct both (DBL-0267)
  assert.equal(canChangeJob(atQc, atQc.jobs[1], true), true)
  assert.equal(canChangeJob(done, done.jobs[2], true), true)
  assert.equal(qcPassMissing(done, null), true)
  assert.equal(qcPassMissing(done, 'pass'), false)
  assert.equal(qcPassMissing(atQc, null), false)
  assert.equal(isExtraDamageNote('Found extra damage: crack in apron'), true)
  assert.equal(isExtraDamageNote('Booth busy'), false)
})

// ── team load ─────────────────────────────────────────────────────────────────
check('team: cars given, working now, next in line, load words', () => {
  const busyDenter = (id: number, timing: 'on_time' | 'overdue' = 'on_time') => row(id, status(
    { column: 'denting', current_job: 'denting', incharge: p('Ashish Choudhary', 'AC1') },
    { assign: { status: 'done' }, denting: { status: 'in_progress', worker: p('Sahid Qureshi', 'SQ'), helper: p('Tilak Raj', 'TR'), used_minutes: 120, limit_minutes: 480, timing } },
  ), { reg_number: `RJ14UL${9790 + id}` })
  const waitingFor = (id: number) => row(id, status(
    { column: 'denting', current_job: 'denting', incharge: p('Ashish Choudhary', 'AC1') },
    { assign: { status: 'done' }, denting: { status: 'in_progress', worker: p('Ravi Nayak', 'RN') }, painting: { status: 'waiting', worker: p('Sahid Qureshi', 'SQ') } },
  ), { reg_number: `RJ60CC${1430 + id}` })
  const rows2 = [busyDenter(1), waitingFor(2), waitingFor(3), row(4, done)]
  const staff = [
    { employee_code: 'MLP', employee_name: 'MOHAN LAL PRAJAPATI', role: 'DENTOR', location: 'Floor 3' },
    { employee_code: 'SQ', employee_name: 'SAHID QURESHI', role: 'DENTOR', location: 'Floor 2' },
  ]
  const t = teamRows(rows2, staff, (x) => [String(x.role)], floorLoadFrom({}))
  const sq = t.find((x) => x.code === 'SQ' && x.role === 'DENTOR')!
  assert.equal(sq.cars.length, 1)
  assert.equal(sq.now?.text, 'RJ14 UL 9791 · 2h of 8h')
  assert.equal(sq.load, 'busy')
  const sqPaint = t.find((x) => x.code === 'SQ' && x.role === 'PAINTER')!
  assert.equal(sqPaint.cars.length, 2)
  assert.equal(sqPaint.now, null)
  assert.equal(sqPaint.waitingFirst?.text, 'RJ60 CC 1432 denting')
  assert.equal(nextLine(sqPaint.next), 'RJ60 CC 1433')
  assert.equal(sqPaint.load, 'free')
  const helper = t.find((x) => x.code === 'TR')!
  assert.equal(helper.role, 'DENTOR_HELPER')
  assert.equal(helper.now?.text, 'RJ14 UL 9791 · with Sahid Qureshi')
  const mohan = t.find((x) => x.code === 'MLP')!
  assert.equal(mohan.cars.length, 0)
  assert.equal(mohan.load, 'free')
  // the finished car (row 4) gives no one a car
  assert.ok(!t.some((x) => x.cars.some((c) => c.cardId === 4)))
  // floor filter: free worker shows on his own floor only
  assert.equal(teamMatches(mohan, { show: 'all', role: 'all', floor: 'Floor 3' }), true)
  assert.equal(teamMatches(mohan, { show: 'all', role: 'all', floor: 'Floor 2' }), false)
  assert.equal(teamMatches(sqPaint, { show: 'free', role: 'PAINTER', floor: 'all' }), true)
})

check('team: full and overloaded from the settings', () => {
  const mk = (id: number, running: boolean) => row(id, status(
    { column: running ? 'painting' : 'denting', current_job: running ? 'painting' : 'denting' },
    { painting: { status: running ? 'in_progress' : 'waiting', worker: p('Bharat Mali', 'BM') } },
  ))
  const full = teamRows([mk(1, true), mk(2, false), mk(3, false)], [], () => [], { full_waiting: 2, overloaded_cars: 5 })
  assert.equal(full[0].load, 'full')
  assert.equal(nextLine(full[0].next), 'RJ60 KD 3964, RJ60 KD 3964')
  const over = teamRows([1, 2, 3, 4, 5].map((i) => mk(i, i === 1)), [], () => [], { full_waiting: 2, overloaded_cars: 5 })
  assert.equal(over[0].load, 'overloaded')
  assert.equal(nextLine(over[0].next), 'RJ60 KD 3964, RJ60 KD 3964, +2 more')
  assert.deepEqual(floorLoadFrom({ full_waiting: 3, overloaded_cars: 'x' }), { full_waiting: 3, overloaded_cars: 5 })
})

check('team: extra workers on a job hold the car too (DBL-0230)', () => {
  const r = row(7, status(
    { column: 'denting', current_job: 'denting' },
    { denting: { status: 'in_progress', worker: p('Mohan Lal Prajapati', 'MLP'),
                 extra: [{ code: 'BC', name: 'BHAGCHAND', role: 'DENTOR' }, { code: 'KS', name: 'KAILASH', role: 'DENTOR_HELPER' }] } },
  ))
  const t = teamRows([r], [], () => [], floorLoadFrom({}))
  assert.equal(t.find((x) => x.code === 'MLP' && x.role === 'DENTOR')?.cars.length, 1)
  assert.equal(t.find((x) => x.code === 'BC' && x.role === 'DENTOR')?.cars.length, 1)
  assert.equal(t.find((x) => x.code === 'KS' && x.role === 'DENTOR_HELPER')?.cars.length, 1)
  assert.ok(!t.some((x) => x.code === 'BC' && x.role === 'DENTOR_HELPER'))
})

check('team: a denter helper on fitting & electrical holds the car too; the denting helper is unchanged', () => {
  const r = row(8, status(
    { column: 'fitting', current_job: 'fitting' },
    { denting: { status: 'done', worker: p('Ravi Nayak', 'RN'), helper: p('Tilak Raj', 'TR') },
      fitting: { status: 'in_progress', worker: p('Devi Bairwa', 'T1'), helper: { code: 'DH2', name: 'TILAK RAJ', role: 'FITTING_HELPER' } as never } },
  ), { reg_number: 'RJ14UL9800' })
  const t = teamRows([r], [], () => [], floorLoadFrom({}))
  const dh = t.find((x) => x.code === 'DH2')!
  assert.equal(dh.role, 'DENTOR_HELPER')
  assert.equal(dh.cars.length, 1)
  assert.equal(dh.now?.text, 'RJ14 UL 9800 · with Devi Bairwa')
  // denting is done, so the denting helper holds nothing
  assert.ok(!t.some((x) => x.code === 'TR'))
  assert.equal(t.find((x) => x.code === 'T1')?.role, 'TECHNICIAN')
})

check('team: incharge tiles count cars, overdue and waiting for a team', () => {
  const t = inchargeLoad(rows)
  assert.deepEqual(t.map((x) => [x.name, x.cars, x.late, x.waiting]), [
    ['Ashish Choudhary', 2, 1, 0], ['Kedar Sharma', 1, 0, 1], ['Prateek Mamodia', 1, 0, 0], ['No incharge yet', 1, 0, 1],
  ])
})

check('job order: classic until the server says v2; lane names match the roles', () => {
  const ba: Record<string, unknown> = {
    dentor_employee_code: 'D1', dentor_work_status: 'completed',
    dentor_helper_employee_code: 'H1', dentor_helper_work_status: 'completed',
    painter_employee_code: 'P1', painter_work_status: 'completed',
    painter_helper_employee_code: 'Q1', painter_helper_work_status: 'work_inprocess',
    technician_employee_code: 'T1', technician_work_status: 'work_inprocess',
    rubbing_employee_code: 'R1', rubbing_work_status: 'work_inprocess',
  }
  assert.equal(floorJobOrderFromRubbingStep(5), 'classic')
  assert.equal(floorJobOrderFromRubbingStep(4), 'v2')
  assert.equal(floorJobOrderFromRubbingStep(3), 'v2_rubbing_first')
  // classic: painter helper still open → step 3 (index 2) is painting, not technician (old lane bug)
  setFloorJobOrder('classic')
  assert.deepEqual(resolveActivePipelineRoles(ba), ['PAINTER_HELPER'])
  assert.equal(resolveActivePipelineLane(ba), 'painting')
  assert.equal(classifyFloorWorkPipelineStage(ba), 'painting')
  assert.equal(pipelineStepLabel(2), 'Painter helper')
  // v2 (DBL-0238): helper and painter together; after painting comes fitting, then rubbing
  setFloorJobOrder('v2')
  assert.deepEqual(resolveActivePipelineRoles(ba), ['PAINTER', 'PAINTER_HELPER'])
  const afterPaint = { ...ba, painter_helper_work_status: 'completed' }
  assert.deepEqual(resolveActivePipelineRoles(afterPaint), ['TECHNICIAN'])
  assert.equal(classifyFloorWorkPipelineStage(afterPaint), 'technician')
  assert.equal(pipelineStepLabel(2), 'Fitting & electrical')
  assert.equal(pipelineStepLabel(3), 'Rubbing & polish')
  const afterFit = { ...afterPaint, technician_work_status: 'completed' }
  assert.deepEqual(resolveActivePipelineRoles(afterFit), ['RUBBING'])
  assert.equal(classifyFloorWorkPipelineStage(afterFit), 'rubbing')
  // v2 as first released: rubbing, then fitting
  setFloorJobOrder('v2_rubbing_first')
  assert.deepEqual(resolveActivePipelineRoles(afterPaint), ['RUBBING'])
  assert.equal(pipelineStepLabel(3), 'Fitting & electrical')
  setFloorJobOrder('classic')
  assert.deepEqual(resolveActivePipelineRoles(afterPaint), ['TECHNICIAN'])
})

check('mark done: only the job being worked on, worker and helper together', () => {
  const job = (over: Record<string, unknown>) => ({
    key: 'denting', n: 1, label: 'Denting', status: 'in_progress', has_helper: true, extra: [],
    worker: { role: 'DENTOR', code: 'D1', name: 'A', status: 'work_inprocess', done_at: null },
    helper: { role: 'DENTOR_HELPER', code: 'H1', name: 'B', status: 'completed', done_at: '2026-12-13T05:00:00Z' },
    started_at: null, done_at: null, limit_minutes: 240, used_minutes: 10, timing: 'on_time', ...over,
  }) as never
  const st = (over: Record<string, unknown> = {}) => ({ floor_done: false, assignment_id: 7, ...over }) as never
  assert.equal(canMarkJobDone(st(), job({})), true)
  assert.equal(canMarkJobDone(st(), job({ status: 'waiting' })), false)
  assert.equal(canMarkJobDone(st(), job({ status: 'on_hold' })), false)
  assert.equal(canMarkJobDone(st(), job({ worker: null, helper: null })), false)
  assert.equal(canMarkJobDone(st({ floor_done: true }), job({})), false)
  assert.equal(canMarkJobDone(st({ assignment_id: null }), job({})), false)
  assert.equal(canMarkJobDone(st(), job({ key: 'qc' })), false)
  // helper already done: only the denter is written
  assert.deepEqual(markJobDoneUpdate(job({}), 'x@y', 'T'), {
    dentor_work_status: 'completed', dentor_out_ts: 'T', dentor_completed_by: 'x@y',
  })
  const both = markJobDoneUpdate(job({ helper: { role: 'DENTOR_HELPER', code: 'H1', name: 'B', status: 'work_inprocess' } }), null, 'T')
  assert.deepEqual(Object.keys(both).sort(), ['dentor_completed_by', 'dentor_helper_completed_by', 'dentor_helper_out_ts',
    'dentor_helper_work_status', 'dentor_out_ts', 'dentor_work_status'])
  assert.deepEqual(Object.keys(markJobDoneUpdate(job({ key: 'fitting', worker: { role: 'TECHNICIAN', code: 'T', name: 'T', status: '' }, helper: null }), null, 'T')),
    ['technician_work_status', 'technician_out_ts', 'technician_completed_by'])
  // fitting with a denter helper: both are written, the denting helper columns are not touched
  const fit = markJobDoneUpdate(job({ key: 'fitting', worker: { role: 'TECHNICIAN', code: 'T', name: 'T', status: '' },
    helper: { role: 'FITTING_HELPER', code: 'DH2', name: 'B', status: 'work_inprocess' } }), 'x@y', 'T')
  assert.deepEqual(fit, {
    technician_work_status: 'completed', technician_out_ts: 'T', technician_completed_by: 'x@y',
    fitting_helper_work_status: 'completed', fitting_helper_out_ts: 'T', fitting_helper_completed_by: 'x@y',
  })
})

check('fitting helper slot: shown only when the database sends has_helper; no extra helpers on fitting', () => {
  assert.equal(JOB_ROLES.fitting.helper, 'FITTING_HELPER')
  assert.equal(JOB_ROLES.denting.helper, 'DENTOR_HELPER')
  assert.equal(jobHasHelper('fitting', { has_helper: true }), true)
  assert.equal(jobHasHelper('fitting', { has_helper: false }), false)
  assert.equal(jobHasHelper('fitting', undefined), false)
  assert.equal(jobHasHelper('denting', { has_helper: true }), true)
  assert.equal(jobHasHelper('painting', { has_helper: true }), true)
  assert.equal(jobHasHelper('rubbing', { has_helper: true }), false)
  assert.deepEqual([...EXTRA_HELPER_JOBS], ['denting', 'painting'])
})

// ── person pickers (owner, 14 Dec 2026): only the job's profiles, search, fitting suggests the dentor ──
const staff = [
  { employee_code: 'D1', employee_name: 'MANISH BAIRWA', role: 'DENTOR' },
  { employee_code: 'DH1', employee_name: 'BHAG CHAND PRAJAPAT', role: 'DENTOR HELPER' },
  { employee_code: 'DH2', employee_name: 'TILAK RAJ', role: 'DENTOR_HELPER' },
  { employee_code: 'P1', employee_name: 'MUKESH REGAR', role: 'PAINTER, RUBBING' },
  { employee_code: 'PH1', employee_name: 'HIMANSHU MAHAWAR', role: 'PAINTER_HELPER, RUBBING' },
  { employee_code: 'T1', employee_name: 'DEVI SHAHAY BAIRWA', role: 'TECHNICIAN' },
  { employee_code: 'E1', employee_name: 'IKRAM', role: 'ELECTRICIAN' },
  { employee_code: 'F1', employee_name: 'PRATEEK MAMODIA', role: 'FLOOR INCHARGE' },
  { employee_code: 'X1', employee_name: 'SOMEONE ELSE', role: null },
]
const codes = (gs: { people: { employee_code: string }[] }[]) => gs.flatMap((g) => g.people.map((p) => p.employee_code))
check('picker: denting lists only dentors and dentor helpers ("DENTOR HELPER" with a space counts)', () => {
  const gs = pickGroups(staff, 'denting:worker')
  assert.deepEqual(gs.map((g) => g.label), ['Dentor', 'Dentor helper'])
  assert.deepEqual(codes(gs), ['D1', 'DH1', 'DH2'])
  assert.deepEqual(codes(pickGroups(staff, 'denting:helper')), ['DH1', 'DH2', 'D1'])
})
check('picker: painting, rubbing, EDP-less and incharge lists', () => {
  assert.deepEqual(codes(pickGroups(staff, 'painting:worker')), ['P1', 'PH1'])
  assert.deepEqual(codes(pickGroups(staff, 'rubbing:worker')), ['PH1', 'P1'])
  assert.deepEqual(codes(pickGroups(staff, 'incharge')), ['F1'])
  // DBL-0304: the floor (QC) incharge is listed for EDP, so he can enter his own name before QC pass
  assert.deepEqual(codes(pickGroups(staff, 'edp:worker')), ['F1'])
})
check('DBL-0304: QC pass needs a person in EDP ("not needed" or empty does not count)', () => {
  assert.equal(edpNamed({ edp: { status: 'in_progress', code: 'F1', name: 'PRATEEK MAMODIA' } }), true)
  assert.equal(edpNamed({ edp: { status: 'done', code: 'F1', name: null } }), true)
  assert.equal(edpNamed({ edp: { status: 'not_assigned', code: null, name: null } }), false)
  assert.equal(edpNamed({ edp: { status: 'not_needed', code: 'NOT_REQUIRED', name: null } }), false)
  assert.equal(edpNamed({ edp: { status: 'in_progress', code: '  ', name: null } }), false)
})
check('picker: fitting lists technicians, electricians and dentors; the denting worker comes first as Suggested', () => {
  const gs = pickGroups(staff, 'fitting:worker', 'd1')
  assert.equal(gs[0].label, 'Suggested')
  assert.deepEqual(codes(gs), ['D1', 'T1', 'E1', 'DH1', 'DH2'])
})
check('picker: fitting helper lists only denter helpers; fitting worker list is unchanged', () => {
  const gs = pickGroups(staff, 'fitting:helper')
  assert.deepEqual(gs.map((g) => g.label), ['Dentor helper'])
  assert.deepEqual(codes(gs), ['DH1', 'DH2'])
  assert.deepEqual(codes(pickGroups(staff, 'fitting:worker')), ['T1', 'E1', 'D1', 'DH1', 'DH2'])
  assert.deepEqual(codes(pickGroups(staff, 'denting:helper')), ['DH1', 'DH2', 'D1'])
})
check('picker: "show all" holds everyone not already listed', () => {
  assert.deepEqual(otherPeople(staff, 'denting:worker').map((p) => p.employee_code), ['T1', 'E1', 'P1', 'PH1', 'F1', 'X1'].sort((a, b) =>
    staff.find((s) => s.employee_code === a)!.employee_name.localeCompare(staff.find((s) => s.employee_code === b)!.employee_name)))
})
check('picker search: "Bhag", "bhagchan", "chand praj", the code; case and spaces ignored', () => {
  const bhag = staff[1]
  for (const q of ['Bhag', 'bhagchan', 'BHAG CHAND', 'chand praj', 'dh1', '  bhag  ']) assert.equal(matchesPerson(bhag, q), true, q)
  for (const q of ['manish', 'bhagx', 'chand manish']) assert.equal(matchesPerson(bhag, q), false, q)
  assert.equal(matchesPerson(bhag, ''), true)
  assert.deepEqual(codes(filterGroups(pickGroups(staff, 'denting:worker'), 'bhag')), ['DH1'])
})

console.log(`\n${n} checks passed`)
