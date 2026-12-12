/**
 * Repair Tracker board helpers: card wording ("what's next / what's missing"), reg / job-card
 * display, limit labels and sort order. Pure module (mobile can copy it).
 */
import { dayMinutes, DEFAULT_CALENDAR, type WorkCalendar } from './clock'
import type { PaymentType, StepStatus } from './steps'

/** "RJ60KA2140" → "RJ60 KA 2140"; BH series and odd values are left as typed (upper-case). */
export function formatRegNumber(reg: string | null | undefined): string {
  const raw = String(reg ?? '').trim().toUpperCase()
  const r = raw.replace(/[^A-Z0-9]/g, '')
  if (!r) return '—'
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(r)
  if (!m) return raw
  return [m[1] + m[2], m[3], m[4]].filter(Boolean).join(' ')
}

/** "JC-MBTPLT-JP1-2627-011077" → "JC 011077". No real job card yet → null. */
export function shortJobCard(jc: string | null | undefined, reg?: string | null): string | null {
  const v = String(jc ?? '').trim().toUpperCase()
  if (!v) return null
  const compact = v.replace(/[^A-Z0-9]/g, '')
  const regCompact = String(reg ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (regCompact && compact === regCompact) return null
  if (v === 'PENDING' || v === 'NA' || v === 'N/A') return null
  const m = /-(\d{6})$/.exec(v)
  return m ? `JC ${m[1]}` : v
}

/** Limit label for column headers: "2 hrs", "48 hrs" style for under a day, else "2 days". */
export function formatLimitLabel(limitMinutes: number, cal: WorkCalendar = DEFAULT_CALENDAR): string {
  const perDay = dayMinutes(cal)
  if (limitMinutes < perDay) {
    const h = limitMinutes / 60
    return `${Number.isInteger(h) ? h : h.toFixed(1)} hr${h === 1 ? '' : 's'}`
  }
  const d = limitMinutes / perDay
  if (Number.isInteger(d)) return `${d} day${d === 1 ? '' : 's'}`
  return `${(limitMinutes / 60).toFixed(0)} hrs`
}

function lc(label: string): string {
  // keep abbreviations (RC, DO, QC, DMS) as they are
  return /^[A-Z]{2,}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1)
}

export type NextTextInput = {
  step: number
  paymentType: PaymentType | null
  /** Missing checklist labels; null when not known (database not migrated yet). */
  missing: string[] | null
  overallStatus: string
  floor?: string | null
  customerSettlementKind?: string | null
  customerDiffAmount?: number | null
  oldStageLabel?: string | null
}

const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
export function formatInr(n: number): string {
  return `₹${INR.format(Math.round(n))}`
}

/** One plain line for the card: what's next or what's missing. */
export function nextText(c: NextTextInput): string {
  if (c.overallStatus === 'delivered') return 'Delivered'
  if (c.overallStatus === 'cancelled') return 'Repair cancelled'
  const prefix = c.step === 5 && c.floor ? `${c.floor} · ` : ''

  if (c.step === 9 && c.missing !== null) {
    if (c.paymentType === 'foc') return 'Free of cost: ready to hand over'
    const amt = Number(c.customerDiffAmount ?? 0)
    if (c.customerSettlementKind === 'refund' && amt) return `Refund ${formatInr(Math.abs(amt))} to customer`
    if (c.customerSettlementKind === 'due' && amt) return `Customer pays ${formatInr(Math.abs(amt))}`
  }

  if (c.missing === null) {
    return c.oldStageLabel ? `${prefix}Now: ${c.oldStageLabel}` : prefix.replace(/ · $/, '')
  }
  if (c.missing.length === 0) return `${prefix}Ready to move on`
  if (c.missing.length === 1) return `${prefix}Next: ${lc(c.missing[0])}`
  const shown = c.missing.slice(0, 2).map(lc).join(', ')
  const more = c.missing.length > 2 ? ` +${c.missing.length - 2} more` : ''
  return `${prefix}Missing: ${shown}${more}`
}

const STATUS_RANK: Record<StepStatus, number> = { overdue: 0, due_soon: 1, on_time: 2 }

/** Overdue first, then due soon, then on time; inside each, most time used first. */
export function compareBoardCards(
  a: { status: StepStatus | null; usedMinutes: number | null },
  b: { status: StepStatus | null; usedMinutes: number | null },
): number {
  const ra = a.status ? STATUS_RANK[a.status] : 3
  const rb = b.status ? STATUS_RANK[b.status] : 3
  if (ra !== rb) return ra - rb
  return (b.usedMinutes ?? 0) - (a.usedMinutes ?? 0)
}
