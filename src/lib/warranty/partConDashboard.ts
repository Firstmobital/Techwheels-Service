/**
 * PART CON billing aggregates (Tata PART CON xlsx → warranty_part_con_data).
 * Mirrors scripts/warranty-hindi-dashboard-engine.mjs PART CON rules.
 */
import { excelCellDateYmd } from '../excelDate'
import { normalizeDmsNumber } from './dashboardModel'
import type { ManagementCategory } from './managementCategoryDashboard'

function ymdFromPartConDate(raw: unknown): string | null {
  if (raw == null || raw === '') return null
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return excelCellDateYmd(raw)
  }
  const s = String(raw).trim()
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/)
  if (dmy) {
    const dd = dmy[1]!.padStart(2, '0')
    const mm = dmy[2]!.padStart(2, '0')
    return `${dmy[3]}-${mm}-${dd}`
  }
  const n = Number(s)
  if (Number.isFinite(n) && n > 20000 && n < 60000) {
    const base = new Date(Date.UTC(1899, 11, 30))
    base.setUTCDate(base.getUTCDate() + Math.floor(n))
    return base.toISOString().slice(0, 10)
  }
  return null
}

export function partConRowReportingYmd(flat: Record<string, unknown>): string | null {
  for (const key of [
    'Date',
    'Invoice Date',
    'Order Date',
    'Billing Date',
    'invoice_date',
    'order_date',
    'Bill Date',
  ]) {
    const ymd = ymdFromPartConDate(flat[key])
    if (ymd) return ymd
  }
  return null
}

function ymdInRange(ymd: string, periodFrom: string | null, periodTo: string | null): boolean {
  if (periodFrom && ymd < periodFrom) return false
  if (periodTo && ymd > periodTo) return false
  return true
}

export const PART_CON_TABLE = 'warranty_part_con_data'

const PARTCON_BILLING_TO_CAT: Record<string, ManagementCategory> = {
  Warranty: 'Warranty',
  Updation: 'Updation',
  Goodwill: 'Goodwill',
  TMPCAMC: 'AMC',
  AMC: 'AMC',
  EXTDWAR: 'Warranty',
  'Part Warranty': 'Warranty',
}

export interface PartConSourceRow {
  source_row_data?: Record<string, unknown>
}

function toNum(v: unknown): number {
  if (v == null || v === '') return 0
  const cleaned = String(v).replace(/Rs\.?/gi, '').replace(/,/g, '').trim()
  const n = parseFloat(cleaned)
  return Number.isFinite(n) ? n : 0
}

function field(row: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = row[k]
    if (v != null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

export interface PartConCategoryTotals {
  partConJcs: number
  partConValue: number
  jcDrill: Array<{ jc: string; value: number }>
}

export type PartConByManagementCategory = Record<ManagementCategory, PartConCategoryTotals>

const EMPTY_CAT = (): PartConCategoryTotals => ({ partConJcs: 0, partConValue: 0, jcDrill: [] })

export function emptyPartConByCategory(categories: readonly ManagementCategory[]): PartConByManagementCategory {
  return Object.fromEntries(categories.map((c) => [c, EMPTY_CAT()])) as PartConByManagementCategory
}

/** Scope PART CON lines to dashboard reporting period (date on row, else JC present in scoped claims). */
export function filterPartConRowsForPeriod(
  rows: PartConSourceRow[],
  periodFrom: string | null,
  periodTo: string | null,
  scopedJobCards: ReadonlySet<string>,
): PartConSourceRow[] {
  if (!periodFrom && !periodTo) return rows
  return rows.filter((r) => {
    const flat = (r.source_row_data ?? {}) as Record<string, unknown>
    const jc = normalizeDmsNumber(field(flat, 'Order Number', 'order_number', 'Order #'))
    const rowYmd = partConRowReportingYmd(flat)
    if (rowYmd) return ymdInRange(rowYmd, periodFrom, periodTo)
    if (jc && scopedJobCards.has(jc)) return true
    return false
  })
}

export function buildPartConByCategory(
  rows: PartConSourceRow[],
  categories: readonly ManagementCategory[],
  cancelledJobCards: ReadonlySet<string>,
): PartConByManagementCategory {
  const acc = new Map<ManagementCategory, { jcs: Set<string>; value: number; jcValue: Map<string, number> }>()
  for (const cat of categories) acc.set(cat, { jcs: new Set(), value: 0, jcValue: new Map() })

  for (const r of rows) {
    const flat = (r.source_row_data ?? {}) as Record<string, unknown>
    const jc = normalizeDmsNumber(field(flat, 'Order Number', 'order_number', 'Order #'))
    if (!jc.startsWith('JC-') || cancelledJobCards.has(jc)) continue
    const billing = field(flat, 'Billing Type', 'billing_type')
    const cat = PARTCON_BILLING_TO_CAT[billing]
    if (!cat) continue
    const val = toNum(flat.Value ?? flat.value) + toNum(flat['Tax Amount After Discount'] ?? flat.tax_amount_after_discount)
    const bucket = acc.get(cat)!
    bucket.jcs.add(jc)
    bucket.value += val
    bucket.jcValue.set(jc, (bucket.jcValue.get(jc) ?? 0) + val)
  }

  const out = emptyPartConByCategory(categories)
  for (const cat of categories) {
    const b = acc.get(cat)!
    out[cat] = {
      partConJcs: b.jcs.size,
      partConValue: Math.round(b.value),
      jcDrill: [...b.jcValue.entries()].map(([jc, value]) => ({ jc, value: Math.round(value) })),
    }
  }
  return out
}