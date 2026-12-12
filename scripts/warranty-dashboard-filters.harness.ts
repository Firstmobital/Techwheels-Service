/**
 * Warranty dashboard global filter scope checks.
 * Run: npx tsx scripts/warranty-dashboard-filters.harness.ts
 */
import { calendarYmdAddDays, getDateRangeBounds, getDateRangeInclusiveYmd, isoInstantToCalendarYmd } from '../src/lib/reportQueries.ts'
import {
  claimInBranchScope,
  warrantyDashboardScopeFromBranch,
  type WarrantyDashboardClaim,
} from '../src/lib/warranty/dashboardModel.ts'

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

function claim(branch: string, portal: 'PV' | 'EV', ymd: string): WarrantyDashboardClaim {
  return {
    claimKey: `t:${branch}:${portal}:${ymd}`,
    sourceTable: 'warranty_wc_data',
    sourceId: 1,
    sourceCategory: 'Warranty Claim',
    dashboardType: 'WARRANTY',
    branch,
    location: '',
    portal,
    dealerCode: '',
    jobCardNumber: 'JC-1',
    claimNumber: 'C-1',
    registration: '',
    vinSuffix: '—',
    model: '',
    odometer: '',
    rawStatus: 'Created',
    reportingStatus: 'in_review',
    isOpen: true,
    lodgedDate: null,
    lodgedYmd: ymd,
    reportingPeriodYmd: ymd,
    invoiceDateYmd: null,
    serviceDateYmd: null,
    fsbServiceDateMissing: false,
    fsbServiceDateInvalid: false,
    businessClaimKey: 'JC-1',
    approvalDate: null,
    settlementDate: null,
    claimedAmount: 0,
    settledAmount: 0,
    partsClaimed: 0,
    partsSettled: 0,
    labourClaimed: 0,
    labourSettled: 0,
    rejectedAmount: 0,
    pendingRecovery: 0,
    settlementShortfall: 0,
    ageingDays: 0,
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

function testScopeMatrix() {
  const sitapuraPv = claim('Sitapura', 'PV', '2026-12-05')
  const sitapuraEv = claim('Sitapura', 'EV', '2026-12-05')
  const ajmerPv = claim('Ajmer Road', 'PV', '2026-12-05')
  const unmapped = claim('Unmapped', 'PV', '2026-12-05')

  const allAll = warrantyDashboardScopeFromBranch('ALL', 'ALL')
  assert(claimInBranchScope(sitapuraPv, allAll), 'ALL branch includes Sitapura PV')
  assert(claimInBranchScope(sitapuraEv, allAll), 'ALL branch includes Sitapura EV')
  assert(claimInBranchScope(ajmerPv, allAll), 'ALL branch includes Ajmer PV')

  const allPv = warrantyDashboardScopeFromBranch('ALL_PV')
  assert(claimInBranchScope(sitapuraPv, allPv), 'ALL_PV includes Sitapura PV')
  assert(!claimInBranchScope(sitapuraEv, allPv), 'ALL_PV excludes EV')
  assert(claimInBranchScope(ajmerPv, allPv), 'ALL_PV includes Ajmer PV')

  const sitapuraAll = warrantyDashboardScopeFromBranch('Sitapura', 'ALL')
  assert(claimInBranchScope(sitapuraPv, sitapuraAll), 'Sitapura includes PV')
  assert(claimInBranchScope(sitapuraEv, sitapuraAll), 'Sitapura includes EV')
  assert(!claimInBranchScope(ajmerPv, sitapuraAll), 'Sitapura excludes Ajmer')

  const sitapuraPvScope = warrantyDashboardScopeFromBranch('Sitapura PV')
  assert(claimInBranchScope(sitapuraPv, sitapuraPvScope), 'Sitapura PV scope')
  assert(!claimInBranchScope(sitapuraEv, sitapuraPvScope), 'Sitapura PV excludes EV')

  const ajmerPvScope = warrantyDashboardScopeFromBranch('Ajmer Road PV')
  assert(claimInBranchScope(ajmerPv, ajmerPvScope), 'Ajmer PV scope')
  assert(!claimInBranchScope(sitapuraPv, ajmerPvScope), 'Ajmer excludes Sitapura')

  const encoded = warrantyDashboardScopeFromBranch('ALL', 'EV')
  assert(encoded.portal === 'EV' && encoded.branch === 'ALL', 'fuelType EV when branch ALL')
  assert(claimInBranchScope(sitapuraEv, encoded), 'ALL+EV filter matches EV row')
  assert(!claimInBranchScope(sitapuraPv, encoded), 'ALL+EV filter excludes PV')

  assert(claimInBranchScope(unmapped, allAll), 'Unmapped visible under ALL (issues tab)')

  const unknownPortal = claim('Unmapped', 'PV', '2026-12-05')
  unknownPortal.portal = 'UNKNOWN'
  assert(!claimInBranchScope(unknownPortal, allPv), 'UNKNOWN portal excluded from PV filter')
  assert(claimInBranchScope(unknownPortal, allAll), 'UNKNOWN portal visible when vehicle filter ALL')
}

function testDatePresets() {
  assert(getDateRangeBounds({ preset: 'all-dates' }) === null, 'all-dates has no bounds')
  const fy = getDateRangeBounds({ preset: 'this-financial-year' })
  assert(fy !== null, 'this-financial-year returns bounds')
  const fyStart = new Date(fy!.from)
  assert(fyStart.getMonth() === 3 && fyStart.getDate() === 1, 'FY starts 1 Apr (local)')
  const lm = getDateRangeBounds({ preset: 'last-financial-year' })
  assert(lm !== null && new Date(lm.toExclusive) > new Date(lm.from), 'last FY span')

  const tm = getDateRangeInclusiveYmd({ preset: 'this-month' })
  assert(tm.from !== null && tm.to !== null, 'this-month inclusive ymd')
  const thisMonth = isoInstantToCalendarYmd(new Date().toISOString())
  const monthPrefix = thisMonth.slice(0, 7)
  assert(tm.from.startsWith(monthPrefix) && tm.from.endsWith('-01'), 'this-month starts on 1st (IST calendar)')
  assert(tm.to >= tm.from, 'inclusive end on or after start')
  assert(calendarYmdAddDays(tm.to, 1) > tm.to, 'ymd add days')
}

function main() {
  testScopeMatrix()
  testDatePresets()
  console.log('warranty-dashboard-filters.harness: OK')
}

main()