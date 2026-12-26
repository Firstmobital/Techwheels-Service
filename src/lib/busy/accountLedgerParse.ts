import { textDateYmd } from '../ist'
import { excelCellDateYmd } from '../excelDate'
import * as XLSX from 'xlsx'
import type { BusyPaymentMode } from '../api/accountsBusyPaymentExport'

export type BusyAccountLedgerRow = {
  voucher_no: string
  ledger_date: string
  amount: number
}

const VOUCHER_RE = /^(RApp|JApp)\//i

export function inferBusyLedgerPaymentMode(accountLabel: string): BusyPaymentMode | null {
  const u = accountLabel.toUpperCase()
  if (u.includes('CASH AT')) return 'cash'
  if (u.includes('PHONEPE')) return 'upi'
  if (u.includes('CARD SWIPE') || u.includes('SBI CARD')) return 'card'
  return null
}

function excelDateToIso(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return excelCellDateYmd(v)
  }
  if (typeof v === 'number') {
    const parsed = XLSX.SSF.parse_date_code(v)
    if (!parsed) return null
    const mm = String(parsed.m).padStart(2, '0')
    const dd = String(parsed.d).padStart(2, '0')
    return `${parsed.y}-${mm}-${dd}`
  }
  if (typeof v === 'string' && v.trim()) {
    return textDateYmd(v)
  }
  return null
}

function parseAmount(v: unknown): number {
  if (typeof v === 'number') return Math.round(v * 100) / 100
  const n = Number(String(v ?? '').replace(/,/g, '').trim())
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** Parse BUSY Comp0044 Account Ledger exports (cash / PhonePe / card). */
export function parseBusyAccountLedgerWorkbook(
  buffer: ArrayBuffer,
  expectedMode?: BusyPaymentMode,
): { rows: BusyAccountLedgerRow[]; accountLabel: string; detectedMode: BusyPaymentMode | null } {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  if (!sheet) throw new Error('Workbook has no sheets')

  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true })
  let accountLabel = ''
  for (const row of grid.slice(0, 12)) {
    if (!Array.isArray(row)) continue
    const cell = String(row[0] ?? '')
    if (cell.startsWith('Account :')) {
      accountLabel = cell.replace(/^Account\s*:\s*/i, '').trim()
      break
    }
  }
  const detectedMode = inferBusyLedgerPaymentMode(accountLabel)
  if (expectedMode && detectedMode && detectedMode !== expectedMode) {
    throw new Error(`Ledger account “${accountLabel}” looks like ${detectedMode.toUpperCase()}, but you selected ${expectedMode.toUpperCase()}.`)
  }

  let headerIdx = -1
  let dateCol = 0
  let vchCol = 2
  let debitCol = 4
  for (let i = 0; i < Math.min(grid.length, 40); i += 1) {
    const row = grid[i]
    if (!Array.isArray(row)) continue
    if (String(row[0] ?? '').trim().toLowerCase() === 'date') {
      headerIdx = i
      const hdr = row.map((c) => String(c ?? '').trim().toLowerCase())
      dateCol = hdr.indexOf('date')
      vchCol = hdr.findIndex((h) => h.includes('vch') || h.includes('bill'))
      debitCol = hdr.findIndex((h) => h.includes('debit'))
      if (dateCol < 0) dateCol = 0
      if (vchCol < 0) vchCol = 2
      if (debitCol < 0) debitCol = 4
      break
    }
  }
  if (headerIdx < 0) throw new Error('Could not find ledger column headers (Date / Vch/Bill No / Debit).')

  const rows: BusyAccountLedgerRow[] = []
  for (let i = headerIdx + 1; i < grid.length; i += 1) {
    const row = grid[i]
    if (!Array.isArray(row)) continue
    const voucher = String(row[vchCol] ?? '').trim()
    if (!VOUCHER_RE.test(voucher)) continue
    const debit = parseAmount(row[debitCol])
    if (debit <= 0) continue
    const ledgerDate = excelDateToIso(row[dateCol])
    if (!ledgerDate) continue
    rows.push({ voucher_no: voucher, ledger_date: ledgerDate, amount: debit })
  }

  if (rows.length === 0) {
    throw new Error('No RApp/JApp receipt vouchers with debit amounts found in this ledger.')
  }

  return { rows, accountLabel, detectedMode }
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}