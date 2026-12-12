/**
 * WARRANTY-001 PDI import checks (PDI Open Job Cards + PDI Claim Data).
 * Run: npx tsx scripts/warranty-pdi-import.harness.ts
 * Optional: WARRANTY_PDI_OJC_SAMPLE=/path/to/OJC.xlsx also runs the builder over a real Tata OJC export.
 */
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import {
  buildPdiClaimRows,
  mergePdiClaimRowData,
  pdiClaimRowUnchanged,
  buildPdiOpenJobCardRows,
  excelSerialToIst,
  istDateTimeTextToIso,
  readPdiSpreadsheet,
  resolvePdiOpenJobCardBranch,
  validatePdiClaimHeaders,
} from '../src/lib/warranty/pdiImport.ts'
import {
  classifyWorkflowClaim,
  dedupePdiClaimSources,
  normalizeWorkflowRow,
  type WarrantyDashboardClaim,
} from '../src/lib/warranty/dashboardModel.ts'

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

// Header set copied from the Tata OJC export (sheet "PDI"); values are synthetic.
const ojcRow = (jc: string, division: string, serviceType: string, closed: Date | null = null) => ({
  Month: '2026 / 11',
  Date: new Date('2026-11-10T00:00:00+05:30'),
  'SR #': `SR-${jc}`,
  'KMs Run': 9,
  'Service Type': serviceType,
  'Assigned To': 'TECH, ONE',
  Division: division,
  'JC #': jc,
  'Job Card Created Date': new Date('2026-11-10T10:00:00+05:30'),
  'Job Card Closed Date': closed,
  Status: closed ? 'Closed' : 'Open',
  'JC Open Days': 30,
  'Job Card Delay Reason': null,
  'Action on Delay Reason': null,
  'Sale Date': new Date('2026-11-12T00:00:00+05:30'),
  'Registration No': 'RJ00XX0000',
  'Chassis No': 'MATTEST0000000001',
  PPL: 'Punch EV',
})

// Branch resolution (dealer codes / JC prefixes verified on production open_job_cards).
assert(excelSerialToIst(45920, false) === '2025-09-20', 'date-only serial')
assert(excelSerialToIst(45916.786875, true) === '2025-09-16T18:53:06+05:30', `IST serial (${excelSerialToIst(45916.786875, true)})`)
assert(resolvePdiOpenJobCardBranch('500A840-Sv&Pa-Jaipur-MbtPlt', '') === 'Sitapura EV', 'EV dealer code')
assert(resolvePdiOpenJobCardBranch('3000840-Sv&Pa-Jaipur-MbtPlt', '') === 'Sitapura PV', 'PV dealer code')
assert(resolvePdiOpenJobCardBranch('3001440-Sv&Pa-Jaipur-FstMbl', '') === 'Ajmer Road', 'Ajmer dealer code')
assert(resolvePdiOpenJobCardBranch(null, 'JC-MbtPlt-JP1-2627-000001') === 'Sitapura PV', 'JP1 prefix')
assert(resolvePdiOpenJobCardBranch(null, 'JC-XYZ-1') === null, 'unknown prefix stays unresolved')

const built = buildPdiOpenJobCardRows([
  {
    sheetName: 'PDI',
    rows: [
      ojcRow('JC-MbtPlt-JP2-2627-000001', '500A840-Sv&Pa-Jaipur-MbtPlt', 'PDI'),
      ojcRow('JC-MbtPlt-JP2-2627-000001', '500A840-Sv&Pa-Jaipur-MbtPlt', 'PDI'), // repeated in file
      ojcRow('JC-MbtPlt-JP1-2627-000002', '3000840-Sv&Pa-Jaipur-MbtPlt', 'PDI', new Date('2026-11-20T10:00:00+05:30')),
    ],
  },
  { sheetName: 'Mech', rows: [ojcRow('JC-MbtPlt-JP2-2627-000003', '500A840-Sv&Pa-Jaipur-MbtPlt', 'Running Repairs')] },
])
assert(built.rows.length === 2, `expected 2 PDI rows, got ${built.rows.length}`)
assert(built.skippedNonPdi === 1, 'non-PDI rows are not imported (separate population)')
assert(built.duplicateInFile === 1, 'in-file duplicate collapsed')
assert(built.rows.every((r) => r.sr_type === 'PDI'), 'sr_type set to PDI')
const ev = built.rows.find((r) => r.branch === 'Sitapura EV')!
assert(ev.created_date_time === '2026-11-10T04:30:00.000Z', `created_date_time parsed (${String(ev.created_date_time)})`)
assert(ev.closed_date_time === null, 'open job card has null closed_date_time')
assert(ev.parent_product_line === 'Punch EV' && ev.open_for_days === 30 && ev.kms === 9, 'OJC aliases mapped')
const pv = built.rows.find((r) => r.branch === 'Sitapura PV')!
assert(typeof pv.closed_date_time === 'string', 'closed job card keeps closed_date_time (drops off open report)')

// Text timestamps (UTF-16 TSV / CSV exports) are IST wall-clock.
assert(istDateTimeTextToIso('16-09-2025 18:51:34') === '2025-09-16T18:51:34+05:30', 'IST text timestamp')
assert(istDateTimeTextToIso('16/09/2025 06:51 PM') === '2025-09-16T18:51:00+05:30', 'IST text timestamp with PM')
assert(istDateTimeTextToIso('31-02-2025') === null, 'invalid text date rejected')

// Tata CRM "xls" downloads that are really UTF-16 tab-separated text, and legacy BIFF .xls, must both read.
{
  const hdr = ['JC #', 'Service Type', 'Division', 'Job Card Created Date', 'Job Card Closed Date']
  const row = ['JC-MbtPlt-JP1-2627-000101', 'PDI', '3000840-Sv&Pa-Jaipur-MbtPlt', '16-09-2025 18:51:34', '']
  const tsv = [hdr, row].map((r) => r.join('\t')).join('\r\n')
  const u16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(Buffer.from(tsv, 'utf16le'))])
  const ws = XLSX.utils.aoa_to_sheet([hdr, row])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'PDI')
  const biff = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'biff8' }))
  for (const [name, data] of [['tm.xls', u16], ['legacy.xls', biff]] as const) {
    const r = buildPdiOpenJobCardRows(readPdiSpreadsheet(data, name), 'Sitapura PV')
    assert(r.rows.length === 1 && r.parseErrors.length === 0, `${name} reads`)
    assert(r.rows[0].created_date_time === '2025-09-16T13:21:34.000Z', `${name} IST created (${String(r.rows[0].created_date_time)})`)
  }
}

// Slot decides the branch; a file whose dealer code belongs to another branch is rejected.
const inSlot = buildPdiOpenJobCardRows(
  [{ sheetName: 'PDI', rows: [ojcRow('JC-X-1', '', 'PDI'), ojcRow('JC-X-2', '3001440-Sv&Pa-Jaipur-FstMbl', 'PDI')] }],
  'Ajmer Road EV',
)
assert(inSlot.rows.length === 2 && inSlot.rows.every((r) => r.branch === 'Ajmer Road'), 'Ajmer EV slot stores as Ajmer Road')
assert(inSlot.unresolvedBranch.length === 0, 'slot resolves rows without a dealer code')
const wrongSlot = buildPdiOpenJobCardRows(
  [{ sheetName: 'PDI', rows: [ojcRow('JC-MbtPlt-JP2-2627-000009', '500A840-Sv&Pa-Jaipur-MbtPlt', 'PDI')] }],
  'Sitapura PV',
)
assert(wrongSlot.rows.length === 0 && wrongSlot.branchMismatch[0]?.fileBranch === 'Sitapura EV', 'EV file in PV slot rejected')

// Sheet without service type must be refused rather than guessed.
let threw = false
try {
  buildPdiOpenJobCardRows([{ sheetName: 'X', rows: [{ 'JC #': 'JC-MbtPlt-JP1-1' }] }])
} catch {
  threw = true
}
assert(threw, 'missing SR/Service Type column is rejected')

// PDI claim data — permanent source format: the Tata PDI claim report (WARRANTY-001, 2026-12-12).
// Header row copied from the approved Sitapura PV file "output (58).csv"; values synthetic.
const PDI_CLAIM_HEADERS = [
  'Claim Status', 'Chassis Number', 'Serial No', 'Service Dealer Code', 'Chassis Type', 'SR #', 'Chassis Manu Mth',
  'Chassis Manu Year', 'Chassis Serial', 'Selling Dealer Code', 'Kms', 'Invoice No', 'Invoice Date', 'Service Date',
  'Service Type', 'Sale Date', 'VCM Comments', 'SR Status',
]
const claimLine = (o: Partial<Record<string, string>> = {}) => {
  const v: Record<string, string> = {
    'Claim Status': 'Accepted', 'Chassis Number': 'MAT000001TXX00001', 'Serial No': '', 'Service Dealer Code': '3000840',
    'Chassis Type': 'MAT627', 'SR #': 'SR-MbtPlt/JP1-2627-000001', 'Chassis Manu Mth': '6', 'Chassis Manu Year': '31',
    'Chassis Serial': 'TXX000', 'Selling Dealer Code': '3000840', Kms: '9', 'Invoice No': '700000001',
    'Invoice Date': '28/11/26', 'Service Date': '08/12/26 13:24', 'Service Type': '4', 'Sale Date': '',
    'VCM Comments': '"PDI Check sheet data not received in SAP ISAUTO, refer WI60514DZ."', 'SR Status': 'Closed', ...o,
  }
  return PDI_CLAIM_HEADERS.map((h) => v[h]).join('\t')
}
// UTF-16 LE with BOM, tab separated, .csv extension — exactly how the portal downloads it.
const utf16Tsv = (lines: string[]) => {
  const text = [PDI_CLAIM_HEADERS.join('\t'), ...lines].join('\r\n') + '\r\n'
  const out = new Uint8Array(2 + text.length * 2)
  out[0] = 0xff
  out[1] = 0xfe
  for (let i = 0; i < text.length; i++) {
    out[2 + i * 2] = text.charCodeAt(i) & 0xff
    out[3 + i * 2] = text.charCodeAt(i) >> 8
  }
  return out
}
const claimFile = readPdiSpreadsheet(
  utf16Tsv([
    claimLine(),
    claimLine({ 'SR #': 'SR-MbtPlt/JP1-2627-000002', 'Chassis Number': 'MAT000001TXX00002', 'Sale Date': '30/11/26' }),
    claimLine({ 'SR #': 'SR-MbtPlt/JP1-2627-000003', 'Chassis Number': 'MAT000001TXX00001', 'Chassis Manu Year': '0' }),
  ]),
  'output (58).csv',
)
const claimSheetRows = claimFile[0].rows
assert(claimSheetRows.length === 3, `UTF-16 TSV .csv read (${claimSheetRows.length} rows)`)
assert(validatePdiClaimHeaders(Object.keys(claimSheetRows[0])).ok, 'approved PDI claim report accepted')
const reordered = Object.fromEntries(Object.entries(claimSheetRows[0]).reverse())
assert(validatePdiClaimHeaders(Object.keys(reordered)).ok, 'columns matched by name, not position')
const noSrStatus = validatePdiClaimHeaders(PDI_CLAIM_HEADERS.filter((h) => h !== 'SR Status'))
assert(!noSrStatus.ok && noSrStatus.missing.join() === 'SR Status', 'missing approved column named in the error')
assert(!validatePdiClaimHeaders(['Chassis No', 'Model', 'Date Of PDI']).ok, 'ePDI vehicle sheet is not claim data')
// Job Card No / Prowac No must never be required for this import again.
assert(validatePdiClaimHeaders(PDI_CLAIM_HEADERS).ok, 'no Job Card No / Prowac No needed')
assert(!validatePdiClaimHeaders(['Job Card No', 'Claim Status', 'Prowac No']).ok, 'old Prowac layout is not this report')

const claims = buildPdiClaimRows(claimSheetRows, 'Sitapura PV', 'output (58).csv')
assert(claims.rows.length === 3 && claims.skippedNoSr === 0 && claims.skippedNonPdi === 0, 'every PDI row kept')
const first = claims.rows[0].source_row_data
assert(first.claim_status === 'Accepted' && first.sr_status === 'Closed', 'statuses kept as in the file')
assert(first.sale_date === '' && first.serial_no === '', 'blank optional fields accepted')
assert(first.service_dealer_code === '3000840' && first.invoice_no === '700000001', 'identifiers kept as text')
assert(first.service_date === '08/12/26 13:24' && first.invoice_date === '28/11/26', 'source date text kept')
assert(first.vcm_comments === 'PDI Check sheet data not received in SAP ISAUTO, refer WI60514DZ.', 'quoted comment read')
assert(claims.rows[2].source_row_data.chassis_manu_year === '0', 'zero value kept')
assert(new Set(claims.rows.map((r) => r.source_row_hash)).size === 3, 'same chassis, different SR = different claims')
const again = buildPdiClaimRows(claimSheetRows, 'Sitapura PV', 'output (58) copy.csv')
assert(again.rows.map((r) => r.source_row_hash).join() === claims.rows.map((r) => r.source_row_hash).join(), 'stable SR key')
assert(
  buildPdiClaimRows([{ 'SR #': 'sr-mbtplt/jp1-2627-000001 ', 'Claim Status': 'Settled' }], 'Sitapura PV', 'x').rows[0]
    .source_row_hash === claims.rows[0].source_row_hash,
  'status change re-upload hits the same SR row',
)
const mixed = buildPdiClaimRows(
  [
    ...claimSheetRows,
    { ...claimSheetRows[0], 'Claim Status': 'Settled' },
    { ...claimSheetRows[0], 'SR #': '' },
    { ...claimSheetRows[0], 'SR #': 'SR-X-2627-000009', 'Service Type': '2' },
  ],
  'Sitapura PV',
  'f.csv',
)
assert(
  mixed.rows.length === 3 && mixed.duplicateInFile === 1 && mixed.skippedNoSr === 1 && mixed.skippedNonPdi === 1,
  'every row accounted for (kept / repeated / blank SR / not PDI)',
)
assert(mixed.rows[0].source_row_data.claim_status === 'Settled', 'last copy of an SR in a file wins')
for (const slot of ['Ajmer Road PV', 'Ajmer Road EV', 'Sitapura PV', 'Sitapura EV'] as const) {
  const code = slot.startsWith('Ajmer') ? '3001440' : slot === 'Sitapura EV' ? '500A840' : '3000840'
  const b = buildPdiClaimRows([{ ...claimSheetRows[0], 'Service Dealer Code': code }], slot, 'f.csv')
  assert(b.rows.length === 1 && b.rows[0].branch === slot && b.rows[0].portal === slot.slice(-2), `${slot} supported`)
}
const wrongBranch = buildPdiClaimRows(claimSheetRows, 'Sitapura EV', 'f.csv')
assert(wrongBranch.branchMismatch.length === 3 && wrongBranch.rows.length === 0, 'file in the wrong branch slot refused')

// Repeat-upload rule: filled values update, blanks never erase, identical upload changes nothing.
const stored = { ...first, sale_date: '30/11/26', claim_status: 'Accepted' }
const merged = mergePdiClaimRowData(stored, { ...first, claim_status: 'Settled' })
assert(merged.claim_status === 'Settled' && merged.sale_date === '30/11/26', 'update keeps stored value over a blank')
assert(pdiClaimRowUnchanged(first, mergePdiClaimRowData(first, first)), 'identical re-upload is unchanged')
assert(mergePdiClaimRowData(undefined, first) === first, 'new claim inserted as read')

// Dashboard: PDI claim type, SR as claim number, no job card, no invented amounts, service date as reporting date.
assert(
  classifyWorkflowClaim('PDI Claim', { id: 1, branch: 'Sitapura PV' } as never) === 'PDI',
  'PDI Claim Data classifies as PDI',
)
const dash = normalizeWorkflowRow(
  { id: 7, branch: 'Sitapura PV', location: 'Sitapura', portal: 'PV', created_at: '2026-12-12T11:00:00Z', source_file_name: 'f', ...first } as never,
  'PDI Claim',
  'warranty_pdi_claim_data',
  new Date('2026-12-12T12:00:00+05:30'),
)
assert(dash.dashboardType === 'PDI' && dash.claimNumber === 'SR-MbtPlt/JP1-2627-000001', 'SR # is the claim number')
assert(dash.jobCardNumber === 'row-7', 'no job card invented from the SR')
assert(dash.rawStatus === 'Accepted' && dash.srStatus === 'Closed', 'claim and SR status on the dashboard row')
assert(dash.claimedAmount === 0 && dash.settledAmount === 0, 'no amounts invented')
assert(dash.reportingPeriodYmd === '2026-12-08', `service date is the reporting date (${dash.reportingPeriodYmd})`)
assert(dash.branch !== '' && dash.portal === 'PV', 'branch and portal kept')

const base = {
  sourceId: 1,
  sourceCategory: '',
  branch: 'Sitapura',
  location: '',
  portal: 'PV',
  jobCardNumber: 'JC-MbtPlt-JP1-2627-000002',
} as unknown as WarrantyDashboardClaim
const deduped = dedupePdiClaimSources([
  { ...base, claimKey: 'wc', sourceTable: 'warranty_wc_data', dashboardType: 'PDI', jobCardNumber: 'row-7' },
  { ...base, claimKey: 'pdi', sourceTable: 'warranty_pdi_claim_data', dashboardType: 'PDI', jobCardNumber: 'row-7' },
  { ...base, claimKey: 'wc-other', sourceTable: 'warranty_wc_data', dashboardType: 'WARRANTY' },
])
assert(deduped.length === 3, 'PDI claim report rows never drop WC rows (no job card relationship)')

const sample = process.env.WARRANTY_PDI_OJC_SAMPLE
if (sample) {
  const wb = XLSX.read(readFileSync(sample))
  const sheets = wb.SheetNames.map((sheetName) => ({
    sheetName,
    rows: XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: null, raw: true }),
  }))
  const real = buildPdiOpenJobCardRows(sheets)
  console.log(
    `sample: read ${real.totalRows}, PDI rows ${real.rows.length}, non-PDI ${real.skippedNonPdi}, unresolved ${real.unresolvedBranch.length}, parse errors ${real.parseErrors.length}, by branch ${JSON.stringify(real.byBranch)}`,
  )
  assert(real.parseErrors.length === 0 && real.unresolvedBranch.length === 0, 'real OJC sample parses cleanly')
  const first = real.rows.find((r) => r.job_card_number === 'JC-MbtPlt-JP2-2526-003438')
  if (first) {
    // File cell: 16-09-2025 18:51:34 IST
    assert(first.created_date_time === '2025-09-16T13:21:34.000Z', `exact IST timestamp (${String(first.created_date_time)})`)
    assert(first.vehicle_sale_date === '2025-09-20', `sale date (${String(first.vehicle_sale_date)})`)
  }
}

console.log('warranty-pdi-import harness: OK')
