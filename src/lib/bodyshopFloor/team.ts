/**
 * Bodyshop Floor v2 — Team load (who has how many cars, who is free).
 * Pure module built from the board rows (bodyshop_floor_board) plus the floor staff list.
 * Visual source: mockup-reference/floor/FloorTeam.dc.html.
 */
import { formatRegNumber } from '../bodyshopSteps/board'
import { DEFAULT_CALENDAR, formatStepTime, type WorkCalendar } from '../bodyshopSteps/clock'
import {
  cardTiming,
  FLOOR_HOLD_LABEL,
  JOB_WORD,
  NO_INCHARGE,
  personName,
  type FloorBoardRow,
  type FloorJob,
} from './board'

export type TeamRole = 'DENTOR' | 'DENTOR_HELPER' | 'PAINTER' | 'PAINTER_HELPER' | 'RUBBING' | 'TECHNICIAN'
export const TEAM_ROLES: readonly TeamRole[] = ['DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'TECHNICIAN', 'RUBBING']
export const TEAM_ROLE_LABEL: Record<TeamRole, string> = {
  DENTOR: 'Denter',
  DENTOR_HELPER: 'Denter helper',
  PAINTER: 'Painter',
  PAINTER_HELPER: 'Painter helper',
  TECHNICIAN: 'Technician',
  RUBBING: 'Rubbing',
}

export type FloorLoadSettings = { full_waiting: number; overloaded_cars: number }
export const DEFAULT_FLOOR_LOAD: FloorLoadSettings = { full_waiting: 2, overloaded_cars: 5 }

export function floorLoadFrom(raw: unknown): FloorLoadSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : d)
  return { full_waiting: n(r.full_waiting, DEFAULT_FLOOR_LOAD.full_waiting), overloaded_cars: n(r.overloaded_cars, DEFAULT_FLOOR_LOAD.overloaded_cars) }
}

export type LoadLevel = 'free' | 'busy' | 'full' | 'overloaded'
export const LOAD_LABEL: Record<LoadLevel, string> = { free: 'Free now', busy: 'Busy', full: 'Full', overloaded: 'Overloaded' }

export type TeamCar = {
  cardId: number
  reg: string
  floor: string
  /** This person's job on the car is running now (in progress, current job). */
  running: boolean
  onHold: boolean
  text: string
}

export type TeamRow = {
  code: string
  name: string
  role: TeamRole
  cars: TeamCar[]
  now: TeamCar | null
  /** Shown muted in "Working on now" when nothing is running: the first car waiting for them. */
  waitingFirst: TeamCar | null
  next: TeamCar[]
  load: LoadLevel
  floors: string[]
  location: string | null
}

type TeamSlot = { job: FloorJob['key']; slot: 'worker' | 'helper'; floorRole: string }

/** Slots each team role fills. A denter helper also counts the fitting & electrical cars they help on. */
const JOB_FOR_ROLE: Record<TeamRole, readonly TeamSlot[]> = {
  DENTOR: [{ job: 'denting', slot: 'worker', floorRole: 'DENTOR' }],
  DENTOR_HELPER: [
    { job: 'denting', slot: 'helper', floorRole: 'DENTOR_HELPER' },
    { job: 'fitting', slot: 'helper', floorRole: 'FITTING_HELPER' },
  ],
  PAINTER: [{ job: 'painting', slot: 'worker', floorRole: 'PAINTER' }],
  PAINTER_HELPER: [{ job: 'painting', slot: 'helper', floorRole: 'PAINTER_HELPER' }],
  RUBBING: [{ job: 'rubbing', slot: 'worker', floorRole: 'RUBBING' }],
  TECHNICIAN: [{ job: 'fitting', slot: 'worker', floorRole: 'TECHNICIAN' }],
}

function previousOpenWord(r: FloorBoardRow, j: FloorJob): string {
  const prev = r.status.jobs.filter((x) => x.n < j.n).reverse().find((x) => x.status !== 'done' && x.status !== 'not_needed')
  return prev ? JOB_WORD[prev.key] : 'the job before'
}

export type StaffMember = { employee_code: string; employee_name: string; role: string | null; location: string | null }

/**
 * One row per person and job. Cars "given" = cars on the floor where their job is not done yet.
 * Free workers (no cars) come from the staff list, only for the jobs their employee role names.
 */
export function teamRows(
  rows: FloorBoardRow[],
  staff: StaffMember[],
  staffRoles: (s: StaffMember) => string[],
  settings: FloorLoadSettings = DEFAULT_FLOOR_LOAD,
  cal: WorkCalendar = DEFAULT_CALENDAR,
): TeamRow[] {
  const map = new Map<string, TeamRow>()
  const keyOf = (code: string, role: TeamRole) => `${code}|${role}`
  const ensure = (code: string, name: string, role: TeamRole) => {
    const k = keyOf(code, role)
    let t = map.get(k)
    if (!t) {
      t = { code, name: personName(name) || code, role, cars: [], now: null, waitingFirst: null, next: [], load: 'free', floors: [], location: null }
      map.set(k, t)
    }
    return t
  }

  for (const r of rows) {
    const st = r.status
    if (st.floor_done || st.column === 'ready_ri') continue
    for (const role of TEAM_ROLES) for (const { job, slot, floorRole } of JOB_FOR_ROLE[role]) {
      const j = st.jobs.find((x) => x.key === job)
      if (!j || j.status === 'done' || j.status === 'not_needed') continue
      // The slot's main person (unless their part is finished) and any extra people on the same role (DBL-0230).
      const main = j[slot]
      const people = [
        ...(main?.code && String(main.status ?? '').toLowerCase() !== 'completed' ? [{ code: main.code, name: main.name }] : []),
        ...(j.extra ?? []).filter((e) => e.code && (e.role ?? '').toUpperCase() === floorRole).map((e) => ({ code: e.code, name: e.name })),
      ]
      for (const p of people) {
        const running = st.current_job === job && j.status === 'in_progress'
        const onHold = st.current_job === job && j.status === 'on_hold'
        const reg = formatRegNumber(r.reg_number)
        let text: string
        if (running || onHold) {
          const partner = slot === 'helper' ? personName(j.worker?.name) : ''
          const clock = j.used_minutes != null && j.limit_minutes != null && j.timing
            ? formatStepTime({ usedMinutes: j.used_minutes, limitMinutes: j.limit_minutes, status: j.timing }, cal) : ''
          text = onHold
            ? `${reg} · on hold${st.hold_reason ? ` (${(FLOOR_HOLD_LABEL[st.hold_reason] ?? st.hold_reason).replace(/^Waiting for /, '')})` : ''}`
            : partner ? `${reg} · with ${partner}` : clock ? `${reg} · ${clock}` : reg
        } else {
          text = `${reg} ${previousOpenWord(r, j)}`
        }
        const t = ensure(p.code, p.name ?? p.code, role)
        if (!t.cars.some((c) => c.cardId === r.repair_card_id)) {
          t.cars.push({ cardId: r.repair_card_id, reg, floor: r.bodyshop_floor?.trim() || 'No floor', running, onHold, text })
        }
      }
    }
  }

  for (const s of staff) {
    for (const role of staffRoles(s)) {
      if (!(TEAM_ROLES as readonly string[]).includes(role)) continue
      const t = ensure(String(s.employee_code).toUpperCase(), s.employee_name, role as TeamRole)
      t.location = s.location ?? null
    }
  }

  for (const t of map.values()) {
    t.now = t.cars.find((c) => c.running) ?? t.cars.find((c) => c.onHold) ?? null
    const rest = t.cars.filter((c) => c !== t.now)
    t.waitingFirst = t.now ? null : rest[0] ?? null
    t.next = t.now ? rest : rest.slice(1)
    const running = t.cars.some((c) => c.running)
    const waiting = t.cars.filter((c) => !c.running).length
    t.load = t.cars.length >= settings.overloaded_cars ? 'overloaded'
      : running && waiting >= settings.full_waiting ? 'full'
        : running ? 'busy' : 'free'
    t.floors = [...new Set(t.cars.map((c) => c.floor))]
  }

  const LOAD_ORDER: Record<LoadLevel, number> = { overloaded: 0, full: 1, busy: 2, free: 3 }
  return [...map.values()].sort((a, b) =>
    TEAM_ROLES.indexOf(a.role) - TEAM_ROLES.indexOf(b.role)
    || LOAD_ORDER[a.load] - LOAD_ORDER[b.load]
    || b.cars.length - a.cars.length
    || a.name.localeCompare(b.name))
}

/** "RJ60 CC 1434, +4 more". */
export function nextLine(cars: TeamCar[], show = 2): string {
  if (!cars.length) return ''
  const head = cars.slice(0, show).map((c) => c.reg).join(', ')
  return cars.length > show ? `${head}, +${cars.length - show} more` : head
}

export type TeamFilters = { show: 'all' | 'free' | 'overloaded'; role: TeamRole | 'all'; floor: string }

export function teamMatches(t: TeamRow, f: TeamFilters, ignoreShow = false): boolean {
  if (f.role !== 'all' && t.role !== f.role) return false
  if (f.floor !== 'all') {
    const onFloor = t.floors.includes(f.floor)
    const lives = t.cars.length === 0 && normFloor(t.location) === normFloor(f.floor)
    if (!onFloor && !lives) return false
  }
  if (!ignoreShow && f.show === 'free' && t.load !== 'free') return false
  if (!ignoreShow && f.show === 'overloaded' && t.load !== 'overloaded') return false
  return true
}

function normFloor(v: string | null | undefined): string {
  const d = /(\d+)/.exec(String(v ?? ''))
  return d ? d[1] : String(v ?? '').trim().toLowerCase()
}

export type InchargeLoad = { code: string; name: string; cars: number; late: number; waiting: number }

/** Incharge tiles for the team tab: cars, overdue, waiting for a team. */
export function inchargeLoad(rows: FloorBoardRow[]): InchargeLoad[] {
  const m = new Map<string, InchargeLoad>()
  for (const r of rows) {
    const st = r.status
    if (st.column === 'ready_ri') continue
    const code = st.incharge?.code ?? NO_INCHARGE
    const t = m.get(code) ?? { code, name: st.incharge ? personName(st.incharge.name) || st.incharge.code : 'No incharge yet', cars: 0, late: 0, waiting: 0 }
    t.cars++
    if (cardTiming(st) === 'overdue') t.late++
    if (st.column === 'waiting_team') t.waiting++
    m.set(code, t)
  }
  return [...m.values()].sort((a, b) => (a.code === NO_INCHARGE ? 1 : 0) - (b.code === NO_INCHARGE ? 1 : 0) || b.cars - a.cars || a.name.localeCompare(b.name))
}
