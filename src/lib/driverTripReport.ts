/**
 * driverTripReport.ts — DRIVER-001 Phase 6 shared report helpers (pure, no imports).
 * The numbers come from SQL public.driver_trip_report_core (DBL-0201); this file only
 * normalises, formats and exports them, so web Reports > Drivers and the mobile
 * "This month" card show the same calculation.
 * Keep identical to mobile/src/lib/driverTripReport.ts / src/lib/driverTripReport.ts (checked by the harness).
 */

/** Must match the SQL default grace (driver_trip_report / driver_my_trip_summary). */
export const DRIVER_ON_TIME_GRACE_MINUTES = 30

export type DriverReportSummary = {
  trips: number
  pickups: number
  drops: number
  completed: number
  cancelled: number
  open: number
  unassigned: number
  on_time_eligible: number
  on_time: number
  avg_pickup_tat_min: number | null
  avg_drop_tat_min: number | null
  trip_km: number
  duty_km: number
  missing_proof: number
}

export type DriverReportDriverRow = {
  code: string
  name: string
  trips: number
  completed: number
  cancelled: number
  pickups_completed: number
  drops_completed: number
  on_time_eligible: number
  on_time: number
  avg_pickup_tat_min: number | null
  avg_drop_tat_min: number | null
  trip_km: number
  missing_proof: number
  duty_days: number
  duty_km: number
}

export type DriverReportDayRow = {
  day: string
  trips: number
  pickups: number
  drops: number
  completed: number
  cancelled: number
  on_time_eligible: number
  on_time: number
  drivers: number
}

export type DriverReportDutyRow = {
  day: string
  code: string
  name: string
  shifts: number
  km: number | null
  hours: number | null
}

export type DriverReportTripRow = {
  id: number
  day: string
  trip_type: 'pickup' | 'drop'
  reg_number: string
  customer_name: string | null
  branch: string | null
  driver_name: string | null
}

export type DriverReportCancellationRow = DriverReportTripRow & {
  reason: string | null
  cancelled_at: string | null
}

export type DriverReportMissingProofRow = DriverReportTripRow & {
  missing: string[]
  override_reason: string | null
  completed_at: string | null
}

export type DriverTripReport = {
  from: string
  to: string
  branch: string | null
  grace_minutes: number
  summary: DriverReportSummary
  by_driver: DriverReportDriverRow[]
  by_day: DriverReportDayRow[]
  duty: DriverReportDutyRow[]
  cancellations: DriverReportCancellationRow[]
  missing_proof: DriverReportMissingProofRow[]
}

type Obj = Record<string, unknown>

function obj(v: unknown): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {}
}

function arr(v: unknown): Obj[] {
  return Array.isArray(v) ? v.map(obj) : []
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

function strOrNull(v: unknown): string | null {
  const s = str(v).trim()
  return s ? s : null
}

function tripRow(r: Obj): DriverReportTripRow {
  return {
    id: num(r.id),
    day: str(r.day),
    trip_type: r.trip_type === 'drop' ? 'drop' : 'pickup',
    reg_number: str(r.reg_number),
    customer_name: strOrNull(r.customer_name),
    branch: strOrNull(r.branch),
    driver_name: strOrNull(r.driver_name),
  }
}

/** Safe shape for whatever the RPC returned (missing keys become 0 / empty). */
export function normalizeDriverTripReport(raw: unknown): DriverTripReport {
  const r = obj(raw)
  const s = obj(r.summary)
  return {
    from: str(r.from),
    to: str(r.to),
    branch: strOrNull(r.branch),
    grace_minutes: numOrNull(r.grace_minutes) ?? DRIVER_ON_TIME_GRACE_MINUTES,
    summary: {
      trips: num(s.trips),
      pickups: num(s.pickups),
      drops: num(s.drops),
      completed: num(s.completed),
      cancelled: num(s.cancelled),
      open: num(s.open),
      unassigned: num(s.unassigned),
      on_time_eligible: num(s.on_time_eligible),
      on_time: num(s.on_time),
      avg_pickup_tat_min: numOrNull(s.avg_pickup_tat_min),
      avg_drop_tat_min: numOrNull(s.avg_drop_tat_min),
      trip_km: num(s.trip_km),
      duty_km: num(s.duty_km),
      missing_proof: num(s.missing_proof),
    },
    by_driver: arr(r.by_driver).map((d) => ({
      code: str(d.code),
      name: str(d.name) || str(d.code),
      trips: num(d.trips),
      completed: num(d.completed),
      cancelled: num(d.cancelled),
      pickups_completed: num(d.pickups_completed),
      drops_completed: num(d.drops_completed),
      on_time_eligible: num(d.on_time_eligible),
      on_time: num(d.on_time),
      avg_pickup_tat_min: numOrNull(d.avg_pickup_tat_min),
      avg_drop_tat_min: numOrNull(d.avg_drop_tat_min),
      trip_km: num(d.trip_km),
      missing_proof: num(d.missing_proof),
      duty_days: num(d.duty_days),
      duty_km: num(d.duty_km),
    })),
    by_day: arr(r.by_day).map((d) => ({
      day: str(d.day),
      trips: num(d.trips),
      pickups: num(d.pickups),
      drops: num(d.drops),
      completed: num(d.completed),
      cancelled: num(d.cancelled),
      on_time_eligible: num(d.on_time_eligible),
      on_time: num(d.on_time),
      drivers: num(d.drivers),
    })),
    duty: arr(r.duty).map((d) => ({
      day: str(d.day),
      code: str(d.code),
      name: str(d.name) || str(d.code),
      shifts: num(d.shifts),
      km: numOrNull(d.km),
      hours: numOrNull(d.hours),
    })),
    cancellations: arr(r.cancellations).map((c) => ({
      ...tripRow(c),
      reason: strOrNull(c.reason),
      cancelled_at: strOrNull(c.cancelled_at),
    })),
    missing_proof: arr(r.missing_proof).map((m) => ({
      ...tripRow(m),
      missing: Array.isArray(m.missing) ? m.missing.map(str).filter(Boolean) : [],
      override_reason: strOrNull(m.override_reason),
      completed_at: strOrNull(m.completed_at),
    })),
  }
}

/** On-time share in whole percent, or null when no trip had a scheduled time. */
export function onTimePct(onTime: number, eligible: number): number | null {
  if (!eligible || eligible <= 0) return null
  return Math.round((onTime / eligible) * 100)
}

export function formatPct(pct: number | null): string {
  return pct === null ? '—' : `${pct}%`
}

/** 45 -> "45m", 125 -> "2h 05m", null -> "—". */
export function formatMinutes(min: number | null): string {
  if (min === null || !Number.isFinite(min) || min < 0) return '—'
  const total = Math.round(min)
  if (total < 60) return `${total}m`
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${h}h ${String(m).padStart(2, '0')}m`
}

/** What a missing-proof row lacks, in plain words. */
export function missingProofLabel(row: Pick<DriverReportMissingProofRow, 'missing' | 'override_reason'>): string {
  const parts: string[] = []
  if (row.missing.length > 0) parts.push(`Missing: ${row.missing.join(', ')}`)
  if (row.override_reason) parts.push(`Coordinator override: ${row.override_reason}`)
  return parts.join(' · ') || '—'
}

/** IST calendar date (YYYY-MM-DD) for a moment. */
export function istDay(at: Date): string {
  return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

function addDaysIso(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Whole IST month containing `at` shifted by `offsetMonths` (0 = this month). */
export function istMonthRange(at: Date, offsetMonths = 0): { from: string; to: string } {
  const [y, m] = istDay(at).split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + offsetMonths, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0))
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) }
}

export type DriverReportPreset = 'today' | 'this-week' | 'this-month' | 'last-month' | 'custom'

/**
 * IST date range for the Reports date filter (same presets as the other reports;
 * week starts Monday). Returns null for an incomplete or reversed custom range.
 */
export function istRangeForPreset(
  preset: DriverReportPreset,
  now: Date,
  customFrom?: string | null,
  customTo?: string | null,
): { from: string; to: string } | null {
  const today = istDay(now)
  if (preset === 'today') return { from: today, to: today }
  if (preset === 'this-week') {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay() // 0 = Sunday
    return { from: addDaysIso(today, dow === 0 ? -6 : 1 - dow), to: today }
  }
  if (preset === 'this-month') return { from: istMonthRange(now, 0).from, to: today }
  if (preset === 'last-month') return istMonthRange(now, -1)
  const re = /^\d{4}-\d{2}-\d{2}$/
  if (!customFrom || !customTo || !re.test(customFrom) || !re.test(customTo) || customTo < customFrom) return null
  return { from: customFrom, to: customTo }
}

/** Payroll incentive input (data only — no payout formula). One row per driver. */
export type DriverIncentiveRow = {
  period_from: string
  period_to: string
  employee_code: string
  driver_name: string
  trips_completed: number
  pickups_completed: number
  drops_completed: number
  cancelled: number
  on_time_eligible: number
  on_time: number
  on_time_pct: number | ''
  duty_days: number
  duty_km: number
  trip_km: number
  missing_proof_trips: number
}

export function incentiveRows(report: DriverTripReport): DriverIncentiveRow[] {
  return report.by_driver.map((d) => ({
    period_from: report.from,
    period_to: report.to,
    employee_code: d.code,
    driver_name: d.name,
    trips_completed: d.completed,
    pickups_completed: d.pickups_completed,
    drops_completed: d.drops_completed,
    cancelled: d.cancelled,
    on_time_eligible: d.on_time_eligible,
    on_time: d.on_time,
    on_time_pct: onTimePct(d.on_time, d.on_time_eligible) ?? '',
    duty_days: d.duty_days,
    duty_km: d.duty_km,
    trip_km: d.trip_km,
    missing_proof_trips: d.missing_proof,
  }))
}
