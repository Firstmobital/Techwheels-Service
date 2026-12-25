/**
 * Bodyshop Floor v2 in the app — "Waiting for a team" list and quick assign (floor incharge).
 * Pure module. Reads the status jsonb from bodyshop_floor_status_of (migration 20261220100000),
 * the same data the web floor board uses (src/lib/bodyshopFloor/board.ts), with the same wording.
 */
import { formatWorkingMinutes } from '../bodyshopSteps/appSteps'
import type { BodyshopFloorRole } from '../businessRoles'

export type FloorJobKey = 'assign' | 'denting' | 'painting' | 'rubbing' | 'fitting' | 'qc'
export type FloorWorkKey = 'denting' | 'painting' | 'rubbing' | 'fitting'
export type FloorTiming = 'on_time' | 'due_soon' | 'overdue'
export type DamageSize = 'minor' | 'medium' | 'major'

export type FloorPerson = { role?: string; code: string | null; name: string | null; status?: string | null }

export type FloorJob = {
  key: FloorJobKey
  label: string
  status: 'not_assigned' | 'waiting' | 'in_progress' | 'done' | 'not_needed' | 'on_hold'
  worker: FloorPerson | null
  helper: FloorPerson | null
  has_helper: boolean
  not_needed_reason?: string | null
  /** DBL-0234: the main worker is not needed (a helper may still do the job). */
  worker_not_needed?: boolean
  used_minutes: number | null
  limit_minutes: number | null
  timing: FloorTiming | null
}

export type FloorStatus = {
  column: 'waiting_team' | 'denting' | 'painting' | 'rubbing' | 'fitting' | 'qc' | 'ready_ri'
  current_job: FloorJobKey | null
  jobs: FloorJob[]
  on_hold: boolean
  hold_reason: string | null
  hold_note: string | null
  incharge: { code: string; name: string | null } | null
  damage_size: DamageSize | 'total_loss' | null
  damage_size_missing: boolean
  crew: { workers: number; not_needed: number; to_assign: number }
}

export type FloorBoardRow = {
  repair_card_id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  bodyshop_floor: string | null
  branch: string | null
  status: FloorStatus
}

// job order since DBL-0238: fitting & electrical before rubbing & polish
export const WORK_KEYS: FloorWorkKey[] = ['denting', 'painting', 'fitting', 'rubbing']

export const JOB_LABEL: Record<FloorJobKey, string> = {
  assign: 'Assign a team',
  denting: 'Denting',
  painting: 'Painting',
  rubbing: 'Rubbing & polish',
  fitting: 'Fitting & electrical',
  qc: 'Quality check',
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

export const DAMAGE_SIZES: { value: DamageSize; label: string; hint: string }[] = [
  { value: 'minor', label: 'Minor', hint: '1–2 panels' },
  { value: 'medium', label: 'Medium', hint: '3–5 panels' },
  { value: 'major', label: 'Major', hint: '6+ panels' },
]

/** One person slot the incharge fills. */
export type TeamSlot = 'incharge' | `${FloorWorkKey}:worker` | `${FloorWorkKey}:helper`

export const TEAM_SLOTS: { slot: TeamSlot; job: FloorJobKey; part: 'worker' | 'helper'; label: string; role: BodyshopFloorRole }[] = [
  { slot: 'incharge', job: 'assign', part: 'worker', label: 'Floor incharge', role: 'FLOOR_INCHARGE' },
  { slot: 'denting:worker', job: 'denting', part: 'worker', label: 'Denter', role: 'DENTOR' },
  { slot: 'denting:helper', job: 'denting', part: 'helper', label: 'Denter helper', role: 'DENTOR_HELPER' },
  { slot: 'painting:worker', job: 'painting', part: 'worker', label: 'Painter', role: 'PAINTER' },
  { slot: 'painting:helper', job: 'painting', part: 'helper', label: 'Painter helper', role: 'PAINTER_HELPER' },
  { slot: 'fitting:worker', job: 'fitting', part: 'worker', label: 'Technician (fitting & electrical)', role: 'TECHNICIAN' },
  { slot: 'fitting:helper', job: 'fitting', part: 'helper', label: 'Denter helper (fitting & electrical)', role: 'DENTOR_HELPER' },
  { slot: 'rubbing:worker', job: 'rubbing', part: 'worker', label: 'Rubbing & polish', role: 'RUBBING' },
]

/**
 * Slots shown for this car. The fitting helper slot needs the newer database: an older one sends
 * has_helper false for fitting, and the slot then stays hidden.
 */
export function teamSlotsFor(st: Pick<FloorStatus, 'jobs'>): typeof TEAM_SLOTS {
  const fitting = st.jobs.find((j) => j.key === 'fitting')
  return TEAM_SLOTS.filter((d) => d.slot !== 'fitting:helper' || fitting?.has_helper === true)
}

/** What a slot holds in the form: a person, "not needed" (with reason), "no helper", or nothing yet. */
export type SlotPick =
  | { kind: 'person'; code: string; name: string }
  | { kind: 'not_needed'; reason: string }
  | { kind: 'none' }

export type TeamDraft = { size: DamageSize | null; slots: Record<TeamSlot, SlotPick> }

export function personName(raw: string | null | undefined): string {
  const v = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!v) return ''
  const flipped = /^([^,]+),\s*(.+)$/.exec(v)
  const s = flipped ? `${flipped[2]} ${flipped[1]}` : v
  return s.toLowerCase().replace(/(^|[\s.'-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
}

export function spacedReg(reg: string | null | undefined): string {
  const r = String(reg ?? '').toUpperCase().replace(/\s+/g, '')
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(r)
  return m ? [m[1] + m[2], m[3], m[4]].filter(Boolean).join(' ') : r || '—'
}

function jobOf(st: FloorStatus, key: FloorJobKey): FloorJob | undefined {
  return st.jobs.find((j) => j.key === key)
}

/** Cars that still need a team, longest waiting first (overdue, then due soon). */
export function waitingForTeam(rows: FloorBoardRow[]): FloorBoardRow[] {
  const rank: Record<string, number> = { overdue: 0, due_soon: 1, on_time: 2 }
  return rows
    .filter((r) => r.status?.column === 'waiting_team')
    .sort((a, b) => {
      const ja = jobOf(a.status, 'assign')
      const jb = jobOf(b.status, 'assign')
      const ta = rank[ja?.timing ?? ''] ?? 3
      const tb = rank[jb?.timing ?? ''] ?? 3
      return ta - tb || (jb?.used_minutes ?? 0) - (ja?.used_minutes ?? 0) || a.repair_card_id - b.repair_card_id
    })
}

/** Bold line: "No team yet" / "Incharge: Kedar". */
export function waitingWho(st: FloorStatus): string {
  if (!st.incharge) return 'No team yet'
  const first = personName(st.incharge.name).split(' ')[0]
  return `Incharge: ${first || st.incharge.code}`
}

/** "Next: pick the floor incharge" / "Next: pick painter". */
export function waitingNext(st: FloorStatus): string {
  if (!st.incharge) return 'Next: pick the floor incharge'
  const open = WORK_KEYS.map((k) => jobOf(st, k)).find((j) => j && j.status === 'not_assigned')
  return open ? `Next: pick ${JOB_PERSON[open.key]}` : 'Next: start denting'
}

/** "2 of 4 jobs assigned · 1 not needed". "Not needed" never counts as assigned. */
export function waitingCrew(st: FloorStatus): string {
  const work = WORK_KEYS.map((k) => jobOf(st, k)).filter((j): j is FloorJob => !!j)
  const nn = work.filter((j) => j.status === 'not_needed').length
  const assigned = work.filter((j) => j.status !== 'not_needed' && j.status !== 'not_assigned').length
  const needed = work.length - nn
  const line = `${assigned} of ${needed} job${needed === 1 ? '' : 's'} assigned`
  return nn ? `${line} · ${nn} not needed` : line
}

/** "1h 50m of 4h" / "5d (limit 4h)". */
export function waitingTime(st: FloorStatus): { text: string; timing: FloorTiming | null } {
  const j = jobOf(st, 'assign')
  if (!j || j.used_minutes == null || j.limit_minutes == null) return { text: '', timing: null }
  const used = formatWorkingMinutes(j.used_minutes)
  const limit = formatWorkingMinutes(j.limit_minutes)
  return { text: j.timing === 'overdue' ? `${used} (limit ${limit})` : `${used} of ${limit}`, timing: j.timing }
}

export function waitingCounts(rows: FloorBoardRow[]): { total: number; overdue: number; dueSoon: number; noIncharge: number } {
  const timing = (r: FloorBoardRow) => jobOf(r.status, 'assign')?.timing
  return {
    total: rows.length,
    overdue: rows.filter((r) => timing(r) === 'overdue').length,
    dueSoon: rows.filter((r) => timing(r) === 'due_soon').length,
    noIncharge: rows.filter((r) => !r.status.incharge).length,
  }
}

export const NO_FLOOR = 'No floor'

/** Floor name for the filter, as on the web board: "Floor 2" / "Floor 3", other text as typed, blank → "No floor". */
export function floorLabel(raw: string | null | undefined): string {
  const v = String(raw ?? '').trim()
  if (!v) return NO_FLOOR
  const u = v.toUpperCase().replace(/\s+/g, '')
  if (u === 'FLOOR2' || u === 'F2') return 'Floor 2'
  if (u === 'FLOOR3' || u === 'F3') return 'Floor 3'
  return v
}

/** Floor filter chips: "All" first, then every floor that has a car (and Floor 2 / Floor 3 always), "No floor" last. */
export function floorOptions(rows: FloorBoardRow[]): { id: string; label: string; count: number }[] {
  const names = new Set(['Floor 2', 'Floor 3', ...rows.map((r) => floorLabel(r.bodyshop_floor))])
  const sorted = [...names].sort((a, b) =>
    (a === NO_FLOOR ? 1 : 0) - (b === NO_FLOOR ? 1 : 0) || a.localeCompare(b, 'en', { numeric: true }))
  return [
    { id: 'all', label: 'All', count: rows.length },
    ...sorted.map((n) => ({ id: n, label: n, count: rows.filter((r) => floorLabel(r.bodyshop_floor) === n).length })),
  ]
}

export function onFloor<T extends FloorBoardRow>(rows: T[], floor: string): T[] {
  return floor === 'all' ? rows : rows.filter((r) => floorLabel(r.bodyshop_floor) === floor)
}

function pickOf(p: FloorPerson | null | undefined): SlotPick {
  const code = String(p?.code ?? '').trim().toUpperCase()
  if (!code || code === 'NOT_REQUIRED') return { kind: 'none' }
  return { kind: 'person', code, name: personName(p?.name) || code }
}

/** The form starts from what the car already has. A new incharge defaults to the person using the app. */
export function draftFromStatus(st: FloorStatus, me?: { code: string; name: string } | null): TeamDraft {
  const size = st.damage_size === 'total_loss' ? 'major' : st.damage_size
  const slots = {} as Record<TeamSlot, SlotPick>
  for (const def of TEAM_SLOTS) {
    if (def.slot === 'incharge') {
      slots.incharge = st.incharge
        ? { kind: 'person', code: st.incharge.code.toUpperCase(), name: personName(st.incharge.name) || st.incharge.code }
        : me ? { kind: 'person', code: me.code.toUpperCase(), name: personName(me.name) || me.code } : { kind: 'none' }
      continue
    }
    const j = jobOf(st, def.job)
    if (def.part === 'worker' && (j?.status === 'not_needed' || j?.worker_not_needed)) {
      slots[def.slot] = { kind: 'not_needed', reason: j.not_needed_reason ?? '' }
    } else {
      slots[def.slot] = pickOf(def.part === 'worker' ? j?.worker : j?.helper)
    }
  }
  return { size: size ?? null, slots }
}

/** One call to bodyshop_floor_assign (or set_damage_size). */
export type TeamChange =
  | { kind: 'size'; size: DamageSize }
  | { kind: 'assign'; job: FloorJobKey; part: 'worker' | 'helper'; code: string | null; reason: string | null; label: string }

function samePick(a: SlotPick, b: SlotPick): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'person' && b.kind === 'person') return a.code === b.code
  if (a.kind === 'not_needed' && b.kind === 'not_needed') return a.reason.trim() === b.reason.trim()
  return true
}

/**
 * What to send, in order (size, incharge, then the jobs in order), and what is still missing.
 * A worker slot left empty is simply not sent (the car stays "Waiting for a team" for that job).
 */
export function teamChanges(before: TeamDraft, after: TeamDraft): { changes: TeamChange[]; problems: string[] } {
  const changes: TeamChange[] = []
  const problems: string[] = []
  if (!after.size) problems.push('Pick the damage size.')
  else if (after.size !== before.size) changes.push({ kind: 'size', size: after.size })
  if (after.slots.incharge.kind !== 'person') problems.push('Pick the floor incharge.')
  for (const def of TEAM_SLOTS) {
    const a = after.slots[def.slot]
    // The worker and the helper are separate (owner, 15 Dec 2026): a worker marked not needed leaves the helper as picked.
    if (a.kind === 'not_needed' && a.reason.trim().length < 3) {
      problems.push(`${def.label}: give a short reason why it is not needed.`)
      continue
    }
    if (samePick(before.slots[def.slot], a)) continue
    if (a.kind === 'person') changes.push({ kind: 'assign', job: def.job, part: def.part, code: a.code, reason: null, label: def.label })
    else if (a.kind === 'not_needed') changes.push({ kind: 'assign', job: def.job, part: def.part, code: null, reason: a.reason.trim(), label: def.label })
    else if (def.part === 'helper') changes.push({ kind: 'assign', job: def.job, part: 'helper', code: null, reason: null, label: def.label })
  }
  return { changes, problems }
}

/** Short text for a slot button. */
export function slotText(p: SlotPick, part: 'worker' | 'helper'): string {
  if (p.kind === 'person') return p.name
  if (p.kind === 'not_needed') return 'Not needed'
  return part === 'helper' ? 'No helper' : 'Pick…'
}

export type TeamEmployee = { employee_code: string; employee_name: string; role: string | null; roles: BodyshopFloorRole[] }

/** Picker list for a slot: staff whose role is this job first ("Usual for this job"), then everyone else. */
export function slotPeople(all: TeamEmployee[], role: BodyshopFloorRole, q = ''): { usual: TeamEmployee[]; other: TeamEmployee[] } {
  const needle = q.trim().toLowerCase()
  const list = needle
    ? all.filter((e) => e.employee_name.toLowerCase().includes(needle) || e.employee_code.toLowerCase().includes(needle))
    : all
  const byName = (a: TeamEmployee, b: TeamEmployee) => personName(a.employee_name).localeCompare(personName(b.employee_name))
  return {
    usual: list.filter((e) => e.roles.includes(role)).sort(byName),
    other: role === 'FLOOR_INCHARGE' ? [] : list.filter((e) => !e.roles.includes(role)).sort(byName),
  }
}
