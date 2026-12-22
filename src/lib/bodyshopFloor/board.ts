/**
 * Bodyshop Floor v2 — board helpers (Step 5 "Repair on the floor").
 * Pure module: reads the jsonb from bodyshop_floor_status_of (DBL-0210) and turns it into
 * columns, card wording, tiles and filters. Visual source: mockup-reference/floor/FloorBoard.dc.html.
 */
import { formatRegNumber, shortJobCard } from '../bodyshopSteps/board'
import { DEFAULT_CALENDAR, formatStepTime, formatWorkingDuration, type WorkCalendar } from '../bodyshopSteps/clock'

export type FloorJobKey = 'assign' | 'denting' | 'painting' | 'rubbing' | 'fitting' | 'qc'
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
  extra: { code: string; name: string | null; role: string | null }[]
  not_needed_reason?: string | null
  not_needed_by?: string | null
  /** DBL-0234: the main worker is marked not needed (the helper, if any, still does the job). */
  worker_not_needed?: boolean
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
  current_job_label: string | null
  jobs: FloorJob[]
  edp: { status: 'not_needed' | 'not_assigned' | 'done' | 'in_progress'; code: string | null; name: string | null }
  on_hold: boolean
  hold_reason: string | null
  hold_note: string | null
  waiting_extra_approval: boolean
  incharge: { code: string; name: string | null } | null
  damage_size: DamageSize | null
  damage_size_missing: boolean
  arrived_at: string | null
  floor_done: boolean
  left_floor_at: string | null
  reopened_count: number
  crew: { workers: number; not_needed: number; to_assign: number }
  step5: { status: FloorTiming | null; used_minutes: number | null; limit_minutes: number | null; due_at: string | null } | null
  has_assignment: boolean
}

export type FloorBoardRow = {
  repair_card_id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  sa_name: string | null
  payment_type: string | null
  bodyshop_floor: string | null
  branch: string | null
  location: string | null
  received_at: string | null
  promised_delivery_at: string | null
  step: number | null
  status: FloorStatus
}

/** Limits in working minutes (bodyshop_step_config.floor_limits). */
export type FloorLimits = {
  assign: number
  denting: Record<'minor' | 'medium' | 'major', number>
  painting: Record<'minor' | 'medium' | 'major', number>
  rubbing: number
  fitting: number
  edp: number
  qc: number
}

export const DEFAULT_FLOOR_LIMITS: FloorLimits = {
  assign: 240,
  denting: { minor: 240, medium: 480, major: 960 },
  painting: { minor: 360, medium: 600, major: 1200 },
  rubbing: 180,
  fitting: 240,
  edp: 120,
  qc: 120,
}

export const JOB_LABEL: Record<FloorJobKey, string> = {
  assign: 'Assign a team',
  denting: 'Denting',
  painting: 'Painting',
  rubbing: 'Rubbing & polish',
  fitting: 'Fitting & electrical',
  qc: 'Quality check',
}

/** Short lower-case word for running text: "Next: painting by …". */
export const JOB_WORD: Record<FloorJobKey, string> = {
  assign: 'assigning the team',
  denting: 'denting',
  painting: 'painting',
  rubbing: 'rubbing',
  fitting: 'fitting',
  qc: 'quality check',
}

/** Person picked for each job, as the incharge says it: "pick painter". */
export const JOB_PERSON: Record<FloorJobKey, string> = {
  assign: 'incharge',
  denting: 'denter',
  painting: 'painter',
  rubbing: 'rubbing',
  fitting: 'technician',
  qc: 'incharge',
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

export const QC_DEFECT_LABEL: Record<string, string> = {
  colour_mismatch: 'colour mismatch',
  dust: 'dust',
  orange_peel: 'orange peel',
  runs_sags: 'runs / sags',
  denting_finish: 'denting finish',
  fitting_gap: 'fitting gap',
  other: 'other',
}

export const TIMING_LABEL: Record<FloorTiming, string> = { on_time: 'On time', due_soon: 'Due soon', overdue: 'Overdue' }

export const JOB_STATUS_LABEL: Record<FloorJobStatus, string> = {
  not_assigned: 'Not assigned',
  waiting: 'Waiting',
  in_progress: 'In progress',
  done: 'Done',
  not_needed: 'Not needed',
  on_hold: 'On hold',
}

export type FloorColumnDef = { key: FloorColumnKey; tag: string; name: string }

export const FLOOR_COLUMNS: readonly FloorColumnDef[] = [
  { key: 'waiting_team', tag: 'START', name: 'Waiting for a team' },
  { key: 'denting', tag: 'JOB 1', name: 'Denting' },
  { key: 'painting', tag: 'JOB 2', name: 'Painting' },
  // job order since DBL-0238: fitting & electrical before rubbing & polish
  { key: 'fitting', tag: 'JOB 3', name: 'Fitting & electrical' },
  { key: 'rubbing', tag: 'JOB 4', name: 'Rubbing & polish' },
  { key: 'qc', tag: 'CHECK', name: 'Quality check' },
  { key: 'ready_ri', tag: 'DONE', name: 'Ready for re-inspection' },
]

/** Reads floor_limits from the config row; anything missing falls back to the defaults. */
export function floorLimitsFrom(raw: unknown): FloorLimits {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d)
  const sized = (v: unknown, d: FloorLimits['denting']) => {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    return { minor: num(o.minor, d.minor), medium: num(o.medium, d.medium), major: num(o.major, d.major) }
  }
  const D = DEFAULT_FLOOR_LIMITS
  return {
    assign: num(r.assign, D.assign),
    denting: sized(r.denting, D.denting),
    painting: sized(r.painting, D.painting),
    rubbing: num(r.rubbing, D.rubbing),
    fitting: num(r.fitting, D.fitting),
    edp: num(r.edp, D.edp),
    qc: num(r.qc, D.qc),
  }
}

/** Hours for limit lines: 240 → "4h", 90 → "1.5h". */
export function hoursLabel(minutes: number): string {
  const h = minutes / 60
  return `${Number.isInteger(h) ? h : Number(h.toFixed(1))}h`
}

/** The small line under each column name. */
export function columnLimitLine(key: FloorColumnKey, l: FloorLimits): string {
  switch (key) {
    case 'waiting_team': return `Assign within ${hoursLabel(l.assign).replace('h', '')} working hours`
    case 'denting': return `Minor ${hoursLabel(l.denting.minor)} · Medium ${hoursLabel(l.denting.medium)} · Major ${hoursLabel(l.denting.major)}`
    case 'painting': return `Minor ${hoursLabel(l.painting.minor)} · Medium ${hoursLabel(l.painting.medium)} · Major ${hoursLabel(l.painting.major)}`
    case 'rubbing': return `${hoursLabel(l.rubbing)} for any size`
    case 'fitting': return `Technician · ${hoursLabel(l.fitting)}`
    case 'qc': return `Incharge · ${hoursLabel(l.qc)}`
    case 'ready_ri': return 'Passed QC today · leaves the board tomorrow'
  }
}

/** "SHARMA, KEDAR" → "Kedar Sharma"; "ashish choudhary" → "Ashish Choudhary". */
export function personName(raw: string | null | undefined): string {
  const v = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!v) return ''
  const flipped = /^([^,]+),\s*(.+)$/.exec(v)
  const s = flipped ? `${flipped[2]} ${flipped[1]}` : v
  return s.toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
}

function firstName(raw: string | null | undefined): string {
  return personName(raw).split(' ')[0] ?? ''
}

export function jobOf(st: FloorStatus, key: FloorJobKey): FloorJob | undefined {
  return st.jobs.find((j) => j.key === key)
}

export function currentJob(st: FloorStatus): FloorJob | undefined {
  return st.current_job ? jobOf(st, st.current_job) : undefined
}

/** Names on a job: "Ravi Nayak + Tilak Raj (+1)". */
export function jobPeople(j: FloorJob | undefined): string {
  if (!j) return ''
  const names = [j.worker?.name, j.helper?.name].map(personName).filter(Boolean)
  const extra = j.extra?.length ? ` (+${j.extra.length})` : ''
  return names.length ? names.join(' + ') + extra : extra.trim()
}

const WORK_KEYS: FloorJobKey[] = ['denting', 'painting', 'fitting', 'rubbing']

export function holdText(st: FloorStatus): string | null {
  if (st.waiting_extra_approval && !st.on_hold) return 'Extra approval'
  if (!st.on_hold) return null
  if (st.waiting_extra_approval && (!st.hold_reason || st.hold_reason === 'other')) return 'Extra approval'
  return FLOOR_HOLD_LABEL[st.hold_reason ?? ''] ?? 'On hold'
}

/** Bold line on the card: who is on it now. */
export function cardWho(st: FloorStatus): string {
  if (st.column === 'ready_ri') {
    return st.left_floor_at ? `Passed QC ${shortDateTime(st.left_floor_at)}` : 'Passed QC'
  }
  if (st.column === 'waiting_team') {
    return st.incharge ? `Incharge: ${firstName(st.incharge.name) || st.incharge.code}` : 'No team yet'
  }
  if (st.column === 'qc') {
    return st.incharge ? `QC: ${personName(st.incharge.name) || st.incharge.code}` : 'QC: no incharge set'
  }
  const people = jobPeople(currentJob(st))
  return people || `No ${JOB_PERSON[st.current_job ?? 'denting']} yet`
}

/** Second line on the card: what happens next (or what it is waiting for). */
/** paymentType: cash / FOC have no re-inspection (step 6), so they go straight to the invoice (step 7). */
export function cardNext(st: FloorStatus, paymentType?: string | null): string {
  if (st.column === 'ready_ri') {
    return paymentType === 'cash' || paymentType === 'foc' ? 'Next: invoice (Step 7)' : 'Next: surveyor re-inspection (Step 6), then invoice (Step 7)'
  }
  if (st.column === 'waiting_team') {
    if (!st.incharge) return 'Next: pick the floor incharge'
    const firstOpen = WORK_KEYS.map((k) => jobOf(st, k)).find((j) => j && j.status === 'not_assigned')
    return firstOpen ? `Next: pick ${JOB_PERSON[firstOpen.key]}` : 'Next: start denting'
  }
  if (st.waiting_extra_approval) return 'Extra damage found · waiting for approval'
  if (st.on_hold && st.hold_note) return `Waiting: ${st.hold_note}`
  const last = jobOf(st, 'qc')?.last_check
  if (st.column !== 'qc' && last?.result === 'fail' && last.back_to === st.current_job) {
    return `QC failed: ${QC_DEFECT_LABEL[last.defect ?? ''] ?? 'defect'} — redo ${JOB_WORD[st.current_job ?? 'painting']}`
  }
  if (st.column === 'qc') return 'Next: QC pass or fail'
  const cur = currentJob(st)
  const after = WORK_KEYS.slice(WORK_KEYS.indexOf(cur?.key ?? 'denting') + 1)
    .map((k) => jobOf(st, k))
    .find((j) => j && j.status !== 'not_needed' && j.status !== 'done')
  if (!after) return 'Next: quality check'
  const who = jobPeople(after)
  return who ? `Next: ${JOB_WORD[after.key]} by ${who}` : `Next: ${JOB_WORD[after.key]} (no one picked)`
}

/** Crew line: "3 workers · 2 not needed", never counting "not needed" as assigned. */
export function crewLine(st: FloorStatus): string {
  const { workers, not_needed: nn, to_assign: ta } = st.crew
  const parts: string[] = []
  parts.push(workers === 0 ? 'No one assigned yet' : `${workers} worker${workers === 1 ? '' : 's'}`)
  if (nn) parts.push(`${nn} not needed`)
  if (ta) parts.push(`${ta} to assign`)
  return parts.join(' · ')
}

/** Timing shown on the card: the current job's clock. */
export function cardTiming(st: FloorStatus): FloorTiming | null {
  if (st.column === 'ready_ri') return null
  return currentJob(st)?.timing ?? null
}

export function cardTimeText(st: FloorStatus, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  if (st.column === 'ready_ri') return 'Floor done'
  const j = currentJob(st)
  if (!j || j.used_minutes == null || j.limit_minutes == null || !j.timing) return ''
  return formatStepTime({ usedMinutes: j.used_minutes, limitMinutes: j.limit_minutes, status: j.timing }, cal)
}

export function shortDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const date = d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()
  return `${date}, ${time}`
}

export function compactReg(reg: string | null | undefined): string {
  return String(reg ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export type FloorCardView = {
  id: number
  reg: string
  floor: string
  meta: string
  who: string
  next: string
  crew: string
  hold: string | null
  time: string
  timing: FloorTiming | null
  column: FloorColumnKey
  incharge: string
  searchText: string
}

export function cardView(r: FloorBoardRow, model: string | null, cal: WorkCalendar = DEFAULT_CALENDAR): FloorCardView {
  const st = r.status
  const jc = shortJobCard(r.job_card_no, r.reg_number) ?? 'No job card yet'
  const size = st.damage_size ? DAMAGE_SIZE_LABEL[st.damage_size] : 'Size not set'
  const people = st.jobs.flatMap((j) => [j.worker?.name, j.helper?.name, ...(j.extra ?? []).map((e) => e.name)]).filter(Boolean).join(' ')
  return {
    id: r.repair_card_id,
    reg: formatRegNumber(r.reg_number),
    floor: r.bodyshop_floor?.trim() || 'No floor',
    meta: [model?.trim() || 'Model not known', jc, size].join(' · '),
    who: cardWho(st),
    next: cardNext(st, r.payment_type),
    crew: crewLine(st),
    hold: holdText(st),
    time: cardTimeText(st, cal),
    timing: cardTiming(st),
    column: st.column,
    incharge: st.incharge?.code ?? '',
    searchText: [compactReg(r.reg_number), r.reg_number, r.job_card_no, jc, model, r.customer_name, people].filter(Boolean).join(' ').toLowerCase(),
  }
}

export type FloorShow = 'all' | 'late' | 'soon' | 'hold'

export type FloorFilters = { floor: string; incharge: string; show: FloorShow; q: string }

export const NO_INCHARGE = '__none__'

export function matchesBase(c: FloorCardView, f: Omit<FloorFilters, 'floor'>): boolean {
  if (f.incharge !== 'all' && (f.incharge === NO_INCHARGE ? c.incharge !== '' : c.incharge !== f.incharge)) return false
  const q = f.q.trim().toLowerCase()
  if (q && !c.searchText.includes(q) && !c.searchText.includes(compactReg(q).toLowerCase())) return false
  if (f.show === 'late' && c.timing !== 'overdue') return false
  if (f.show === 'soon' && c.timing !== 'due_soon') return false
  if (f.show === 'hold' && !c.hold) return false
  return true
}

export function matches(c: FloorCardView, f: FloorFilters): boolean {
  return matchesBase(c, f) && (f.floor === 'all' || c.floor === f.floor)
}

/** Top tiles. "On the floor" leaves out cars that already passed QC today. */
export function floorTiles(cards: FloorCardView[]) {
  const onFloor = cards.filter((c) => c.column !== 'ready_ri')
  const byFloor = new Map<string, number>()
  for (const c of onFloor) byFloor.set(c.floor, (byFloor.get(c.floor) ?? 0) + 1)
  return {
    total: onFloor.length,
    byFloor: [...byFloor.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })),
    waiting: onFloor.filter((c) => c.column === 'waiting_team').length,
    late: onFloor.filter((c) => c.timing === 'overdue').length,
    hold: onFloor.filter((c) => c.hold).length,
    passed: cards.filter((c) => c.column === 'ready_ri').length,
  }
}

export type InchargeTile = { code: string; name: string; cars: number; late: number }

/** One tile per floor incharge seen on the board (from the assignment rows), plus "No incharge yet". */
export function inchargeTiles(rows: FloorBoardRow[]): InchargeTile[] {
  const m = new Map<string, InchargeTile>()
  for (const r of rows) {
    if (r.status.column === 'ready_ri') continue
    const inc = r.status.incharge
    const code = inc?.code ?? NO_INCHARGE
    const t = m.get(code) ?? { code, name: inc ? personName(inc.name) || inc.code : 'No incharge yet', cars: 0, late: 0 }
    t.cars++
    if (cardTiming(r.status) === 'overdue') t.late++
    m.set(code, t)
  }
  return [...m.values()].sort((a, b) => (a.code === NO_INCHARGE ? 1 : 0) - (b.code === NO_INCHARGE ? 1 : 0) || b.cars - a.cars || a.name.localeCompare(b.name))
}

const COLUMN_ORDER: Record<FloorColumnKey, number> = { waiting_team: 0, denting: 1, painting: 2, fitting: 3, rubbing: 4, qc: 5, ready_ri: 6 }
const TIMING_ORDER: Record<string, number> = { overdue: 0, due_soon: 1, on_time: 2 }

/** Inside a column: overdue first, then due soon, then most time used. */
export function compareFloorCards(a: FloorBoardRow, b: FloorBoardRow): number {
  const ca = COLUMN_ORDER[a.status.column] - COLUMN_ORDER[b.status.column]
  if (ca) return ca
  const ta = TIMING_ORDER[cardTiming(a.status) ?? ''] ?? 3
  const tb = TIMING_ORDER[cardTiming(b.status) ?? ''] ?? 3
  if (ta !== tb) return ta - tb
  const ua = currentJob(a.status)?.used_minutes ?? 0
  const ub = currentJob(b.status)?.used_minutes ?? 0
  return ub - ua || a.repair_card_id - b.repair_card_id
}

/** "Fitting & electrical: no reason given; Rubbing & polish: no paint near trims" (in job order). */
export function notNeededReasons(st: FloorStatus): string {
  return st.jobs
    .filter((j) => (j.status === 'not_needed' || j.worker_not_needed) && j.key !== 'assign' && j.key !== 'qc')
    .map((j) => `${j.label}${j.status === 'not_needed' ? '' : ' (worker only)'}: ${j.not_needed_reason?.trim() || 'no reason given'}`)
    .join('; ')
}

/** Excel cell for a job: "Ravi Nayak + Tilak Raj — In progress". */
export function jobCell(j: FloorJob | undefined): string {
  if (!j) return ''
  if (j.status === 'not_needed') return 'Not needed'
  const who = jobPeople(j)
  const nn = j.worker_not_needed ? ' (worker not needed)' : ''
  return who ? `${who}${nn} — ${JOB_STATUS_LABEL[j.status]}` : JOB_STATUS_LABEL[j.status]
}

export function durationText(minutes: number | null | undefined, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  return minutes == null ? '' : formatWorkingDuration(minutes, cal)
}
