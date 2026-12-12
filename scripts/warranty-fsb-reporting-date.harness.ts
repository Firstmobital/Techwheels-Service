/**
 * FSB reporting-period rules (WARRANTY-001) — unit checks for dashboardModel.
 * Run: npx tsx scripts/warranty-fsb-reporting-date.harness.ts
 */
import {
  claimMatchesPeriod,
  dedupeFsbRollupClaims,
  computeFsbReportingStats,
  enrichClaimsWithSettlementLines,
  enrichFsbClaimsWithSettlement,
  fsbFiDocumentFromComments,
  normalizeFsbServiceNo,
  fsbSettlementCategory,
  applyPdiSettlementLines,
  parseFsbSettlementRow,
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

function testFsbSettlementReport() {
  assert(fsbFiDocumentFromComments('FSB FI Document 1601741293 posted.') === '1601741293', 'FI doc from comments')
  assert(fsbFiDocumentFromComments('Accepted') === '', 'no doc')
  assert(normalizeFsbServiceNo('0003') === '3' && normalizeFsbServiceNo('3') === '3', 'service no')

  // Row shape as stored from the Tata "FSB SETTLEMENT REPORT TEMPLATE" file (normalised keys).
  const line = (id: number, doc: string, chassis: string, type: string, amt: string) =>
    parseFsbSettlementRow({
      id,
      branch: 'Sitapura',
      location: 'Sitapura',
      portal: 'PV',
      source_file_name: 'FSB-Settlement-Report_1.xls',
      created_at: '2026-12-12T10:00:00Z',
      chassis_number: chassis,
      service_type: type,
      jc_number: 'JC-MbtPlt-JP1-2627-010127',
      labour_value_excluding_tax: amt,
      bill_acceptance_document_number: doc,
      bill_date: '2026-11-23',
    })
  const l1 = line(1, '1602275989', 'MAT867026TPB35494', '0003', '700.0')
  assert(l1.amount === 700 && l1.serviceNo === '3' && l1.billDateYmd === '2026-11-23', 'parse settlement row')

  // Job card link: settlement JC → SR in DMS (psf_revenue_dms) → FSB claim. DMS stores the JC upper-cased.
  const dms = new Map([
    ['JC-MBTPLT-JP1-2627-010127', 'SR-MBTPLT/JP1-2627-011337'],
    ['JC-MBTPLT-JP1-2627-000002', 'SR-MBTPLT/JP1-2627-000002'],
    ['JC-MBTPLT-JP1-2627-000003', 'SR-AMBIG'],
  ])
  const jcLine = (id: number, jc: string, doc: string, amt: string) => {
    const l = line(id, doc, 'MATX', '0001', amt)
    return { ...l, jobCardNumber: jc }
  }
  // SR imported twice (duplicate rows); comments carry a different/no FI doc — the job card decides.
  const a1 = makeFsbClaim({ sourceId: 1, businessClaimKey: 'SR-MBTPLT/JP1-2627-011337', fsbFiDocument: '' })
  const a2 = makeFsbClaim({ sourceId: 2, businessClaimKey: 'SR-MBTPLT/JP1-2627-011337', fsbFiDocument: '' })
  // JC not in DMS → falls back to the FI document.
  const b = makeFsbClaim({ sourceId: 3, businessClaimKey: 'SR-B', fsbFiDocument: '1602207582' })
  // Same SR in two branches → ambiguous, must not be guessed.
  const c = makeFsbClaim({ sourceId: 4, businessClaimKey: 'SR-AMBIG' })
  const d = makeFsbClaim({ sourceId: 5, businessClaimKey: 'SR-AMBIG', branch: 'Ajmer Road' })
  // Accepted, never settled.
  const e = makeFsbClaim({ sourceId: 6, businessClaimKey: 'SR-E' })
  const wc = makeFsbClaim({ sourceId: 7, businessClaimKey: 'SR-MBTPLT/JP1-2627-000002' })
  wc.dashboardType = 'WARRANTY'

  const { claims, stats } = enrichFsbClaimsWithSettlement(
    [a1, a2, b, c, d, e, wc],
    [
      { ...l1, jobCardNumber: 'JC-MbtPlt-JP1-2627-010127' },
      jcLine(2, 'JC-MbtPlt-JP1-2627-099999', '1602207582', '600.0'),
      jcLine(3, 'JC-MbtPlt-JP1-2627-000003', '1609999999', '400.0'),
      jcLine(4, 'JC-MbtPlt-JP1-2627-000002', '1608888888', '500.0'),
    ],
    dms,
  )
  const by = (id: number) => claims.find((x) => x.sourceId === id)!
  assert(
    stats.matchedByJobCard === 1 && stats.matchedByDocument === 1 && stats.unmatched === 2 && stats.jobCardsNotInDms === 1,
    `match stats ${JSON.stringify(stats)}`,
  )
  assert(stats.unmatchedAmount === 900, 'unmatched amount')
  assert(by(1).reportingStatus === 'settled' && by(1).settledAmount === 700 && !by(1).isOpen, 'job card link settles claim')
  assert(by(1).fsbSettlementJobCard === 'JC-MbtPlt-JP1-2627-010127', 'linked job card kept')
  assert(by(2).settledAmount === 700, 'duplicate SR copy carries the same settlement')
  assert(by(1).claimedAmount === 700 && by(1).settlementDate === '2026-11-23', 'claimed backfilled, bill date')
  assert(dedupeFsbRollupClaims([by(1), by(2)]).reduce((s, x) => s + x.settledAmount, 0) === 700, 'no double count after SR dedupe')
  assert(by(3).settledAmount === 600 && by(3).fsbSettlementDocument === '1602207582', 'FI document fallback')
  assert(by(4).settledAmount === 0 && by(5).settledAmount === 0, 'ambiguous SR not guessed')
  assert(by(7).settledAmount === 0, 'non-FSB claim untouched')
  const fsbStats = computeFsbReportingStats(claims)
  assert(fsbStats.settledFromReport === 2, `settled SRs ${fsbStats.settledFromReport}`)
  assert(fsbStats.acceptedNotSettled === 3, `accepted not settled ${fsbStats.acceptedNotSettled}`)
}

/** Service type 001–003 = FSB, 004 = PDI: PDI settlement lines must never settle an FSB claim. */
function testFsbSettlementPdiSplit() {
  for (const [raw, want] of [
    ['001', 'FSB'], ['0002', 'FSB'], ['3', 'FSB'], ['004', 'PDI'], ['0004', 'PDI'], ['0005', 'UNKNOWN'], ['', 'UNKNOWN'],
  ] as const) {
    assert(fsbSettlementCategory(raw) === want, `category ${raw} → ${fsbSettlementCategory(raw)}`)
  }
  const row = (id: number, type: string, amt: string) =>
    parseFsbSettlementRow({
      id,
      branch: 'Sitapura',
      location: 'Sitapura',
      portal: 'PV',
      source_file_name: 'FSB-Settlement-Report_1.xls',
      created_at: '2026-12-12T10:00:00Z',
      chassis_number: 'MATX',
      service_type: type,
      jc_number: 'JC-MbtPlt-JP1-2627-010127',
      labour_value_excluding_tax: amt,
      bill_acceptance_document_number: '1602275989',
      bill_date: '2026-11-23',
    })
  const pdi = row(10, '0004', '550.0')
  assert(pdi.category === 'PDI', 'PDI line parsed')
  const claim = makeFsbClaim({ sourceId: 20, businessClaimKey: 'SR-MBTPLT/JP1-2627-011337', fsbFiDocument: '1602275989' })
  const dms = new Map([['JC-MBTPLT-JP1-2627-010127', 'SR-MBTPLT/JP1-2627-011337']])
  const { claims, stats } = enrichFsbClaimsWithSettlement([claim], [pdi, row(11, '0009', '100.0')], dms)
  assert(claims[0]!.settledAmount === 0 && claims[0]!.reportingStatus !== 'settled', 'PDI line does not settle FSB claim')
  assert(stats.lines === 0 && stats.unmatched === 0 && stats.matchedAmount === 0, `FSB stats exclude PDI ${JSON.stringify(stats)}`)
  assert(stats.pdiLines === 1 && stats.pdiAmount === 550, 'PDI counted separately')
  assert(stats.unknownServiceTypeLines === 1 && stats.unknownServiceTypeAmount === 100, 'unknown service type counted')
}

/** PDI settlement lines (004) show up as settled PDI claims; an imported PDI claim is settled instead of duplicated. */
function testPdiSettlementClaims() {
  const pdiRow = (id: number, jc: string, amt: string) =>
    parseFsbSettlementRow({
      id,
      branch: 'Sitapura',
      location: 'Sitapura',
      portal: 'PV',
      source_file_name: 'FSB-Settlement-Report_1.xls',
      created_at: '2026-12-12T10:00:00Z',
      chassis_number: 'MAT626089TKK89078',
      service_type: '0004',
      jc_number: jc,
      labour_value_excluding_tax: amt,
      bill_acceptance_document_number: '1602999999',
      bill_date: '2026-11-25',
      service_date: '2026-11-10',
      model: 'Punch',
      kms: '12',
    })
  const fsbLine = { ...pdiRow(9, 'JC-MbtPlt-JP1-2627-000500', '999.0'), category: 'FSB' as const }
  const existing = makeFsbClaim({ sourceId: 30, businessClaimKey: 'wc:30', jobCardNumber: 'JC-MbtPlt-JP1-2627-009121' })
  existing.dashboardType = 'PDI'
  existing.reportingStatus = 'in_review'
  existing.isOpen = true
  existing.settledAmount = 0
  const { claims, linkedToExisting, createdFromReport } = applyPdiSettlementLines(
    [existing],
    [pdiRow(1, 'JC-MbtPlt-JP1-2627-009121', '550.0'), pdiRow(2, 'JC-MbtPlt-JP1-2627-009122', '500.0'), fsbLine],
  )
  assert(linkedToExisting === 1 && createdFromReport === 1 && claims.length === 2, 'one linked, one created, FSB ignored')
  const linked = claims.find((c) => c.sourceId === 30)!
  assert(linked.reportingStatus === 'settled' && linked.settledAmount === 550 && !linked.isOpen, 'existing PDI claim settled')
  const made = claims.find((c) => c.sourceId === 2)!
  assert(made.dashboardType === 'PDI' && made.reportingStatus === 'settled', 'report PDI claim is settled PDI')
  assert(made.settledAmount === 500 && made.labourSettled === 500 && made.claimedAmount === 500, 'report PDI amounts')
  assert(made.reportingPeriodYmd === '2026-11-10' && made.settlementDate === '2026-11-25', 'period = service date')
}

function main() {
  testFsbServiceDateOnly()
  testPeriodFilter()
  testDedupeBySr()
  testBusinessKey()
  testPortalUnknown()
  testSettlementEnrich()
  testSettlementNoDoubleCountSharedJobCard()
  testFsbSettlementReport()
  testFsbSettlementPdiSplit()
  testPdiSettlementClaims()
  console.log('warranty-fsb-reporting-date.harness: OK')
}

main()