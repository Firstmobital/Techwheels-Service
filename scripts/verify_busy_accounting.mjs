#!/usr/bin/env node
/**
 * BUSY accounting transformation checks.
 * Run: node --experimental-strip-types scripts/verify_busy_accounting.mjs
 */
import assert from 'node:assert/strict'
import { resolveBusyBranch, resolveDebtorGroup, BUSY_DEBTOR_GROUPS } from '../src/lib/busy/branch.ts'
import { existsSync, readFileSync } from 'node:fs'
import { isDateInInclusiveRange, dateRangeError, formatBusyBillDate, parsePartsInvoiceDate } from '../src/lib/busy/dates.ts'
import { busyVoucherSeries, invoiceMatchesPortalSeries } from '../src/lib/busy/eligibility.ts'
import { BUSY_INSURANCE_MASTER, matchBusyInsurance, readAuthoritativeGstin } from '../src/lib/busy/insuranceMaster.ts'
import { inclusiveFromNet, nearestWholeRupee, roundOffToNearestRupee } from '../src/lib/busy/money.ts'
import { classifyBusyInvoice, parseBodyshopPartyName, PDI_PARTY_NAME, resolvePartyName } from '../src/lib/busy/partyName.ts'
import {
  extractPartsAccountCode,
  mapPartsRows,
  parseSpreadsheetBuffer,
  PARTS_CRM_INVOICE_DATE,
  PARTS_CRM_INVOICE_NO,
  PARTS_CRM_JOB_CARD_NO,
  PARTS_CRM_NET_AMOUNT,
} from '../src/lib/busy/partsParser.ts'
import { buildBusyPartsSourceRowKey } from '../src/lib/busy/sourceRowKey.ts'
import {
  busyPartsInvoiceKey,
  partitionBusyPartsImport,
  toBusyPartsPersistRows,
} from '../src/lib/busy/partsPersist.ts'
import { evaluateBusyVoucherSourceAvailability, VOUCHER_SOURCE_WARNING } from '../src/lib/busy/sourceAvailability.ts'
import { buildBusyPartsSlotViews, enrichBusyPartsSourceStatusFromLines } from '../src/lib/busy/partsSource.ts'
import { transformBusyAccounting } from '../src/lib/busy/transform.ts'
import { formatSupabaseError } from '../src/lib/supabaseError.ts'
import { buildInvoiceVoucherWorkbook, buildPartyAccountWorkbook, busyXlsxWriteOptions, workbookHeaders, workbookDataRows } from '../src/lib/busy/xlsx.ts'
import * as XLSX from 'xlsx'
import { INVOICE_VOUCHER_HEADERS, PARTY_ACCOUNT_HEADERS } from '../src/lib/busy/types.ts'

let failed = 0
function test(name, fn) {
  try {
    fn()
    console.log(`PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL  ${name}`)
    console.error(error instanceof Error ? error.stack : error)
  }
}

const DEFAULT_LABOUR_INVOICE = 'IMBTAI2627000001'
const DEFAULT_LABOUR_DATE = '2026-09-01'

const partsForLabour = (overrides) => ({
  portal: 'PV',
  invoiceNumber: DEFAULT_LABOUR_INVOICE,
  invoiceDate: DEFAULT_LABOUR_DATE,
  taxAmount: null,
  gstIssue: null,
  sourceRowNumber: 2,
  ...overrides,
})

const labour = (overrides) => ({
  invoice_number: DEFAULT_LABOUR_INVOICE,
  invoice_date: DEFAULT_LABOUR_DATE,
  account: 'CASH',
  first_name: 'RAMESH',
  last_name: 'KUMAR',
  job_card_number: 'JC-1001',
  vehicle_registration_number: 'RJ14AB1234',
  sr_type: 'Paid Service',
  sr_assigned_to: 'SIT_3000840',
  final_labour_amount: 1180,
  invoice_status: 'Active',
  portal: 'PV',
  ...overrides,
})

test('Series derivation uses bill-no prefix only', () => {
  assert.equal(busyVoucherSeries('IMBTAI2627007762'), 'PV-S 26-27')
  assert.equal(busyVoucherSeries('imbtai2627007762'), 'PV-S 26-27')
  assert.equal(busyVoucherSeries('EMBTAI2627006634'), 'EV-S 26-27')
  assert.equal(busyVoucherSeries('embtai2627006634'), 'EV-S 26-27')
  assert.equal(busyVoucherSeries('XXXTAI2627000001'), '')
  assert.equal(busyVoucherSeries(''), '')
})

test('1. PV + IMBTAI => included', () => {
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.summary.eligible, 1)
  assert.equal(result.preview[0].status, 'ready')
  assertInvoiceVoucherContract(result)
  assert.equal(result.invoiceRows.length, 2)
})

test('2. PV + other prefix => excluded', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ invoice_number: 'XXXTAI2627000001' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.summary.eligible, 0)
  assert.equal(result.preview[0].status, 'excluded')
  assert.equal(result.preview[0].exclusionKind, 'series')
})

test('3. EV + EMBTAI => included', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ invoice_number: 'EMBTAI2627000001', portal: 'EV', sr_assigned_to: 'EV_500A840' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.summary.eligible, 1)
  assert.equal(invoiceMatchesPortalSeries('EMBTAI2627000001', 'EV'), true)
  assertInvoiceVoucherContract(result)
  assert.equal(result.invoiceRows.length, 2)
})

test('4. EV + other prefix => excluded', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ invoice_number: 'IMBTAI2627000001', portal: 'EV' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'excluded')
})

test('5-10. branch resolver', () => {
  assert.equal(resolveBusyBranch('PUM_3000840'), 'Tonk')
  assert.equal(resolveBusyBranch('EAA_500A840'), 'Tonk')
  assert.equal(resolveBusyBranch('GT_3000840'), 'Shahpura')
  assert.equal(resolveBusyBranch('EHS1_500A840'), 'Shahpura')
  assert.equal(resolveBusyBranch('BS_500A840'), 'Mansarovar')
  assert.equal(resolveBusyBranch('SIT_3000840'), 'Sitapura')
  assert.equal(resolveBusyBranch('anything-else'), 'Sitapura')
})

test('11. Normal Party Name generation', () => {
  const party = resolvePartyName({
    classification: 'Normal',
    firstName: 'RAMESH',
    lastName: 'KUMAR',
    account: 'CASH',
    branch: 'Sitapura',
    vehicleRegistrationNumber: 'RJ14AB1234',
  })
  assert.equal(party.partyName, 'RAMESH KUMAR-SITAPURA RJ14AB1234')
})

test('11b. Normal Party Name uses DMS account when first and last are missing', () => {
  const party = resolvePartyName({
    classification: 'Normal',
    firstName: null,
    lastName: null,
    account: 'LUCKY TOUR AND TRAVELS',
    branch: 'Sitapura',
    vehicleRegistrationNumber: 'RJ45CK1176',
  })
  assert.equal(party.partyName, 'LUCKY TOUR AND TRAVELS-SITAPURA RJ45CK1176')
  assert.equal(party.issue, null)
})

test('11c. Blank first and last name with Account stays Ready and is exported on Party Accounts', () => {
  const partyName = 'DRISTI CREATION-SITAPURA RJ60CK7805'
  const result = transformBusyAccounting({
    labourRows: [labour({
      invoice_number: 'EMBTAI2627006840',
      invoice_date: '2026-09-25',
      portal: 'EV',
      account: 'DRISTI CREATION',
      first_name: null,
      last_name: null,
      job_card_number: 'JC-MBTPLT-JP2-2627-006251',
      vehicle_registration_number: 'RJ60CK7805',
      sr_type: 'Running Repairs',
      sr_assigned_to: 'YS_500A840',
      final_labour_amount: 0,
      invoice_status: 'New',
    })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-30',
  })
  assert.equal(result.preview[0].status, 'ready')
  assert.equal(result.preview[0].issue, '')
  assert.equal(result.preview[0].partyName, partyName)
  assert.equal(result.summary.blocked, 0)
  assert.equal(result.summary.eligible, 1)
  assert.equal(result.partyRows.length, 1)
  assert.equal(result.partyRows[0]['Party Name'], partyName)
  assert.equal(result.partyRows[0].Group, 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(result.invoiceRows.every((row) => row['Party Name'] === partyName), true)
  const partySheet = workbookDataRows(buildPartyAccountWorkbook(result.partyRows))
  assert.deepEqual(workbookHeaders(buildPartyAccountWorkbook(result.partyRows)), [...PARTY_ACCOUNT_HEADERS])
  assert.equal(partySheet.length, 1)
  assert.equal(partySheet[0]['Party Name'], partyName)
  assert.equal(partySheet[0].Group, 'SERVICE CENTRE SITAPURA 2026-27')

  const stillBlocked = transformBusyAccounting({
    labourRows: [labour({
      invoice_number: 'EMBTAI2627006841',
      invoice_date: '2026-09-25',
      portal: 'EV',
      account: null,
      first_name: null,
      last_name: null,
      job_card_number: 'JC-NO-NAME',
      vehicle_registration_number: 'RJ60CK7805',
      sr_assigned_to: 'YS_500A840',
    })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-30',
  })
  assert.equal(stillBlocked.preview[0].status, 'blocked')
  assert.equal(stillBlocked.preview[0].issue, 'Missing Customer First Name')
  assert.equal(stillBlocked.partyRows.length, 0)
})

test('12. PDI => CASH AT SITAPURA', () => {
  assert.equal(classifyBusyInvoice('PDI', 'ICICI C/O X'), 'PDI')
  const party = resolvePartyName({
    classification: 'PDI',
    firstName: 'A',
    lastName: 'B',
    account: 'X',
    branch: 'Tonk',
    vehicleRegistrationNumber: 'RJ00AA0000',
  })
  assert.equal(party.partyName, PDI_PARTY_NAME)
})

test('13. Bodyshop C/O parsing', () => {
  assert.equal(
    parseBodyshopPartyName('ICICI LOMBARD GENERAL INSURANCE COMPANY LIMITED C/O RAMESH KUMAR'),
    'ICICI LOMBARD RAMESH KUMAR',
  )
})

test('14. 5% Parts conversion to GST-inclusive', () => {
  assert.equal(inclusiveFromNet(1000, 5), 1050)
  assert.equal(inclusiveFromNet(10.5, 5), 11.03)
})

test('15. 18% Parts conversion to GST-inclusive', () => {
  assert.equal(inclusiveFromNet(1000, 18), 1180)
})

function voucherGroups(invoiceRows) {
  const groups = new Map()
  for (const row of invoiceRows) {
    const key = row['bill no']
    const list = groups.get(key) ?? []
    list.push(row)
    groups.set(key, list)
  }
  return groups
}

function assertInvoiceVoucherContract(result) {
  const eligible = result.preview.filter((row) => row.status === 'ready' || row.status === 'warning')
  const groups = voucherGroups(result.invoiceRows)
  assert.equal(groups.size, eligible.length)
  for (const preview of eligible) {
    const rows = groups.get(preview.invoiceNumber)
    assert.ok(rows, `missing voucher rows for ${preview.invoiceNumber}`)
    const items = rows.map((row) => row['Item Name'])
    const parts5 = rows.filter((row) => row['Item Name'] === 'SPARE PARTS @5%')
    const parts18 = rows.filter((row) => row['Item Name'] === 'SPARE PARTS @18%')
    const labour = rows.filter((row) => row['Item Name'] === 'LABOUR CHARGES @18%')
    const roundOffItems = rows.filter((row) => /round/i.test(String(row['Item Name'])))
    assert.equal(parts18.length, 1)
    assert.equal(labour.length, 1)
    assert.equal(roundOffItems.length, 0)
    assert.equal(parts5.length, preview.hasParts5Line ? 1 : 0)
    const baseItems = preview.hasParts5Line
      ? ['SPARE PARTS @5%', 'SPARE PARTS @18%', 'LABOUR CHARGES @18%']
      : ['SPARE PARTS @18%', 'LABOUR CHARGES @18%']
    assert.deepEqual(items, baseItems)
    const expectedSeries = busyVoucherSeries(preview.invoiceNumber)
    for (const row of rows) {
      assert.equal(row['Bill date'], formatBusyBillDate(preview.invoiceDate))
      assert.equal(row['Bill date'], rows[0]['Bill date'])
      assert.equal(row['bill no'], preview.invoiceNumber)
      assert.equal(row['Party Name'], preview.partyName)
      assert.equal(row.naration, rows[0].naration)
      assert.equal(row.Series, expectedSeries)
      assert.equal(row.Series, rows[0].Series)
      assert.equal(row.Qty, 0)
      assert.equal(row.Price, 0)
    }
    assert.equal(parts18[0].Amount, preview.parts18)
    assert.equal(labour[0].Amount, preview.labour)
    if (preview.hasParts5Line) assert.equal(parts5[0].Amount, preview.parts5)
    const hosts = rows.filter((row) => row['Rounded Off (-)'] !== '' || row['Rounded Off (+)'] !== '')
    assert.equal(hosts.length, preview.roundOff === 0 ? 0 : 1)
    if (preview.roundOff > 0) {
      assert.equal(rows[0]['Rounded Off (+)'], preview.roundOff)
      assert.equal(rows[0]['Rounded Off (-)'], '')
    } else if (preview.roundOff < 0) {
      assert.equal(rows[0]['Rounded Off (-)'], Math.abs(preview.roundOff))
      assert.equal(rows[0]['Rounded Off (+)'], '')
    }
    const hostIndex = rows.findIndex((row) => row['Rounded Off (-)'] !== '' || row['Rounded Off (+)'] !== '')
    if (preview.roundOff !== 0) assert.equal(hostIndex, 0)
    for (const row of rows.slice(1)) {
      assert.equal(row['Rounded Off (-)'], '')
      assert.equal(row['Rounded Off (+)'], '')
    }
    const subtotalPaise = Math.round((preview.parts5 + preview.parts18 + preview.labour) * 100)
    const finalPaise = subtotalPaise + Math.round(preview.roundOff * 100)
    assert.equal(finalPaise % 100, 0)
  }
}

test('16. invoice with both 5% and 18% Parts produces separated accounting rows', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: 'JC-BOTH' })],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-BOTH', netAmount: 100, gstRate: 5, sourceRowNumber: 2 }),
      partsForLabour({ jobCardNumber: 'JC-BOTH', netAmount: 200, gstRate: 18, sourceRowNumber: 3 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  const items = result.invoiceRows.map((row) => row['Item Name'])
  assert.deepEqual(items, ['SPARE PARTS @5%', 'SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.equal(result.invoiceRows[0].Amount, 105)
  assert.equal(result.invoiceRows[1].Amount, 236)
  assert.equal(result.invoiceRows[0]['bill no'], 'IMBTAI2627000001')
})

test('17. no 5% source line does not create a 5% row', () => {
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-1001', netAmount: 200, gstRate: 18 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].hasParts5Line, false)
  assert.equal(result.invoiceRows.some((row) => row['Item Name'] === 'SPARE PARTS @5%'), false)
  assert.equal(result.invoiceRows.length, 2)
})

test('18. multiple Parts rows for same invoice aggregate correctly', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: 'JC-AGG', final_labour_amount: 0 })],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-AGG', netAmount: 100, gstRate: 5, sourceRowNumber: 2 }),
      partsForLabour({ jobCardNumber: 'JC-AGG', netAmount: 50, gstRate: 5, sourceRowNumber: 3 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].parts5, 157.5)
  assert.equal(result.invoiceRows.length, 3)
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%').Amount, 0)
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'LABOUR CHARGES @18%').Amount, 0)
})

test('19. mismatched Parts invoice number does not override Labour invoice', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: 'JC-MIS' })],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-MIS', invoiceNumber: 'PARTS-INV-9', netAmount: 100, gstRate: 18 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'blocked')
  assert.match(result.preview[0].issue, /none match Labour invoice/)
  assert.equal(result.preview[0].parts18, 0)
  assert.equal(result.summary.eligible, 0)
  assert.equal(result.invoiceRows.length, 0)
})

test('mandatory 18% Parts and Labour rows are retained at Amount 0', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ final_labour_amount: 0 })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.deepEqual(result.invoiceRows.map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.equal(result.invoiceRows[0].Amount, 0)
  assert.equal(result.invoiceRows[1].Amount, 0)
})

test('5% row is created from a genuine 5% line even when Amount is 0', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: 'JC-ZERO5' })],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-ZERO5', netAmount: 0, gstRate: 5 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].hasParts5Line, true)
  assert.equal(result.invoiceRows[0]['Item Name'], 'SPARE PARTS @5%')
  assert.equal(result.invoiceRows[0].Amount, 0)
})

test('20. unmatched Parts do not create independent invoice', () => {
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: [
      { portal: 'PV', jobCardNumber: 'JC-ORPHAN', invoiceNumber: 'X', netAmount: 999, taxAmount: null, gstRate: 18, gstIssue: null, sourceRowNumber: 2 },
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.unmatchedParts.length, 1)
  assert.equal(result.invoiceRows.every((row) => row.Amount !== 1178.82), true)
  assert.equal(result.summary.eligible, 1)
  assert.equal(result.invoiceRows.length, 2)
})

test('21-23. inclusive date filter', () => {
  assert.equal(isDateInInclusiveRange('2026-09-01', '2026-09-01', '2026-09-10'), true)
  assert.equal(isDateInInclusiveRange('2026-09-10', '2026-09-01', '2026-09-10'), true)
  assert.equal(isDateInInclusiveRange('2026-09-11', '2026-09-01', '2026-09-10'), false)
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', invoice_date: '2026-09-01' }),
      labour({ invoice_number: 'IMBTAI2', invoice_date: '2026-09-10', job_card_number: 'JC-2' }),
      labour({ invoice_number: 'IMBTAI3', invoice_date: '2026-08-31', job_card_number: 'JC-3' }),
    ],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.summary.eligible, 2)
  assert.equal(result.preview.filter((row) => row.exclusionKind === 'date').length, 1)
  assertInvoiceVoucherContract(result)
  assert.equal(result.invoiceRows.length, 4)
})

test('24. duplicate Party Names export once', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', job_card_number: 'JC-A' }),
      labour({ invoice_number: 'IMBTAI2', job_card_number: 'JC-B' }),
    ],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.partyRows.length, 1)
})

test('25. branch gets exact debtor group string', () => {
  assert.equal(resolveDebtorGroup('Shahpura'), 'SHAHPPURA DEBTORS')
  assert.equal(resolveDebtorGroup('Tonk'), 'TONK DEBTORS')
  assert.equal(resolveDebtorGroup('Mansarovar'), 'SERVICE CENTER DEBTORS -MAN SER')
  assert.equal(resolveDebtorGroup('Sitapura'), 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(BUSY_DEBTOR_GROUPS.Shahpura, 'SHAHPPURA DEBTORS')
})

test('26. unsupported GST classification surfaces exception', () => {
  const mapped = mapPartsRows([
    {
      Invoice_No: 'IMBTAI2627000001',
      Invoice_Date: '01/09/2026 05:30:00 AM',
      'Job Card_No': 'JC-1001',
      Net_Amount: '100',
      'Part #': 'P12',
      Quantity: '1',
      'CGST Classification': 'Output CGST @6%',
      'SGST Classification': 'Output SGST @6%',
    },
  ], 'PV')
  assert.equal(mapped.lines[0].gstRate, null)
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: mapped.lines,
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'blocked')
  assert.match(result.preview[0].issue, /unsupported GST/)
})

test('date range validation', () => {
  assert.equal(dateRangeError('', '2026-09-10'), 'From Date is required')
  assert.equal(dateRangeError('2026-09-10', '2026-09-01'), 'From Date must be on or before To Date')
})

test('workbook headers match BUSY contracts', () => {
  const invoiceWb = buildInvoiceVoucherWorkbook([{
    'Bill date': '01-09-2026',
    'bill no': 'IMBTAI1',
    'Party Name': 'RAMESH KUMAR-SITAPURA RJ14AB1234',
    'Item Name': 'LABOUR CHARGES @18%',
    Qty: 0,
    Price: 0,
    Amount: 1180,
    naration: 'RJ14AB1234',
    Series: 'PV-S 26-27',
  }])
  assert.deepEqual(workbookHeaders(invoiceWb), [...INVOICE_VOUCHER_HEADERS])
  assert.equal(workbookHeaders(invoiceWb).at(-3), 'Series')
  assert.equal(workbookHeaders(invoiceWb).at(-2), 'Rounded Off (-)')
  assert.equal(workbookHeaders(invoiceWb).at(-1), 'Rounded Off (+)')
  const invoiceRows = workbookDataRows(invoiceWb)
  assert.equal(invoiceRows[0]['bill no'], 'IMBTAI1')
  assert.equal(invoiceRows[0].Series, 'PV-S 26-27')
  assert.equal(invoiceRows[0].Qty, 0)
  assert.equal(invoiceRows[0].Price, 0)

  const partyWb = buildPartyAccountWorkbook([
    { 'Party Name': 'RAMESH KUMAR-SITAPURA RJ14AB1234', Group: 'SERVICE CENTRE SITAPURA 2026-27', GSTIN: '' },
  ])
  assert.deepEqual(workbookHeaders(partyWb), [...PARTY_ACCOUNT_HEADERS])
  assert.equal(busyXlsxWriteOptions(partyWb), undefined)
})

test('invoice Series cells serialize as shared strings without number-stored-as-text', () => {
  const invoiceWb = buildInvoiceVoucherWorkbook([
    {
      'Bill date': '22-09-2026',
      'bill no': 'IMBTAI2627007807',
      'Party Name': 'MADHU JONWAL-SITAPURA RJ45CX0023',
      'Item Name': 'LABOUR CHARGES @18%',
      Qty: 0,
      Price: 0,
      Amount: 1180,
      naration: 'RJ45CX0023',
      Series: 'PV-S 26-27',
    },
    {
      'Bill date': '22-09-2026',
      'bill no': 'EMBTAI2627006668',
      'Party Name': 'RAMSWAROOP YADAV-SITAPURA RJ60CM4009',
      'Item Name': 'SPARE PARTS @18%',
      Qty: 0,
      Price: 0,
      Amount: 0,
      naration: 'RJ60CM4009',
      Series: 'EV-S 26-27',
    },
  ])
  const legacy = XLSX.write(invoiceWb, { bookType: 'xlsx', type: 'buffer' }).toString('latin1')
  const corrected = XLSX.write(invoiceWb, { ...busyXlsxWriteOptions(invoiceWb), type: 'buffer' }).toString('latin1')
  assert.match(legacy, /t="str"><v>PV-S 26-27<\/v>/)
  assert.match(legacy, /t="str"><v>EV-S 26-27<\/v>/)
  assert.match(legacy, /numberStoredAsText="1"/)
  assert.doesNotMatch(corrected, /t="str"/)
  assert.match(corrected, /<t>PV-S 26-27<\/t>/)
  assert.match(corrected, /<t>EV-S 26-27<\/t>/)
  assert.match(corrected, /t="s"/)
  assert.doesNotMatch(corrected, /numberStoredAsText/)
  const reread = XLSX.read(Buffer.from(corrected, 'latin1'), { type: 'buffer' })
  const rows = XLSX.utils.sheet_to_json(reread.Sheets.Invoice, { defval: '', raw: true })
  assert.deepEqual(rows.map((row) => row.Series), ['PV-S 26-27', 'EV-S 26-27'])
  assert.deepEqual(rows.map((row) => row['bill no']), ['IMBTAI2627007807', 'EMBTAI2627006668'])
})

test('Labour amount is used GST-inclusive without * 1.18', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ final_labour_amount: 1180 })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].labour, 1180)
  const labourRow = result.invoiceRows.find((row) => row['Item Name'] === 'LABOUR CHARGES @18%')
  assert.equal(labourRow.Amount, 1180)
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%').Amount, 0)
})

test('eligible invoices do not always emit 3 voucher rows', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', job_card_number: 'JC-A' }),
      labour({ invoice_number: 'IMBTAI2', job_card_number: 'JC-B' }),
    ],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-A', invoiceNumber: 'IMBTAI1', netAmount: 100, gstRate: 5 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.summary.eligible, 2)
  assert.notEqual(result.invoiceRows.length, result.summary.eligible * 3)
  assert.equal(result.invoiceRows.length, 5)
  const byBill = voucherGroups(result.invoiceRows)
  assert.deepEqual(byBill.get('IMBTAI1').map((row) => row['Item Name']), ['SPARE PARTS @5%', 'SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.deepEqual(byBill.get('IMBTAI2').map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
})

test('workbook round-trip keeps per-invoice voucher shape', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', job_card_number: 'JC-A', final_labour_amount: 0 }),
      labour({ invoice_number: 'IMBTAI2', job_card_number: 'JC-B' }),
    ],
    partsLines: [
      partsForLabour({ jobCardNumber: 'JC-A', invoiceNumber: 'IMBTAI1', netAmount: 100, gstRate: 5 }),
      partsForLabour({ jobCardNumber: 'JC-B', invoiceNumber: 'IMBTAI2', netAmount: 200, gstRate: 18, sourceRowNumber: 3 }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  const workbook = buildInvoiceVoucherWorkbook(result.invoiceRows)
  const workbookRows = workbookDataRows(workbook)
  assert.equal(workbookRows.length, 5)
  const groups = voucherGroups(workbookRows)
  const with5 = groups.get('IMBTAI1')
  const without5 = groups.get('IMBTAI2')
  assert.deepEqual(with5.map((row) => row['Item Name']), ['SPARE PARTS @5%', 'SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.deepEqual(without5.map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  for (const row of workbookRows) {
    assert.equal(row['Bill date'], '01-09-2026')
    assert.equal(row.Series, 'PV-S 26-27')
    assert.equal(row.Qty, 0)
    assert.equal(row.Price, 0)
  }
  assert.equal(with5[0].Amount, 105)
  assert.equal(with5[1].Amount, 0)
  assert.equal(with5[2].Amount, 0)
  assert.equal(without5[0].Amount, 236)
  assert.equal(without5[1].Amount, 1180)
  assert.equal(with5.every((row) => row['Party Name'] === with5[0]['Party Name']), true)
  assert.equal(with5.every((row) => row.naration === with5[0].naration), true)
})

test('parsed GST % 5 source line creates the 5% voucher row', () => {
  const mapped = mapPartsRows([
    {
      Invoice_No: 'IMBTAI2627000001',
      Invoice_Date: '01/09/2026 05:30:00 AM',
      'Job Card_No': 'JC-1001',
      Net_Amount: '100',
      'Part #': 'P5',
      Quantity: '1',
      'CGST Classification': 'Output CGST @2.5%',
      'SGST Classification': 'Output SGST @2.5%',
    },
  ], 'PV')
  assert.equal(mapped.lines[0].gstRate, 5)
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: mapped.lines,
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].hasParts5Line, true)
  assert.equal(result.invoiceRows[0]['Item Name'], 'SPARE PARTS @5%')
})

test('Parts CRM Invoice_No and Invoice_Date are mapped and persisted as evidence', () => {
  const mapped = mapPartsRows([
    {
      Invoice_No: 'PARTS-INV-9',
      Invoice_Date: '08/09/2026 05:30:00 AM',
      'Job Card_No': 'JC-1001',
      Net_Amount: '200',
      'Part #': '541288506307',
      Quantity: '1',
      'CGST Classification': 'Output CGST @9%',
      'SGST Classification': 'Output SGST @9%',
      'Tax Amount': '36',
    },
  ], 'PV', 'Parts - PV.csv')
  assert.equal(mapped.errors.length, 0)
  assert.equal(mapped.lines[0].invoiceNumber, 'PARTS-INV-9')
  assert.equal(mapped.lines[0].invoiceDate, '2026-09-08')
  assert.equal(parsePartsInvoiceDate('08/09/2026 05:30:00 AM'), '2026-09-08')
  const persistRows = toBusyPartsPersistRows(mapped.lines, 'PV', 'Parts - PV.csv')
  assert.equal(persistRows.length, 1)
  assert.equal(persistRows[0].invoice_no, 'PARTS-INV-9')
  assert.equal(persistRows[0].invoice_date, '2026-09-08')
  assert.equal(persistRows[0].job_card_no, 'JC-1001')
  assert.equal(persistRows[0].gst_rate, 18)
  assert.equal(persistRows[0].net_amount, 200)
  assert.ok(persistRows[0].source_row_key)
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: mapped.lines,
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'blocked')
  assert.match(result.preview[0].issue, /none match Labour invoice IMBTAI2627000001 dated 2026-09-01/)
  assert.equal(result.invoiceRows.length, 0)
  assert.equal(result.unmatchedParts.length, 1)
})

test('re-upload of the same Parts content keeps the same source_row_key', () => {
  const row = {
    Invoice_No: 'IMBTAI2627007262',
    Invoice_Date: '08/09/2026 05:30:00 AM',
    'Job Card_No': 'JC-MbtPlt-JP1-2627-005977',
    Net_Amount: '4,933.050850000',
    'Part #': '541288506307',
    Quantity: '1',
    'CGST Classification': 'Output CGST @9%',
    'SGST Classification': 'Output SGST @9%',
    'Tax Amount': '887.949140000',
  }
  const first = mapPartsRows([row], 'PV', 'Parts - PV.csv')
  const second = mapPartsRows([row], 'PV', 'Parts - PV (1).csv')
  assert.equal(first.lines[0].sourceRowKey, second.lines[0].sourceRowKey)
  assert.equal(
    first.lines[0].sourceRowKey,
    buildBusyPartsSourceRowKey({
      sourceType: 'PV',
      jobCardNo: 'JC-MbtPlt-JP1-2627-005977',
      invoiceNo: 'IMBTAI2627007262',
      invoiceDate: '2026-09-08',
      gstRate: 18,
      netAmount: 4933.05085,
      partNo: '541288506307',
      quantity: '1',
    }),
  )
  const persistFirst = toBusyPartsPersistRows(first.lines, 'PV', 'Parts - PV.csv')
  const persistSecond = toBusyPartsPersistRows(second.lines, 'PV', 'Parts - PV (1).csv')
  assert.equal(persistFirst[0].source_row_key, persistSecond[0].source_row_key)
  assert.notEqual(persistFirst[0].source_file_name, persistSecond[0].source_file_name)
})

test('PDI debtor group is Sitapura even when Labour branch is Tonk', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ sr_type: 'PDI', sr_assigned_to: 'PUM_3000840' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].partyName, PDI_PARTY_NAME)
  assert.equal(result.preview[0].debtorGroup, 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(result.preview[0].branch, 'Tonk')
  assertInvoiceVoucherContract(result)
  assert.equal(result.invoiceRows.every((row) => row.naration === PDI_PARTY_NAME), true)
})

test('practical CRM Parts PV/EV files map Invoice_No and Invoice_Date', () => {
  const files = [
    { path: '/Users/apple/Downloads/Parts - PV.csv', portal: 'PV' },
    { path: '/Users/apple/Downloads/Parts - EV.csv', portal: 'EV' },
  ]
  let inspected = 0
  for (const file of files) {
    if (!existsSync(file.path)) continue
    inspected += 1
    const buffer = readFileSync(file.path)
    const rows = parseSpreadsheetBuffer(buffer, file.path)
    assert.ok(rows.length > 0, `${file.path} has no data rows`)
    const headers = Object.keys(rows[0])
    assert.ok(headers.includes(PARTS_CRM_INVOICE_NO), `${file.path} missing ${PARTS_CRM_INVOICE_NO}`)
    assert.ok(headers.includes(PARTS_CRM_INVOICE_DATE), `${file.path} missing ${PARTS_CRM_INVOICE_DATE}`)
    assert.ok(headers.includes(PARTS_CRM_JOB_CARD_NO), `${file.path} missing ${PARTS_CRM_JOB_CARD_NO}`)
    assert.ok(headers.includes(PARTS_CRM_NET_AMOUNT), `${file.path} missing ${PARTS_CRM_NET_AMOUNT}`)
    const mapped = mapPartsRows(rows, file.portal, file.path.split('/').pop())
    assert.equal(mapped.errors.length, 0)
    assert.ok(mapped.lines.length > 0)
    assert.equal(mapped.lines.every((line) => Boolean(line.invoiceNumber)), true)
    assert.equal(mapped.lines.every((line) => Boolean(line.invoiceDate)), true)
    const first = toBusyPartsPersistRows(mapped.lines, file.portal, file.path.split('/').pop())
    const second = toBusyPartsPersistRows(mapped.lines, file.portal, 're-upload.csv')
    assert.equal(first.length, second.length)
    assert.deepEqual(first.map((row) => row.source_row_key), second.map((row) => row.source_row_key))
    const with5 = mapped.lines.filter((line) => line.gstRate === 5).length
    const with18 = mapped.lines.filter((line) => line.gstRate === 18).length
    console.log(`  ${file.portal}: ${mapped.lines.length} persistable lines, 5%=${with5}, 18%=${with18}, skipped=${mapped.skippedIncomplete}`)
  }
  if (inspected === 0) {
    console.log('  skipped: CRM Parts files were not on disk')
  }
})

function persistLine(overrides) {
  const invoiceNo = overrides.invoice_no ?? 'IMBTAI001'
  const invoiceDate = overrides.invoice_date ?? '2026-09-10'
  const sourceType = overrides.source_type ?? 'PV'
  const partNo = overrides.part_no ?? 'PART-A'
  const netAmount = overrides.net_amount ?? 100
  const gstRate = overrides.gst_rate ?? 18
  const jobCardNo = overrides.job_card_no ?? 'JC-1'
  return {
    source_type: sourceType,
    job_card_no: jobCardNo,
    invoice_no: invoiceNo,
    invoice_date: invoiceDate,
    gst_rate: gstRate,
    net_amount: netAmount,
    source_row_key: buildBusyPartsSourceRowKey({
      sourceType,
      jobCardNo,
      invoiceNo,
      invoiceDate,
      gstRate,
      netAmount,
      partNo,
      quantity: overrides.quantity ?? '1',
    }),
    source_file_name: overrides.source_file_name ?? 'parts.csv',
  }
}

function createPartsStore() {
  const rows = []
  function existingKeys() {
    return rows.map((row) => busyPartsInvoiceKey(row.source_type, row.invoice_no, row.invoice_date))
  }
  function importRows(incoming) {
    const result = partitionBusyPartsImport(existingKeys(), incoming)
    rows.push(...result.newRows)
    return result
  }
  function snapshot() {
    return {
      totalRows: rows.length,
      pvInvoices: new Set(rows.filter((row) => row.source_type === 'PV').map((row) => busyPartsInvoiceKey(row.source_type, row.invoice_no, row.invoice_date))).size,
      evInvoices: new Set(rows.filter((row) => row.source_type === 'EV').map((row) => busyPartsInvoiceKey(row.source_type, row.invoice_no, row.invoice_date))).size,
      invoices: [...new Set(rows.map((row) => busyPartsInvoiceKey(row.source_type, row.invoice_no, row.invoice_date)))],
      rows: rows.map((row) => ({ ...row })),
    }
  }
  return { importRows, snapshot }
}

test('Test A — first upload stores every line of one invoice', () => {
  const store = createPartsStore()
  const incoming = [
    persistLine({ part_no: 'PART-A', net_amount: 100, gst_rate: 18 }),
    persistLine({ part_no: 'PART-B', net_amount: 250, gst_rate: 18 }),
    persistLine({ part_no: 'PART-C', net_amount: 500, gst_rate: 5 }),
  ]
  const result = store.importRows(incoming)
  assert.equal(result.newInvoices, 1)
  assert.equal(result.newRows.length, 3)
  assert.equal(result.skippedInvoices, 0)
  assert.equal(store.snapshot().totalRows, 3)
})

test('Test B — same file again inserts nothing', () => {
  const store = createPartsStore()
  const incoming = [
    persistLine({ part_no: 'PART-A', net_amount: 100 }),
    persistLine({ part_no: 'PART-B', net_amount: 250 }),
    persistLine({ part_no: 'PART-C', net_amount: 500, gst_rate: 5 }),
  ]
  store.importRows(incoming)
  const before = store.snapshot()
  const result = store.importRows(incoming)
  const after = store.snapshot()
  assert.equal(result.newInvoices, 0)
  assert.equal(result.newRows.length, 0)
  assert.equal(result.skippedInvoices, 1)
  assert.equal(result.skippedRows.length, 3)
  assert.equal(after.totalRows, before.totalRows)
  assert.deepEqual(after.rows.map((row) => row.source_row_key), before.rows.map((row) => row.source_row_key))
})

test('Test C — overlapping file skips B, inserts C, keeps A', () => {
  const store = createPartsStore()
  const invoiceA = Array.from({ length: 5 }, (_, index) => persistLine({ invoice_no: 'INV-A', part_no: `A-${index}`, net_amount: 10 + index }))
  const invoiceB = Array.from({ length: 7 }, (_, index) => persistLine({ invoice_no: 'INV-B', part_no: `B-${index}`, net_amount: 20 + index }))
  const invoiceC = Array.from({ length: 4 }, (_, index) => persistLine({ invoice_no: 'INV-C', part_no: `C-${index}`, net_amount: 30 + index }))
  store.importRows([...invoiceA, ...invoiceB])
  const result = store.importRows([...invoiceB, ...invoiceC])
  const after = store.snapshot()
  assert.equal(result.skippedInvoices, 1)
  assert.equal(result.skippedRows.length, 7)
  assert.equal(result.newInvoices, 1)
  assert.equal(result.newRows.length, 4)
  assert.equal(after.totalRows, 16)
  assert.equal(after.rows.filter((row) => row.invoice_no === 'INV-A').length, 5)
  assert.equal(after.rows.filter((row) => row.invoice_no === 'INV-B').length, 7)
  assert.equal(after.rows.filter((row) => row.invoice_no === 'INV-C').length, 4)
})

test('Test D — September remains after October upload', () => {
  const store = createPartsStore()
  const september = [
    persistLine({ invoice_no: 'INV-SEP-1', invoice_date: '2026-09-10', part_no: 'S1' }),
    persistLine({ invoice_no: 'INV-SEP-1', invoice_date: '2026-09-10', part_no: 'S2' }),
    persistLine({ invoice_no: 'INV-SEP-2', invoice_date: '2026-09-11', part_no: 'S3' }),
  ]
  const october = [
    persistLine({ invoice_no: 'INV-OCT-1', invoice_date: '2026-10-01', part_no: 'O1' }),
    persistLine({ invoice_no: 'INV-OCT-1', invoice_date: '2026-10-01', part_no: 'O2' }),
  ]
  store.importRows(september)
  const result = store.importRows(october)
  const after = store.snapshot()
  assert.equal(result.newInvoices, 1)
  assert.equal(result.newRows.length, 2)
  assert.equal(result.skippedInvoices, 0)
  assert.equal(after.totalRows, 5)
  assert.equal(after.rows.filter((row) => row.invoice_date.startsWith('2026-09')).length, 3)
  assert.equal(after.rows.filter((row) => row.invoice_date.startsWith('2026-10')).length, 2)
})

test('Test E — PV upload does not replace EV', () => {
  const store = createPartsStore()
  const evRows = [
    persistLine({ source_type: 'EV', invoice_no: 'EMBTAI001', part_no: 'E1' }),
    persistLine({ source_type: 'EV', invoice_no: 'EMBTAI001', part_no: 'E2' }),
  ]
  const pvRows = [
    persistLine({ source_type: 'PV', invoice_no: 'IMBTAI001', part_no: 'P1' }),
    persistLine({ source_type: 'PV', invoice_no: 'IMBTAI001', part_no: 'P2' }),
    persistLine({ source_type: 'PV', invoice_no: 'IMBTAI001', part_no: 'P3' }),
  ]
  store.importRows(evRows)
  const afterEv = store.snapshot()
  const pvResult = store.importRows(pvRows)
  const afterPv = store.snapshot()
  assert.equal(pvResult.newInvoices, 1)
  assert.equal(pvResult.skippedInvoices, 0)
  assert.equal(afterPv.evInvoices, afterEv.evInvoices)
  assert.equal(afterPv.rows.filter((row) => row.source_type === 'EV').length, 2)
  assert.equal(afterPv.rows.filter((row) => row.source_type === 'PV').length, 3)
  const evAgain = store.importRows(evRows)
  const afterEvAgain = store.snapshot()
  assert.equal(evAgain.newInvoices, 0)
  assert.equal(evAgain.skippedInvoices, 1)
  assert.equal(afterEvAgain.totalRows, afterPv.totalRows)
  assert.equal(afterEvAgain.pvInvoices, 1)
  assert.equal(afterEvAgain.evInvoices, 1)
})

test('duplicate detection is invoice-level, not row-level unique on invoice_no+invoice_date', () => {
  const key = busyPartsInvoiceKey('PV', 'IMBTAI2627001234', '2026-09-10')
  assert.equal(key, 'PV|IMBTAI2627001234|2026-09-10')
  const store = createPartsStore()
  const first = [
    persistLine({ invoice_no: 'IMBTAI2627001234', invoice_date: '2026-09-10', part_no: 'A', net_amount: 100 }),
    persistLine({ invoice_no: 'IMBTAI2627001234', invoice_date: '2026-09-10', part_no: 'B', net_amount: 250 }),
  ]
  store.importRows(first)
  const extraLineSameInvoice = persistLine({ invoice_no: 'IMBTAI2627001234', invoice_date: '2026-09-10', part_no: 'C', net_amount: 500, gst_rate: 5 })
  const skipped = store.importRows([extraLineSameInvoice])
  assert.equal(skipped.newInvoices, 0)
  assert.equal(skipped.skippedInvoices, 1)
  assert.equal(skipped.skippedRows.length, 1)
  assert.equal(store.snapshot().totalRows, 2)
})

test('practical CRM Parts re-upload does not increase invoice or row counts', () => {
  const files = [
    { path: '/Users/apple/Downloads/Parts - PV.csv', portal: 'PV' },
    { path: '/Users/apple/Downloads/Parts - EV.csv', portal: 'EV' },
  ]
  const store = createPartsStore()
  let inspected = 0
  for (const file of files) {
    if (!existsSync(file.path)) continue
    inspected += 1
    const rows = parseSpreadsheetBuffer(readFileSync(file.path), file.path)
    const mapped = mapPartsRows(rows, file.portal, file.path.split('/').pop())
    const persistRows = toBusyPartsPersistRows(mapped.lines, file.portal, file.path.split('/').pop())
    const first = store.importRows(persistRows)
    const before = store.snapshot()
    const second = store.importRows(persistRows)
    const after = store.snapshot()
    assert.equal(second.newInvoices, 0)
    assert.equal(second.newRows.length, 0)
    assert.equal(second.skippedInvoices, first.newInvoices)
    assert.equal(second.skippedRows.length, first.newRows.length)
    assert.equal(after.totalRows, before.totalRows)
    assert.equal(after.pvInvoices, before.pvInvoices)
    assert.equal(after.evInvoices, before.evInvoices)
    console.log(`  ${file.portal} first upload: new invoices=${first.newInvoices}, new rows=${first.newRows.length}`)
    console.log(`  ${file.portal} re-upload: new invoices=${second.newInvoices}, skipped invoices=${second.skippedInvoices}, skipped rows=${second.skippedRows.length}, store rows=${after.totalRows}`)
  }
  if (inspected === 0) {
    console.log('  skipped: CRM Parts files were not on disk')
  } else {
    const beforeNew = store.snapshot()
    const newInvoice = [
      persistLine({ source_type: 'PV', invoice_no: 'IMBTAI-NEW-ONLY', invoice_date: '2026-10-31', part_no: 'N1', net_amount: 11 }),
      persistLine({ source_type: 'PV', invoice_no: 'IMBTAI-NEW-ONLY', invoice_date: '2026-10-31', part_no: 'N2', net_amount: 22 }),
    ]
    const added = store.importRows(newInvoice)
    const afterNew = store.snapshot()
    assert.equal(added.newInvoices, 1)
    assert.equal(added.newRows.length, 2)
    assert.equal(afterNew.totalRows, beforeNew.totalRows + 2)
    assert.equal(afterNew.pvInvoices, beforeNew.pvInvoices + 1)
    assert.equal(afterNew.evInvoices, beforeNew.evInvoices)
    console.log(`  after genuine new invoice: rows ${beforeNew.totalRows} -> ${afterNew.totalRows}, PV invoices ${beforeNew.pvInvoices} -> ${afterNew.pvInvoices}, EV invoices ${beforeNew.evInvoices} -> ${afterNew.evInvoices}`)
  }
})

test('normal customer uses branch debtor group and blank GSTIN when source has none', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ sr_assigned_to: 'PUM_3000840' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].classification, 'Normal')
  assert.equal(result.preview[0].partyName, 'RAMESH KUMAR-TONK RJ14AB1234')
  assert.equal(result.preview[0].debtorGroup, 'TONK DEBTORS')
  assert.equal(result.preview[0].gstin, '')
  assert.equal(result.partyRows[0].Group, 'TONK DEBTORS')
  assert.equal(result.partyRows[0].GSTIN, '')
})

test('normal customer GSTIN is included only when authoritative source GSTIN exists', () => {
  const withGstin = transformBusyAccounting({
    labourRows: [labour({ gstin: '08ABCDE1234F1Z5' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(withGstin.preview[0].gstin, '08ABCDE1234F1Z5')
  assert.equal(withGstin.partyRows[0].GSTIN, '08ABCDE1234F1Z5')

  const inventedRejected = transformBusyAccounting({
    labourRows: [labour({ gstin: 'NOT-A-GSTIN' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(inventedRejected.preview[0].gstin, '')
  assert.equal(readAuthoritativeGstin('NOT-A-GSTIN'), '')
  assert.equal(readAuthoritativeGstin(''), '')
})

test('PDI remains CASH AT SITAPURA with Sitapura group and blank GSTIN', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ sr_type: 'PDI', sr_assigned_to: 'PUM_3000840' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].partyName, PDI_PARTY_NAME)
  assert.equal(result.preview[0].debtorGroup, 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(result.preview[0].gstin, '')
  assert.equal(result.partyRows[0]['Party Name'], PDI_PARTY_NAME)
  assert.equal(result.partyRows[0].GSTIN, '')
})

test('Bodyshop ICICI maps Party Name, BUSY Group, and GSTIN from insurance master', () => {
  const account = 'ICICI LOMBARD GENERAL INSURANCE COMPANY LIMITED C/O PREM CHAND KUMAWAT'
  const mapped = matchBusyInsurance(account)
  assert.equal(mapped.match?.busyGroup, 'ICICI LOMBARD')
  assert.equal(mapped.match?.gstin, '08AAACI7904G1ZN')

  const result = transformBusyAccounting({
    labourRows: [labour({
      account,
      sr_type: 'Accidental Repair',
      first_name: 'PREM',
      last_name: 'KUMAWAT',
    })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'ready')
  assert.equal(result.preview[0].classification, 'Bodyshop')
  assert.equal(result.preview[0].partyName, 'ICICI LOMBARD PREM CHAND KUMAWAT')
  assert.equal(result.preview[0].debtorGroup, 'ICICI LOMBARD')
  assert.equal(result.preview[0].gstin, '08AAACI7904G1ZN')
  assert.notEqual(result.preview[0].debtorGroup, 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(result.partyRows[0].Group, 'ICICI LOMBARD')
  assert.equal(result.partyRows[0].GSTIN, '08AAACI7904G1ZN')
})

test('additional Bodyshop insurers map from INSU.DATA without changing C/O Party Name', () => {
  const cases = [
    {
      account: 'HDFC ERGO GENERAL INSURANCE COMPANY C/O MANOJ KUMAR JAIN',
      party: 'HDFC ERGO MANOJ KUMAR JAIN',
      group: 'HDFC ERGO GIC LTD',
      gstin: '08AABCL5045N1Z8',
    },
    {
      account: 'THE ORIENTAL INSURANCE COMPANY LIMITED C/O ROBIN PRAKASH',
      party: 'THE ORIENTAL ROBIN PRAKASH',
      group: 'ORIENTAL INSURANCE COMPANY',
      gstin: '08AAACT0627R3ZX',
    },
    {
      account: 'TATA AIG GENERAL INSURANCE COMPANY LIMITED C/O KUNAL KHADOLIYA',
      party: 'TATA AIG KUNAL KHADOLIYA',
      group: 'TATA AIG',
      gstin: '08AABCT3518Q1ZW',
    },
  ]
  for (const item of cases) {
    const result = transformBusyAccounting({
      labourRows: [labour({ account: item.account, sr_type: 'Accidental Repair' })],
      partsLines: [],
      fromDate: '2026-09-01',
      toDate: '2026-09-10',
    })
    assert.equal(result.preview[0].partyName, item.party, item.account)
    assert.equal(result.preview[0].debtorGroup, item.group, item.account)
    assert.equal(result.preview[0].gstin, item.gstin, item.account)
    assert.equal(result.summary.unmappedBodyshop, 0)
  }
})

test('unmapped Bodyshop insurer is surfaced and blocked from Party/voucher export', () => {
  const account = 'MAGMA GENERAL INSURANCE COMPANY LIMITED C/O PRAJAPATI DIPAKKUMAR MAGANBHAI'
  const result = transformBusyAccounting({
    labourRows: [labour({ account, sr_type: 'Accidental Repair' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'blocked')
  assert.match(result.preview[0].issue, /Unmapped Bodyshop insurance company/)
  assert.equal(result.preview[0].debtorGroup, '')
  assert.equal(result.preview[0].gstin, '')
  assert.notEqual(result.preview[0].debtorGroup, 'SERVICE CENTRE SITAPURA 2026-27')
  assert.equal(result.summary.eligible, 0)
  assert.equal(result.summary.unmappedBodyshop, 1)
  assert.equal(result.partyRows.length, 0)
  assert.equal(result.invoiceRows.length, 0)
})

test('Bodyshop Group of Account can be added through the insurance master without changing the seed', () => {
  const account = 'MAGMA GENERAL INSURANCE COMPANY LIMITED C/O PRAJAPATI DIPAKKUMAR MAGANBHAI'
  const extra = [
    ...BUSY_INSURANCE_MASTER,
    {
      companyName: 'MAGMA GENERAL INSURANCE COMPANY LIMITED',
      gstin: '08AABCM1234A1Z1',
      busyGroup: 'MAGMA HDI',
    },
  ]
  const result = transformBusyAccounting({
    labourRows: [labour({ account, sr_type: 'Accidental Repair' })],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
    insuranceMaster: extra,
  })
  assert.equal(result.preview[0].status, 'ready')
  assert.equal(result.preview[0].debtorGroup, 'MAGMA HDI')
  assert.equal(result.preview[0].gstin, '08AABCM1234A1Z1')
  assert.equal(result.partyRows[0].Group, 'MAGMA HDI')
  assert.equal(result.summary.unmappedBodyshop, 0)
})

test('duplicate Party Names still export once after GSTIN addition', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', job_card_number: 'JC-A', gstin: '08ABCDE1234F1Z5' }),
      labour({ invoice_number: 'IMBTAI2', job_card_number: 'JC-B', gstin: '08ABCDE1234F1Z5' }),
    ],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.partyRows.length, 1)
  assert.deepEqual(Object.keys(result.partyRows[0]), ['Party Name', 'Group', 'GSTIN'])
})

test('round off uses nearest whole rupee and existing half-up paise convention', () => {
  assert.equal(roundOffToNearestRupee(10823.55), 0.45)
  assert.equal(roundOffToNearestRupee(9003.20), -0.20)
  assert.equal(roundOffToNearestRupee(2719.90), 0.10)
  assert.equal(roundOffToNearestRupee(3090.42), -0.42)
  assert.equal(roundOffToNearestRupee(1180), 0)
  assert.equal(roundOffToNearestRupee(10.50), 0.50)
  assert.equal(roundOffToNearestRupee(11.50), 0.50)
  assert.equal(nearestWholeRupee(10.50), 11)
  assert.equal(nearestWholeRupee(11.50), 12)
  assert.equal(String(roundOffToNearestRupee(10823.55)), '0.45')
})

test('Series is derived from bill no and repeated on every voucher row including Round Off', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({
        invoice_number: 'IMBTAI2627007762',
        job_card_number: 'JC-PV-SERIES',
        final_labour_amount: 10823.55,
      }),
      labour({
        invoice_number: 'EMBTAI2627006634',
        portal: 'EV',
        sr_assigned_to: 'EV_500A840',
        first_name: 'SITA',
        last_name: 'DEVI',
        job_card_number: 'JC-EV-SERIES',
        vehicle_registration_number: 'RJ14EV6634',
        final_labour_amount: 10823.55,
      }),
    ],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  const workbook = buildInvoiceVoucherWorkbook(result.invoiceRows)
  const headers = workbookHeaders(workbook)
  const workbookRows = workbookDataRows(workbook)
  assert.equal(headers.includes('Series'), true)
  assert.deepEqual(headers, [...INVOICE_VOUCHER_HEADERS])
  assert.equal(headers.at(-1), 'Rounded Off (+)')
  assert.equal(headers.at(-3), 'Series')
  assert.equal(workbookRows.length, result.invoiceRows.length)

  const groups = voucherGroups(workbookRows)
  const pvRows = groups.get('IMBTAI2627007762')
  const evRows = groups.get('EMBTAI2627006634')
  assert.ok(pvRows)
  assert.ok(evRows)
  assert.deepEqual(pvRows.map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.deepEqual(evRows.map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.equal(pvRows.every((row) => row.Series === 'PV-S 26-27'), true)
  assert.equal(evRows.every((row) => row.Series === 'EV-S 26-27'), true)
  assert.equal(pvRows.at(-1).Series, 'PV-S 26-27')
  assert.equal(evRows.at(-1).Series, 'EV-S 26-27')
  assert.equal(pvRows[1]['Party Name'], 'RAMESH KUMAR-SITAPURA RJ14AB1234')
  assert.equal(evRows[1]['Party Name'], 'SITA DEVI-SITAPURA RJ14EV6634')
  assert.equal(pvRows[1].Amount, 10823.55)
  assert.equal(evRows[1].Amount, 10823.55)
  assert.equal(pvRows[0]['Rounded Off (+)'], 0.45)
  assert.equal(pvRows[0]['Rounded Off (-)'], '')
  assert.equal(evRows[0]['Rounded Off (+)'], 0.45)
  assert.equal(evRows[0]['Rounded Off (-)'], '')
  assert.equal(pvRows[1]['Rounded Off (+)'], '')
  assert.equal(evRows[1]['Rounded Off (-)'], '')
})

test('Round Off columns hold the magnitude once on the Labour row', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI1', job_card_number: 'JC-A', final_labour_amount: 10823.55 }),
      labour({ invoice_number: 'IMBTAI2', job_card_number: 'JC-B', final_labour_amount: 9003.20 }),
      labour({ invoice_number: 'IMBTAI3', job_card_number: 'JC-C', final_labour_amount: 1180 }),
    ],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  const groups = voucherGroups(result.invoiceRows)
  const positive = groups.get('IMBTAI1')
  const negative = groups.get('IMBTAI2')
  const whole = groups.get('IMBTAI3')
  assert.deepEqual(positive.map((row) => row['Item Name']), ['SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.equal(positive[0]['Rounded Off (+)'], 0.45)
  assert.equal(positive[0]['Rounded Off (-)'], '')
  assert.equal(positive[1]['Rounded Off (+)'], '')
  assert.equal(negative[1].Amount, 9003.20)
  assert.equal(negative[0]['Rounded Off (-)'], 0.20)
  assert.equal(negative[0]['Rounded Off (+)'], '')
  assert.equal(whole.some((row) => /round/i.test(String(row['Item Name']))), false)
  assert.equal(whole.length, 2)
  assert.equal(whole[1]['Rounded Off (-)'], '')
  assert.equal(whole[1]['Rounded Off (+)'], '')
  assert.equal(result.preview.find((row) => row.invoiceNumber === 'IMBTAI1').total, 10824)
  assert.equal(result.preview.find((row) => row.invoiceNumber === 'IMBTAI2').total, 9003)
  assert.equal(result.preview.find((row) => row.invoiceNumber === 'IMBTAI3').roundOff, 0)
})

const partsLine = (overrides = {}) => ({
  portal: 'PV',
  jobCardNumber: 'JC-1001',
  invoiceNumber: 'IMBTAI2627000001',
  invoiceDate: '2026-09-01',
  netAmount: 100,
  taxAmount: null,
  gstRate: 18,
  gstRateRaw: 18,
  gstIssue: null,
  sourceRowNumber: 2,
  sourceRowKey: 'row-1',
  sourceFileName: 'parts-pv.csv',
  ...overrides,
})

test('practical Round Off cases A-D stay on one Labour cell', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'EMBTAI2627006724', portal: 'EV', sr_assigned_to: 'EV_500A840', job_card_number: 'JC-A', final_labour_amount: 6390.88 }),
      labour({ invoice_number: 'IMBTAI2627000002', job_card_number: 'JC-B', final_labour_amount: 4613.80 }),
      labour({ invoice_number: 'IMBTAI2627000003', job_card_number: 'JC-C', final_labour_amount: 1180 }),
      labour({ invoice_number: 'IMBTAI2627000004', job_card_number: 'JC-D', final_labour_amount: 1000.15 }),
    ],
    partsLines: [
      partsLine({ portal: 'EV', jobCardNumber: 'JC-A', invoiceNumber: 'EMBTAI2627006724', netAmount: 430, taxAmount: 0, gstRate: 18, sourceRowKey: 'a' }),
      partsLine({ jobCardNumber: 'JC-B', invoiceNumber: 'IMBTAI2627000002', netAmount: 2836.51, taxAmount: 0, gstRate: 18, sourceRowKey: 'b' }),
      partsLine({ jobCardNumber: 'JC-D', invoiceNumber: 'IMBTAI2627000004', netAmount: 100, taxAmount: 0, gstRate: 5, sourceRowKey: 'd5' }),
      partsLine({ jobCardNumber: 'JC-D', invoiceNumber: 'IMBTAI2627000004', netAmount: 10, taxAmount: 0, gstRate: 18, sourceRowKey: 'd18' }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  const groups = voucherGroups(result.invoiceRows)
  const blank = (row) => {
    assert.equal(row['Rounded Off (-)'], '')
    assert.equal(row['Rounded Off (+)'], '')
  }
  const caseA = groups.get('EMBTAI2627006724')
  assert.equal(caseA[0].Amount, 430)
  assert.equal(caseA[1].Amount, 6390.88)
  assert.equal(caseA[0]['Rounded Off (-)'], '')
  assert.equal(caseA[0]['Rounded Off (+)'], 0.12)
  blank(caseA[1])
  assert.equal(caseA.length, 2)
  const caseB = groups.get('IMBTAI2627000002')
  assert.equal(caseB[0].Amount, 2836.51)
  assert.equal(caseB[1].Amount, 4613.80)
  assert.equal(caseB[0]['Rounded Off (-)'], 0.31)
  assert.equal(caseB[0]['Rounded Off (+)'], '')
  blank(caseB[1])
  const caseC = groups.get('IMBTAI2627000003')
  assert.equal(caseC.length, 2)
  blank(caseC[0])
  blank(caseC[1])
  const caseD = groups.get('IMBTAI2627000004')
  assert.deepEqual(caseD.map((row) => row['Item Name']), ['SPARE PARTS @5%', 'SPARE PARTS @18%', 'LABOUR CHARGES @18%'])
  assert.equal(caseD[0]['Item Name'], 'SPARE PARTS @5%')
  assert.equal(caseD[0]['Rounded Off (-)'], 0.15)
  assert.equal(caseD[0]['Rounded Off (+)'], '')
  blank(caseD[1])
  blank(caseD[2])
})

function attemptInvoiceVoucherExport(input) {
  const availability = evaluateBusyVoucherSourceAvailability(input)
  if (!availability.sourcesComplete) {
    return { downloaded: false, warning: availability.warning, invoiceRows: [] }
  }
  const result = transformBusyAccounting(input)
  if (result.summary.eligible === 0) {
    return { downloaded: false, warning: null, invoiceRows: [] }
  }
  return { downloaded: true, warning: null, invoiceRows: result.invoiceRows }
}

test('voucher source A. Labour + applicable Parts enables export', () => {
  const input = {
    labourRows: [labour()],
    partsLines: [partsLine()],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  }
  const availability = evaluateBusyVoucherSourceAvailability(input)
  assert.equal(availability.labourAvailable, true)
  assert.equal(availability.partsAvailable, true)
  assert.equal(availability.sourcesComplete, true)
  assert.equal(availability.warning, null)
  const exported = attemptInvoiceVoucherExport(input)
  assert.equal(exported.downloaded, true)
  assert.ok(exported.invoiceRows.length > 0)
})

test('voucher source B. Labour exists, applicable Parts missing', () => {
  const input = {
    labourRows: [labour()],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  }
  const availability = evaluateBusyVoucherSourceAvailability(input)
  assert.equal(availability.labourAvailable, true)
  assert.equal(availability.partsAvailable, false)
  assert.equal(availability.sourcesComplete, false)
  assert.equal(availability.warning, VOUCHER_SOURCE_WARNING.parts)
  const exported = attemptInvoiceVoucherExport(input)
  assert.equal(exported.downloaded, false)
  assert.equal(exported.invoiceRows.length, 0)
  assert.equal(exported.warning, VOUCHER_SOURCE_WARNING.parts)
})

test('voucher source C. Parts exists, Labour missing', () => {
  const input = {
    labourRows: [],
    partsLines: [partsLine()],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  }
  const availability = evaluateBusyVoucherSourceAvailability(input)
  assert.equal(availability.labourAvailable, false)
  assert.equal(availability.partsAvailable, true)
  assert.equal(availability.sourcesComplete, false)
  assert.equal(availability.warning, VOUCHER_SOURCE_WARNING.labour)
  const exported = attemptInvoiceVoucherExport(input)
  assert.equal(exported.downloaded, false)
  assert.equal(exported.invoiceRows.length, 0)
})

test('voucher source D. Labour and Parts both missing', () => {
  const input = {
    labourRows: [],
    partsLines: [],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  }
  const availability = evaluateBusyVoucherSourceAvailability(input)
  assert.equal(availability.labourAvailable, false)
  assert.equal(availability.partsAvailable, false)
  assert.equal(availability.sourcesComplete, false)
  assert.equal(availability.warning, VOUCHER_SOURCE_WARNING.both)
  const exported = attemptInvoiceVoucherExport(input)
  assert.equal(exported.downloaded, false)
  assert.equal(exported.invoiceRows.length, 0)
})

test('voucher source E/F. Period change recomputes from the same date bounds', () => {
  const labourRows = [labour({ invoice_date: '2026-09-05' })]
  const partsLines = [partsLine({ invoiceDate: '2026-09-05' })]
  const complete = evaluateBusyVoucherSourceAvailability({
    labourRows,
    partsLines,
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(complete.sourcesComplete, true)
  assert.equal(complete.warning, null)

  const incomplete = evaluateBusyVoucherSourceAvailability({
    labourRows,
    partsLines,
    fromDate: '2026-08-01',
    toDate: '2026-08-31',
  })
  assert.equal(incomplete.sourcesComplete, false)
  assert.equal(incomplete.warning, VOUCHER_SOURCE_WARNING.both)
  assert.equal(attemptInvoiceVoucherExport({
    labourRows,
    partsLines,
    fromDate: '2026-08-01',
    toDate: '2026-08-31',
  }).downloaded, false)

  const restored = evaluateBusyVoucherSourceAvailability({
    labourRows,
    partsLines,
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(restored.sourcesComplete, true)
  assert.equal(restored.warning, null)
})

test('voucher source G. EV-only period does not require PV Parts', () => {
  const evOnly = evaluateBusyVoucherSourceAvailability({
    labourRows: [labour({ invoice_number: 'EMBTAI2627000001', portal: 'EV', sr_assigned_to: 'EV_500A840' })],
    partsLines: [partsLine({ portal: 'EV', invoiceNumber: 'EMBTAI2627000001' })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(evOnly.sourcesComplete, true)
  assert.equal(evOnly.warning, null)

  const pvOnly = evaluateBusyVoucherSourceAvailability({
    labourRows: [labour()],
    partsLines: [partsLine()],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(pvOnly.sourcesComplete, true)

  const evLabourPvParts = evaluateBusyVoucherSourceAvailability({
    labourRows: [labour({ invoice_number: 'EMBTAI2627000001', portal: 'EV', sr_assigned_to: 'EV_500A840' })],
    partsLines: [partsLine({ portal: 'PV' })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(evLabourPvParts.sourcesComplete, false)
  assert.equal(evLabourPvParts.warning, VOUCHER_SOURCE_WARNING.parts)

  const mixedNeedsBoth = evaluateBusyVoucherSourceAvailability({
    labourRows: [
      labour(),
      labour({ invoice_number: 'EMBTAI2627000001', portal: 'EV', sr_assigned_to: 'EV_500A840' }),
    ],
    partsLines: [partsLine()],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(mixedNeedsBoth.sourcesComplete, false)
  assert.equal(mixedNeedsBoth.warning, VOUCHER_SOURCE_WARNING.parts)
})

test('voucher source H. handler refuses when prerequisites are false', () => {
  const refused = attemptInvoiceVoucherExport({
    labourRows: [labour()],
    partsLines: [partsLine({ invoiceDate: '2026-08-01' })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(refused.downloaded, false)
  assert.equal(refused.invoiceRows.length, 0)
  assert.equal(refused.warning, VOUCHER_SOURCE_WARNING.parts)
})

test('voucher source ignores other-period and upload-timestamp evidence', () => {
  const availability = evaluateBusyVoucherSourceAvailability({
    labourRows: [labour({ invoice_date: '2026-07-01' })],
    partsLines: [partsLine({ invoiceDate: '2026-07-01' })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(availability.sourcesComplete, false)
  assert.equal(availability.warning, VOUCHER_SOURCE_WARNING.both)
})

const DEALER_MASTER = [
  { code: '3004370', partyName: 'AUTOPLEX AV', gstin: '08ABEFA9249C1ZH', busyGroup: 'DEALER TRANSFER' },
  { code: '300A150', partyName: 'PRATAP NEXGEN CARS PRIVATE LIMITED', gstin: '08AANCP2243C1ZL', busyGroup: 'DEALER TRANSFER' },
  { code: '3000080', partyName: 'AKAR FOURWHEEL PVT LTD', gstin: '08AARCA0391G1ZJ', busyGroup: 'DEALER TRANSFER' },
]

test('dealer code is the leading Account_Name token', () => {
  assert.equal(extractPartsAccountCode('3004370-Sv&Pa-Jaipur-PleXav'), '3004370')
  assert.equal(extractPartsAccountCode('300A150-Sv&Pa-Tonkroad-PrtPcr'), '300A150')
  assert.equal(extractPartsAccountCode('3000080-Sv&Pa-Akarbdyshp-AkfPlt'), '3000080')
  assert.equal(extractPartsAccountCode('3000080-Sv&Pa-Jaipur-AkfPlt'), '3000080')
  assert.equal(extractPartsAccountCode(''), '')
  assert.equal(extractPartsAccountCode('HDFC GROUP'), 'HDFCGROUP')
})

test('Account_Name is parsed and does not change the Parts row key', () => {
  const mapped = mapPartsRows([
    {
      Account_Name: '3004370-Sv&Pa-Jaipur-PleXav',
      Invoice_No: 'IMBTAI2627007329',
      Invoice_Date: '09/09/2026 05:30:00 AM',
      'Job Card_No': 'CPOTC-MbtPlt-JP1-2627-01789',
      Net_Amount: '5324.49153',
      'Part #': '544654200109',
      Quantity: '1',
      'CGST Classification': 'Output CGST @9%',
      'SGST Classification': 'Output SGST @9%',
    },
  ], 'PV', 'PV.csv')
  assert.equal(mapped.lines[0].accountName, '3004370-Sv&Pa-Jaipur-PleXav')
  assert.equal(mapped.lines[0].accountCode, '3004370')
  const persisted = toBusyPartsPersistRows(mapped.lines, 'PV', 'PV.csv')
  assert.equal(persisted[0].account_name, '3004370-Sv&Pa-Jaipur-PleXav')
  assert.equal(persisted[0].account_code, '3004370')
  assert.equal(persisted[0].source_row_key, buildBusyPartsSourceRowKey({
    sourceType: 'PV',
    jobCardNo: 'CPOTC-MbtPlt-JP1-2627-01789',
    invoiceNo: 'IMBTAI2627007329',
    invoiceDate: '2026-09-09',
    gstRate: 18,
    netAmount: 5324.49153,
    partNo: '544654200109',
    quantity: '1',
  }))
})

test('mapped Parts-only invoice exports with zero Labour and master party', () => {
  const line = partsLine({
    jobCardNumber: 'CPOTC-1',
    invoiceNumber: 'IMBTAI2627007329',
    invoiceDate: '2026-09-09',
    netAmount: 5324.49153,
    accountName: '3004370-Sv&Pa-Jaipur-PleXav',
    accountCode: '3004370',
  })
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [line],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview.length, 1)
  assert.equal(result.preview[0].classification, 'Dealer')
  assert.equal(result.preview[0].partyName, 'AUTOPLEX AV')
  assert.equal(result.preview[0].gstin, '08ABEFA9249C1ZH')
  assert.equal(result.preview[0].debtorGroup, 'DEALER TRANSFER')
  assert.equal(result.preview[0].labour, 0)
  assert.equal(result.preview[0].parts18, inclusiveFromNet(5324.49153, 18))
  assert.equal(result.invoiceRows[0].Series, 'PV-S 26-27')
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'LABOUR CHARGES @18%').Amount, 0)
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%').Amount, result.preview[0].parts18)
  assert.equal(result.partyRows.some((row) => row['Party Name'] === 'AUTOPLEX AV'), false)
  assert.equal(result.partyRows.length, 0)
  const workbook = buildInvoiceVoucherWorkbook(result.invoiceRows)
  const exported = workbookDataRows(workbook)
  assert.equal(exported[0]['Party Name'], result.preview[0].partyName)
  assert.equal(exported[0].Series, 'PV-S 26-27')
  assert.equal(exported.find((row) => row['Item Name'] === 'LABOUR CHARGES @18%').Amount, 0)
})

test('Party Account export omits dealer-master parties and keeps customer and Bodyshop rows', () => {
  const result = transformBusyAccounting({
    labourRows: [
      labour({ invoice_number: 'IMBTAI2627007330', job_card_number: 'JC-CUSTOMER' }),
      labour({
        invoice_number: 'IMBTAI2627007340',
        job_card_number: 'JC-BODY',
        account: 'ICICI LOMBARD GENERAL INSURANCE COMPANY LIMITED C/O PREM CHAND KUMAWAT',
        sr_type: 'Accidental Repair',
        first_name: 'PREM',
        last_name: 'KUMAWAT',
      }),
    ],
    partsLines: [
      partsLine({
        jobCardNumber: 'CPOTC-PLEX',
        invoiceNumber: 'IMBTAI2627007329',
        invoiceDate: '2026-09-09',
        netAmount: 5324.49153,
        accountCode: '3004370',
        sourceRowKey: 'plex',
      }),
      partsLine({
        jobCardNumber: 'CPOTC-PRATAP',
        invoiceNumber: 'IMBTAI2627007313',
        invoiceDate: '2026-09-09',
        netAmount: 2626.016949,
        accountCode: '300A150',
        sourceRowKey: 'pratap',
      }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
    partsAccountMaster: DEALER_MASTER,
  })
  const voucherParties = new Set(result.invoiceRows.map((row) => row['Party Name']))
  assert.equal(voucherParties.has('AUTOPLEX AV'), true)
  assert.equal(voucherParties.has('PRATAP NEXGEN CARS PRIVATE LIMITED'), true)
  assert.equal(voucherParties.has('RAMESH KUMAR-SITAPURA RJ14AB1234'), true)
  assert.equal(voucherParties.has('ICICI LOMBARD PREM CHAND KUMAWAT'), true)
  const partyNames = result.partyRows.map((row) => row['Party Name'])
  assert.deepEqual(partyNames, [
    'RAMESH KUMAR-SITAPURA RJ14AB1234',
    'ICICI LOMBARD PREM CHAND KUMAWAT',
  ])
  assert.equal(result.partyRows[1].Group, 'ICICI LOMBARD')
  const partySheet = workbookDataRows(buildPartyAccountWorkbook(result.partyRows))
  assert.equal(partySheet.some((row) => row['Party Name'] === 'AUTOPLEX AV'), false)
  assert.equal(partySheet.some((row) => row['Party Name'] === 'PRATAP NEXGEN CARS PRIVATE LIMITED'), false)
  assert.equal(partySheet.some((row) => row.Group === 'DEALER TRANSFER'), false)
  const voucherSheet = workbookDataRows(buildInvoiceVoucherWorkbook(result.invoiceRows))
  assert.equal(voucherSheet.some((row) => row['bill no'] === 'IMBTAI2627007329' && row['Party Name'] === 'AUTOPLEX AV'), true)
  assert.equal(voucherSheet.some((row) => row['bill no'] === 'IMBTAI2627007313' && row['Party Name'] === 'PRATAP NEXGEN CARS PRIVATE LIMITED'), true)
})

test('alternate Account_Name for 3000080 uses the same master row', () => {
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [partsLine({
      jobCardNumber: 'CPOTC-2',
      invoiceNumber: 'IMBTAI2627007319',
      invoiceDate: '2026-09-09',
      netAmount: 1610.084745,
      accountName: '3000080-Sv&Pa-Akarbdyshp-AkfPlt',
      accountCode: extractPartsAccountCode('3000080-Sv&Pa-Akarbdyshp-AkfPlt'),
    })],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assert.equal(result.preview[0].partyName, 'AKAR FOURWHEEL PVT LTD')
  assert.equal(result.preview[0].gstin, '08AARCA0391G1ZJ')
  assert.equal(result.preview[0].debtorGroup, 'DEALER TRANSFER')
  assert.equal(result.preview[0].labour, 0)
  assert.equal(result.invoiceRows[0].Series, 'PV-S 26-27')
})

test('EMBTAI Parts-only invoice keeps EV series and does not use Account_Name for portal', () => {
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [partsLine({
      portal: 'EV',
      jobCardNumber: 'CPOTC-EV',
      invoiceNumber: 'EMBTAI2627007001',
      invoiceDate: '2026-09-09',
      netAmount: 100,
      accountCode: '3004370',
    })],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assert.equal(result.preview[0].portal, 'EV')
  assert.equal(result.invoiceRows[0].Series, 'EV-S 26-27')
  assert.equal(result.preview[0].labour, 0)
  assert.equal(result.preview[0].parts18, inclusiveFromNet(100, 18))
})

test('unmapped unmatched Parts stay unmatched', () => {
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [partsLine({
      jobCardNumber: 'CPOTC-X',
      invoiceNumber: 'IMBTAI2627007999',
      invoiceDate: '2026-09-09',
      accountCode: '9999999',
      accountName: '9999999-Sv&Pa-Jaipur-Nobody',
    })],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assert.equal(result.preview.length, 0)
  assert.equal(result.invoiceRows.length, 0)
  assert.equal(result.unmatchedParts.length, 1)
})

test('dealer code on a Labour-backed job card does not replace the customer party', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ final_labour_amount: 1180 })],
    partsLines: [partsLine({
      jobCardNumber: 'JC-1001',
      invoiceNumber: 'IMBTAI2627000001',
      netAmount: 100,
      accountCode: '3004370',
      accountName: '3004370-Sv&Pa-Jaipur-PleXav',
    })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
    partsAccountMaster: DEALER_MASTER,
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.summary.eligible, 1)
  assert.equal(result.preview[0].classification, 'Normal')
  assert.equal(result.preview[0].partyName, 'RAMESH KUMAR-SITAPURA RJ14AB1234')
  assert.equal(result.preview[0].labour, 1180)
  assert.equal(result.preview[0].parts18, inclusiveFromNet(100, 18))
  assert.equal(result.unmatchedParts.length, 0)
  assert.equal(result.invoiceRows.some((row) => row['Party Name'] === 'AUTOPLEX AV'), false)
})

test('Parts-only GST split keeps 5% and 18% and rounds off the parts subtotal', () => {
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [
      partsLine({
        jobCardNumber: 'CPOTC-GST',
        invoiceNumber: 'IMBTAI2627007401',
        invoiceDate: '2026-09-09',
        netAmount: 100,
        gstRate: 5,
        gstRateRaw: 5,
        accountCode: '300A150',
        sourceRowKey: 'five',
      }),
      partsLine({
        jobCardNumber: 'CPOTC-GST',
        invoiceNumber: 'IMBTAI2627007401',
        invoiceDate: '2026-09-09',
        netAmount: 10.5,
        gstRate: 18,
        gstRateRaw: 18,
        accountCode: '300A150',
        sourceRowKey: 'eighteen',
      }),
    ],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].partyName, 'PRATAP NEXGEN CARS PRIVATE LIMITED')
  assert.equal(result.preview[0].parts5, 105)
  assert.equal(result.preview[0].parts18, inclusiveFromNet(10.5, 18))
  assert.equal(result.preview[0].labour, 0)
  assert.equal(result.preview[0].roundOff, roundOffToNearestRupee(result.preview[0].parts5 + result.preview[0].parts18))
  assert.deepEqual(result.invoiceRows.map((row) => row['Item Name']), [
    'SPARE PARTS @5%',
    'SPARE PARTS @18%',
    'LABOUR CHARGES @18%',
  ])
  const host = result.invoiceRows[0]
  const filled = [host['Rounded Off (-)'], host['Rounded Off (+)']].filter((value) => value !== '')
  assert.equal(filled.length, result.preview[0].roundOff === 0 ? 0 : 1)
})

test('supplied PV.csv dealer invoices resolve by code when the file is present', () => {
  const path = '/Users/apple/Downloads/PV.csv'
  if (!existsSync(path)) return
  const buffer = readFileSync(path)
  const rows = parseSpreadsheetBuffer(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), path)
  const wanted = new Set(['IMBTAI2627007329', 'IMBTAI2627007313', 'IMBTAI2627007319'])
  const mapped = mapPartsRows(rows.filter((row) => wanted.has(String(row.Invoice_No ?? '').replaceAll('"', '').trim())), 'PV', 'PV.csv')
  assert.equal(mapped.lines.length, 3)
  const persistedShape = mapped.lines.map((line) => ({ ...line, taxAmount: null }))
  const result = transformBusyAccounting({
    labourRows: [labour({ invoice_number: 'IMBTAI2627007330', invoice_date: '2026-09-09', job_card_number: 'JC-OTHER' })],
    partsLines: persistedShape,
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  const byInvoice = new Map(result.preview.map((row) => [row.invoiceNumber, row]))
  assert.equal(byInvoice.get('IMBTAI2627007330').partyName, 'RAMESH KUMAR-SITAPURA RJ14AB1234')
  assert.equal(byInvoice.get('IMBTAI2627007330').classification, 'Normal')
  const plex = byInvoice.get('IMBTAI2627007329')
  assert.equal(plex.partyName, 'AUTOPLEX AV')
  assert.equal(plex.gstin, '08ABEFA9249C1ZH')
  assert.equal(plex.debtorGroup, 'DEALER TRANSFER')
  assert.equal(plex.labour, 0)
  assert.equal(plex.parts18, inclusiveFromNet(5324.49153, 18))
  assert.equal(busyVoucherSeries(plex.invoiceNumber), 'PV-S 26-27')
  const pratap = byInvoice.get('IMBTAI2627007313')
  assert.equal(pratap.partyName, 'PRATAP NEXGEN CARS PRIVATE LIMITED')
  assert.equal(pratap.labour, 0)
  assert.equal(pratap.parts18, inclusiveFromNet(2626.016949, 18))
  const akar = byInvoice.get('IMBTAI2627007319')
  assert.equal(akar.partyName, 'AKAR FOURWHEEL PVT LTD')
  assert.equal(extractPartsAccountCode(mapped.lines.find((line) => line.invoiceNumber === 'IMBTAI2627007319').accountName), '3000080')
  const workbook = buildInvoiceVoucherWorkbook(result.invoiceRows)
  const exported = workbookDataRows(workbook).filter((row) => row['bill no'] === 'IMBTAI2627007329')
  assert.equal(exported.length >= 2, true)
  assert.equal(exported.every((row) => row['Party Name'] === 'AUTOPLEX AV'), true)
  assert.equal(exported.every((row) => row.Series === 'PV-S 26-27'), true)
  assert.equal(exported.find((row) => row['Item Name'] === 'LABOUR CHARGES @18%').Amount, 0)
  assert.equal(exported.find((row) => row['Item Name'] === 'SPARE PARTS @18%').Amount, plex.parts18)
  if (plex.roundOff !== 0) {
    const host = exported[0]
    const column = plex.roundOff > 0 ? 'Rounded Off (+)' : 'Rounded Off (-)'
    const other = plex.roundOff > 0 ? 'Rounded Off (-)' : 'Rounded Off (+)'
    assert.equal(host[column], Math.abs(plex.roundOff))
    assert.equal(host[other], '')
    assert.equal(exported.filter((row) => row['Rounded Off (-)'] !== '' || row['Rounded Off (+)'] !== '').length, 1)
  }
})

test('formatSupabaseError surfaces PostgREST plain-object fields', () => {
  const plain = { message: 'permission denied for table busy_parts', code: '42501', details: null, hint: null }
  assert.equal(formatSupabaseError(plain), 'permission denied for table busy_parts | code=42501')
  assert.notEqual(formatSupabaseError(plain), '[object Object]')
})

test('buildBusyPartsSlotViews keeps RPC metadata when lines fetch failed', () => {
  const views = buildBusyPartsSlotViews({
    status: {
      pvAvailable: true,
      evAvailable: true,
      pvCount: 9210,
      evCount: 5513,
      pvFileName: 'output - PV.csv',
      evFileName: 'output - EV.csv',
      latestPvUploadedAt: '2026-10-06T12:24:33.03842+05:30',
      latestEvUploadedAt: '2026-10-06T12:22:58.52061+05:30',
      error: null,
    },
    lines: [],
    linesLoadError: 'canceling statement due to statement timeout | code=57014',
  })
  assert.equal(views.pv.fileName, 'output - PV.csv')
  assert.equal(views.pv.uploadedAt, '2026-10-06T12:24:33.03842+05:30')
  assert.equal(views.pv.persisted, true)
  assert.match(views.pv.error ?? '', /57014/)
})

test('enrichBusyPartsSourceStatusFromLines fills filename and uploadedAt from persisted lines', () => {
  const enriched = enrichBusyPartsSourceStatusFromLines(
    {
      pvAvailable: false,
      evAvailable: false,
      pvCount: 0,
      evCount: 0,
      pvFileName: null,
      evFileName: null,
      latestPvUploadedAt: null,
      latestEvUploadedAt: null,
      error: '[object Object]',
    },
    [
      {
        portal: 'PV',
        jobCardNumber: 'JC-1',
        invoiceNumber: 'IMBTAI2627000001',
        invoiceDate: '2026-09-01',
        netAmount: 100,
        taxAmount: null,
        gstRate: 18,
        gstRateRaw: 18,
        gstIssue: null,
        sourceRowNumber: 0,
        sourceRowKey: 'k1',
        sourceFileName: 'Parts - PV.csv',
        uploadedAt: '2026-09-06T10:00:00.000Z',
      },
    ],
  )
  assert.equal(enriched.pvFileName, 'Parts - PV.csv')
  assert.equal(enriched.latestPvUploadedAt, '2026-09-06T10:00:00.000Z')
  assert.equal(enriched.error, null)
})

test('Parts match: reissued invoice on same job card uses only matching Parts B', () => {
  const jobCard = 'JC-REISSUE'
  const labourB = labour({
    invoice_number: 'IMBTAI2627009002',
    invoice_date: '2026-09-10',
    job_card_number: jobCard,
    final_labour_amount: 500,
  })
  const result = transformBusyAccounting({
    labourRows: [labourB],
    partsLines: [
      partsForLabour({
        jobCardNumber: jobCard,
        invoiceNumber: 'IMBTAI2627009001',
        invoiceDate: '2026-09-09',
        netAmount: 1000,
        gstRate: 18,
        sourceRowKey: 'parts-a',
      }),
      partsForLabour({
        jobCardNumber: jobCard,
        invoiceNumber: 'IMBTAI2627009002',
        invoiceDate: '2026-09-10',
        netAmount: 200,
        gstRate: 18,
        sourceRowKey: 'parts-b',
      }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-15',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].status, 'warning')
  assert.equal(result.preview[0].parts18, inclusiveFromNet(200, 18))
  assert.equal(result.preview[0].labour, 500)
  assert.notEqual(result.preview[0].parts18, inclusiveFromNet(1200, 18))
  const partsRow = result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%')
  assert.equal(partsRow.Amount, inclusiveFromNet(200, 18))
  assert.equal(result.unmatchedParts.length, 1)
  assert.equal(result.unmatchedParts[0].sourceRowKey, 'parts-a')
})

test('Parts match: foreign Parts on job card excluded from amount with warning', () => {
  const jobCard = 'JC-FOREIGN-WARN'
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: jobCard, final_labour_amount: 1180 })],
    partsLines: [
      partsForLabour({ jobCardNumber: jobCard, netAmount: 100, gstRate: 18, sourceRowKey: 'match' }),
      partsForLabour({
        jobCardNumber: jobCard,
        invoiceNumber: 'IMBTAI2627009999',
        invoiceDate: '2026-09-02',
        netAmount: 900,
        gstRate: 18,
        sourceRowKey: 'foreign',
      }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].status, 'warning')
  assert.equal(result.preview[0].parts18, inclusiveFromNet(100, 18))
  assert.match(result.preview[0].issue, /IMBTAI2627009999/)
})

test('Parts match: foreign job-card Parts with no invoice match blocks Labour export', () => {
  const result = transformBusyAccounting({
    labourRows: [labour({ job_card_number: 'JC-BLOCK-FOREIGN' })],
    partsLines: [
      partsForLabour({
        jobCardNumber: 'JC-BLOCK-FOREIGN',
        invoiceNumber: 'IMBTAI2627008888',
        invoiceDate: '2026-09-05',
        netAmount: 500,
        gstRate: 18,
      }),
    ],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assert.equal(result.preview[0].status, 'blocked')
  assert.match(result.preview[0].issue, /none match Labour invoice/)
  assert.equal(result.summary.eligible, 0)
  assert.equal(result.unmatchedParts.length, 1)
})

test('Parts match: single matching invoice on job card unchanged', () => {
  const result = transformBusyAccounting({
    labourRows: [labour()],
    partsLines: [partsForLabour({ jobCardNumber: 'JC-1001', netAmount: 100, gstRate: 18 })],
    fromDate: '2026-09-01',
    toDate: '2026-09-10',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].status, 'ready')
  assert.equal(result.preview[0].parts18, inclusiveFromNet(100, 18))
  assert.equal(result.preview[0].labour, 1180)
})

test('Parts match: Parts-only Dealer invoice path unchanged', () => {
  const result = transformBusyAccounting({
    labourRows: [],
    partsLines: [partsLine({
      jobCardNumber: 'CPOTC-DEALER-ONLY',
      invoiceNumber: 'IMBTAI2627007499',
      invoiceDate: '2026-09-09',
      netAmount: 100,
      accountCode: '300A150',
    })],
    fromDate: '2026-09-09',
    toDate: '2026-09-09',
    partsAccountMaster: DEALER_MASTER,
  })
  assert.equal(result.preview.length, 1)
  assert.equal(result.preview[0].classification, 'Dealer')
  assert.equal(result.preview[0].status, 'ready')
  assert.equal(result.preview[0].parts18, inclusiveFromNet(100, 18))
  assert.equal(result.invoiceRows.length, 2)
  assert.equal(result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%').Amount, inclusiveFromNet(100, 18))
})

test('Parts match: production reissue job card IMBTAI2627008642 regression', () => {
  const jobCard = 'JC-MBTPLT-JP1-2627-004117'
  const netA = 523518.54189
  const netB = 517368.54188
  const makeLines = (invoiceNo, invoiceDate, netTotal, keyPrefix, lineCount) => {
    const per = netTotal / lineCount
    return Array.from({ length: lineCount }, (_, index) => partsForLabour({
      jobCardNumber: jobCard,
      invoiceNumber: invoiceNo,
      invoiceDate,
      netAmount: per,
      gstRate: 18,
      sourceRowKey: `${keyPrefix}-${index}`,
    }))
  }
  const result = transformBusyAccounting({
    labourRows: [labour({
      invoice_number: 'IMBTAI2627008642',
      invoice_date: '2026-10-09',
      job_card_number: jobCard,
      final_labour_amount: 30680,
      sr_type: 'Accident',
      sr_assigned_to: 'PAK1_3000840',
      account: 'M/S THE NEW INDIA ASSURANCE CO.LTD C/O RAJENDRA KUMHAR',
      first_name: '',
      last_name: '',
      vehicle_registration_number: 'RJ14UK0337',
    })],
    partsLines: [
      ...makeLines('IMBTAI2627008600', '2026-10-08', netA, 'a', 35),
      ...makeLines('IMBTAI2627008642', '2026-10-09', netB, 'b', 34),
    ],
    fromDate: '2026-10-01',
    toDate: '2026-10-31',
  })
  assertInvoiceVoucherContract(result)
  assert.equal(result.preview[0].status, 'warning')
  assert.equal(result.preview[0].labour, 30680)
  const expectedParts18 = inclusiveFromNet(netB, 18)
  assert.equal(result.preview[0].parts18, expectedParts18)
  assert.notEqual(result.preview[0].parts18, inclusiveFromNet(netA + netB, 18))
  const partsVoucher = result.invoiceRows.find((row) => row['Item Name'] === 'SPARE PARTS @18%')
  assert.equal(partsVoucher.Amount, expectedParts18)
  assert.notEqual(partsVoucher.Amount, 1228246.75)
})

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}

console.log('\nAll BUSY accounting checks passed')
