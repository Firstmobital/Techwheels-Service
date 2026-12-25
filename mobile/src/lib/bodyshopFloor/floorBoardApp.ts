/**
 * Bodyshop Floor v2 in the app: floor board and one car on the floor (incharge).
 * Pure module (tested in floorBoardApp.test.ts). Reads the status jsonb from bodyshop_floor_status_of,
 * the same data and wording as the web floor board (src/lib/bodyshopFloor/board.ts and car.ts).
 */
import { formatWorkingMinutes } from '../bodyshopSteps/appSteps'

export type FloorJobKey = 'assign' | 'denting' | 'painting' | 'rubbing' | 'fitting' | 'qc'
export type FloorWorkKey = 'denting' | 'painting' | 'rubbing' | 'fitting'
export type FloorColumnKey = 'waiting_team' | 'denting' | 'painting' | 'rubbing' | 'fitting' | 'qc' | 'ready_ri'
export type FloorJobStatus = 'not_assigned' | 'waiting' | 'in_progress' | 'done' | 'not_needed' | 'on_hold'
export type FloorTiming = 'on_time' | 'due_soon' | 'overdue'
export type DamageSize = 'minor' | 'medium' | 'major' | 'total_loss'

export type FloorPerson = { role?: string; code: string | null; name: string | null; status?: string | null; done_at?: string | null }
export type FloorQcCheck = { result: 'pass' | 'fail'; defect: string | null; back_to: string | null; note: string | null; at: string; by: string | null }

export type FloorJob = {
  key: FloorJobKey
  n: number
  label: string
  status: FloorJobStatus
  worker: FloorPerson | null
  helper: FloorPerson | null
  has_helper: boolean
  extra?: { code: string; name: string | null; role: string | null }[]
  not_needed_reason?: string | null
  not_needed_by?: string | null
  started_at: string | null
  done_at: string | null
  limit_minutes: number | null
  used_minutes: number | null
  timing: FloorTiming | null
  last_check?: FloorQcCheck | null
}

export type FloorStatus = {
  repair_card_id: number
  assignment_id: number | null
  column: FloorColumnKey
  current_job: FloorJobKey | null
  jobs: FloorJob[]
  on_hold: boolean
  hold_reason: string | null
  hold_note: string | null
  waiting_extra_approval?: boolean
  incharge: { code: string; name: string | null } | null
  damage_size: DamageSize | null
  damage_size_missing?: boolean
  floor_done?: boolean
  left_floor_at?: string | null
  reopened_count?: number
  crew: { workers: number; not_needed: number; to_assign: number }
  /** "5. EDP (estimate update)" slot (bodyshop_floor_status returns it). */
  edp?: { status: 'not_needed' | 'not_assigned' | 'done' | 'in_progress'; code: string | null; name: string | null } | null
}

export type FloorBoardRow = {
  repair_card_id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name?: string | null
  /** insurance / cash / foc (bodyshop_floor_board returns it) */
  payment_type?: string | null
  bodyshop_floor: string | null
  status: FloorStatus
}

export const FLOOR_COLUMNS: readonly { key: FloorColumnKey; name: string }[] = [
  { key: 'waiting_team', name: 'Waiting for a team' },
  { key: 'denting', name: 'Denting' },
  { key: 'painting', name: 'Painting' },
  { key: 'fitting', name: 'Fitting & electrical' },
  { key: 'rubbing', name: 'Rubbing & polish' },
  { key: 'qc', name: 'Quality check' },
  { key: 'ready_ri', name: 'Ready for re-inspection' },
]

export const JOB_WORD: Record<FloorJobKey, string> = {
  assign: 'assigning the team',
  denting: 'denting',
  painting: 'painting',
  rubbing: 'rubbing',
  fitting: 'fitting',
  qc: 'quality check',
}

const JOB_PERSON: Record<FloorJobKey, string> = {
  assign: 'incharge', denting: 'denter', painting: 'painter', rubbing: 'rubbing', fitting: 'technician', qc: 'incharge',
}

export const DAMAGE_SIZE_LABEL: Record<DamageSize, string> = { minor: 'Minor', medium: 'Medium', major: 'Major', total_loss: 'Total loss' }

export const FLOOR_HOLD_LABEL: Record<string, string> = {
  parts: 'Waiting for parts',
  insurance_approval: 'Insurance approval',
  customer_approval: 'Customer approval',
  surveyor: 'Waiting for surveyor',
  payment: 'Waiting for payment',
  paint_booth: 'Paint booth busy',
  colour_mismatch: 'Colour mismatch',
  other: 'Other',
}

/** Hold reasons the floor can pick (bodyshop_floor_set_hold). Extra damage has its own call. */
export const FLOOR_HOLD_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'parts', label: 'Waiting for parts' },
  { value: 'paint_booth', label: 'Paint booth not free' },
  { value: 'colour_mismatch', label: 'Colour not matching' },
  { value: 'insurance_approval', label: 'Waiting for insurance approval' },
  { value: 'customer_approval', label: 'Customer asked to stop / approve' },
  { value: 'surveyor', label: 'Waiting for surveyor' },
  { value: 'other', label: 'Other (write what)' },
]

export const QC_DEFECTS: readonly { value: string; label: string }[] = [
  { value: 'colour_mismatch', label: 'Colour mismatch' },
  { value: 'dust', label: 'Dust' },
  { value: 'orange_peel', label: 'Orange peel' },
  { value: 'runs_sags', label: 'Runs / sags' },
  { value: 'denting_finish', label: 'Denting finish' },
  { value: 'fitting_gap', label: 'Fitting gap' },
  { value: 'other', label: 'Other (write what)' },
]

// DBL-0238: fitting & electrical comes before rubbing & polish
const WORK_KEYS: FloorWorkKey[] = ['denting', 'painting', 'fitting', 'rubbing']

export function personName(raw: string | null | undefined): string {
  const v = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!v) return ''
  const flipped = /^([^,]+),\s*(.+)$/.exec(v)
  const s = flipped ? `${flipped[2]} ${flipped[1]}` : v
  return s.toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
}

export function jobOf(st: FloorStatus, key: FloorJobKey): FloorJob | undefined {
  return st.jobs.find((j) => j.key === key)
}

export function currentJob(st: FloorStatus): FloorJob | undefined {
  return st.current_job ? jobOf(st, st.current_job) : undefined
}

/** "Ravi Nayak + Tilak Raj (+1)". */
export function jobPeople(j: FloorJob | undefined): string {
  if (!j) return ''
  const names = [j.worker?.name, j.helper?.name].map(personName).filter(Boolean)
  const extra = j.extra?.length ? ` (+${j.extra.length})` : ''
  return names.length ? names.join(' + ') + extra : extra.trim()
}

export function holdText(st: FloorStatus): string | null {
  if (st.waiting_extra_approval && !st.on_hold) return 'Extra approval'
  if (!st.on_hold) return null
  if (st.waiting_extra_approval && (!st.hold_reason || st.hold_reason === 'other')) return 'Extra approval'
  return FLOOR_HOLD_LABEL[st.hold_reason ?? ''] ?? 'On hold'
}

/** Bold line on a board row: who is on it now. */
export function cardWho(st: FloorStatus): string {
  if (st.column === 'ready_ri') return 'Passed QC'
  if (st.column === 'waiting_team') {
    return st.incharge ? `Incharge: ${personName(st.incharge.name).split(' ')[0] || st.incharge.code}` : 'No team yet'
  }
  if (st.column === 'qc') return st.incharge ? `QC: ${personName(st.incharge.name) || st.incharge.code}` : 'QC: no incharge set'
  return jobPeople(currentJob(st)) || `No ${JOB_PERSON[st.current_job ?? 'denting']} yet`
}

const DEFECT_WORD: Record<string, string> = {
  colour_mismatch: 'colour mismatch', dust: 'dust', orange_peel: 'orange peel', runs_sags: 'runs / sags',
  denting_finish: 'denting finish', fitting_gap: 'fitting gap', other: 'other',
}

/** Second line on a board row: what happens next, or what it is waiting for. */
/** paymentType: cash / FOC have no re-inspection (step 6), so they go straight to the invoice (step 7). */
export function cardNext(st: FloorStatus, paymentType?: string | null): string {
  if (st.column === 'ready_ri') {
    return paymentType === 'cash' || paymentType === 'foc' ? 'Next: invoice (step 7)' : 'Next: surveyor re-inspection (step 6), then invoice (step 7)'
  }
  if (st.column === 'waiting_team') {
    if (!st.incharge) return 'Next: pick the floor incharge'
    const open = WORK_KEYS.map((k) => jobOf(st, k)).find((j) => j && j.status === 'not_assigned')
    return open ? `Next: pick ${JOB_PERSON[open.key]}` : 'Next: start denting'
  }
  if (st.waiting_extra_approval) return 'Extra damage found · waiting for approval'
  if (st.on_hold && st.hold_note) return `Waiting: ${st.hold_note}`
  const last = jobOf(st, 'qc')?.last_check
  if (st.column !== 'qc' && last?.result === 'fail' && last.back_to === st.current_job) {
    return `QC failed: ${DEFECT_WORD[last.defect ?? ''] ?? 'defect'} · redo ${JOB_WORD[st.current_job ?? 'painting']}`
  }
  if (st.column === 'qc') return 'Next: QC pass or fail'
  const cur = currentJob(st)
  const after = WORK_KEYS.slice(WORK_KEYS.indexOf((cur?.key ?? 'denting') as FloorWorkKey) + 1)
    .map((k) => jobOf(st, k))
    .find((j) => j && j.status !== 'not_needed' && j.status !== 'done')
  if (!after) return 'Next: quality check'
  const who = jobPeople(after)
  return who ? `Next: ${JOB_WORD[after.key]} by ${who}` : `Next: ${JOB_WORD[after.key]} (no one picked)`
}

export function cardTiming(st: FloorStatus): FloorTiming | null {
  if (st.column === 'ready_ri') return null
  return currentJob(st)?.timing ?? null
}

/** "3h 10m of 4h" / "5h 20m (limit 4h)". */
export function timeText(used: number | null | undefined, limit: number | null | undefined, timing: FloorTiming | null | undefined): string {
  if (used == null || limit == null) return ''
  const u = formatWorkingMinutes(used)
  const l = formatWorkingMinutes(limit)
  return timing === 'overdue' ? `${u} (limit ${l})` : `${u} of ${l}`
}

export function cardTimeText(st: FloorStatus): string {
  if (st.column === 'ready_ri') return 'Floor done'
  const j = currentJob(st)
  return j ? timeText(j.used_minutes, j.limit_minutes, j.timing) : ''
}

export function compactReg(reg: string | null | undefined): string {
  return String(reg ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export type FloorShow = 'all' | 'late' | 'hold' | 'mine'

export function rowMatches(r: FloorBoardRow, show: FloorShow, q: string, myCode: string | null): boolean {
  const st = r.status
  if (show === 'late' && cardTiming(st) !== 'overdue') return false
  if (show === 'hold' && !holdText(st)) return false
  if (show === 'mine' && (!myCode || String(st.incharge?.code ?? '').toUpperCase() !== myCode.toUpperCase())) return false
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  const people = st.jobs.flatMap((j) => [j.worker?.name, j.helper?.name]).filter(Boolean).join(' ')
  const hay = [compactReg(r.reg_number), r.reg_number, r.job_card_no, r.customer_name, people].filter(Boolean).join(' ').toLowerCase()
  return hay.includes(needle) || hay.includes(compactReg(needle).toLowerCase())
}

const COLUMN_ORDER: Record<FloorColumnKey, number> = { waiting_team: 0, denting: 1, painting: 2, fitting: 3, rubbing: 4, qc: 5, ready_ri: 6 }
const TIMING_ORDER: Record<string, number> = { overdue: 0, due_soon: 1, on_time: 2 }

/** Column order, then overdue first, due soon, most time used. */
export function compareFloorRows(a: FloorBoardRow, b: FloorBoardRow): number {
  const c = COLUMN_ORDER[a.status.column] - COLUMN_ORDER[b.status.column]
  if (c) return c
  const ta = TIMING_ORDER[cardTiming(a.status) ?? ''] ?? 3
  const tb = TIMING_ORDER[cardTiming(b.status) ?? ''] ?? 3
  if (ta !== tb) return ta - tb
  return (currentJob(b.status)?.used_minutes ?? 0) - (currentJob(a.status)?.used_minutes ?? 0) || a.repair_card_id - b.repair_card_id
}

/** Sections for the board list, empty columns left out. */
export function boardSections(rows: FloorBoardRow[]): { key: FloorColumnKey; name: string; rows: FloorBoardRow[] }[] {
  const sorted = [...rows].sort(compareFloorRows)
  return FLOOR_COLUMNS
    .map((c) => ({ key: c.key, name: c.name, rows: sorted.filter((r) => r.status.column === c.key) }))
    .filter((s) => s.rows.length > 0)
}

/** Top tiles: cars on the floor (not counting passed today), waiting for a team, QC, overdue, on hold. */
export function boardTiles(rows: FloorBoardRow[]) {
  const on = rows.filter((r) => r.status.column !== 'ready_ri')
  return {
    total: on.length,
    waiting: on.filter((r) => r.status.column === 'waiting_team').length,
    qc: on.filter((r) => r.status.column === 'qc').length,
    late: on.filter((r) => cardTiming(r.status) === 'overdue').length,
    hold: on.filter((r) => holdText(r.status)).length,
    passed: rows.length - on.length,
  }
}

// ── one car ─────────────────────────────────────────────────────────────────
export type Tone = 'info' | 'muted' | 'warn' | 'ok' | 'late'

/** One job row on the car screen: status word, tone and the small line under it. */
export function jobRow(st: FloorStatus, j: FloorJob): { status: string; tone: Tone; sub: string } {
  switch (j.status) {
    case 'not_needed':
      return { status: 'Not needed', tone: 'muted', sub: j.not_needed_reason?.trim() ? `"${j.not_needed_reason.trim()}"` : 'No reason given' }
    case 'done':
      return { status: 'Done', tone: 'ok', sub: [jobPeople(j), j.used_minutes ? `took ${formatWorkingMinutes(j.used_minutes)}` : null].filter(Boolean).join(' · ') }
    case 'in_progress':
    case 'on_hold': {
      const t = timeText(j.used_minutes, j.limit_minutes, j.timing)
      const tone: Tone = j.status === 'on_hold' ? 'warn' : j.timing === 'overdue' ? 'late' : j.timing === 'due_soon' ? 'warn' : 'info'
      const word = j.status === 'on_hold' ? 'On hold' : j.timing === 'overdue' ? 'Overdue' : j.timing === 'due_soon' ? 'Due soon' : 'In progress'
      return { status: word, tone, sub: [j.key === 'qc' ? personName(st.incharge?.name) : jobPeople(j), t].filter(Boolean).join(' · ') }
    }
    case 'waiting': {
      const prev = st.jobs.filter((x) => x.n < j.n && x.key !== 'assign').reverse().find((x) => x.status !== 'done' && x.status !== 'not_needed')
      return { status: `After ${prev ? JOB_WORD[prev.key] : 'the job before'}`, tone: 'muted', sub: jobPeople(j) || 'No one picked yet' }
    }
    default:
      return { status: 'Not assigned', tone: 'warn', sub: j.key === 'assign' ? 'Pick the incharge and the team' : `Pick ${JOB_PERSON[j.key]}` }
  }
}

/** Jobs a failed QC can send the car back to: the ones that were done. */
export function backToOptions(st: FloorStatus): FloorWorkKey[] {
  return WORK_KEYS.filter((k) => jobOf(st, k)?.status === 'done')
}

/** Same default as bodyshop_floor_qc: denting finish → denting, fitting gap → fitting, else painting. */
export function defaultBackTo(defect: string | null | undefined, options: FloorWorkKey[]): FloorWorkKey | null {
  const want: FloorWorkKey = defect === 'denting_finish' ? 'denting' : defect === 'fitting_gap' ? 'fitting' : 'painting'
  return options.includes(want) ? want : options[options.length - 1] ?? null
}

export function qcOpen(st: FloorStatus): boolean {
  return !st.floor_done && st.current_job === 'qc' && jobOf(st, 'qc')?.status === 'in_progress'
}

/**
 * DBL-0304: QC Pass needs a person's name in "5. EDP (estimate update)". "Not needed" does not count.
 * Same rule as the web floor page; the database refuses the pass too.
 */
export function edpNamed(st: Pick<FloorStatus, 'edp'>): boolean {
  const s = st.edp?.status
  return (s === 'in_progress' || s === 'done') && Boolean(String(st.edp?.code ?? '').trim())
}

export const QC_NEEDS_EDP_TEXT = 'Enter the name in "5. EDP (estimate update)" first. Pass stays off until then.'

export function qcClosedText(st: FloorStatus): string {
  if (st.floor_done) return 'Passed. Floor work is done.'
  if (jobOf(st, 'qc')?.status === 'on_hold' || st.on_hold) return 'The car is on hold.'
  const open = st.jobs.filter((x) => x.n >= 1 && x.n <= 4 && x.status !== 'done' && x.status !== 'not_needed')
  const last = open[open.length - 1]
  return last ? `Opens after ${JOB_WORD[last.key]} is done.` : 'Opens when every job is done.'
}

/** QC fail is ready to save: a defect, a job to send back to, and a note for "other". */
export function qcFailReady(defect: string, backTo: string | null, note: string): boolean {
  return !!defect && !!backTo && (defect !== 'other' || note.trim().length >= 3)
}

/** Incharge "Mark done": only the job being worked on now (not on hold), with someone on it. */
export function canMarkJobDone(st: FloorStatus, j: FloorJob | undefined): boolean {
  if (!j || st.floor_done || st.assignment_id == null) return false
  if (!(WORK_KEYS as string[]).includes(j.key)) return false
  return j.status === 'in_progress' && Boolean(j.worker || j.helper)
}

const ROLE_PREFIX: Record<string, string> = {
  DENTOR: 'dentor', DENTOR_HELPER: 'dentor_helper', PAINTER: 'painter', PAINTER_HELPER: 'painter_helper', RUBBING: 'rubbing', TECHNICIAN: 'technician',
  FITTING_HELPER: 'fitting_helper',
}

/** Same update as the web "Mark done": worker and helper, each only if not already done. */
export function markJobDoneUpdate(j: FloorJob, doneBy: string | null, nowIso: string): Record<string, string | null> {
  const update: Record<string, string | null> = {}
  for (const p of [j.worker, j.helper]) {
    const prefix = p?.role ? ROLE_PREFIX[p.role] : undefined
    if (!p || !prefix || String(p.status ?? '').toLowerCase() === 'completed') continue
    update[`${prefix}_work_status`] = 'completed'
    update[`${prefix}_out_ts`] = nowIso
    update[`${prefix}_completed_by`] = doneBy
  }
  return update
}

export const HISTORY_SOURCE_LABEL: Record<string, string> = { app: 'app', edited: 'edited', system: 'system' }

/** A car at step 6 (re-inspection) for the "Ready for re-inspection" floor list. */
export type ReinspectionCar = {
  id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  bodyshop_floor: string | null
  reinspection_status: string | null
  reinspection_by: string | null
  reinspection_at: string | null
}

export function reinspectionDone(c: Pick<ReinspectionCar, 'reinspection_status'>): boolean {
  return String(c.reinspection_status ?? '').trim().toLowerCase() === 'completed'
}

/**
 * Step 6 cars to show: search by reg no. / job card / customer, an incharge locked to a floor sees that floor
 * (cars with no floor too); waiting cars first, then ones already re-inspected (only the move to step 7 left).
 */
export function reinspectionRows(cars: ReinspectionCar[], query: string, lockedFloor: string | null): ReinspectionCar[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '')
  const floor = String(lockedFloor ?? '').trim().toLowerCase()
  return cars
    .filter((c) => !floor || !String(c.bodyshop_floor ?? '').trim() || String(c.bodyshop_floor).trim().toLowerCase() === floor)
    .filter((c) => !q || [c.reg_number, c.job_card_no, c.customer_name].some((v) => String(v ?? '').toLowerCase().replace(/\s+/g, '').includes(q)))
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(reinspectionDone(a.c)) - Number(reinspectionDone(b.c)) || a.i - b.i)
    .map((x) => x.c)
}
