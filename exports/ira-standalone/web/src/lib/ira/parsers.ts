/**
 * Insurance Renewal Accounts — file parsers (pure functions).
 *
 * Dealer-portal "Policy Summary Report" (CSV/XLSX) → renewal rows for bulk import. Only the fields the module
 * needs are kept; PAN, DOB, KYC, POSP PAN/Aadhaar, cheque and dealer codes are dropped here and never sent.
 */
import { read, utils } from 'xlsx'

export type Grid = string[][]

/** Read the first non-empty sheet of a CSV/XLS/XLSX as a grid of trimmed strings (no type guessing). */
export async function readGrid(file: File): Promise<Grid> {
  const buf = new Uint8Array(await file.arrayBuffer())
  const isText = /\.(csv|txt)$/i.test(file.name)
  const wb = isText
    ? read(new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, ''), { type: 'string', raw: true })
    : read(buf, { type: 'array', cellDates: false })
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    if (!ws) continue
    const rows = utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: false })
    const grid = rows.map((r) => r.map((c) => String(c ?? '').trim()))
    if (grid.some((r) => r.some((c) => c !== ''))) return grid
  }
  return []
}

export const normKey = (s: string | null | undefined) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

export function parseAmount(v: string | null | undefined): number | null {
  if (v === null || v === undefined) return null
  let s = String(v).trim()
  if (!s) return null
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  if (/\bDR\b/i.test(s)) neg = true
  s = s.replace(/(CR|DR|INR|Rs\.?|₹)/gi, '').replace(/,/g, '').replace(/\s/g, '')
  if (s.startsWith('-')) { neg = true; s = s.slice(1) }
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const n = Number(s)
  return neg ? -n : n
}

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 }

/** Indian bank/portal dates → YYYY-MM-DD. Day-first always (01/02/2026 = 1 Feb). Excel serials accepted. */
export function parseDate(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim()
  if (!s) return null
  const ymd = (y: number, m: number, d: number) => {
    if (y < 100) y += 2000
    if (m < 1 || m > 12 || d < 1 || d > 31) return null
    const dt = new Date(Date.UTC(y, m - 1, d))
    if (dt.getUTCMonth() !== m - 1) return null
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return ymd(+m[1], +m[2], +m[3])
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,4})[-/. ,]*(\d{2,4})/)
  if (m && MONTHS[m[2].toUpperCase()]) return ymd(+m[3], MONTHS[m[2].toUpperCase()], +m[1])
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (m) return ymd(+m[3], +m[2], +m[1])
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s))
    const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000)
    return dt.toISOString().slice(0, 10)
  }
  return null
}

// ----------------------------------------------------------------------------------------------
// 1. Policy Summary Report
// ----------------------------------------------------------------------------------------------

/** Source column (normalised) → renewal field. Anything not listed is not imported. */
export const POLICY_REPORT_MAP: Record<string, string> = {
  PRODUCTNAME: 'insurer_name',
  POLICYNO: 'policy_no',
  POLICYEFFECTIVEDATE: 'start_date',
  POLICYEXPIRYDATE: 'expiry_date',
  CUSTOMER: 'customer_name',
  POLICYTYPE: 'policy_type',
  PROPOSALTYPE: 'proposal_type',
  COVERTYPENAME: 'cover_type',
  MODELCODE: 'model',
  VARIANTCODE: 'variant',
  FUELTYPE: 'fuel_type',
  CHASSISNO: 'chassis_no',
  ENGINENO: 'engine_no',
  VEHREGISTNO: 'reg_no',
  MFGYEAR: 'mfg_year',
  CREATEDDATE: 'issue_date',
  PAYMENTGENERATED: 'payment_generated',
  PAYINSLIPNO: 'insurer_payment_ref',
  PAYMENTMODE: 'insurer_payment_mode',
  ODDISCPER: 'od_discount_percent',
  POSPNAME: 'posp_name',
  TOTALIDV: 'idv',
  ADDONPREMIUM: 'addon_premium',
  NETODPREMIUMA: 'od_premium',
  THIRDPARTYLIABILITY: 'tp_premium',
  PACOVER: 'pa_premium',
  NETPREMIUM: 'net_premium',
  SERVICETAX: 'total_gst',
  GROSSPREMIUM: 'gross_premium',
  MOBNO: 'mobile',
  INSUREDADDRESS: 'address',
  CURRENTNCBPERCENTAGE: 'ncb_percent',
  MAKENAME: 'make',
}

/** Columns we know about and deliberately drop (shown to the user as "Not imported"). */
export const POLICY_REPORT_DROPPED = ['CUSTOMER_PAN', 'DOB', 'KYC_REQ_NO', 'IC_KYC_NO', 'KYC_STATUS', 'CKYC_NO', 'POSP_PAN', 'POSP_Aadhaar',
  'CHEQUE_NO', 'CHEQUE_AMT', 'DEALER_CODE', 'DEALER_NAME', 'FinancierBranch', 'FiancierName', 'DOI']

const NUMERIC_POLICY_FIELDS = new Set(['idv', 'addon_premium', 'od_premium', 'tp_premium', 'pa_premium', 'net_premium', 'total_gst', 'gross_premium', 'od_discount_percent', 'ncb_percent', 'mfg_year'])
const DATE_POLICY_FIELDS = new Set(['start_date', 'expiry_date', 'issue_date'])

export interface PolicyRow {
  row_no: number
  insurer_name: string | null
  policy_no: string | null
  start_date: string | null
  expiry_date: string | null
  issue_date: string | null
  customer_name: string | null
  gross_premium: number | null
  posp_name: string | null
  chassis_no: string | null
  reg_no: string | null
  [k: string]: string | number | null
}

export interface PolicyParse {
  headerRow: number
  mapped: string[]
  dropped: string[]
  ignored: string[]
  rows: PolicyRow[]
}

export function isPolicyReport(grid: Grid): boolean {
  return findHeader(grid, ['POLICYNO', 'PRODUCTNAME', 'GROSSPREMIUM']) >= 0
}

function findHeader(grid: Grid, need: string[]): number {
  for (let i = 0; i < Math.min(grid.length, 30); i++) {
    const keys = new Set(grid[i].map(normKey))
    if (need.every((n) => keys.has(n))) return i
  }
  return -1
}

export function parsePolicyReport(grid: Grid): PolicyParse {
  const h = findHeader(grid, ['POLICYNO', 'PRODUCTNAME', 'GROSSPREMIUM'])
  if (h < 0) throw new Error('This does not look like a Policy Summary Report (POLICY_NO, PRODUCT_NAME and GrossPremium columns are needed).')
  const header = grid[h]
  const idx: Array<[number, string]> = []
  const mapped: string[] = []
  const ignored: string[] = []
  const droppedSet = new Set(POLICY_REPORT_DROPPED.map(normKey))
  const dropped: string[] = []
  const used = new Set<string>()
  header.forEach((col, i) => {
    const k = normKey(col)
    const field = POLICY_REPORT_MAP[k]
    if (field && !used.has(field)) { idx.push([i, field]); mapped.push(col); used.add(field) }
    else if (droppedSet.has(k)) dropped.push(col)
    else if (col) ignored.push(col)
  })
  const rows: PolicyRow[] = []
  for (let r = h + 1; r < grid.length; r++) {
    const line = grid[r]
    if (!line || line.every((c) => !c)) continue
    const row: Record<string, string | number | null> = { row_no: r + 1 }
    for (const [i, field] of idx) {
      let v: string | number | null = (line[i] ?? '').trim()
      if (field === 'policy_no') v = String(v).replace(/^'+/, '').trim()
      if (NUMERIC_POLICY_FIELDS.has(field)) v = parseAmount(String(v))
      else if (DATE_POLICY_FIELDS.has(field)) v = parseDate(String(v))
      else if (v === '') v = null
      row[field] = v
    }
    if (row.mobile) row.mobile = String(row.mobile).replace(/\D/g, '').slice(-10) || null
    if (row.reg_no) row.reg_no = String(row.reg_no).toUpperCase().replace(/\s+/g, '')
    if (row.chassis_no) row.chassis_no = String(row.chassis_no).toUpperCase().trim()
    rows.push(row as PolicyRow)
  }
  return { headerRow: h, mapped, dropped, ignored, rows }
}

/** POSP / salesperson names in the file → employee code by exact (case-insensitive) name match. */
export function autoPospMap(rows: PolicyRow[], employees: Array<{ employee_code: string; employee_name: string }>): Record<string, string> {
  const byName = new Map(employees.map((e) => [e.employee_name.trim().toUpperCase(), e.employee_code]))
  const out: Record<string, string> = {}
  for (const r of rows) {
    const n = String(r.posp_name ?? '').trim().toUpperCase()
    if (n && byName.has(n)) out[n] = byName.get(n)!
  }
  return out
}
