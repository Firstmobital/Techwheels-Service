import { currentMonthRange, type DateRange } from '../../../components/DateRangeFilter'
import type { DashboardFilters } from '../types'
import { todayIstYmd } from './timeUtils'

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

export function syncReportingDate(_filters: DashboardFilters, range: DateRange): Partial<DashboardFilters> {
  const to = String(range.to ?? '').trim() || todayIstYmd()
  return { dateRange: range, reportingDate: to }
}