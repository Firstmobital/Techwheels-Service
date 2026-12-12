/**
 * Report catalogue defaults (ACCOUNTS-002 4.3, ST-15).
 *
 * Pure data. Gives every registered report an owner, source list, date basis and verification
 * state without touching report components. A report's own definition overrides these defaults.
 * Items marked UNVERIFIED are carried over from the audit catalogue and are not yet proven in a run;
 * owners marked (to confirm) are proposals for Finance/Engineering to ratify, not decisions.
 * Evidence: docs/Implementation_plans/webversion/categories/accounts/evidence/ACCOUNTS-002_REPORTS_CATALOGUE_2026-11-25.csv
 */
export interface ReportCatalogueEntry {
  owner: string
  sources: string[]
  dateBasis: string
  verification: string
}

const OPS = 'Service management (to confirm)'
const ENG = 'Engineering owner (to confirm)'

export const REPORT_CATALOGUE_DEFAULTS: Record<string, ReportCatalogueEntry> = {
  dashboard: {
    owner: OPS,
    sources: ['job_card_closed_data', 'service_vas_jc_data', 'parts tables'],
    dateBasis: 'invoice_date (forced)',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
  'labour-revenue': {
    owner: OPS,
    sources: ['job_card_closed_data', 'employee_master', 'service_vas_jc_data'],
    dateBasis: 'invoice_date (forced)',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
  revenue: {
    owner: OPS,
    sources: ['job_card_closed_data and/or service_invoice_data (per report; UNVERIFIED)'],
    dateBasis: 'invoice_date (forced)',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
  pnl: {
    owner: 'Owner / Finance head (to confirm)',
    sources: ['job_card_closed_data', 'pnl_expense_entries', 'pnl_recurring_expenses', 'pnl_expense_heads', 'pnl_settings', 'payroll_entries (totals via pnl_payroll_cost)'],
    dateBasis: 'invoice_date (forced); expenses by calendar month',
    verification: 'ACCOUNTS-003 harness, scratch-database checks and build 2026-11-26; production figures not yet verified',
  },
  performance: {
    owner: OPS,
    sources: ['job_card_closed_data', 'service_vas_jc_data', 'service_invoice_data', 'vehicle odometer fields'],
    dateBasis: 'varies (closed / invoice / service-due snapshot)',
    verification: 'Registered PD-26 2026-11-26; harness + build',
  },
  parts: {
    owner: OPS,
    sources: ['service_parts_consumption/order/stock_snapshot_data', 'GRN and back-order tables'],
    dateBasis: 'varies by report (UNVERIFIED)',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
  warranty: {
    owner: OPS,
    sources: ['warranty_* import tables'],
    dateBasis: 'claim/import dates (UNVERIFIED)',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
  drivers: {
    owner: 'Driver coordinator / Service management (to confirm)',
    sources: ['driver_trips', 'driver_trip_photos', 'driver_trip_events', 'driver_duty_log', 'employee_master (via driver_trip_report RPC, DBL-0201)'],
    dateBasis: 'IST date of scheduled_at (created_at when unscheduled); duty by duty_date',
    verification: 'DRIVER-001 Phase 6: local scratch-database checks + harness 2026-12-12; production figures not yet verified',
  },
  'master-data': {
    owner: ENG,
    sources: ['all_service_data (null counts, upload section)'],
    dateBasis: 'n/a',
    verification: 'Static review only (ACCOUNTS-002 audit); not run',
  },
}

export const REPORT_CATALOGUE_REQUIRED_FIELDS = ['owner', 'sources', 'dateBasis', 'verification'] as const

export function withCatalogueDefaults<T extends { categoryId: string; owner?: string; sources?: string[]; dateBasis?: string; verification?: string }>(
  report: T,
): T {
  const d = REPORT_CATALOGUE_DEFAULTS[report.categoryId]
  if (!d) return report
  return {
    ...report,
    owner: report.owner ?? d.owner,
    sources: report.sources ?? d.sources,
    dateBasis: report.dateBasis ?? d.dateBasis,
    verification: report.verification ?? d.verification,
  }
}
