import type { DashboardFilters } from '../types'
import { effectiveDashboardDateRange, isDashboardPeriodAll } from './dashboardFilters'

export function dashboardFilterScopeLine(f: DashboardFilters): string {
  const period = isDashboardPeriodAll(f.dateRange)
    ? 'All dates'
    : (() => {
        const { from, to } = effectiveDashboardDateRange(f.dateRange)
        return from && to ? `${from} to ${to}` : 'Period not set'
      })()
  const branch = f.branch !== 'all' ? f.branch : 'All branches'
  const status = f.status !== 'all' ? f.status : 'All status'
  return `${period} · ${branch} · ${status}`
}