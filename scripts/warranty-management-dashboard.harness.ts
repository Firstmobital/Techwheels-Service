/**
 * Management warranty dashboard unit + optional live reconciliation.
 * Run: npx tsx scripts/warranty-management-dashboard.harness.ts
 * Live: set -a && source .env.local && set +a && npm run test:warranty-management-dashboard
 */
import {
  excludeIndividuallyCancelledClaims,
  isCancelledClaimRow,
  type WarrantyDashboardClaim,
} from '../src/lib/warranty/dashboardModel.ts'
import {
  computeCategorySummary,
  computeManagementOverview,
  managementRollupClaims,
  monthsInReportingRange,
  reconcileCategorySummaryToOverview,
} from '../src/lib/warranty/managementCategoryDashboard.ts'
import {
  buildPartConByCategory,
  filterPartConRowsForPeriod,
} from '../src/lib/warranty/partConDashboard.ts'

function claim(partial: Partial<WarrantyDashboardClaim> & Pick<WarrantyDashboardClaim, 'claimKey' | 'dashboardType'>): WarrantyDashboardClaim {
  return {
    claimKey: partial.claimKey,
    sourceTable: 'test',
    sourceId: 1,
    sourceCategory: 'test',
    dashboardType: partial.dashboardType,
    branch: partial.branch ?? 'Sitapura',
    location: 'Sitapura',
    portal: 'PV',
    dealerCode: '',
    jobCardNumber: partial.jobCardNumber ?? 'JC-MBTPLT-JP1-2627-000001',
    claimNumber: partial.claimNumber ?? 'C1',
    registration: '',
    vinSuffix: '',
    model: '',
    odometer: '',
    rawStatus: partial.rawStatus ?? 'Submitted',
    reportingStatus: partial.reportingStatus ?? 'awaiting_info',
    isOpen: partial.isOpen ?? true,
    lodgedDate: null,
    lodgedYmd: null,
    reportingPeriodYmd: partial.reportingPeriodYmd ?? '2026-08-15',
    invoiceDateYmd: null,
    serviceDateYmd: null,
    fsbServiceDateMissing: false,
    fsbServiceDateInvalid: false,
    businessClaimKey: partial.claimKey,
    approvalDate: null,
    settlementDate: null,
    claimedAmount: partial.claimedAmount ?? 1000,
    settledAmount: partial.settledAmount ?? 0,
    partsClaimed: 0,
    partsSettled: 0,
    labourClaimed: 0,
    labourSettled: 0,
    rejectedAmount: 0,
    pendingRecovery: 0,
    settlementShortfall: 0,
    ageingDays: 5,
    ageingBucket: '0-7',
    rejectionReason: '',
    sourceFileName: '',
    importedAt: '',
    postingDocumentNumber: '',
    prowacNo: '',
    jobCode: '',
    partDescription: '',
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

function runUnit() {
  const mixed = [
    claim({ claimKey: 'a', dashboardType: 'WARRANTY', rawStatus: 'Cancelled', jobCardNumber: 'JC-X-1' }),
    claim({ claimKey: 'b', dashboardType: 'WARRANTY', rawStatus: 'Submitted', jobCardNumber: 'JC-X-1' }),
  ]
  const filtered = excludeIndividuallyCancelledClaims(mixed)
  assert(filtered.excluded === 1, 'exclude one cancelled row')
  assert(filtered.claims.length === 1, 'keep active claim on same JC')
  assert(isCancelledClaimRow({ rawStatus: 'Cancelled' }), 'cancel detect')
  assert(managementRollupClaims([claim({ claimKey: 'amc', dashboardType: 'AMC' })]).length === 1, 'AMC in management rollup')

  const monthList = monthsInReportingRange('2026-04-01', '2026-06-30')
  assert(monthList.join(',') === '2026-04,2026-05,2026-06', 'FY months span')

  const sample = [
    claim({ claimKey: 'w1', dashboardType: 'WARRANTY', reportingStatus: 'settled', isOpen: false, settledAmount: 500 }),
    claim({ claimKey: 'amc1', dashboardType: 'AMC', reportingStatus: 'in_review' }),
  ]
  const overview = computeManagementOverview(sample)
  const rows = computeCategorySummary(sample)
  const recon = reconcileCategorySummaryToOverview(rows, overview)
  assert(recon.ok, `category recon ${JSON.stringify(recon.deltas)}`)
  const partRows = [
    {
      source_row_data: {
        'Order Number': 'JC-MBTPLT-X-2627-000001',
        'Billing Type': 'Warranty',
        Value: 100,
        'Tax Amount After Discount': 18,
      },
    },
    {
      source_row_data: {
        'Order Number': 'JC-MBTPLT-X-2627-000001',
        'Billing Type': 'Warranty',
        Value: 100,
        'Tax Amount After Discount': 18,
      },
    },
    {
      source_row_data: {
        'Order Number': 'JC-MBTPLT-X-2627-000002',
        'Billing Type': 'TMPCAMC',
        Value: 50,
        'Tax Amount After Discount': 0,
      },
    },
    {
      source_row_data: {
        'Order Number': 'JC-MBTPLT-X-2627-000099',
        'Billing Type': 'Warranty',
        Value: 999,
        'Tax Amount After Discount': 0,
      },
    },
  ]
  const cancelled = new Set(['JC-MBTPLT-X-2627-000099'])
  const pc = buildPartConByCategory(partRows, ['Warranty', 'AMC'] as const, cancelled)
  assert(pc.Warranty.partConValue === 236, `value+tax per line, two lines same JC: ${pc.Warranty.partConValue}`)
  assert(pc.Warranty.partConJcs === 1, 'one JC warranty')
  assert(pc.AMC.partConValue === 50, 'AMC billing type')
  const scopedJcs = new Set(['JC-MBTPLT-X-2627-000001'])
  const periodScoped = filterPartConRowsForPeriod(partRows, '2026-01-01', '2026-12-31', scopedJcs)
  assert(periodScoped.length === 2, 'period via JC in scoped claims keeps two warranty lines')
  console.log('Management dashboard unit tests: OK')
}

async function runLive() {
  if (!process.env.VITE_SUPABASE_URL) {
    console.log('Skipping live reconciliation (no VITE_SUPABASE_URL)')
    return
  }
  if (process.env.VITE_SUPABASE_SERVICE_KEY) {
    process.env.VITE_SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_SERVICE_KEY
  }
  const { loadWarrantyDashboardPayload, invalidateWarrantyDashboardCache, computeOverviewMetrics } =
    await import('../src/lib/warranty/dashboardModel.ts')
  const { computeCategorySummary, computeManagementOverview, reconcileCategorySummaryToOverview } =
    await import('../src/lib/warranty/managementCategoryDashboard.ts')
  invalidateWarrantyDashboardCache()
  let payload
  try {
    payload = await loadWarrantyDashboardPayload(new Date(), { bypassCache: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg.includes('permission denied')) {
      console.warn('Skipping live reconciliation: finance RLS / service role required')
      return
    }
    throw e
  }
  const overview = computeManagementOverview(payload.claims)
  const rows = computeCategorySummary(payload.claims, payload.partConByCategory)
  const recon = reconcileCategorySummaryToOverview(rows, overview)
  const legacy = computeOverviewMetrics(payload.claims)
  console.log('Live payload claims:', payload.claims.length)
  console.log('Cancelled rows excluded:', payload.cancelledClaimsExcluded)
  console.log('Management total claims:', overview.totalClaims, 'unique JCs:', overview.uniqueJobCards)
  console.log('Legacy rollup total (no AMC):', legacy.totalClaims)
  console.log('Category reconciliation:', recon.ok ? 'OK' : recon.deltas)
  console.log('PART CON import rows:', payload.partConRowCount)
  if (!recon.ok) process.exit(2)
}

async function main() {
  runUnit()
  await runLive()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})