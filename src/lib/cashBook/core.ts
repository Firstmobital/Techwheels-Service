/**
 * Cash Book (DBL-0198) pure helpers: money formatting, vehicle / mobile normalisation,
 * advance recovery plans and the Tally cash-ledger Excel parser.
 * The database re-validates everything; these only give instant form feedback.
 * Covered by scripts/cash-book.harness.ts (npm run test:cash-book).
 */

const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 })

export function money(n: number | string | null | undefined): number {
  const v = Number(n ?? 0)
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0
}

export function formatInr(n: number | string | null | undefined): string {
  return `₹${INR.format(money(n))}`
}

/** Same rule as public.cash_book_normalize_reg: upper case, letters and digits only. */
export function normalizeReg(raw: string | null | undefined): string {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Same pattern as public.cash_book_reg_is_valid (e.g. RJ60CD2307, RJ14C1234, 26BH6041F). */
export const REG_PATTERN = /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/

export function isValidReg(raw: string | null | undefined): boolean {
  return REG_PATTERN.test(normalizeReg(raw))
}

/** Last 10 digits of an Indian mobile (drops +91 / 0 prefixes). Empty when not 10 digits. */
export function normalizeMobile(raw: string | null | undefined): string {
  const d = String(raw ?? '').replace(/\D/g, '')
  if (d.length === 10) return d
  if (d.length === 11 && d.startsWith('0')) return d.slice(1)
  if (d.length === 12 && d.startsWith('91')) return d.slice(2)
  return ''
}

export function isValidMobile(raw: string | null | undefined): boolean {
  return /^[6-9][0-9]{9}$/.test(normalizeMobile(raw))
}

/** 'YYYY-MM-01' for the month after `month` (YYYY-MM-DD or YYYY-MM). */
export function addMonths(month: string, n: number): string {
  const y = Number(month.slice(0, 4))
  const m = Number(month.slice(5, 7)) - 1 + n
  const yy = y + Math.floor(m / 12)
  const mm = ((m % 12) + 12) % 12
  return `${yy}-${String(mm + 1).padStart(2, '0')}-01`
}

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`
}

export function formatMonth(month: string | null | undefined): string {
  if (!month) return ''
  const d = new Date(`${month.slice(0, 7)}-01T00:00:00`)
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return ''
  const d = new Date(`${date.slice(0, 10)}T00:00:00`)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })
}

export type RecoveryInstalment = { month: string; amount: number }

/**
 * Equal monthly instalments (whole rupees, the last one takes the remainder) starting at `firstMonth`.
 */
export function buildRecoveryPlan(amount: number, months: number, firstMonth: string): RecoveryInstalment[] {
  const total = money(amount)
  const n = Math.max(1, Math.floor(months))
  if (total <= 0) return []
  const each = Math.floor(total / n)
  const plan: RecoveryInstalment[] = []
  let left = total
  for (let i = 0; i < n; i += 1) {
    const amt = i === n - 1 ? money(left) : each
    if (amt <= 0) continue
    plan.push({ month: addMonths(firstMonth, i), amount: amt })
    left = money(left - amt)
  }
  return plan
}

/** FIFO preview of a recovery across advances (oldest first), mirroring cash_book_apply_salary_recovery. */
export function previewFifo(
  advances: Array<{ id: number; issue_date: string; outstanding: number }>,
  amount: number,
): Array<{ id: number; take: number; after: number }> {
  let left = money(amount)
  return [...advances]
    .sort((a, b) => a.issue_date.localeCompare(b.issue_date) || a.id - b.id)
    .map((a) => {
      const take = money(Math.min(left, Math.max(0, money(a.outstanding))))
      left = money(left - take)
      return { id: a.id, take, after: money(a.outstanding - take) }
    })
    .filter((x) => x.take > 0)
}

// ---------------------------------------------------------------------------
// Tally cash ledger Excel → import rows
// ---------------------------------------------------------------------------

export type TallyImportRow = {
  date: string
  type: string
  voucher_no: string
  account: string
  debit: number
  credit: number
  narration: string
  /** 1-based sheet row of the voucher line, for error messages. */
  sheet_row: number
}

export type TallyParseResult = {
  rows: TallyImportRow[]
  openingBalance: number | null
  closingBalance: number | null
  skipped: Array<{ sheet_row: number; reason: string }>
}

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function fullYear(y: number): number {
  return y < 100 ? 2000 + y : y
}

/** Excel serial, Date, '1-Nov-26', '01-11-2026', '01/11/2026', '2026-11-01' → 'YYYY-MM-DD'. */
export function parseTallyDate(v: unknown): string | null {
  if (v == null || v === '') return null
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 20000 && v < 80000) {
    const ms = Math.round((v - 25569) * 86400 * 1000)
    const d = new Date(ms)
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
  }
  const s = String(v).trim()
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
  if (m) return `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`
  m = /^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ,]+(\d{2,4})$/.exec(s)
  if (m && MONTHS[m[2].toUpperCase()]) {
    return `${fullYear(Number(m[3]))}-${pad2(MONTHS[m[2].toUpperCase()])}-${pad2(Number(m[1]))}`
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s)
  if (m) return `${fullYear(Number(m[3]))}-${pad2(Number(m[2]))}-${pad2(Number(m[1]))}`
  return null
}

export function parseAmount(v: unknown): number {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return money(v)
  const s = String(v).replace(/[₹,\s]/g, '').replace(/(Dr|Cr)\.?$/i, '')
  const n = Number(s)
  return Number.isFinite(n) ? money(Math.abs(n)) : 0
}

function cellText(v: unknown): string {
  if (v == null) return ''
  return String(v).replace(/\s+/g, ' ').trim()
}

type HeaderMap = { date: number; type: number; vch: number; account: number; debit: number; credit: number; narration: number }

function findHeader(rows: unknown[][]): { index: number; map: HeaderMap } | null {
  for (let i = 0; i < Math.min(rows.length, 40); i += 1) {
    const cells = (rows[i] ?? []).map((c) => cellText(c).toLowerCase())
    const at = (pred: (c: string) => boolean) => cells.findIndex(pred)
    const date = at((c) => c === 'date')
    const debit = at((c) => c.startsWith('debit'))
    const credit = at((c) => c.startsWith('credit'))
    if (date < 0 || debit < 0 || credit < 0) continue
    const type = at((c) => c === 'type' || c.startsWith('vch type') || c === 'voucher type')
    const vch = at((c) => c.startsWith('vch/bill') || c.startsWith('vch no') || c === 'voucher no' || c === 'voucher no.' || c.startsWith('vch/bill no'))
    const account = at((c) => c === 'account' || c === 'particulars' || c === 'ledger')
    const narration = at((c) => c.includes('narration'))
    if (type < 0 || vch < 0 || account < 0) continue
    return { index: i, map: { date, type, vch, account, debit, credit, narration } }
  }
  return null
}

/**
 * Parse a Tally cash-ledger export (sheet as array of rows). Recognises the header row
 * (Date, Type, Vch/Bill No, Account, Debit, Credit, Short Narration), joins narration
 * continuation rows (no date / type / amounts) onto the voucher above, and reads the
 * Opening / Closing Balance lines when present.
 */
export function parseTallyCashLedger(sheet: unknown[][]): TallyParseResult {
  const header = findHeader(sheet)
  if (!header) {
    throw new Error('Could not find the header row (Date, Type, Vch/Bill No, Account, Debit, Credit, Short Narration).')
  }
  const { map } = header
  const out: TallyImportRow[] = []
  const skipped: TallyParseResult['skipped'] = []
  let openingBalance: number | null = null
  let closingBalance: number | null = null
  let current: TallyImportRow | null = null
  // Tally repeats the date only on the first voucher of a day.
  let lastDate: string | null = null

  for (let i = header.index + 1; i < sheet.length; i += 1) {
    const r = sheet[i] ?? []
    const sheetRow = i + 1
    const rawDate = r[map.date]
    const type = cellText(r[map.type])
    const vch = cellText(r[map.vch])
    const account = cellText(r[map.account])
    const debit = parseAmount(r[map.debit])
    const credit = parseAmount(r[map.credit])
    const narration = map.narration >= 0 ? cellText(r[map.narration]) : ''
    const allText = r.map(cellText).filter(Boolean).join(' ')
    if (!allText) continue

    const label = `${account} ${allText}`.toLowerCase()
    if (/opening balance/.test(label)) {
      openingBalance = debit > 0 ? debit : credit > 0 ? -credit : openingBalance
      current = null
      continue
    }
    if (/closing balance/.test(label)) {
      closingBalance = debit > 0 ? debit : credit > 0 ? -credit : closingBalance
      current = null
      continue
    }
    if (!type && !vch && (debit > 0 || credit > 0)) {
      // Totals / current-total lines.
      current = null
      continue
    }

    const date = parseTallyDate(rawDate)
    if (type || vch) {
      const d: string | null = date ?? lastDate
      if (!d) {
        skipped.push({ sheet_row: sheetRow, reason: 'voucher without a date' })
        current = null
        continue
      }
      lastDate = d
      current = { date: d, type, voucher_no: vch, account, debit, credit, narration, sheet_row: sheetRow }
      out.push(current)
      continue
    }

    // Continuation row: narration (or wrapped account text) for the voucher above.
    if (current) {
      const extra = [account, narration].filter(Boolean).join(' ')
      current.narration = [current.narration, extra].filter(Boolean).join(' ').trim()
    } else {
      skipped.push({ sheet_row: sheetRow, reason: 'text row with no voucher above it' })
    }
  }
  return { rows: out, openingBalance, closingBalance, skipped }
}

/** Opening + Σdebit − Σcredit, to compare with the Tally closing before importing. */
export function tallyRunningClosing(opening: number, rows: Array<Pick<TallyImportRow, 'debit' | 'credit'>>): number {
  return money(rows.reduce((acc, r) => acc + money(r.debit) - money(r.credit), money(opening)))
}

// ---------------------------------------------------------------------------
// Voucher series defaults for a new branch (DBL-0200)
// ---------------------------------------------------------------------------

/** Indian financial year (April–March) of an ISO date, as used in voucher prefixes: 2026-12-11 → "26-27". */
export function financialYearLabel(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number)
  if (!y || !m) return ''
  const start = m >= 4 ? y : y - 1
  const yy = (n: number) => String(n % 100).padStart(2, '0')
  return `${yy(start)}-${yy(start + 1)}`
}

/** Three-letter branch code for voucher prefixes: "Ajmer Road" → "AJM", "Hawa Sadak" → "HAW". */
export function branchCode(name: string): string {
  return name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase()
}

export type SeriesType = 'RCPT' | 'PYMT' | 'CNTR'

/** Default prefix for a voucher type, e.g. "RCPT/26-27/AJM/". Empty while the branch name has no letters. */
export function defaultVoucherPrefix(type: SeriesType, branchName: string, isoToday: string): string {
  const code = branchCode(branchName)
  return code ? `${type}/${financialYearLabel(isoToday)}/${code}/` : ''
}

/** Voucher number as the database formats it: prefix + number, zero-padded to padWidth digits. */
export function formatVoucherNo(prefix: string, n: number, padWidth: number): string {
  return `${prefix}${padWidth > 0 ? String(n).padStart(padWidth, '0') : String(n)}`
}
