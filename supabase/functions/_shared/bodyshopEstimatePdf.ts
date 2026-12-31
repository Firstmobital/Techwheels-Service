/**
 * The repair estimate as a PDF in the format of the DMS "Estimate" print: the owner's sample of 31 Dec 2026 (DBL-0383).
 * One template for EV and PV. Positions, sizes and column widths are measured from that sample (US Letter, points).
 * Prints only what the database returned: no amount is worked out here except the parts and labour totals,
 * which are plain sums of the printed lines.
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
  reg_number: string; model: string | null; km: number | null; chassis: string | null; job_card_no: string | null; received_at: string | null
  job_card_date?: string | null; customer_address?: string | null; customer_gstin?: string | null; warranty_expired?: boolean | null
  /** not approved yet: printed for the advisor's own check, marked as a draft */
  draft?: boolean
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
  return `Rupees ${whole(Math.floor(paise / 100))}${p ? ` and ${under100(p)} Paise` : ''} Only.`
}

/** The built-in PDF fonts know Latin letters only; anything else becomes "?" instead of stopping the PDF. */
export const plain = (s: unknown) =>
  String(s ?? '').replace(/[\u2010-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u20B9\s?/g, 'Rs. ').replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]+/g, '?').trim()

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = []
  let line = ''
  // a line may also break after a hyphen, as in the DMS print
  for (const token of plain(text).split(' ').flatMap((w) => w.split(/(?<=[A-Za-z]-)(?=[A-Za-z])/).map((t, i) => ({ t, glue: i > 0 })))) {
    let word = token.t
    while (font.widthOfTextAtSize(word, size) > width) { // a long part number without spaces
      let n = word.length - 1
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--
      if (line) { out.push(line); line = '' }
      out.push(word.slice(0, n)); word = word.slice(n)
    }
    const next = line ? `${line}${token.glue ? '' : ' '}${word}` : word
    if (font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word } else line = next
  }
  if (line) out.push(line)
  return out.length ? out : ['']
}

const W = 612, H = 792
const INK = rgb(0, 0, 0), DATE = rgb(0.2, 0.2, 0.6), GREY = rgb(0.501, 0.501, 0.501), RED = rgb(0.75, 0.1, 0.1)
/** Left edges of the 0.5 pt column lines; the last one closes the table. */
const X = [12.7, 35.2, 62.2, 98.2, 161.2, 201.7, 233.2, 255.7, 282.7, 314.2, 345.7, 368.75, 395.75, 422.75, 444.7, 471.7, 507.7, 534.7, 570.7, 606.7]
const [SR, HSN, PART, NAME, TYPE, UOM, QTY, RATE, AMT, EXTRA, DISC, DISCP, , TAXABLE, CP, CA, SP, SA, TOTAL] = X.keys()
const FIRST_TOP = 471.81, NEXT_TOP = 719.75, HEAD_BOTTOM = 425.73, BOTTOM = 36
const STEP = 7.514
/** 87081090 is printed as 8708.10.90, as the DMS does. */
const hsnText = (h: string | null) => (h && /^\d{8}$/.test(h) ? `${h.slice(0, 4)}.${h.slice(4, 6)}.${h.slice(6)}` : h ?? '')

export async function estimatePdf(d: EstimatePdfData, company = COMPANY): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const F1 = await pdf.embedFont(StandardFonts.TimesRoman)
  const F2 = await pdf.embedFont(StandardFonts.HelveticaBold)
  const F3 = await pdf.embedFont(StandardFonts.Helvetica)
  const F4 = await pdf.embedFont(StandardFonts.TimesRomanBold)
  pdf.setTitle(`Estimate ${d.number} v${d.version}${d.draft ? ' DRAFT' : ''}`)
  let page!: PDFPage
  type Opt = { size?: number; font?: PDFFont; align?: 'left' | 'center' | 'right'; color?: ReturnType<typeof rgb> }
  const text = (s: string, x: number, y: number, o: Opt = {}) => {
    const f = o.font ?? F3, size = o.size ?? 9, t = plain(s)
    if (!t) return
    const w = o.align && o.align !== 'left' ? f.widthOfTextAtSize(t, size) : 0
    page.drawText(t, { x: o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x, y, size, font: f, color: o.color ?? INK })
  }
  const bar = (x: number, y: number, width: number, height: number) => page.drawRectangle({ x, y, width, height, color: INK })
  const newPage = () => {
    page = pdf.addPage([W, H])
    text('Report Generated for', 72, 24.994, { font: F1, size: 10 })
    text('on', 274.97, 24.994, { font: F1, size: 10 })
    text(istDate(d.approved_at), 284.97, 24.994, { font: F1, size: 8, color: DATE })
    if (d.draft) text('DRAFT - NOT APPROVED', W / 2, 745, { font: F2, size: 14, align: 'center', color: RED })
  }

  // ── Heading ──
  newPage()
  text('Estimate', 271.992, 698.828, { font: F2, size: 12 })
  text('Issued under GST Invoice Rules', 234.922, 686.766)
  text('Original', 384.1, 676.363); text(': For Recipient', 424.6, 676.363)
  text('Duplicate : For Supplier', 384.1, 665.959)

  text(wrap(d.customer_name || '-', F3, 8, 275)[0], 14.4, 645.302, { size: 8 })
  const left = [...(d.customer_address ? wrap(d.customer_address, F3, 9, 190).slice(0, 5) : []),
    `Phone No (Res,Off,Mob): , , ${d.customer_phone || ''}`, `Customer GSTIN : ${d.customer_gstin || ''}`, 'Place of Supply: 08-Rajasthan']
  left.forEach((t, i) => text(t, 14.4, 635.117 - i * 10.404))
  const right = [`Model : ${d.model || ''}`, `Vehicle Regn. No : ${d.reg_number}`, `Job Card No. : ${d.job_card_no || ''}`,
    `Job Card Date : ${d.job_card_date ? istDate(d.job_card_date) : ''}`, 'Service Request Type : Accident', `Chassis No : ${d.chassis || ''}`, `Kms. : ${d.km ?? ''}`,
    `Warranty Expired : ${d.warranty_expired == null ? '' : d.warranty_expired ? 'Y' : 'N'}`, `Dealer  GSTIN : ${company.gstin}`]
  right.forEach((t, i) => text(wrap(t, F3, 8, 295)[0], 302.4, 645.302 - i * 9.248, { size: 8 }))

  // ── Table ──
  text('Maintenance & Repair:', 18.35, 474.469, { font: F2, size: 11 })
  let top = FIRST_TOP // the top line of the table on this page
  let y = HEAD_BOTTOM // the line the next row starts under
  const mid = (i: number) => (X[i] + X[i + 1]) / 2 + 0.25
  bar(X[0], FIRST_TOP, 594.5, 0.5); bar(X[0], HEAD_BOTTOM, 594.5, 0.5); bar(X[CP], 447.385, 126.5, 0.5)
  const title = (i: number, first: number, lines: string[], size = 7.5, step = 8.925) =>
    lines.forEach((t, n) => text(t, mid(i), first - n * step, { font: F2, size, align: 'center' }))
  title(SR, 457.027, ['Sr', 'No']); title(HSN, 457.027, ['HSN/S', 'AC']); title(PART, 457.027, ['Part #']); title(NAME, 457.027, ['Particulars'])
  title(TYPE, 457.027, ['Type']); title(UOM, 457.027, ['UOM']); title(QTY, 457.027, ['Qty']); title(RATE, 457.027, ['Rate'])
  title(AMT, 457.027, ['Total', 'Amt', '(Base', 'Price)']); title(EXTRA, 457.027, ['Extra', 'chrg']); title(DISC, 457.027, ['Disc', 'Amt']); title(DISCP, 457.027, ['Disc', '%'])
  title(DISCP + 1, 456.542, ['Insura', 'nce', 'Liabili', 'ty %'], 8, 9.52); title(TAXABLE, 464.527, ['Taxa', 'ble', 'Amt'])
  text('CGST', 476.45, 457.027, { font: F2, size: 7.5, align: 'center' }); text('SGST/UTGST', 539.45, 457.027, { font: F2, size: 7.5, align: 'center' })
  title(TOTAL, 457.027, ['Total', 'Amt', '(Incl.', 'Taxes)'])
  for (const i of [CP, SP]) title(i, 440.588, ['Rate', '%'], 7, 8.33)
  for (const i of [CA, SA]) text('Amount', X[i] + 1.7, 440.588, { font: F2, size: 7 })

  /** Draws the column lines of this page, once its last row is known. */
  const closeTable = () => X.forEach((x, i) => {
    const under = top === FIRST_TOP && (i === CA || i === SA) // these two start under the CGST / SGST heading
    bar(x, y, 0.5, (under ? 447.385 : top) + 0.5 - y)
  })
  const S = 6.5
  const cell = (i: number, value: string, drop: number, o: Opt & { inset?: number } = {}) => {
    const size = o.size ?? S, inset = o.inset ?? 1.7
    const x = o.align === 'center' ? mid(i) : o.align === 'right' ? X[i + 1] - 1.7 : X[i] + inset
    wrap(value, F3, size, X[i + 1] - X[i] - 2.2).forEach((t, n) => text(t, x, y - drop - n * STEP, { size, align: o.align }))
  }
  const rowLines = (l: EstimateLine) => Math.max(...([[HSN, hsnText(l.hsn)], [PART, l.part_no || l.labour_code || ''], [NAME, l.description.toUpperCase()]] as const)
    .map(([i, t]) => wrap(t, F3, S, X[i + 1] - X[i] - 2.2).length))
  const row = (l: EstimateLine, n: number) => {
    const h = Math.max(26.5, rowLines(l) * STEP + 7)
    if (y - h < BOTTOM) { closeTable(); newPage(); top = y = NEXT_TOP; bar(X[0], NEXT_TOP, 594.5, 0.5) }
    const part = l.kind === 'part', has = l.rate != null, half = String(Number(l.gst_pct) / 2), C = { align: 'center' } as const, R = { align: 'right' } as const
    cell(SR, String(n), 12.591, { inset: part ? 3.5 : 1.7 })
    cell(HSN, hsnText(l.hsn) || (part || !l.labour_code ? '' : '998714'), 12.591)
    cell(PART, l.part_no || l.labour_code || '', 12.591)
    cell(NAME, l.description.toUpperCase(), 12.591)
    cell(TYPE, part ? 'Paid' : 'PAID', 12.591, C)
    if (part) cell(UOM, 'Each', 13.528, { ...C, size: 7.5 })
    cell(QTY, String(l.qty), 12.591, C)
    // as in the DMS: a part has rate and base price, labour stands under "Extra chrg"
    cell(RATE, !has ? '' : part ? inr(l.rate) : '0.00', 12.591, C)
    cell(AMT, !has ? '' : part ? inr(l.taxable) : '0.00', 12.591, C)
    if (!part && has) {
      const t = Number.isInteger(Number(l.taxable)) ? String(Number(l.taxable)) : Number(l.taxable).toFixed(2)
      cell(EXTRA, t, 13.528, { ...C, size: F3.widthOfTextAtSize(t, 7.5) > 29 ? 6 : 7.5 })
    }
    if (has) { cell(DISC, '0.00', 12.591, part ? {} : C); if (part) cell(DISCP, '0.00', 12.591) }
    cell(TAXABLE, has ? inr(l.taxable) : '', 6.091)
    cell(CP, half, 12.591, C); cell(SP, half, 12.591, C)
    cell(CA, has ? inr(l.cgst) : '', 12.591, R); cell(SA, has ? inr(l.sgst) : '', part ? 13.605 : 12.591, R)
    cell(TOTAL, has ? inr(l.total) : '', part ? 8.834 : 17.362, part ? {} : R)
    y -= h
    bar(X[0], y, 594.5, 0.5)
  }
  // seen damage first, then what may be damaged behind it; parts, then labour, one running number (as in the DMS)
  const all = [...d.lines.filter((l) => l.section !== 'possible'), ...d.lines.filter((l) => l.section === 'possible')]
  const parts = all.filter((l) => l.kind === 'part'), labour = all.filter((l) => l.kind !== 'part')
  ;[...parts, ...labour].forEach((l, i) => row(l, i + 1))
  closeTable()

  // ── Totals, notes, terms ── (kept together)
  if (y - 198 < BOTTOM) { newPage(); y = NEXT_TOP + 40 }
  const sum = (list: EstimateLine[]) => inr(Math.round(list.reduce((n, l) => n + Number(l.total ?? 0), 0) * 100) / 100)
  const END = 584.45
  const R = { align: 'right' } as const
  text('Sub Total:', 479.6, y - 54.674, R); text(inr(d.totals.taxable), END, y - 54.674, R)
  text('Total Tax :', 479.6, y - 66.077, R); text(inr(d.totals.gst), END, y - 65.14, { ...R, size: 8 })
  text('Final Parts Invoice Amount :', 14.4, y - 76.481); text(sum(parts), 185.4, y - 76.481)
  text('Final Labour Invoice Amount :', 479.6, y - 76.481, R); text(sum(labour), END, y - 76.481, R)
  text('Gross Amount:', 479.6, y - 86.885, R); text(inr(d.totals.total), END, y - 87.192, { ...R, font: F2 })
  text(inWords(Number(d.totals.total)), 14.4, y - 97.595)
  text('Tax Payable Under Reverse Charge - No', 14.4, y - 108.997, { font: F4, size: 10 })
  text('Note:', 14.4, y - 121.469, { font: F4, size: 11 }); text('.', 582.226, y - 120.931, { font: F2, size: 8 })
  text('1)  Insurance Liability % will only come for Insurance Job cards.', 36.4, y - 134.152)
  bar(9, y - 136.963, 580.85, 0.5)
  text('E. & O. E', 516.453, y - 152.731, { font: F2, size: 8 })
  text('Terms  and Conditions :', 14.4, y - 164.855, { font: F4, size: 11 })
  text('1) Goods once sold will not be taken back or exchanged except as required by law.', 14.4, y - 179.228, { size: 8 })
  text('2) Only the courts of JAIPUR shall have jurisdiction in any proceedings relating to this contract.', 14.4, y - 188.476, { size: 8 })
  y -= 200
  if (y - 48 < BOTTOM) { newPage(); y = NEXT_TOP }
  text(`For ${company.name}`, 587, y - 8.183, R)
  text('__________________', 584.5, y - 36.587, { ...R, color: GREY })
  text('Authorized signatory', 584.5, y - 46.991, R)
  return await pdf.save()
}
