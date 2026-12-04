import type { DateRange } from '../../../components/DateRangeFilter'
import type { DashboardFilters } from '../types'
import { todayIstYmd } from './timeUtils'

/** Period preset All — empty from/to; no hidden lookback cap on the dashboard. */
export function isDashboardPeriodAll(range: DateRange): boolean {
  return !String(range.from ?? '').trim() && !String(range.to ?? '').trim()
}

/** API / tracker scope: All → no received_at bounds; otherwise use the selected range. */
export function effectiveDashboardDateRange(range: DateRange): DateRange {
  if (isDashboardPeriodAll(range)) return { from: '', to: '' }
  return {
    from: String(range.from ?? '').trim(),
    to: String(range.to ?? '').trim(),
  }
}

export function createDefaultDashboardFilters(): DashboardFilters {
  const dateRange: DateRange = { from: '', to: '' }
  return {
    dateRange,
    reportingDate: todayIstYmd(),
    branch: 'all',
    insurer: 'ALL',
    advisor: 'ALL',
    search: '',
    status: 'all',
  }
}

/**
 * Live WIP stage queue + customer/insurance outstanding: always “All” toolbar scope.
 * Period/branch/advisor/insurer/search/status do not change these numbers.
 */
export function dashboardLiveSnapshotFilters(f: DashboardFilters): DashboardFilters {
  return {
    ...createDefaultDashboardFilters(),
    reportingDate: f.reportingDate || todayIstYmd(),
  }
}

export function syncReportingDate(range: DateRange): Partial<DashboardFilters> {
  const to = String(range.to ?? '').trim() || todayIstYmd()
  return { dateRange: range, reportingDate: to }
}

/** Billing charts when Period = All: cap daily trend window (full card set still loads). */
export function dashboardTrendDateRange(f: DashboardFilters): DateRange {
  if (!isDashboardPeriodAll(f.dateRange)) {
    return effectiveDashboardDateRange(f.dateRange)
  }
  const to = f.reportingDate || todayIstYmd()
  const end = new Date(`${to}T12:00:00+05:30`)
  const start = new Date(end)
  start.setDate(start.getDate() - 29)
  const from = start.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return { from, to }
}

/** Footer “in period” billing when Period = All → all invoices through reporting date. */
export function dashboardBillingDateRange(f: DashboardFilters): DateRange {
  if (!isDashboardPeriodAll(f.dateRange)) {
    return effectiveDashboardDateRange(f.dateRange)
  }
  const to = f.reportingDate || todayIstYmd()
  return { from: '2000-01-01', to }
}
/** Default toolbar period for the 360° view: month to date (IST). */
export function monthToDateRange(): DateRange {
  const to = todayIstYmd()
  return { from: `${to.slice(0, 8)}01`, to }
}

function shiftYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export type Period360 = { from: string; to: string; days: number; isAll: boolean; extrasFrom: string }

/** Period used by the 360° sections. All → every record through reporting date (extras capped to 180 days). */
export function dashboard360Period(f: DashboardFilters): Period360 {
  const isAll = isDashboardPeriodAll(f.dateRange)
  const to = String(f.dateRange.to ?? '').trim() || f.reportingDate || todayIstYmd()
  const from = isAll ? '2000-01-01' : (String(f.dateRange.from ?? '').trim() || `${to.slice(0, 8)}01`)
  const cap = shiftYmd(to, -180)
  const extrasFrom = from < cap ? cap : from
  const days = Math.max(1, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${extrasFrom}T00:00:00Z`)) / 86_400_000) + 1)
  return { from, to, days, isAll, extrasFrom }
}
