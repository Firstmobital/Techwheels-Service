/**
 * Cash Book (DBL-0198) pure helpers: registration / mobile rules, recovery plans, FIFO preview
 * and the Tally cash-ledger parser. Database behaviour is covered by
 * supabase/sql_checks/regression/cash_book_assertions_DBL_0198.sql.
 * Run: npm run test:cash-book
 */
import {
  branchCode,
  buildRecoveryPlan,
  defaultVoucherPrefix,
  financialYearLabel,
  formatVoucherNo,
  isValidMobile,
  isValidReg,
  normalizeMobile,
  normalizeReg,
  parseTallyCashLedger,
  parseTallyDate,
  previewFifo,
  tallyRunningClosing,
} from '../src/lib/cashBook/core.ts'
import {
  filterStaffOptions,
  findStaffOption,
  normalizeStaffCode,
} from '../src/lib/cashBook/staffPicker.ts'

let failures = 0
let checks = 0
function eq(name: string, actual: unknown, expected: unknown): void {
  checks += 1
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    failures += 1
    console.error(`FAIL ${name}: expected ${e}, got ${a}`)
  }
}

// Registration numbers (same pattern as public.cash_book_reg_is_valid)
eq('norm reg', normalizeReg(' rj-60 cd 2307 '), 'RJ60CD2307')
for (const ok of ['RJ60CD2307', 'rj14c1234', 'RJ14 UP 8820', '26BH6041F', '22BH1234AA', 'DL3CAB1234', 'RJ6CD2307']) eq(`valid ${ok}`, isValidReg(ok), true)
for (const bad of ['', 'RJ60', 'RJ60CD230', 'RJ60CDEF2307', '26BH6041', '123456', 'RJCD2307', 'JC-MBTPLT-JP1']) eq(`invalid ${bad}`, isValidReg(bad), false)

// Mobiles
eq('mobile 10', normalizeMobile('98290 12345'), '9829012345')
eq('mobile +91', normalizeMobile('+91-9829012345'), '9829012345')
eq('mobile 0', normalizeMobile('09829012345'), '9829012345')
eq('mobile short', normalizeMobile('982901234'), '')
eq('mobile valid', isValidMobile('9829012345'), true)
eq('mobile starts 5', isValidMobile('5829012345'), false)

// Recovery plans
eq('plan 50000 / 2', buildRecoveryPlan(50000, 2, '2026-12-01'), [{ month: '2026-12-01', amount: 25000 }, { month: '2027-01-01', amount: 25000 }])
eq('plan remainder on last', buildRecoveryPlan(10000, 3, '2026-11-01').map((p) => p.amount), [3333, 3333, 3334])
eq('plan crosses year', buildRecoveryPlan(3000, 3, '2026-11-01').map((p) => p.month), ['2026-11-01', '2026-12-01', '2027-01-01'])
eq('plan paise', buildRecoveryPlan(1000.5, 2, '2026-12-01').map((p) => p.amount), [500, 500.5])
eq('plan zero', buildRecoveryPlan(0, 2, '2026-12-01'), [])

// FIFO preview (oldest advance first)
eq('fifo', previewFifo([
  { id: 9, issue_date: '2026-12-01', outstanding: 50000 },
  { id: 4, issue_date: '2026-10-01', outstanding: 3000 },
], 10000), [{ id: 4, take: 3000, after: 0 }, { id: 9, take: 7000, after: 43000 }])

// Tally dates
eq('date serial', parseTallyDate(46327), '2026-11-01')
eq('date d-mmm-yy', parseTallyDate('1-Nov-26'), '2026-11-01')
eq('date dd-mm-yyyy', parseTallyDate('30-11-2026'), '2026-11-30')
eq('date iso', parseTallyDate('2026-11-05'), '2026-11-05')
eq('date js', parseTallyDate(new Date(2026, 10, 7)), '2026-11-07')
eq('date junk', parseTallyDate('Opening Balance'), null)

// Tally cash ledger export: title rows, header, opening, continuation rows, carried dates, totals, closing
const sheet: unknown[][] = [
  ['Indira Switch Pvt Ltd'],
  ['Cash-SITAPURA'],
  ['1-Nov-26 to 30-Nov-26'],
  [],
  ['Date', 'Type', 'Vch/Bill No', 'Account', 'Debit', 'Credit', 'Short Narration'],
  ['', '', '', 'Opening Balance', 216067, '', ''],
  [46327, 'Rcpt', 'RApp/26-27/0447', 'RAM BABOO-SITAPURA', 510, '', 'RJ60CK3813 GENERAL SERVICE'],
  ['', '', '', '', '', '', 'PAID BY CUSTOMER'],
  ['', 'Pymt', 'PYMT/26-27/11299', 'FUEL EXPENSES -SITAPURA', '', '2,000.00', 'FUEL FILLING CUSTOMER PAID'],
  ['', '', '', 'RJ20CJ5398', '', '', ''],
  ['2-Nov-26', 'Pymt', 'PYMT/26-27/11381', 'STAFF MOHAN LAL PRAJAPAT', '', 900, 'OLD PART REPAIR'],
  ['2-Nov-26', 'Cntr', '748', 'STATE BANK OF INDIA-760445', '', 50000, 'CASH DEPOSIT-CASH DEPOSIT SELF'],
  ['', '', '', 'Current Total', 216577, 52900, ''],
  ['', '', '', 'Closing Balance', 163677, '', ''],
]
const parsed = parseTallyCashLedger(sheet)
eq('parsed rows', parsed.rows.length, 4)
eq('opening', parsed.openingBalance, 216067)
eq('closing', parsed.closingBalance, 163677)
eq('first row', parsed.rows[0], {
  date: '2026-11-01', type: 'Rcpt', voucher_no: 'RApp/26-27/0447', account: 'RAM BABOO-SITAPURA', debit: 510, credit: 0,
  narration: 'RJ60CK3813 GENERAL SERVICE PAID BY CUSTOMER', sheet_row: 7,
})
eq('carried date', parsed.rows[1].date, '2026-11-01')
eq('amount with commas', parsed.rows[1].credit, 2000)
eq('continuation in account column', parsed.rows[1].narration, 'FUEL FILLING CUSTOMER PAID RJ20CJ5398')
eq('contra', [parsed.rows[3].type, parsed.rows[3].voucher_no, parsed.rows[3].credit], ['Cntr', '748', 50000])
eq('running closing = Tally closing', tallyRunningClosing(parsed.openingBalance ?? 0, parsed.rows), 163677)
eq('no skipped', parsed.skipped, [])

let threw = false
try { parseTallyCashLedger([['Something', 'else']]) } catch { threw = true }
eq('missing header throws', threw, true)

// Voucher series defaults for a new branch (DBL-0200)
eq('fy Dec', financialYearLabel('2026-12-11'), '26-27')
eq('fy Mar', financialYearLabel('2027-03-31'), '26-27')
eq('fy Apr', financialYearLabel('2027-04-01'), '27-28')
eq('fy 2099/2100 wraps', financialYearLabel('2099-05-01'), '99-00')
eq('code Ajmer Road', branchCode('Ajmer Road'), 'AJM')
eq('code with spaces/digits', branchCode(' 1 hawa sadak'), 'HAW')
eq('code short', branchCode('Tk'), 'TK')
eq('prefix', defaultVoucherPrefix('PYMT', 'Shahpura', '2026-12-11'), 'PYMT/26-27/SHA/')
eq('prefix needs letters', defaultVoucherPrefix('RCPT', '123', '2026-12-11'), '')
eq('voucher padded', formatVoucherNo('PYMT/26-27/AJM/', 7, 3), 'PYMT/26-27/AJM/007')
eq('voucher unpadded', formatVoucherNo('R/', 101, 0), 'R/101')
eq('voucher wider than pad', formatVoucherNo('R/', 12345, 3), 'R/12345')

// Staff payment picker (search must not pretend-select without storing employee code)
const yug = {
  employee_code: 'YS_500A840',
  employee_name: 'SEN, YUGANTER',
  location: 'Sitapura',
  department: null,
  role: null,
  outstanding: 1500,
  same_branch: true,
}
eq('staff code norm', normalizeStaffCode(' ys_500a840 '), 'YS_500A840')
eq('staff search yug', filterStaffOptions([yug], 'yug').length, 1)
eq('staff search code fragment', filterStaffOptions([yug], '500A840')[0].employee_code, 'YS_500A840')
eq('staff find case-insensitive', findStaffOption([yug], 'ys_500a840')?.employee_name, 'SEN, YUGANTER')
eq('staff find empty', findStaffOption([yug], ''), undefined)

if (failures > 0) {
  console.error(`cash-book harness: ${failures} of ${checks} checks failed`)
  process.exit(1)
}
console.log(`cash-book harness: ${checks} checks passed`)
