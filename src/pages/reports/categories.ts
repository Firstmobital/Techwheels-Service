// Category metadata only — no report components — so the app shell (header menu) can
// list categories without pulling every report and chart library into the first load.
import { DASHBOARD_CATEGORY } from './dashboard/category'
import { DRIVERS_CATEGORY } from './drivers/category'
import { LABOUR_REVENUE_CATEGORY } from './labour-revenue/category'
import { MASTER_DATA_CATEGORY } from './master-data/category'
import { PARTS_CATEGORY } from './parts/category'
import { PERFORMANCE_CATEGORY } from './performance/category'
import { REVENUE_CATEGORY } from './revenue/category'
import { PNL_CATEGORY } from './pnl/category'
import { WARRANTY_CATEGORY } from './warranty/category'
import type { ReportCategoryDefinition } from './types'

export const REPORT_CATEGORIES: ReportCategoryDefinition[] = [
  DASHBOARD_CATEGORY,
  LABOUR_REVENUE_CATEGORY,
  REVENUE_CATEGORY,
  PNL_CATEGORY,
  PERFORMANCE_CATEGORY,
  PARTS_CATEGORY,
  WARRANTY_CATEGORY,
  DRIVERS_CATEGORY,
  MASTER_DATA_CATEGORY,
]

/**
 * Categories this user may see. Profit & Loss needs its own module because it exposes salary totals and profit;
 * Drivers needs Driver Management (the database checks the same: driver_trip_report); a Driver Management
 * user without the Reports module sees only Drivers.
 */
export function visibleReportCategories(allowedModules: ReadonlySet<string>): ReportCategoryDefinition[] {
  const isAdmin = allowedModules.has('admin')
  const canViewReports = allowedModules.has('reports') || isAdmin
  const canViewPnl = allowedModules.has('pnl_report') || isAdmin
  const canViewDrivers = allowedModules.has('driver_management') || isAdmin
  return REPORT_CATEGORIES.filter((category) => {
    if (category.id === 'drivers') return canViewDrivers
    // Without the Reports module (a driver coordinator), only Drivers is shown.
    if (!canViewReports) return false
    if (category.id === 'pnl') return canViewPnl
    return true
  })
}

