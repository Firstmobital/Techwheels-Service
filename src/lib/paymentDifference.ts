/** The arithmetic of an insurer payment that is not the DO amount (DBL-0344). No React, so that it can be tested alone. */
export const cents = (v: number) => Math.round(v * 100) / 100
export const plain = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** Universal Sompo's payment mails leave out the /00001. */
const claimKey = (v: string | null | undefined) => plain(v).replace(/^(CL\d{8})0000\d$/, '$1')

/** Is a mail's claim no. on the file? main: it is the file's own. second: a second one. none: the mail has no claim no. null: another one. */
export function claimOnFile(claim: string | null | undefined, file: { claim_no?: string | null; other_claims?: string[] }): 'main' | 'second' | 'none' | null {
  const k = claimKey(claim)
  if (!k) return 'none'
  const digits = (v: string) => v.replace(/\D/g, '')
  const own = claimKey(file.claim_no)
  if (own === k || (digits(k).length >= 8 && digits(own) === digits(k))) return 'main'
  return file.other_claims?.some((o) => claimKey(o) === k) ? 'second' : null
}

/** The claim no. of a file, with its second one. */
export const claimsText = (f: { claim_no?: string | null; other_claims?: string[] }) => [f.claim_no, ...(f.other_claims ?? [])].filter(Boolean).join(' + ')

export const partAmount = (p: { amount: string }) => cents(Number(p.amount) || 0)

/** this: the payment's own file. open: the rest stays in the list, as before. */
export type Where = 'this' | 'other' | 'hold' | 'open'

export interface Typed {
  /** What is left of the payment, money received. */
  left: number
  main: number
  gst: number
  tds: number
  /** What the insurer still owes on the payment's own file. */
  due: number
}

/** excess: the file would get more than its DO. rest: money of this payment that is on no file. short: the insurer paid less than the DO. */
export function difference({ left, main, gst, tds, due }: Typed) {
  const received = cents(main + gst)
  const excess = Math.max(cents(received + tds - due), 0)
  const rest = Math.max(cents(left - received), 0)
  const amount = Math.min(cents(excess + rest), cents(left))
  const none = excess <= 1 && rest <= 1
  return { excess, rest, amount: none ? 0 : amount, short: none && received > 0 ? Math.max(cents(due - received - tds), 0) : 0 }
}

/** What stays on the payment's own file when `out` goes elsewhere. GST keeps its figure as long as it can. */
export function ownPart(left: number, gst: number, out: number): { main: number; gst: number } {
  const main = cents(left - gst - out)
  return main >= 0 ? { main, gst } : { main: 0, gst: Math.max(cents(gst + main), 0) }
}

/** What the parts do not cover stays on hold. */
export function toHold(amount: number, parts: number[]): number {
  const hold = cents(amount - parts.reduce((a, p) => a + p, 0))
  return hold > 0 ? hold : 0
}

/** What to fill in for the rest of a payment when its own file still has room for it. onlyGst: the payment is a GST payment. */
export function restHere(p: { rest: number; due: number; onlyGst: boolean; tds: number | null; utr: string; lines: FileLine[] }): { main: number; gst: number; tds: number } {
  const amount = cents(Math.min(p.rest, Math.max(p.due, 0)))
  if (amount <= 1) return { main: 0, gst: 0, tds: 0 }
  const utr = plain(p.utr)
  const cut = p.lines.filter((l) => l.component === 'TDS' && utr.length >= 6 && plain(l.reference).includes(utr)).reduce((a, l) => a + l.amount, 0)
  const tds = utr.length >= 6 ? Math.max(cents((p.tds ?? 0) - cut), 0) : 0
  return { main: p.onlyGst ? 0 : amount, gst: p.onlyGst ? amount : 0, tds: amount + tds <= p.due + 1 ? tds : 0 }
}

/** The TDS in the DO mail that explains a difference, if one does. */
export const explains = (tds: number[] | undefined, amount: number) => (amount > 1 ? tds?.find((t) => Math.abs(t - amount) <= 2) : undefined)

export interface FileLine {
  component: string
  amount: number
  reference: string | null
}

/** Why an amount may not belong on a file. block: it cannot be posted there at all. */
export function partWarning(
  file: { do_amount?: number | null; insurance_due: number | null; insurance_lines: FileLine[] },
  amount: number,
  utr: string,
  show: (v: number) => string,
  ownPayment = false,
): { text: string; block: boolean } | null {
  if (!((file.do_amount ?? 0) > 0)) return { text: 'This file has no DO amount. Add its DO first.', block: true }
  if (!ownPayment && plain(utr).length >= 6 && file.insurance_lines.some((l) => plain(l.reference).includes(plain(utr))))
    return { text: 'This UTR is already on this file. Check that entry first.', block: true }
  if (amount > (file.insurance_due ?? 0) + 1) return { text: `The insurer owes only ${show(file.insurance_due ?? 0)} on this file.`, block: false }
  if (file.insurance_lines.some((l) => Math.abs(l.amount - amount) <= 1)) return { text: 'The same amount is already on this file.', block: false }
  return null
}

export interface SplitRow {
  split: number
  done_on: string
  paid_on: string | null
  utr: string | null
  insurer: string | null
  role: 'main' | 'part' | 'held'
  reg_number: string | null
  job_card_no: string | null
  main: number
  gst: number
  tds: number
  note: string | null
  by: string | null
}

const ROLE = { main: 'Own file', part: 'Other file', held: 'On hold' } as const

/** Opens in Excel. A text that starts like a formula is kept as text. */
export function splitsCsv(rows: SplitRow[]): string {
  const cell = (v: string | number | null) => {
    if (typeof v === 'number') return String(v)
    const t = v ?? ''
    return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`
  }
  const head = ['Split', 'Done on', 'Paid on', 'UTR', 'Insurer', 'Where', 'Car no.', 'Job card', 'Main', 'GST', 'TDS', 'Note', 'By']
  return [head.map(cell), ...rows.map((r) => [r.split, r.done_on, r.paid_on, r.utr, r.insurer, ROLE[r.role], r.reg_number, r.job_card_no, r.main, r.gst, r.tds, r.note, r.by].map(cell))]
    .map((r) => r.join(','))
    .join('\r\n')
}
