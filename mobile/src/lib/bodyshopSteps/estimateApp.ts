/**
 * Estimate screen (step 2) in the app. Pure functions only (tested in estimateApp.test.ts).
 * The step gate is in the database: estimate amount > 0 on the card, and for cash cars the
 * customer's OK (customer_approved).
 */
import type { PaymentType } from './appSteps'

/** Above this the app asks "are you sure?" (a typo like an extra zero). */
export const BIG_ESTIMATE = 1_000_000

/** "38,400" / "₹ 38400.50" → 38400.5; empty, zero, negative or not a number → null. */
export function parseRupees(text: string): number | null {
  const t = String(text ?? '').replace(/[₹,\s]/g, '')
  if (!t || !/^\d+(\.\d{0,2})?$/.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 38400 → "₹38,400" (Indian grouping); null → "—". */
export function formatRupees(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  const v = Number(n)
  const whole = Math.trunc(v)
  const paise = Math.round((v - whole) * 100)
  return `₹${whole.toLocaleString('en-IN')}${paise ? `.${String(paise).padStart(2, '0')}` : ''}`
}

/** Text for the amount box, from the saved value. */
export function amountInput(n: number | null | undefined): string {
  return n != null && Number(n) > 0 ? String(Number(n)) : ''
}

/** Only cash cars need the customer's OK in step 2 (insurance cars: the insurer approves in step 4). */
export function needsCustomerOk(pt: PaymentType | null | undefined): boolean {
  return pt === 'cash'
}

export const OK_HOW: readonly { value: string; label: string }[] = [
  { value: 'whatsapp', label: 'On WhatsApp' },
  { value: 'in_person', label: 'In person / signed' },
  { value: 'phone', label: 'On a call' },
]

/** What the estimate step still needs, in plain words, for the footer. */
export function estimateLeft(p: { amount: number | null; hasDoc: boolean; pt: PaymentType | null | undefined; customerOk: boolean }): string[] {
  const left: string[] = []
  if (!p.amount) left.push('save the estimate amount')
  if (!p.hasDoc) left.push('upload the estimate document (recommended)')
  if (needsCustomerOk(p.pt) && !p.customerOk) left.push("record the customer's OK")
  return left
}
