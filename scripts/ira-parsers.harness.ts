/**
 * Insurance Renewal Accounts parsers: policy summary report mapping and bank statement parsing/dedupe.
 * Run: npm run test:ira-parsers   (optional: IRA_POLICY_CSV=/path/to/policySummary_Report.csv for a real file)
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseAmount, parseBankStatement, parseDate, parseNarration, parsePolicyReport, autoPospMap, type Grid } from '../src/lib/ira/parsers'
import { read, utils } from 'xlsx'

let passed = 0
const ok = (name: string, fn: () => void) => { fn(); passed++; console.log(`  ✓ ${name}`) }

ok('dates are day-first and strict', () => {
  assert.equal(parseDate('01-Dec-26'), '2026-12-01')
  assert.equal(parseDate('01/02/2026'), '2026-02-01')
  assert.equal(parseDate('2026-12-05T10:00:00'), '2026-12-05')
  assert.equal(parseDate('31/02/2026'), null)
  assert.equal(parseDate('05 Dec 2026'), '2026-12-05')
  assert.equal(parseDate(''), null)
})

ok('amounts handle commas, Cr/Dr and brackets', () => {
  assert.equal(parseAmount('11,000.50'), 11000.5)
  assert.equal(parseAmount('(500)'), -500)
  assert.equal(parseAmount('1,200 Dr'), -1200)
  assert.equal(parseAmount('₹ 2,500 CR'), 2500)
  assert.equal(parseAmount('abc'), null)
})

ok('narration: UPI UTR, payer, VPA', () => {
  const n = parseNarration('UPI/412345678901/RAVI KUMAR SHARMA/ravi.k@okhdfcbank/Payment')
  assert.equal(n.method, 'UPI'); assert.equal(n.utr, '412345678901'); assert.equal(n.payer_name, 'RAVI KUMAR SHARMA'); assert.equal(n.payer_vpa, 'ravi.k@okhdfcbank')
  const m = parseNarration('NEFT-SBIN426123456789-NEELAM GUPTA-0001-SBIN0001234')
  assert.equal(m.method, 'NEFT'); assert.equal(m.utr, 'SBIN426123456789'); assert.equal(m.payer_name, 'NEELAM GUPTA')
})

const policyGrid: Grid = [
  ['SNo', 'PRODUCT_NAME', 'POLICY_NO', 'POLICY_EFFECTIVE_DATE', 'POLICY_EXPIRY_DATE', 'Customer', 'CHASSIS_NO', 'VEH_REGIST_NO', 'GrossPremium', 'POSP_Name', 'CUSTOMER_PAN', 'DOB', 'MOB_NO', 'PAYMENT_GENERATED'],
  ['1', 'TATA AIG', "'6202/123", '01-Dec-26', '30-Nov-27', 'Ravi Kumar', 'mat123', 'rj 14 ab 1234', '11,000', 'Raunak Jain', 'ABCDE1234F', '01-Jan-80', '+91 98290 12345', 'YES'],
  ['2', 'HDFC ERGO', 'H-9', '02-Dec-26', '01-Dec-27', 'Neelam', 'MAT9', '', '10000', 'Unknown Person', 'X', 'Y', '', 'NO'],
]

ok('policy report: required fields mapped, sensitive columns dropped', () => {
  const p = parsePolicyReport(policyGrid)
  assert.equal(p.rows.length, 2)
  const r = p.rows[0]
  assert.equal(r.policy_no, '6202/123')
  assert.equal(r.start_date, '2026-12-01')
  assert.equal(r.gross_premium, 11000)
  assert.equal(r.reg_no, 'RJ14AB1234')
  assert.equal(r.chassis_no, 'MAT123')
  assert.equal(r.mobile, '9829012345')
  assert.ok(!('CUSTOMER_PAN' in r) && !Object.values(r).includes('ABCDE1234F'), 'PAN must not be carried')
  assert.ok(p.dropped.includes('CUSTOMER_PAN') && p.dropped.includes('DOB'))
  assert.deepEqual(autoPospMap(p.rows, [{ employee_code: 'E1', employee_name: 'raunak jain' }]), { 'RAUNAK JAIN': 'E1' })
})

const stGrid: Grid = [
  ['HDFC BANK Ltd.', '', '', '', '', '', ''],
  ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  ['02/12/26', 'UPI/412345678901/RAVI KUMAR/ravi@okaxis/x', '0000412345678901', '02/12/26', '', '10,500.00', '1,10,500.00'],
  ['02/12/26', 'CASH DEPOSIT', '', '02/12/26', '', '500.00', '1,11,000.00'],
  ['02/12/26', 'CASH DEPOSIT', '', '02/12/26', '', '500.00', '1,11,000.00'],
  ['10/12/26', 'NEFT-RFD1-NEELAM', 'RFD1', '10/12/26', '500.00', '', '1,10,500.00'],
  ['Total', '', '', '', '', '', ''],
]

ok('bank statement: header found below title rows, credits/debits split', () => {
  const b = parseBankStatement(stGrid, 'acct1')
  assert.equal(b.headerRow, 1)
  assert.equal(b.rows.length, 4)
  assert.equal(b.rows[0].credit, 10500); assert.equal(b.rows[0].utr, '412345678901'); assert.equal(b.rows[0].txn_date, '2026-12-02')
  assert.equal(b.rows[3].debit, 500)
  assert.equal(b.skipped, 1)
})

ok('bank statement: identical rows get distinct keys; re-parse is stable; other account differs', () => {
  const a = parseBankStatement(stGrid, 'acct1').rows.map((r) => r.dedupe_key)
  const again = parseBankStatement(stGrid, 'acct1').rows.map((r) => r.dedupe_key)
  assert.equal(new Set(a).size, a.length)
  assert.deepEqual(a, again)
  const other = parseBankStatement(stGrid, 'acct2').rows.map((r) => r.dedupe_key)
  assert.ok(a.every((k) => !other.includes(k)))
  assert.ok(a[0].includes('412345678901'), 'key includes the UTR, not just amount + date')
})

ok('single amount + Dr/Cr column layout', () => {
  const g: Grid = [['Txn Date', 'Description', 'Amount', 'Dr/Cr', 'Balance'], ['05-Dec-2026', 'IMPS/123456789012/SURESH', '2,000', 'CR', '5000'], ['06-Dec-2026', 'CHG', '20', 'DR', '4980']]
  const b = parseBankStatement(g, 'x')
  assert.equal(b.rows[0].credit, 2000); assert.equal(b.rows[1].debit, 20)
})

const real = process.env.IRA_POLICY_CSV
if (real) {
  ok(`real policy report ${real}`, () => {
    const wb = read(readFileSync(real, 'utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true })
    const grid = utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '', blankrows: false }).map((r) => r.map((c) => String(c ?? '').trim()))
    const p = parsePolicyReport(grid)
    const bad = p.rows.filter((r) => !r.policy_no || !r.insurer_name || !r.start_date || r.gross_premium === null)
    console.log(`    rows ${p.rows.length}, invalid ${bad.length}, mapped ${p.mapped.length}, dropped ${p.dropped.length}, gross ${p.rows.reduce((a, r) => a + (r.gross_premium ?? 0), 0)}`)
    assert.equal(bad.length, 0)
    assert.ok(p.rows.every((r) => !String(r.policy_no).startsWith("'")))
  })
}
console.log(`ira-parsers: ${passed} checks passed`)
