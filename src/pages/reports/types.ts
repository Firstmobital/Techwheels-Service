import type { ComponentType, ReactNode } from 'react'
import type { BranchFilter, DateRangeFilter } from '../../lib/reportQueries'

export type ReportCategoryId =
  | 'dashboard'
  | 'pnl'
  | 'labour-revenue'
  | 'performance'
  | 'revenue'
  | 'parts'
  | 'warranty'
  | 'master-data'
  | 'drivers'
export type ReportId =
  | 'dashboard-labour-revenue'
  | 'pnl-statement'
  | 'pnl-expenses'
  | 'pnl-setup'
  | 'dashboard-parts'
  | 'job-card-details'
  | 'service-type-labour-revenue'
  | 'branch-labour-revenue'
  | 'manpower-wise-labour-revenue'
  | 'vas-revenue-report'
  | 'customer-retention'
  | 'service-due'
  | 'advisor-performance'
  | 'vas-job-performance'
  | 'vas-billing-hours-efficiency'
  | 'tat-duration-buckets'
  | 'employee-utilization'
  | 'jc-invoice-reconciliation'
  | 'net-price-final-revenue-variance'
  | 'end-to-end-job-lifecycle'
  | 'daily-revenue'
  | 'invoice-revenue-finance'
  | 'category-wise-revenue'
  | 'monthly-trend-revenue'
  | 'labour-spares-mix'
  | 'product-line-performance'
  | 'model-wise-revenue'
  | 'vehicle-wise-revenue'
  | 'invoice-value-distribution'
  | 'invoice-daily-trend'
  | 'parts-consumption'
  | 'parts-backorder'
  | 'parts-back-order'
  | 'parts-stock-planning'
  | 'parts-order-justification'
  | 'parts-monthly-consumption'
  | 'parts-consumption-trend'
  | 'parts-slow-moving'
  | 'parts-fast-moving'
  | 'parts-in-stock'
  | 'parts-high-demand'
  | 'parts-stock-discipline'
  | 'parts-grn-report'
  | 'grn-sitapura-ev'
  | 'grn-sitapura-pv'
  | 'grn-ajmer-pv'
  | 'parts-daily-report'
  | 'parts-not-invoiced'
  | 'jc-closed-invoiced'
  | 'parts-not-shipped'
  | 'back-order-data'
  | 'parts-inventory-turnover'
  | 'parts-order-status'
  | 'parts-in-transit'
  | 'parts-delayed-orders'
  | 'parts-dealer-performance'
  | 'parts-vendor-performance'
  | 'parts-valuation'
  | 'parts-abc-classification'
  | 'warranty-dashboard'
  | 'warranty-overview'
  | 'warranty-claims'
  | 'warranty-ext'
  | 'warranty-goodwill'
  | 'warranty-rusting'
  | 'warranty-pdi'
  | 'warranty-amc'
  | 'warranty-updation'
  | 'master-data-null-counts'
  | 'driver-operations'

export interface ReportViewProps {
  branch: BranchFilter
  dateFilter: DateRangeFilter
  fuelType?: 'ALL' | 'PV' | 'EV'
  serviceTypeFilter?: 'ALL' | string | string[]
  parentProductLineFilter?: 'ALL' | string
  serviceAdvisorFilter?: string[]
  /** Reset Reports shell filters (warranty dashboard global filters). */
  resetGlobalFilters?: () => void
  /** Reports shell global filter panel (warranty dashboard — rendered above tabs). */
  globalFiltersSlot?: ReactNode
}

export interface ReportCategoryDefinition {
  id: ReportCategoryId
  label: string
  description: string
}

export interface ReportDefinition {
  id: ReportId
  categoryId: ReportCategoryId
  label: string
  description: string
  cardHint: string
  group?: string
  /** Catalogue metadata (ACCOUNTS-002, 4.3). Optional while existing reports are being catalogued; see the reports catalogue evidence. */
  owner?: string
  sources?: string[]
  dateBasis?: string
  verification?: string
  Component: ComponentType<ReportViewProps>
}

export interface DailyRevenueRow {
  date: string
  vehicleCount: number
  invoiceCount: number
  labourRevenue: number
  partsRevenue: number
  totalRevenue: number
  avgBillingPerVehicle: number
}

export interface CategoryWiseRevenueRow {
  category: string
  vehicleCount: number
  labourRevenue: number
  partsRevenue: number
  totalRevenue: number
  contributionPercentage: number
}

export interface MonthlyTrendRow {
  month: string
  labourRevenue: number
  partsRevenue: number
  totalRevenue: number
}
