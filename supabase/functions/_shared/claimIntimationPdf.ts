/**
 * Automated Insurer Motor Claim Form PDF Generator & Auto-Filler (DBL-0377).
 *
 * Uses `pdf-lib` (same dependency as `bodyshopEstimatePdf.ts`) to produce a print-ready,
 * customer-signature-ready Motor Claim Form PDF for any insurance company:
 *   1. AcroForm mode: if the insurer's uploaded PDF in `insurance-claim-forms` has interactive
 *      AcroForm fields, automatically fills matching fields and flattens for crisp printing.
 *   2. Overlay mode: if `settings_insurance_companies.claim_form_field_map` defines exact
 *      (page, x, y) coordinates for a flat PDF, stamps every value directly onto the blank lines.
 *   3. Insurer form + details sheet: for flat insurer PDFs without coordinates yet, the insurer's own
 *      blank form comes first, followed by a sheet with the details for filling it by hand.
 *   4. Standard Form mode: if the insurer has no uploaded blank PDF yet, generates the complete
 *      standalone A4 Motor Insurance Claim Intimation Form ready for printout and signature.
 */
import {
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFRadioGroup,
  PDFTextField,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from 'npm:pdf-lib@1.17.1'
import {
  buildSemanticFieldValues,
  resolveAcroFormFieldKey,
  type ClaimIntimationFormPayload,
} from './claimIntimationSchema.ts'
import { claimFormValues, findClaimFormMap, type ClaimFormMap } from './claimFormMaps.ts'

export type CoordinateFieldSpec = {
  key: string
  page: number // 0-indexed
  x: number
  y: number
  maxWidth?: number
  fontSize?: number
  maxLines?: number
}

export type ClaimFormFieldMap = {
  fields: CoordinateFieldSpec[]
}

export type GeneratedClaimPdfResult = {
  bytes: Uint8Array
  mode: 'acroform' | 'overlay' | 'schedule_with_template' | 'standard_form'
  filledFieldCount: number
  pageCount: number
  matchedAcroFields: string[]
}

export type PdfTemplateInspection = {
  pageCount: number
  pages: Array<{ index: number; width: number; height: number }>
  acroFieldCount: number
  acroFields: Array<{ name: string; type: string; mappedKey: string | null }>
}

const A4_W = 595.28
const A4_H = 841.89
const MARGIN = 28

const NAVY = rgb(0.098, 0.11, 0.278)
const TEAL = rgb(0.059, 0.4, 0.502)
const INK = rgb(0.08, 0.1, 0.15)
const MUTED = rgb(0.35, 0.4, 0.48)
const FILL_INK = rgb(0.05, 0.14, 0.44)
const BORDER = rgb(0.76, 0.8, 0.86)
const SOFT_BG = rgb(0.95, 0.968, 0.985)
const WHITE = rgb(1, 1, 1)

/** Standard PDF fonts are WinAnsi/Latin-1 only; sanitize safely so generation never throws. */
export function pdfPlain(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u20B9\s?/g, 'Rs. ')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]+/g, ' ')
    .trim()
}

function wrapLines(text: string, font: PDFFont, size: number, maxWidth: number, maxLines = 6): string[] {
  const clean = pdfPlain(text)
  if (!clean) return ['-']
  const out: string[] = []
  let line = ''
  for (let word of clean.split(' ')) {
    while (font.widthOfTextAtSize(word, size) > maxWidth && word.length > 2) {
      let cut = word.length - 1
      while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxWidth) cut--
      if (line) {
        out.push(line)
        line = ''
        if (out.length >= maxLines) return out
      }
      out.push(word.slice(0, cut))
      word = word.slice(cut)
      if (out.length >= maxLines) return out
    }
    const candidate = line ? `${line} ${word}` : word
    if (font.widthOfTextAtSize(candidate, size) > maxWidth) {
      if (line) out.push(line)
      line = word
      if (out.length >= maxLines) return out
    } else {
      line = candidate
    }
  }
  if (line && out.length < maxLines) out.push(line)
  return out.length ? out : ['-']
}

/** Build a clean, print-ready A4 Motor Claim Intimation Schedule & Customer Declaration PDF. */
async function buildSchedulePdf(
  payload: ClaimIntimationFormPayload,
  values: Record<string, string>,
  hasAttachedTemplate: boolean,
): Promise<PDFDocument> {
  const doc = await PDFDocument.create()
  const reg = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([A4_W, A4_H])
  const contentW = A4_W - MARGIN * 2
  let y = A4_H - MARGIN

  // Header Banner
  const headerH = 54
  page.drawRectangle({ x: MARGIN, y: y - headerH, width: contentW, height: headerH, color: NAVY })
  page.drawText(hasAttachedTemplate ? 'DETAILS FOR FILLING THE FORM BY HAND' : pdfPlain(values.insurer_name || 'MOTOR INSURANCE CLAIM FORM').toUpperCase(), {
    x: MARGIN + 12,
    y: y - 20,
    size: 13,
    font: bold,
    color: WHITE,
  })
  page.drawText(
    pdfPlain(
      hasAttachedTemplate
        ? 'FOR THE WORKSHOP ONLY. NOT A PART OF THE CLAIM FORM. DO NOT SIGN OR SEND THIS PAGE.'
        : 'MOTOR INSURANCE CLAIM INTIMATION FORM & CUSTOMER DECLARATION (READY FOR SIGNATURE)',
    ),
    { x: MARGIN + 12, y: y - 34, size: 7.8, font: reg, color: rgb(0.84, 0.91, 0.98) },
  )
  page.drawText(
    pdfPlain(`Ref: ${values.application_no || 'DRAFT'}  |  Date: ${values.declaration_date}  |  Workshop: Techwheels (First Mobital Pvt. Ltd.), Jaipur`),
    { x: MARGIN + 12, y: y - 46, size: 7.6, font: reg, color: rgb(0.95, 0.85, 0.35) },
  )
  y -= headerH + 10

  // Helper to draw a section title bar
  const drawSectionHeader = (title: string) => {
    const h = 16
    page.drawRectangle({ x: MARGIN, y: y - h, width: contentW, height: h, color: TEAL })
    page.drawText(pdfPlain(title), { x: MARGIN + 8, y: y - 11.5, size: 8.5, font: bold, color: WHITE })
    y -= h
  }

  // Helper to draw a 2-column or 3-column key-value grid row
  const drawGridRow = (cells: Array<{ label: string; value: string; span?: number }>, totalCols = 2) => {
    const unitW = contentW / totalCols
    let maxLines = 1
    const prepared = cells.map((cell) => {
      const colW = unitW * (cell.span ?? 1)
      const lines = wrapLines(cell.value || '-', bold, 8.6, colW - 12, 3)
      if (lines.length > maxLines) maxLines = lines.length
      return { ...cell, colW, lines }
    })
    const rowH = Math.max(24, 13 + maxLines * 10.5)
    let x = MARGIN
    for (const cell of prepared) {
      page.drawRectangle({
        x,
        y: y - rowH,
        width: cell.colW,
        height: rowH,
        color: WHITE,
        borderColor: BORDER,
        borderWidth: 0.6,
      })
      page.drawText(pdfPlain(cell.label).toUpperCase(), {
        x: x + 6,
        y: y - 9.5,
        size: 6.4,
        font: reg,
        color: MUTED,
      })
      cell.lines.forEach((ln, idx) => {
        page.drawText(ln, {
          x: x + 6,
          y: y - 19.5 - idx * 10.2,
          size: 8.6,
          font: bold,
          color: cell.value ? FILL_INK : MUTED,
        })
      })
      x += cell.colW
    }
    y -= rowH
  }

  // Section 1: Policy & Insurance Details
  drawSectionHeader('1. POLICY & INSURANCE DETAILS')
  drawGridRow([
    { label: 'Insurance Company', value: values.insurer_name, span: 2 },
    { label: 'Policy Number', value: values.policy_no, span: 1 },
  ], 3)
  drawGridRow([
    { label: 'Policy Valid Upto', value: values.policy_valid_upto },
    { label: 'Hypothecation / Financer', value: values.financer ? `${values.financer} (${values.financed})` : 'Not Financed' },
  ], 2)
  y -= 6

  // Section 2: Insured / Registered Owner Details
  drawSectionHeader('2. INSURED / REGISTERED OWNER DETAILS (AUTO-FILLED FROM RTO RC)')
  drawGridRow([
    { label: 'Insured / Owner Name', value: values.owner_name },
    { label: "Father's / Guardian Name", value: values.owner_father_name },
  ], 2)
  drawGridRow([
    { label: 'Customer Mobile No.', value: values.mobile },
    { label: 'Customer Email', value: values.email },
    { label: 'Owner Serial / RC Status', value: [values.owner_count ? `Owner #${values.owner_count}` : '', values.rc_status].filter(Boolean).join(' · ') },
  ], 3)
  drawGridRow([
    { label: 'Present / Correspondence Address', value: values.present_address, span: 2 },
  ], 2)
  y -= 6

  // Section 3: Vehicle Details
  drawSectionHeader('3. VEHICLE DETAILS (AUTO-FILLED FROM RTO RC)')
  drawGridRow([
    { label: 'Registration No.', value: values.reg_no_formatted || values.reg_no },
    { label: 'Make & Model', value: values.make_model },
    { label: 'Mfg. Month / Year', value: values.mfg_month_year },
  ], 3)
  drawGridRow([
    { label: 'Chassis Number', value: values.chassis_no },
    { label: 'Engine Number', value: values.engine_no },
    { label: 'Colour / Fuel / Norms', value: [values.colour, values.fuel_type, values.norms_type].filter(Boolean).join(' / ') },
  ], 3)
  drawGridRow([
    { label: 'Registration Date / RC Valid Upto', value: [values.reg_date, values.rc_expiry_date].filter(Boolean).join(' to ') },
    { label: 'RTO / Registering Authority', value: [values.rto_authority, values.rto_code].filter(Boolean).join(' · ') },
    { label: 'CC / Seating / Usage', value: [values.cubic_capacity ? `${values.cubic_capacity} cc` : '', values.seat_capacity ? `${values.seat_capacity} seats` : '', values.is_commercial].filter(Boolean).join(' · ') },
  ], 3)
  drawGridRow([
    { label: 'Vehicle Class / Body Type', value: [values.vehicle_class, values.body_type].filter(Boolean).join(' / ') },
    { label: 'PUCC No. & Valid Upto', value: [values.pucc_number, values.pucc_upto].filter(Boolean).join(' · ') },
    { label: 'Odometer / KM Reading', value: values.odometer_km ? `${values.odometer_km} km` : '' },
  ], 3)
  y -= 6

  // Section 4: Driver Details
  drawSectionHeader('4. DRIVER DETAILS (AT TIME OF ACCIDENT)')
  drawGridRow([
    { label: 'Driver Name', value: values.driver_name },
    { label: 'Relation to Insured', value: values.driver_relation },
    { label: 'Driving Licence No. & Valid Upto', value: [values.dl_no, values.dl_valid_till ? `Valid till ${values.dl_valid_till}` : ''].filter(Boolean).join(' · ') },
  ], 3)
  y -= 6

  // Section 5: Accident & Damage Details
  drawSectionHeader('5. ACCIDENT / LOSS & DAMAGE DETAILS')
  drawGridRow([
    { label: 'Date & Time of Accident', value: values.accident_datetime },
    { label: 'Place of Accident', value: values.accident_place, span: 2 },
  ], 3)
  drawGridRow([
    { label: 'Cause / Short Description of How Accident Happened', value: values.cause_of_loss, span: 2 },
  ], 2)
  drawGridRow([
    { label: 'Visible Damaged Parts / Area', value: values.damaged_parts || 'As per workshop inspection & estimate', span: 2 },
  ], 2)
  drawGridRow([
    { label: 'Reported to Police / FIR No.', value: values.police_reported === 'Yes' ? `Yes — ${values.police_fir_no || 'Details pending'}` : 'No' },
    { label: 'Third-Party Property Loss / Injury', value: values.third_party_injury },
    { label: 'Repairing Workshop', value: values.workshop_name },
  ], 3)
  y -= 8

  if (hasAttachedTemplate) return doc // the customer signs the insurer's form only

  // Section 6: Customer Declaration & Signature Box
  const declH = Math.max(106, Math.min(132, y - MARGIN))
  page.drawRectangle({
    x: MARGIN,
    y: y - declH,
    width: contentW,
    height: declH,
    color: SOFT_BG,
    borderColor: NAVY,
    borderWidth: 0.9,
  })
  page.drawText('6. INSURED / CUSTOMER DECLARATION & DISCHARGE AUTHORISATION', {
    x: MARGIN + 8,
    y: y - 13,
    size: 8.3,
    font: bold,
    color: NAVY,
  })
  const declText =
    'I/We hereby declare that the above particulars auto-fetched from the vehicle Registration Certificate (RC) and the accident/driver details provided by me/us are true, complete, and correct to the best of my/our knowledge and belief. I/We authorise First Mobital Pvt. Ltd. (Techwheels) to dismantle/inspect/repair the vehicle and process the cashless/reimbursement insurance claim with the insurer.'
  const declLines = wrapLines(declText, reg, 7.6, contentW - 16, 4)
  declLines.forEach((ln, idx) => {
    page.drawText(ln, { x: MARGIN + 8, y: y - 25 - idx * 9.8, size: 7.6, font: reg, color: INK })
  })

  // Signature lines at bottom of declaration box
  const sigY = y - declH + 22
  page.drawLine({ start: { x: MARGIN + 12, y: sigY }, end: { x: MARGIN + 190, y: sigY }, thickness: 0.8, color: NAVY })
  page.drawText('Signature of Insured / Customer', { x: MARGIN + 12, y: sigY - 11, size: 7.5, font: bold, color: NAVY })

  page.drawLine({ start: { x: MARGIN + 215, y: sigY }, end: { x: MARGIN + 355, y: sigY }, thickness: 0.8, color: NAVY })
  page.drawText(`Date: ${values.declaration_date}   Place: ${values.declaration_place}`, {
    x: MARGIN + 215,
    y: sigY - 11,
    size: 7.5,
    font: reg,
    color: INK,
  })

  page.drawLine({ start: { x: MARGIN + 375, y: sigY }, end: { x: MARGIN + contentW - 12, y: sigY }, thickness: 0.8, color: NAVY })
  page.drawText('Workshop / Service Advisor Stamp', { x: MARGIN + 375, y: sigY - 11, size: 7.5, font: bold, color: NAVY })

  // Footer
  page.drawText(
    pdfPlain(`Generated automatically by Techwheels Service Claim Intimation (${payload.application_no || 'DRAFT'}) · Vehicle ${values.reg_no_formatted || values.reg_no}`),
    { x: MARGIN, y: 12, size: 6.8, font: reg, color: MUTED },
  )

  return doc
}

/**
 * Opens an insurer's blank form. An edited PDF can hold an old and a new copy of one object; pdf-lib would save
 * both and the result opens nowhere, so such a file is rebuilt from its pages first.
 */
async function openTemplate(templateBytes: Uint8Array): Promise<PDFDocument> {
  const doc = await PDFDocument.load(templateBytes, { ignoreEncryption: true })
  if (!doc.context.enumerateIndirectObjects().some(([ref]) => ref.generationNumber > 0)) return doc
  const clean = await PDFDocument.create()
  for (const page of await clean.copyPages(doc, doc.getPageIndices())) clean.addPage(page)
  return clean
}

/**
 * Inspect an insurer PDF template to see page sizes and whether it contains fillable AcroForm fields.
 */
export async function inspectPdfTemplate(templateBytes: Uint8Array): Promise<PdfTemplateInspection> {
  const doc = await openTemplate(templateBytes)
  const pages = doc.getPages().map((p, index) => {
    const { width, height } = p.getSize()
    return { index, width: Math.round(width * 10) / 10, height: Math.round(height * 10) / 10 }
  })
  const acroFields: PdfTemplateInspection['acroFields'] = []
  try {
    const form = doc.getForm()
    for (const field of form.getFields()) {
      const name = field.getName()
      const type = field instanceof PDFTextField
        ? 'text'
        : field instanceof PDFCheckBox
          ? 'checkbox'
          : field instanceof PDFDropdown
            ? 'dropdown'
            : field instanceof PDFRadioGroup
              ? 'radio'
              : 'other'
      acroFields.push({ name, type, mappedKey: resolveAcroFormFieldKey(name) })
    }
  } catch {
    // No AcroForm dictionary in PDF
  }
  return {
    pageCount: pages.length,
    pages,
    acroFieldCount: acroFields.length,
    acroFields,
  }
}

/** Largest size, from `size` down to 5 pt, at which the text fits in the rows; at 5 pt the rest is cut with "...". */
function fitRows(text: string, font: PDFFont, size: number, widths: number[]): { lines: string[]; size: number } {
  const words = text.split(' ')
  for (let s = size; ; s -= 0.5) {
    const lines: string[] = []
    let i = 0
    for (const width of widths) {
      let line = ''
      while (i < words.length) {
        const next = line ? `${line} ${words[i]}` : words[i]
        if (font.widthOfTextAtSize(next, s) > width) break
        line = next
        i++
      }
      lines.push(line)
    }
    if (i >= words.length) return { lines, size: s }
    if (s <= 5) {
      const last = lines.length - 1
      let rest = [lines[last], ...words.slice(i)].filter(Boolean).join(' ')
      while (rest && font.widthOfTextAtSize(`${rest}...`, s) > widths[last]) rest = rest.slice(0, -1)
      lines[last] = `${rest}...`
      return { lines, size: s }
    }
  }
}

/** Fillable boxes would cover the printed details, and some insurers' boxes are too broken to flatten. */
function removeFormFields(doc: PDFDocument): void {
  for (const page of doc.getPages()) {
    const annots = page.node.Annots()
    if (!annots) continue
    for (let i = annots.size() - 1; i >= 0; i--) {
      if (annots.lookupMaybe(i, PDFDict)?.lookupMaybe(PDFName.of('Subtype'), PDFName) === PDFName.of('Widget')) annots.remove(i)
    }
  }
  doc.catalog.delete(PDFName.of('AcroForm'))
}

/** Print the details on the insurer's own form. Returns how many details were printed. */
function drawClaimFormMap(doc: PDFDocument, map: ClaimFormMap, values: Record<string, string>, font: PDFFont): number {
  const pages = doc.getPages()
  const u = map.unit
  let filled = 0
  for (const [p, x, y] of map.emptyBoxes ?? []) {
    const r = 5
    pages[p].drawRectangle({
      x: x * u - r, y: pages[p].getHeight() - y * u - r, width: r * 2, height: r * 2, borderColor: INK, borderWidth: 0.7,
    })
  }
  for (const item of map.items) {
    const page = pages[item.page]
    const value = pdfPlain(values[item.key] ?? '')
    if (!page || !value) continue
    filled++
    const top = page.getHeight()
    if (item.kind === 'tick') {
      const x = item.x * u
      const y = top - item.y * u
      const r = 3.6
      page.drawLine({ start: { x: x - r, y: y - r }, end: { x: x + r, y: y + r }, thickness: 1.4, color: FILL_INK })
      page.drawLine({ start: { x: x - r, y: y + r }, end: { x: x + r, y: y - r }, thickness: 1.4, color: FILL_INK })
    } else if (item.kind === 'circle') {
      page.drawEllipse({ x: item.x * u, y: top - item.y * u, xScale: 7, yScale: 5.5, borderColor: FILL_INK, borderWidth: 1.1 })
    } else if ((item.kind === 'boxes' && value.length <= item.count) || (item.kind === 'cells' && value.length < item.edges.length)) {
      for (let i = 0; i < value.length; i++) {
        const w = font.widthOfTextAtSize(value[i], map.size)
        const middle = item.kind === 'boxes' ? item.x + (i + 0.5) * item.pitch : (item.edges[i] + item.edges[i + 1]) / 2
        page.drawText(value[i], {
          x: middle * u - w / 2, y: top - item.y * u, size: map.size, font, color: FILL_INK,
        })
      }
    } else {
      const rows: Array<[number, number, number]> = item.kind === 'text' ? item.rows
        : item.kind === 'boxes' ? [[item.x + 3, item.y, item.pitch * item.count - 6]]
        : [[item.edges[0] + 2, item.y, item.edges[item.edges.length - 1] - item.edges[0] - 4]]
      // the measured width counts kerning, the printed text does not and comes out a little wider
      const fit = fitRows(value, font, map.size, rows.map((r) => r[2] * u * 0.98))
      fit.lines.forEach((line, i) => {
        if (item.kind === 'text' && item.cover) {
          page.drawRectangle({ x: rows[i][0] * u - 1, y: top - rows[i][1] * u - 2.5, width: rows[i][2] * u + 1, height: map.size + 2, color: WHITE })
        }
        if (line) page.drawText(line, { x: rows[i][0] * u, y: top - rows[i][1] * u, size: fit.size, font, color: FILL_INK })
      })
    }
  }
  return filled
}

/**
 * Generate the filled Motor Claim Form PDF for a given Claim Intimation application.
 */
export async function fillInsurerClaimFormPdf(args: {
  payload: ClaimIntimationFormPayload
  templateBytes?: Uint8Array | null
  fieldMap?: ClaimFormFieldMap | null
}): Promise<GeneratedClaimPdfResult> {
  const { payload, templateBytes, fieldMap } = args
  const values = buildSemanticFieldValues(payload)

  // The insurer's own form with exact positions: only that form is printed, no page of ours. An error here is
  // reported to the user; it must not turn into a form in our own format.
  const formMap = templateBytes ? await findClaimFormMap(templateBytes) : null
  if (templateBytes && formMap) {
    const doc = await openTemplate(templateBytes)
    const font = await doc.embedFont(StandardFonts.HelveticaBold)
    removeFormFields(doc)
    const filled = drawClaimFormMap(doc, formMap, claimFormValues(payload), font)
    return {
      bytes: await doc.save(),
      mode: 'overlay',
      filledFieldCount: filled,
      pageCount: doc.getPageCount(),
      matchedAcroFields: [],
    }
  }

  // Case A: Template PDF provided -> attempt Tier 1 (AcroForm) or Tier 2 (Coordinate Map) or Tier 3 (Schedule + Official Template)
  if (templateBytes && templateBytes.byteLength > 100) {
    try {
      const templateDoc = await openTemplate(templateBytes)
      const font = await templateDoc.embedFont(StandardFonts.Helvetica)
      const bold = await templateDoc.embedFont(StandardFonts.HelveticaBold)

      // Tier 1: Try native AcroForm filling
      const matchedAcroFields: string[] = []
      try {
        const form = templateDoc.getForm()
        const fields = form.getFields()
        if (fields.length > 0) {
          for (const field of fields) {
            const name = field.getName()
            const semanticKey = resolveAcroFormFieldKey(name)
            if (!semanticKey) continue
            const val = pdfPlain(values[semanticKey] ?? '')
            if (!val) continue
            try {
              if (field instanceof PDFTextField) {
                field.setText(val)
                matchedAcroFields.push(`${name}->${semanticKey}`)
              } else if (field instanceof PDFCheckBox) {
                if (/^(yes|true|1)$/i.test(val)) {
                  field.check()
                  matchedAcroFields.push(`${name}->${semanticKey}`)
                }
              } else if (field instanceof PDFDropdown) {
                const opts = field.getOptions()
                const hit = opts.find((o) => o.toLowerCase().includes(val.toLowerCase()))
                if (hit) {
                  field.select(hit)
                  matchedAcroFields.push(`${name}->${semanticKey}`)
                }
              }
            } catch {
              // Skip unsupported individual widget cleanly
            }
          }
          if (matchedAcroFields.length >= 4) {
            try {
              form.updateFieldAppearances(font)
              form.flatten()
            } catch {
              // Some PDFs fail flatten on exotic widgets; keep filled values intact
            }
            const bytes = await templateDoc.save()
            return {
              bytes,
              mode: 'acroform',
              filledFieldCount: matchedAcroFields.length,
              pageCount: templateDoc.getPageCount(),
              matchedAcroFields,
            }
          }
        }
      } catch {
        // Not an AcroForm PDF; continue to Tier 2 / Tier 3
      }

      // Tier 2: Coordinate overlay map configured on settings_insurance_companies.claim_form_field_map
      if (fieldMap && Array.isArray(fieldMap.fields) && fieldMap.fields.length > 0) {
        const pages = templateDoc.getPages()
        let filled = 0
        for (const spec of fieldMap.fields) {
          const page: PDFPage | undefined = pages[spec.page]
          if (!page) continue
          const val = pdfPlain(values[spec.key] ?? '')
          if (!val) continue
          const size = spec.fontSize ?? 9
          const maxWidth = spec.maxWidth ?? 220
          const lines = wrapLines(val, bold, size, maxWidth, spec.maxLines ?? 2)
          lines.forEach((ln, idx) => {
            page.drawText(ln, {
              x: spec.x,
              y: spec.y - idx * (size + 2),
              size,
              font: bold,
              color: FILL_INK,
            })
          })
          filled++
        }
        if (filled > 0) {
          const bytes = await templateDoc.save()
          return {
            bytes,
            mode: 'overlay',
            filledFieldCount: filled,
            pageCount: templateDoc.getPageCount(),
            matchedAcroFields: [],
          }
        }
      }

      // Tier 3: no positions for this exact file yet -> the insurer's own form, untouched, to be filled by hand; our
      // sheet with the details comes last, without a place to sign, so that it cannot pass for the insurer's form
      const sheet = await buildSchedulePdf(payload, values, true)
      for (const p of await templateDoc.copyPages(sheet, sheet.getPageIndices())) templateDoc.addPage(p)
      return {
        bytes: await templateDoc.save(),
        mode: 'schedule_with_template',
        filledFieldCount: 0,
        pageCount: templateDoc.getPageCount(),
        matchedAcroFields: [],
      }
    } catch (err) {
      // never print a form in our own format in place of the insurer's
      console.error('claimIntimationPdf template load failed:', err)
      throw new Error(`The claim form of ${values.insurer_name || 'the insurance company'} could not be filled. Upload the blank form again in Settings, Insurance companies.`)
    }
  }

  // Case B: no blank form uploaded for this insurer -> clean standalone A4 filled Motor Claim Form
  const standardDoc = await buildSchedulePdf(payload, values, false)
  const bytes = await standardDoc.save()
  return {
    bytes,
    mode: 'standard_form',
    filledFieldCount: Object.values(values).filter(Boolean).length,
    pageCount: standardDoc.getPageCount(),
    matchedAcroFields: [],
  }
}
