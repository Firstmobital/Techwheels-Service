/**
 * FSB reporting-period rules (WARRANTY-001) — unit checks for dashboardModel.
 * Run: npx tsx scripts/warranty-fsb-reporting-date.harness.ts
 */
import {
  claimMatchesPeriod,
  dedupeFsbRollupClaims,
  enrichClaimsWithSettlementLines,
  fsbReportingPeriodYmdFromRow,
  normalizeFsbBusinessClaimKey,
  reportingPeriodYmdFromRow,
  resolveWarrantyPortal,
  type WarrantyDashboardClaim,
} from '../src/lib/warranty/dashboardModel.ts'

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

function testFsbServiceDateOnly() {
  const ymd = fsbReportingPeriodYmdFromRow({ service_date: '06/12/2026 11:50:00 AM' })
  assert(ymd === '2026-12-06', `expected 2026-12-06 got ${ymd}`)

  assert(fsbReportingPeriodYmdFromRow({ service_date: '' }) === null, 'empty service_date')
  assert(fsbReportingPeriodYmdFromRow({ service_date: 'not-a-date' }) === null, 'invalid service_date')

  const withInvoiceOnly = reportingPeriodYmdFromRow(
    { service_date: '', invoice_date: '13/10/2026', pcr_creation_date: '01/12/2026' },
    'FSB',
  )
  assert(withInvoiceOnly === null, 'FSB must not use invoice or PCR fallback')

  const wc = reportingPeriodYmdFromRow(
    { pcr_creation_date: '05/12/2026', service_date: '01/01/2020' },
    'Warranty Claim',
  )
  assert(wc === '2026-12-05', 'non-FSB still uses PCR lodge dates')
}

function makeFsbClaim(partial: Partial<WarrantyDashboardClaim> & { sourceId: number }): WarrantyDashboardClaim {
  const base: WarrantyDashboardClaim = {
    claimKey: `warranty_fsb_data:${partial.sourceId}`,
    sourceTable: 'warranty_fsb_data',
    sourceId: partial.sourceId,
    sourceCategory: 'FSB',
    dashboardType: 'FSB',
    branch: 'Sitapura',
    location: '',
    portal: 'PV',
    dealerCode: '',
    jobCardNumber: partial.jobCardNumber ?? 'SR-1',
    claimNumber: 'inv',
    registration: '',
    vinSuffix: '—',
    model: '',
    odometer: '',
    rawStatus: 'Accepted',
    reportingStatus: 'awaiting_info',
    isOpen: true,
    lodgedDate: null,
    lodgedYmd: null,
    reportingPeriodYmd: '2026-12-06',
    invoiceDateYmd: '2026-10-13',
    serviceDateYmd: '2026-12-06',
    fsbServiceDateMissing: false,
    fsbServiceDateInvalid: false,
    businessClaimKey: partial.businessClaimKey ?? 'SR-1',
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
    ageingDays: -1,
    ageingBucket: 'unknown',
    rejectionReason: '',
    sourceFileName: '',
    importedAt: '',
    postingDocumentNumber: '',
    prowacNo: '',
    jobCode: '',
    partDescription: '',
  }
  return { ...base, ...partial }
}

function testPeriodFilter() {
  const c = makeFsbClaim({ sourceId: 1 })
  assert(claimMatchesPeriod(c, 'submitted_in_period', '2026-12-01', '2026-12-12'), 'in dec range')
  assert(!claimMatchesPeriod(c, 'submitted_in_period', '2026-11-01', '2026-11-30'), 'out of nov range')

  const noDate = makeFsbClaim({ sourceId: 2, reportingPeriodYmd: null, serviceDateYmd: null })
  assert(!claimMatchesPeriod(noDate, 'submitted_in_period', '2026-12-01', '2026-12-12'), 'missing date excluded')
}

function testDedupeBySr() {
  const a = makeFsbClaim({ sourceId: 1, businessClaimKey: 'SR-X', reportingPeriodYmd: '2026-12-01' })
  const b = makeFsbClaim({ sourceId: 2, businessClaimKey: 'SR-X', reportingPeriodYmd: '2026-12-08' })
  const out = dedupeFsbRollupClaims([a, b])
  assert(out.length === 1, 'dedupe same SR')
  assert(out[0]!.reportingPeriodYmd === '2026-12-08', 'keep later service date row')
}

function testBusinessKey() {
  assert(normalizeFsbBusinessClaimKey('  sr-abc ', 9) === 'SR-ABC', 'normalize SR')
  assert(normalizeFsbBusinessClaimKey('', 9) === 'missing-sr:9', 'fallback key')
}

function testPortalUnknown() {
  assert(resolveWarrantyPortal({ portal: null, branch: 'Mystery', location: '' }) === 'UNKNOWN', 'no PV default')
  assert(resolveWarrantyPortal({ portal: 'PV', branch: 'X' }) === 'PV', 'column PV')
}

function testSettlementEnrich() {
  const wc = makeFsbClaim({ sourceId: 10, jobCardNumber: '2627-000625', reportingStatus: 'settled' })
  wc.dashboardType = 'WARRANTY'
  wc.sourceCategory = 'Warranty Claim'
  wc.claimedAmount = 1000
  wc.settlementEvidenceMissing = true
  const out = enrichClaimsWithSettlementLines([wc], [
    {
      lineKey: 'l:1',
      sourceId: 1,
      branch: 'Sitapura',
      portal: 'PV',
      jobCardNumber: 'JC-MbtPlt-JP1-2627-000625',
      prowacNo: '',
      postingDocumentNumber: '530',
      claimedAmount: 500,
      settledAmount: 500,
      partsAmount: 200,
      labourAmount: 300,
      splLabourAmount: 0,
      invoiceDate: '2026-05-01',
      postingDate: '2026-05-02',
      isPosted: true,
      jobCode: '',
    },
  ])
  assert(out[0]!.settledAmount === 500, 'settlement line amount')
  assert(out[0]!.settlementEvidenceMissing === false, 'evidence matched')
}

function testSettlementNoDoubleCountSharedJobCard() {
  const a = makeFsbClaim({ sourceId: 20, jobCardNumber: '2627-000100', reportingStatus: 'settled' })
  a.dashboardType = 'WARRANTY'
  a.sourceCategory = 'Warranty Claim'
  a.claimedAmount = 400
  a.labourClaimed = 200
  const b = makeFsbClaim({ sourceId: 21, jobCardNumber: '2627-000100', reportingStatus: 'in_review' })
  b.dashboardType = 'WARRANTY'
  b.sourceCategory = 'Warranty Claim'
  b.claimedAmount = 600
  b.labourClaimed = 300
  const line = {
    lineKey: 'l:2',
    sourceId: 2,
    branch: 'Sitapura',
    portal: 'PV' as const,
    jobCardNumber: '2627-000100',
    prowacNo: '',
    postingDocumentNumber: '531',
    claimedAmount: 500,
    settledAmount: 500,
    partsAmount: 200,
    labourAmount: 300,
    splLabourAmount: 0,
    invoiceDate: '2026-12-01',
    postingDate: '2026-12-02',
    isPosted: true,
    jobCode: '',
  }
  const out = enrichClaimsWithSettlementLines([a, b], [line])
  const totalSettled = out.reduce((s, c) => s + c.settledAmount, 0)
  const totalLabourSettled = out.reduce((s, c) => s + c.labourSettled, 0)
  assert(totalSettled === 500, 'settlement allocated once across claims')
  assert(totalLabourSettled === 300, 'labour settled not duplicated')
  assert(out.filter((c) => c.settledAmount > 0).length === 1, 'one claim receives line')
}

function main() {
  testFsbServiceDateOnly()
  testPeriodFilter()
  testDedupeBySr()
  testBusinessKey()
  testPortalUnknown()
  testSettlementEnrich()
  testSettlementNoDoubleCountSharedJobCard()
  console.log('warranty-fsb-reporting-date.harness: OK')
}

main()