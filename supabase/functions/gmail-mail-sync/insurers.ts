/**
 * Reads claim, vehicle and amounts from insurer mails and their attachments with fixed rules (no AI, no guessing).
 * `need` lists what could not be read, for a person to check. A payment whose own amounts do not add up is never `ok`.
 */
/** Raise it when a rule changes: every insurer mail is then read again. */
export const RULES_VERSION = 2
export const SENDERS = ['icicilombard.com', 'tataaig.com', 'hdfcergo.com']

/** An attachment, opened: the rows of a spreadsheet's first sheet, or the text of a PDF. */
export type OpenedFile = { name: string; rows?: unknown[][]; text?: string }
export type InsurerMail = { from: string; subject: string; html?: string | null; text?: string | null }
export type Reading = {
  insurer: 'ICICI Lombard' | 'Tata AIG' | 'HDFC ERGO'
  kind: 'payment' | 'liability'
  claim: string | null
  vehicle: string | null
  chassis: string | null // a new car has no number yet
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
  /** Which attachment the rule needs. */
  file?: RegExp
  /** One mail can hold several payments. */
  readFile?: (found: Found, file: OpenedFile) => Found[]
  /** Amounts that must be equal, to the rupee or two the insurer rounds: [what, one side, other side]. */
  adds?: (f: Found) => [string, number, number][]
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
/** The rows of a sheet as { HEADING: value }. */
const table = (rows: unknown[][] = []) => {
  const head = (rows[0] ?? []).map((h) => String(h ?? '').trim().toUpperCase())
  return rows.slice(1).filter((r) => r.some((c) => c !== null && c !== undefined && c !== ''))
    .map((r) => Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? '').trim()])))
}
const amount = (s: string | undefined) => (s && /^-?[0-9.]+$/.test(s.replace(/,/g, '')) ? Math.round(Number(s.replace(/,/g, '')) * 100) / 100 : null)
/** 2026-12-24, or Excel's day number. */
const day = (s: string | undefined) => {
  if (s && /^\d{4}-\d\d-\d\d/.test(s)) return s.slice(0, 10)
  const n = Number(s)
  return n > 40000 && n < 60000 ? new Date(Math.floor(n - 25569) * 86400000).toISOString().slice(0, 10) : null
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
    adds: (f) => [['net + TDS = liability', f.net! + f.tds!, f.liability!]],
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
    // TDS, UTR and date are only in the attached .xls. The mail says GST is paid later, so net leaves it out; the
    // sheet's own FINALAmountPAID includes it. The sheet has whole rupees, the mail text has the paise.
    // The later GST mails have the same subject and their own UTR; they only repeat the base amount, so base is 0.
    insurer: 'ICICI Lombard', kind: 'payment', from: /@icicilombard\.com$/, subject: /^fund transfer for motor claim/i,
    must: ['claim', 'vehicle', 'base', 'gst', 'net', 'tds', 'utr', 'paid_on'],
    read: (s, b) => ({
      claim: claimNo(one(s, /motor claim\s+([A-Z0-9/-]+)/i)), vehicle: vehicleNo(one(s, /vehicle no\.?\s+(.+?)\s*$/i)),
      base: /base amount was paid earlier/i.test(b) ? 0 : money(b, 'base amount paid:\\s*rs\\.?'), gst: money(b, 'total gst amount:\\s*rs\\.?'),
    }),
    file: /\.xlsx?$/i,
    readFile: (f, file) => table(file.rows).filter((r) => claimNo(r.CLAIM_NO) === f.claim).map((r) => {
      const tds = amount(r.TDS_AMOUNT)
      const paid = f.base === 0 ? f.gst : f.base
      return {
        ...f, tds, net: tds === null || paid == null ? null : Math.round((paid - tds) * 100) / 100, liability: amount(r.GROSSAMOUNT),
        utr: r.BANKREFNO || null, paid_on: day(r.DEBITDATE), invoice_no: r.PARTINVOICENO || r.LABOURINVOICENO || null, invoice_amount: amount(r.INVOICEAMOUNT),
      }
    }),
    adds: (f) => [['base + GST = gross in the sheet', f.base! + f.gst!, f.liability ?? NaN]],
  },
  {
    // The amount is only in the attached PDF.
    insurer: 'HDFC ERGO', kind: 'liability', from: /@(services\.)?hdfcergo\.com$/, subject: /^(official hdfc ergo )?delivery order/i,
    must: ['claim', 'liability'],
    read: (_s, b) => ({
      claim: claimNo(one(b, /claim number:?\s+([A-Z0-9/-]+)/i)), vehicle: vehicleNo(one(b, /vehicle number:?\s+([A-Z0-9-]+)/i)),
    }),
    file: /delivery_order.*\.pdf$/i,
    readFile: (f, file) => {
      const t = (file.text ?? '').replace(/\s+/g, ' ')
      if (claimNo(one(t, /claim number:?\s*([A-Z0-9]+)/i)) !== f.claim) return [f]
      return [{ ...f, liability: money(t, 'final liability'), chassis: one(t, /\b(MAT[A-Z0-9]{14})\b/) }]
    },
  },
  {
    insurer: 'HDFC ERGO', kind: 'payment', from: /@(services\.)?hdfcergo\.com$/, subject: /^automated workshop paid data/i,
    must: ['claim', 'net', 'base', 'gst', 'tds', 'utr', 'paid_on'],
    read: () => ({}),
    file: /\.(zip|gz|xlsx?)$/i,
    readFile: (_f, file) => table(file.rows).map((r) => ({
      claim: claimNo(r.CLM_REFERENCE_NUM ?? null), vehicle: vehicleNo(r.POL_MOT_VEH_REGISTRATION_NUM ?? null), chassis: r.CHASSIS_NUM || null,
      base: amount(r.GROSS_PAID), gst: amount(r.CLM_TOT_GST_AMT), tds: amount(r.TDS), net: amount(r.NET_AMOUNT),
      utr: /[1-9]/.test(r.CHEQUE_NUMBER ?? '') ? r.CHEQUE_NUMBER : null, paid_on: day(r.CHEQUE_DATE), invoice_no: r.BILL_NO || null,
    })),
    adds: (f) => [['base + GST - TDS = net', f.base! + f.gst! - f.tds!, f.net!]],
  },
]

const ruleOf = (m: { from: string; subject: string }) => {
  const subject = m.subject.replace(/\s+/g, ' ').trim()
  return RULES.find((r) => r.from.test(m.from.trim().toLowerCase()) && r.subject.test(subject))
}
/** Which of the mail's attachments has to be opened for readInsurerMail; null: none. */
export function fileNeeded<T extends { name: string }>(m: { from: string; subject: string }, files: T[]): T | null {
  const want = ruleOf(m)?.file
  return (want && files.find((f) => want.test(f.name))) || null
}

/** One reading per payment. Empty: not a mail these rules know. Replies and forwards are not read: they quote old amounts. */
export function readInsurerMail(m: InsurerMail, file: OpenedFile | null = null): Reading[] {
  const rule = ruleOf(m)
  if (!rule) return []
  const text = rule.read(m.subject.replace(/\s+/g, ' ').trim(), plainText(m))
  const found = (file && rule.readFile?.(text, file)) || []
  return (found.length ? found : [text]).map((f) => {
    const need: string[] = rule.must.filter((k) => (f[k] ?? null) === null)
    if (!need.length) {
      for (const [what, a, b] of rule.adds?.(f) ?? []) if (!(Math.abs(a - b) <= 2)) need.push(`amounts do not add up: ${what}`)
    }
    return {
      insurer: rule.insurer, kind: rule.kind, claim: null, vehicle: null, chassis: null, net: null, base: null, gst: null, tds: null,
      liability: null, invoice_no: null, invoice_amount: null, utr: null, paid_on: null, ...f, need, ok: need.length === 0,
    }
  })
}
