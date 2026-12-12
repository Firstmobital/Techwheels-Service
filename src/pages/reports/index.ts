import { DASHBOARD_REPORTS } from './dashboard'
import { DRIVERS_REPORTS } from './drivers'
import { LABOUR_REVENUE_REPORTS } from './labour-revenue'
import { MASTER_DATA_REPORTS } from './master-data'
import { PARTS_REPORTS } from './parts'
import { PERFORMANCE_REPORTS } from './performance'
import { REVENUE_REPORTS } from './revenue'
import { PNL_REPORTS } from './pnl'
import { WARRANTY_REPORTS } from './warranty'
import { withCatalogueDefaults } from './reportCatalogue'
import { REPORT_CATEGORIES } from './categories'

export { REPORT_CATEGORIES, visibleReportCategories } from './categories'
import type { ReportCategoryDefinition, ReportCategoryId, ReportDefinition, ReportId } from './types'

export const REPORT_DEFINITIONS: ReportDefinition[] = [
  ...DASHBOARD_REPORTS,
  ...LABOUR_REVENUE_REPORTS,
  ...REVENUE_REPORTS,
  ...PNL_REPORTS,
  ...PERFORMANCE_REPORTS,
  ...PARTS_REPORTS,
  ...WARRANTY_REPORTS,
  ...DRIVERS_REPORTS,
  ...MASTER_DATA_REPORTS,
].map(withCatalogueDefaults)

export function isCategoryId(value: string | undefined): value is ReportCategoryId {
  if (!value) return false
  return REPORT_CATEGORIES.some((category) => category.id === value)
}

export function isReportId(value: string | undefined): value is ReportId {
  if (!value) return false
  return REPORT_DEFINITIONS.some((report) => report.id === value)
}

export function getReportsByCategory(categoryId: ReportCategoryId): ReportDefinition[] {
  return REPORT_DEFINITIONS.filter((report) => report.categoryId === categoryId)
}

export function getCategoryById(categoryId: ReportCategoryId): ReportCategoryDefinition {
  return REPORT_CATEGORIES.find((category) => category.id === categoryId) ?? REPORT_CATEGORIES[0]
}

export function getReportById(reportId: ReportId): ReportDefinition | undefined {
  return REPORT_DEFINITIONS.find((report) => report.id === reportId)
}
