import { currentMonthRange, type DateRange } from '../../../components/DateRangeFilter'
import { getDefaultReceptionLookbackDateRange } from '../../../lib/api/reception'
import type { DashboardFilters } from '../types'
import { todayIstYmd } from './timeUtils'

/** Period preset All (empty from/to) → last 90 days, same cap as Reception toolbar. */
export function effectiveDashboardDateRange(range: DateRange): DateRange {
  const from = String(range.from ?? '').trim()
  const to = String(range.to ?? '').trim()
  if (from || to) return { from, to }
  return getDefaultReceptionLookbackDateRange()
}

export function createDefaultDashboardFilters(): DashboardFilters {
  const dateRange = currentMonthRange()
  return {
    dateRange,
    reportingDate: dateRange.to || todayIstYmd(),
    branch: 'all',
    insurer: 'ALL',
    advisor: 'ALL',
    search: '',
    status: 'all',
  }
}

export function syncReportingDate(range: DateRange): Partial<DashboardFilters> {
  const to = String(range.to ?? '').trim() || todayIstYmd()
  return { dateRange: range, reportingDate: to }
}