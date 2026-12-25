/**
 * Reads claim, vehicle and amounts from insurer mails with fixed rules (no AI, no guessing). Only the mail text:
 * `need` lists what is still missing (it is in an attachment, or the layout changed), so a person or the attachment
 * reader can fill it in. A mail whose own amounts do not add up is never `ok`.
 */
export type InsurerMail = { from: string; subject: string; html?: string | null; text?: string | null }
export type Reading = {
  insurer: 'ICICI Lombard' | 'Tata AIG' | 'HDFC ERGO'
  kind: 'payment' | 'liability'
  claim: string | null
  vehicle: string | null
  net: number | null // money into the bank, after TDS
  base: number | null // without GST
  gst: number | null
  tds: number | null
  liability: number | null // what the insurer pays for the car in total, before TDS
  invoice_no: string | null
  invoice_amount: number | null
  utr: string | null
  paid_on: string | null // YYYY-MM-DD
  need: string[]
  ok: boolean
}
type Found = Partial<Omit<Reading, 'insurer' | 'kind' | 'need' | 'ok'>>
type Rule = {
  insurer: Reading['insurer']
  kind: Reading['kind']
  from: RegExp
  subject: RegExp
  must: (keyof Found)[]
  read: (subject: string, body: string) => Found
  /** Amounts that must be equal: [what, one side, other side]. */
  adds?: (f: Found) => [string, number, number] | null
}

export function plainText(m: InsurerMail): string {
  return (m.html || m.text || '')
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|\u00a0/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

const one = (s: string, re: RegExp) => s.match(re)?.[1] ?? null
const NUM = '([0-9][0-9,]*(?:\\.[0-9]+)?)'
/** Some mails show 50830.72000000001. */
const money = (s: string, before: string) => {
  const v = one(s, new RegExp(`${before}\\s*${NUM}(?![0-9])`, 'i'))
  return v === null ? null : Math.round(Number(v.replace(/,/g, '')) * 100) / 100
}
const claimNo = (s: string | null) => s?.replace(/[^A-Z0-9]/gi, '').toUpperCase() || null
/** RJ60CC0052 or 22BH3383A; a new car has no number yet. */
const vehicleNo = (s: string | null) => {
  const v = claimNo(s)
  return v && /^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$/.test(v) ? v : null
}
const dmy = (s: string | null) => s?.replace(/^(\d\d)-(\d\d)-(\d{4})$/, '$3-$2-$1') ?? null

const RULES: Rule[] = [
  {
    insurer: 'Tata AIG', kind: 'payment', from: /@tataaig\.com$/, subject: /^your claim settlement is complete for claim no/i,
    must: ['claim', 'vehicle', 'net', 'gst', 'tds', 'liability', 'utr', 'paid_on'],
    read: (s, b) => ({
      claim: claimNo(one(s, /claim no\.?\s+([A-Z0-9/-]+)/i)),
      vehicle: vehicleNo(one(s, /vehicle no\.?\s+(.+?)\s+and insured/i)),
      net: money(b, 'net paid'), gst: money(b, 'gst amount'), tds: money(b, 'tds amount'),
      liability: money(b, 'liability/do amount'),
      invoice_no: one(b, /invoice number\s+([A-Z0-9/-]+)\s+invoice date/i), invoice_amount: money(b, 'invoice amount'),
      utr: one(b, /\/XUTR\/([A-Z0-9]+)/i), paid_on: dmy(one(b, /payment details\s*:\s*date\s+(\d\d-\d\d-\d{4})/i)),
    }),
    adds: (f) => ['net + TDS = liability', f.net! + f.tds!, f.liability!],
  },
  {
    insurer: 'Tata AIG', kind: 'liability', from: /@tataaig\.com$/, subject: /^liability for vehicle no.*against claim no/i,
    must: ['claim', 'liability'],
    read: (s, b) => ({
      claim: claimNo(one(s, /claim no\.?\s+([A-Z0-9/-]+)/i)),
      vehicle: vehicleNo(one(s, /vehicle no\.?\s+(.*?)\s*against claim/i)),
      liability: money(b, 'net liability for subject claim is\\s*rs\\.?'), tds: money(b, 'deduction of tds of\\s*rs\\.?'),
      invoice_amount: money(b, 'submitted, amounting to\\s*rs\\.?'),
    }),
  },
  {
    insurer: 'ICICI Lombard', kind: 'liability', from: /@icicilombard\.com$/, subject: /^liability for vehicle no/i,
    must: ['claim', 'vehicle', 'liability'],
    read: (s, b) => ({
      claim: claimNo(one(s, /claim no:?\s*([A-Z0-9/-]+)/i)), vehicle: vehicleNo(one(s, /vehicle no:?\s*(.+?)\s*& claim/i)),
      liability: money(b, 'claim no:?\\s*[A-Z0-9/-]+\\s*is\\s*rs\\.?'),
    }),
  },
  {
    // TDS, UTR and date are only in the attached .xls. GST is paid later, so it is not part of this payment.
    insurer: 'ICICI Lombard', kind: 'payment', from: /@icicilombard\.com$/, subject: /^fund transfer for motor claim/i,
    must: ['claim', 'vehicle', 'base', 'gst', 'net', 'tds', 'utr', 'paid_on'],
    read: (s, b) => ({
      claim: claimNo(one(s, /motor claim\s+([A-Z0-9/-]+)/i)), vehicle: vehicleNo(one(s, /vehicle no\.?\s+(.+?)\s*$/i)),
      base: money(b, 'base amount paid:\\s*rs\\.?'), gst: money(b, 'total gst amount:\\s*rs\\.?'),
    }),
  },
  {
    // The amount is only in the attached PDF.
    insurer: 'HDFC ERGO', kind: 'liability', from: /@(services\.)?hdfcergo\.com$/, subject: /^(official hdfc ergo )?delivery order/i,
    must: ['claim', 'liability'],
    read: (_s, b) => ({
      claim: claimNo(one(b, /claim number:?\s+([A-Z0-9/-]+)/i)), vehicle: vehicleNo(one(b, /vehicle number:?\s+([A-Z0-9-]+)/i)),
    }),
  },
]

/** Null: not a mail these rules know. Replies and forwards are not read: they quote old amounts. */
export function readInsurerMail(m: InsurerMail): Reading | null {
  const subject = m.subject.replace(/\s+/g, ' ').trim()
  const rule = RULES.find((r) => r.from.test(m.from.trim().toLowerCase()) && r.subject.test(subject))
  if (!rule) return null
  const f = rule.read(subject, plainText(m))
  const need: string[] = rule.must.filter((k) => (f[k] ?? null) === null)
  if (!need.length && rule.adds) {
    const [what, a, b] = rule.adds(f)!
    if (Math.abs(a - b) > 1) need.push(`amounts do not add up: ${what}`)
  }
  return {
    insurer: rule.insurer, kind: rule.kind, claim: null, vehicle: null, net: null, base: null, gst: null, tds: null, liability: null,
    invoice_no: null, invoice_amount: null, utr: null, paid_on: null, ...f, need, ok: need.length === 0,
  }
}
