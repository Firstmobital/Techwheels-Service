/**
 * The repair estimate as a PDF, in our own format (A4 landscape, several pages when needed). One template for EV and PV.
 * Prints only what the database approved (bodyshop_ai_estimate_approve): no amount is worked out here except
 * the section totals, which are plain sums of the printed lines.
 */
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'npm:pdf-lib@1.17.1'

export type EstimateLine = {
  section: 'visible' | 'possible'; kind: 'part' | 'labour' | 'paint' | 'consumable'; description: string
  part_no: string | null; labour_code: string | null; hsn: string | null; qty: number; rate: number | null; gst_pct: number
  taxable: number | null; cgst: number | null; sgst: number | null; total: number | null
}
export type EstimatePdfData = {
  number: string; version: number; approved_at: string; approved_by: string | null; lines: EstimateLine[]
  totals: { taxable: number; gst: number; total: number }
  customer_name: string | null; customer_phone: string | null; payment_type: string | null; insurer: string | null; claim_no: string | null
  reg_number: string; model: string | null; km: number | null; chassis: string | null; job_card_no: string | null; received_at: string | null; address?: string | null
}
export const COMPANY = { name: 'FIRST MOBITAL PVT. LTD.', gstin: '08AACCF2125Q1ZG' }

export const inr = (n: number | null | undefined) =>
  n == null ? '-' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const istDate = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10).split('-').reverse().join('/') : '-')

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const under100 = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim())
function whole(n: number): string {
  const parts: string[] = []
  for (const [size, name] of [[10_000_000, 'Crore'], [100_000, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']] as const) {
    if (n >= size) { const q = Math.floor(n / size); parts.push(`${q > 99 ? whole(q) : under100(q)} ${name}`); n %= size }
  }
  if (n) parts.push(under100(n))
  return parts.join(' ') || 'Zero'
}
export function inWords(amount: number): string {
  const paise = Math.round(amount * 100)
  const p = paise % 100
  return `Rupees ${whole(Math.floor(paise / 100))}${p ? ` and ${under100(p)} Paise` : ''} Only`
}

/** The built-in PDF fonts know Latin letters only; anything else becomes "?" instead of stopping the PDF. */
export const plain = (s: unknown) =>
  String(s ?? '').replace(/[\u2010-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u20B9\s?/g, 'Rs. ').replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]+/g, '?').trim()

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = []
  let line = ''
  for (let word of plain(text).split(' ')) {
    while (font.widthOfTextAtSize(word, size) > width) { // a long part number without spaces
      let n = word.length - 1
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--
      if (line) { out.push(line); line = '' }
      out.push(word.slice(0, n)); word = word.slice(n)
    }
    const next = line ? `${line} ${word}` : word
    if (font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word } else line = next
  }
  if (line) out.push(line)
  return out.length ? out : ['']
}

const W = 841.89, H = 595.28, M = 32
const BLUE = rgb(0.114, 0.306, 0.847), HEAD = rgb(0.91, 0.933, 0.988), SOFT = rgb(0.957, 0.961, 0.969), LINE = rgb(0.73, 0.73, 0.73), INK = rgb(0.07, 0.07, 0.07)
type Col = { t: string; w: number; r?: boolean }
const COLS: Col[] = [
  { t: 'Sr', w: 26 }, { t: 'Part / job code', w: 108 }, { t: 'Particulars', w: 205 }, { t: 'HSN/SAC', w: 60 }, { t: 'Qty', w: 34, r: true }, { t: 'Rate', w: 62, r: true },
  { t: 'Taxable', w: 66, r: true }, { t: 'GST %', w: 34, r: true }, { t: 'CGST', w: 56, r: true }, { t: 'SGST', w: 56, r: true }, { t: 'Total', w: 70.89, r: true },
]

export async function estimatePdf(d: EstimatePdfData, company = COMPANY): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const reg = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  pdf.setTitle(`Repair estimate ${d.number} v${d.version}`)
  let page!: PDFPage
  let y = 0
  const text = (s: string, x: number, yy: number, o: { size?: number; font?: PDFFont; right?: boolean; color?: ReturnType<typeof rgb> } = {}) => {
    const f = o.font ?? reg, size = o.size ?? 9, t = plain(s)
    page.drawText(t, { x: o.right ? x - f.widthOfTextAtSize(t, size) : x, y: yy, size, font: f, color: o.color ?? INK })
  }
  const newPage = () => {
    page = pdf.addPage([W, H]); y = H - M
    text(company.name, M, y - 12, { size: 15, font: bold })
    text(`GSTIN: ${company.gstin}`, M, y - 25)
    if (d.address) text(d.address, M, y - 36, { size: 8 })
    text('REPAIR ESTIMATE', W - M, y - 12, { size: 16, font: bold, right: true, color: BLUE })
    text(`Estimate no. ${d.number}   Version ${d.version}   Date ${istDate(d.approved_at)}`, W - M, y - 25, { right: true })
    y -= 42
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.5, color: BLUE })
    y -= 14
  }
  const room = (h: number) => { if (y - h < M + 14) { newPage(); return true } return false }

  newPage()
  const pay = d.payment_type === 'insurance' ? 'Insurance' : d.payment_type === 'cash' ? 'Cash' : d.payment_type === 'foc' ? 'FOC' : '-'
  const left = [['Customer', d.customer_name], ['Phone', d.customer_phone], ['Payment', pay], ...(d.payment_type === 'insurance' ? [['Insurer', d.insurer], ['Claim no.', d.claim_no]] : [])]
  const right = [['Vehicle', [d.model, d.reg_number].filter(Boolean).join('  ')], ['Chassis no.', d.chassis], ['Job card', d.job_card_no], ['Received', istDate(d.received_at)], ['KM', d.km == null ? null : String(d.km)]]
  ;[left, right].forEach((rows, i) => rows.forEach(([k, v], n) => {
    const x = i ? W / 2 + 10 : M
    text(`${k}:`, x, y - n * 13, { font: bold })
    text(wrap(v || '-', reg, 9, W / 2 - 110)[0], x + 68, y - n * 13)
  }))
  y -= Math.max(left.length, right.length) * 13 + 6

  const S = 8, LH = 10
  const row = (cells: string[], o: { bold?: boolean; fill?: ReturnType<typeof rgb> } = {}) => {
    const f = o.bold ? bold : reg
    const lines = cells.map((c, i) => wrap(c, f, S, COLS[i].w - 8))
    const h = Math.max(...lines.map((l) => l.length)) * LH + 6
    let x = M
    lines.forEach((l, i) => {
      page.drawRectangle({ x, y: y - h, width: COLS[i].w, height: h, borderColor: LINE, borderWidth: 0.5, color: o.fill })
      l.forEach((t, n) => text(t, COLS[i].r ? x + COLS[i].w - 4 : x + 4, y - 11 - n * LH, { size: S, font: f, right: COLS[i].r }))
      x += COLS[i].w
    })
    y -= h
    return h
  }
  const height = (cells: string[]) => Math.max(...cells.map((c, i) => wrap(c, reg, S, COLS[i].w - 8).length)) * LH + 6
  const table = (title: string, lines: EstimateLine[], sumLabel: string | null) => {
    if (!lines.length) return
    const head = () => row(COLS.map((c) => c.t), { bold: true, fill: HEAD })
    room(70)
    text(title, M, y - 10, { size: 10.5, font: bold }); y -= 17
    head()
    lines.forEach((l, i) => {
      const cells = [String(i + 1), l.part_no || l.labour_code || '-', l.section === 'possible' ? `${l.description} (confirm on dismantling)` : l.description, l.hsn || '-', String(l.qty), inr(l.rate), inr(l.taxable), String(l.gst_pct), inr(l.cgst), inr(l.sgst), inr(l.total)]
      if (room(height(cells))) head()
      row(cells)
    })
    if (sumLabel) {
      const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'total') => inr(Math.round(lines.reduce((n, l) => n + Number(l[k] ?? 0), 0) * 100) / 100)
      if (room(18)) head()
      row(['', '', sumLabel, '', '', '', sum('taxable'), '', sum('cgst'), sum('sgst'), sum('total')], { bold: true, fill: SOFT })
    }
    y -= 10
  }
  // seen damage first, then what may be damaged behind it; both are in the total (DBL-0331)
  const all = [...d.lines.filter((l) => l.section !== 'possible'), ...d.lines.filter((l) => l.section === 'possible')]
  table('A. Parts', all.filter((l) => l.kind === 'part'), 'Parts total')
  table('B. Labour, paint and consumables', all.filter((l) => l.kind !== 'part'), 'Labour total')

  room(62)
  for (const [k, v, big] of [['Taxable amount', d.totals.taxable, false], ['CGST + SGST', d.totals.gst, false], ['Total estimate', d.totals.total, true]] as const) {
    text(k, W - M - 230, y - 11, { size: big ? 12 : 9.5, font: big ? bold : reg })
    text(`Rs. ${inr(v)}`, W - M - 4, y - 11, { size: big ? 12 : 9.5, font: big ? bold : reg, right: true })
    y -= big ? 18 : 14
  }
  text(inWords(Number(d.totals.total)), W - M - 4, y - 8, { size: 8.5, right: true }); y -= 20

  const notes = ['This is an estimate, not a tax invoice. The final bill may change if more damage is found on dismantling.',
    ...(d.lines.some((l) => l.section === 'possible') ? ['Lines marked "confirm on dismantling" are in the total. They are billed only if found damaged.'] : []),
    'Part prices are as on the estimate date.', 'Subject to JAIPUR jurisdiction. E. & O. E.']
  room(notes.length * 11 + 68)
  text('Notes', M, y - 9, { font: bold, size: 8.5 }); y -= 20
  notes.forEach((n, i) => { text(`${i + 1}. ${n}`, M, y, { size: 8 }); y -= 11 })
  y -= 34
  text('Customer signature', M, y, { size: 8.5 })
  text(`For ${company.name}`, W - M, y + 24, { size: 8.5, right: true })
  text(d.approved_by ? `Approved by ${d.approved_by}` : 'Authorized signatory', W - M, y, { size: 8.5, right: true })

  const pages = pdf.getPages()
  pages.forEach((p, i) => p.drawText(plain(`${d.reg_number}   ${d.number} v${d.version}   Page ${i + 1} of ${pages.length}`), { x: M, y: 18, size: 7.5, font: reg, color: rgb(0.35, 0.35, 0.35) }))
  return await pdf.save()
}
