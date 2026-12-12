/**
 * Working-hours clock for Repair Tracker steps. Pure module (mobile can copy it).
 * Mirrors bodyshop_working_minutes / bodyshop_add_working_minutes / bodyshop_step_timing.
 * India has no daylight saving, so a fixed UTC offset is exact.
 */
import type { StepStatus } from './steps'

export type WorkCalendar = {
  /** Minutes after local midnight. Default 540 = 9:00 am. */
  openMinute: number
  /** Default 1140 = 7:00 pm. */
  closeMinute: number
  /** ISO weekdays that count: 1 = Monday … 7 = Sunday. Default all 7. */
  workDays: readonly number[]
  /** Local offset from UTC in minutes. IST = 330. */
  utcOffsetMinutes: number
  /** false → plain clock time. */
  workingHoursOnly: boolean
}

export const DEFAULT_CALENDAR: WorkCalendar = {
  openMinute: 540,
  closeMinute: 1140,
  workDays: [1, 2, 3, 4, 5, 6, 7],
  utcOffsetMinutes: 330,
  workingHoursOnly: true,
}

const MIN = 60_000
const DAY = 86_400_000

function toMs(t: Date | string | number): number {
  return t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t)
}

/** Local midnight (as a UTC instant) of the local day containing t. */
function localDayStart(ms: number, cal: WorkCalendar): number {
  const off = cal.utcOffsetMinutes * MIN
  return Math.floor((ms + off) / DAY) * DAY - off
}

function isoWeekday(dayStartMs: number, cal: WorkCalendar): number {
  const d = new Date(dayStartMs + cal.utcOffsetMinutes * MIN).getUTCDay() // 0 = Sunday
  return d === 0 ? 7 : d
}

export function dayMinutes(cal: WorkCalendar = DEFAULT_CALENDAR): number {
  return cal.closeMinute - cal.openMinute
}

/** Working minutes between two instants (floored, like the database). */
export function workingMinutes(from: Date | string | number, to: Date | string | number, cal: WorkCalendar = DEFAULT_CALENDAR): number {
  const a = toMs(from)
  const b = toMs(to)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0
  if (!cal.workingHoursOnly) return Math.floor((b - a) / MIN)
  let total = 0
  for (let day = localDayStart(a, cal); day <= b; day += DAY) {
    if (!cal.workDays.includes(isoWeekday(day, cal))) continue
    const s = Math.max(day + cal.openMinute * MIN, a)
    const e = Math.min(day + cal.closeMinute * MIN, b)
    if (e > s) total += e - s
  }
  return Math.floor(total / MIN)
}

/** The instant when `minutes` working minutes have passed after `from`. */
export function addWorkingMinutes(from: Date | string | number, minutes: number, cal: WorkCalendar = DEFAULT_CALENDAR): Date | null {
  const a = toMs(from)
  if (!Number.isFinite(a)) return null
  let left = Math.max(0, minutes) * MIN
  if (!cal.workingHoursOnly) return new Date(a + left)
  if (cal.workDays.length === 0) return null
  for (let day = localDayStart(a, cal), guard = 0; guard < 3660; day += DAY, guard++) {
    if (!cal.workDays.includes(isoWeekday(day, cal))) continue
    const s = Math.max(day + cal.openMinute * MIN, a)
    const e = day + cal.closeMinute * MIN
    if (e <= s) continue
    if (left <= e - s) return new Date(s + left)
    left -= e - s
  }
  return null
}

export type HoldInterval = { startedAt: string | Date; endedAt: string | Date | null }

/** Working minutes spent on hold inside [from, to]. */
export function heldWorkingMinutes(
  holds: readonly HoldInterval[],
  from: Date | string | number,
  to: Date | string | number,
  cal: WorkCalendar = DEFAULT_CALENDAR,
): number {
  const a = toMs(from)
  const b = toMs(to)
  let total = 0
  for (const h of holds) {
    const s = Math.max(toMs(h.startedAt), a)
    const e = Math.min(h.endedAt == null ? b : toMs(h.endedAt), b)
    if (e > s) total += workingMinutes(s, e, cal)
  }
  return total
}

export function stepStatusFor(usedMinutes: number, limitMinutes: number, dueSoonPct = 75): StepStatus {
  if (usedMinutes >= limitMinutes) return 'overdue'
  if (usedMinutes * 100 >= limitMinutes * dueSoonPct) return 'due_soon'
  return 'on_time'
}

export type StepTiming = {
  usedMinutes: number
  heldMinutes: number
  limitMinutes: number
  status: StepStatus
  dueAt: Date | null
}

export function stepTiming(opts: {
  stepStartedAt: string | Date
  limitMinutes: number
  holds?: readonly HoldInterval[]
  now?: Date | string | number
  dueSoonPct?: number
  pauseOnHold?: boolean
  calendar?: WorkCalendar
}): StepTiming {
  const cal = opts.calendar ?? DEFAULT_CALENDAR
  const now = opts.now ?? Date.now()
  const worked = workingMinutes(opts.stepStartedAt, now, cal)
  const held = opts.pauseOnHold === false ? 0 : heldWorkingMinutes(opts.holds ?? [], opts.stepStartedAt, now, cal)
  const used = Math.max(0, worked - held)
  return {
    usedMinutes: used,
    heldMinutes: held,
    limitMinutes: opts.limitMinutes,
    status: stepStatusFor(used, opts.limitMinutes, opts.dueSoonPct ?? 75),
    dueAt: addWorkingMinutes(opts.stepStartedAt, opts.limitMinutes + held, cal),
  }
}

/** "2d 4h", "45m", "3d". A day is one WORKING day (10 h by default). */
export function formatWorkingDuration(minutes: number, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  const m = Math.max(0, Math.floor(minutes))
  const perDay = dayMinutes(cal)
  const d = Math.floor(m / perDay)
  const h = Math.floor((m % perDay) / 60)
  const mm = m % 60
  if (d === 0 && h === 0) return `${mm}m`
  const parts: string[] = []
  if (d) parts.push(`${d}d`)
  if (h) parts.push(`${h}h`)
  if (d === 0 && mm) parts.push(`${mm}m`)
  return parts.join(' ')
}

/** Board text: "2d 4h of 3d", or when late "4d 6h (limit 3d)". */
export function formatStepTime(t: Pick<StepTiming, 'usedMinutes' | 'limitMinutes' | 'status'>, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  const used = formatWorkingDuration(t.usedMinutes, cal)
  const limit = formatWorkingDuration(t.limitMinutes, cal)
  return t.status === 'overdue' ? `${used} (limit ${limit})` : `${used} of ${limit}`
}
