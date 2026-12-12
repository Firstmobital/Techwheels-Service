/**
 * WARRANTY-001 PDI import checks (PDI Open Job Cards + PDI Claim Data).
 * Run: npx tsx scripts/warranty-pdi-import.harness.ts
 * Optional: WARRANTY_PDI_OJC_SAMPLE=/path/to/OJC.xlsx also runs the builder over a real Tata OJC export.
 */
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import {
  buildPdiClaimRows,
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
  linkPdiSrClaimsToJobCards,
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

// PDI claim data: header gate, business-key hash, separate population.
assert(!validatePdiClaimHeaders(['Chassis No', 'Model', 'Date Of PDI']).ok, 'ePDI vehicle sheet is not claim data')
assert(validatePdiClaimHeaders(['Job Card No', 'Claim Status', 'Prowac No']).ok, 'claim headers accepted')
const claimRows = [
  { 'Job Card No': 'JC-MbtPlt-JP1-2627-000002', 'Claim Status': 'Submitted', 'Prowac No': 'PD123', 'Total Amount JC': '1500' },
  { 'Job Card No': 'JC-MbtPlt-JP1-2627-000002', 'Claim Status': 'Settled', 'Prowac No': 'PD123', 'Total Amount JC': '1500' },
]
const c1 = buildPdiClaimRows([claimRows[0]], 'Sitapura PV', 'a.xlsx')
const c2 = buildPdiClaimRows([claimRows[1]], 'Sitapura PV', 'b.xlsx')
assert(c1.rows[0].source_row_hash === c2.rows[0].source_row_hash, 'status change re-upload hits the same row (no double count)')
assert(buildPdiClaimRows(claimRows, 'Sitapura PV', 'c.xlsx').rows.length === 1, 'in-file duplicates collapse')
assert(buildPdiClaimRows(claimRows, 'Sitapura EV', 'c.xlsx').rows[0].portal === 'EV', 'portal from slot')
assert(
  classifyWorkflowClaim('PDI Claim', { id: 1, branch: 'Sitapura PV' } as never) === 'PDI',
  'PDI Claim Data classifies as PDI',
)

const base = {
  sourceId: 1,
  sourceCategory: '',
  branch: 'Sitapura',
  location: '',
  portal: 'PV',
  jobCardNumber: 'JC-MbtPlt-JP1-2627-000002',
} as unknown as WarrantyDashboardClaim
const deduped = dedupePdiClaimSources([
  { ...base, claimKey: 'wc', sourceTable: 'warranty_wc_data', dashboardType: 'PDI' },
  { ...base, claimKey: 'pdi', sourceTable: 'warranty_pdi_claim_data', dashboardType: 'PDI' },
  { ...base, claimKey: 'wc-other', sourceTable: 'warranty_wc_data', dashboardType: 'WARRANTY' },
])
assert(deduped.map((c) => c.claimKey).join(',') === 'pdi,wc-other', 'WC PDI duplicate of uploaded PDI claim dropped')

// SR claim status report layout (header row copied from a real Sitapura PV export; values synthetic).
const srRow = (sr: string, chassis: string, serviceType: string, status = 'Accepted') => ({
  'Claim Status': status,
  'Chassis Number': chassis,
  'Serial No': '',
  'Service Dealer Code': '3000840',
  'Chassis Type': 'MAT627',
  'SR #': sr,
  'Chassis Manu Mth': '6',
  'Chassis Manu Year': '31',
  'Chassis Serial': 'TLN860',
  'Selling Dealer Code': '3000840',
  Kms: '9',
  'Invoice No': '700000001',
  'Invoice Date': '28/11/26',
  'Service Date': '08/12/26 13:24',
  'Service Type': serviceType,
  'Sale Date': '',
  'VCM Comments': 'FSB FI Document 1600000001 posted.',
  'SR Status': 'Closed',
})
const srHeaders = Object.keys(srRow('', '', '4'))
const srCheck = validatePdiClaimHeaders(srHeaders)
assert(srCheck.ok && srCheck.layout === 'service_request', 'SR claim status report accepted as PDI claim data')
assert(!validatePdiClaimHeaders(['Claim Status', 'Kms']).ok, 'file with neither layout still rejected')
const srBuilt = buildPdiClaimRows(
  [
    srRow('SR-MbtPlt/JP1-2627-000001', 'MAT000000TXX00001', '4'),
    srRow('SR-MbtPlt/JP1-2627-000002', 'MAT000000TXX00002', '4'),
    srRow('SR-MbtPlt/JP1-2627-000002', 'MAT000000TXX00002', '4', 'Settled'),
    srRow('SR-MbtPlt/JP1-2627-000003', 'MAT000000TXX00003', '2'),
    srRow('', 'MAT000000TXX00004', '4'),
  ],
  'Sitapura PV',
  'output.csv',
)
assert(srBuilt.rows.length === 2, `SR layout rows kept (${srBuilt.rows.length})`)
assert(srBuilt.skippedNonPdi === 1, 'non-PDI service type skipped')
assert(srBuilt.skippedNoJobCard === 1, 'row without SR # skipped')
assert(srBuilt.duplicateInFile === 1, 'repeated SR counted once')
assert(srBuilt.rows.every((r) => r.source_row_hash.startsWith('pdi:sr:')), 'SR business hash')
assert(srBuilt.rows[1].source_row_data.claim_status === 'Settled', 'later copy of an SR wins')

const srClaim = { ...base, claimKey: 'sr', sourceTable: 'warranty_pdi_claim_data', dashboardType: 'PDI', jobCardNumber: 'SR-MbtPlt/JP1-2627-000001' } as WarrantyDashboardClaim
const linked = linkPdiSrClaimsToJobCards(
  [srClaim, { ...srClaim, claimKey: 'sr2', jobCardNumber: 'SR-MbtPlt/JP1-2627-000009' }],
  new Map([['JC-MBTPLT-JP1-2627-000555', 'SR-MBTPLT/JP1-2627-000001']]),
)
assert(linked[0].jobCardNumber === 'JC-MBTPLT-JP1-2627-000555', 'SR resolved to its DMS job card')
assert(linked[1].jobCardNumber === 'SR-MbtPlt/JP1-2627-000009', 'unknown SR left as is')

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
