/**
 * WARRANTY-001 — PDI imports (Import page → Warranty Reports).
 *
 * Two separate populations:
 *  1. PDI Open Job Cards  → public.open_job_cards (existing table; rows with SR/Service Type = PDI only)
 *     Feeds the Warranty Dashboard "PDI open job cards" tab (open = closed_date_time IS NULL).
 *  2. PDI Claim Data      → public.warranty_pdi_claim_data (DBL-0203; raw rows kept verbatim in JSONB)
 *     Feeds the Warranty Dashboard PDI claim type (breakdown, register, PDI JC linkage).
 *
 * Header aliases below come from real source files only:
 *  - DMS open job card export headers already handled by openJobCardsColumnMapper ("Job Card #", "SR Type", ...).
 *  - Tata Motors OJC report ("JC FM 20.08.26.xlsx", sheet "PDI"): "JC #", "SR #", "Service Type",
 *    "Job Card Created Date", "Job Card Closed Date", "Registration No", "PPL", "Assigned To",
 *    "JC Open Days", "Job Card Delay Reason", "Sale Date", "KMs Run", "Division".
 * Branch resolution uses dealer codes / JC prefixes verified against production open_job_cards rows:
 *  3000840 / JC-MbtPlt-JP1 → Sitapura PV, 500A840 / JC-MbtPlt-JP2 → Sitapura EV, 3001440 / JC-FstMbl-FQ7 → Ajmer Road.
 */
import * as XLSX from 'xlsx'
import {
  buildOpenJobCardsInsertRow,
  mapOpenJobCardsHeaders,
  type OpenJobCardsParseError,
} from '../openJobCardsColumnMapper'

export const PDI_OPEN_JOB_CARD_EXTRA_ALIASES: Partial<Record<string, readonly string[]>> = {
  sr_type: ['Service Type'],
  created_date_time: ['Job Card Created Date'],
  closed_date_time: ['Job Card Closed Date'],
  vehicle_registration_number: ['Registration No'],
  parent_product_line: ['PPL'],
  sr_assigned_to: ['Assigned To'],
  open_for_days: ['JC Open Days'],
  delay_reason: ['Job Card Delay Reason'],
  vehicle_sale_date: ['Sale Date'],
  kms: ['KMs Run'],
}

export type OpenJobCardBranch = 'Sitapura PV' | 'Sitapura EV' | 'Ajmer Road'

/** The four Tata CRM download slots, in the same order as every other warranty import card. */
export const PDI_SLOTS = ['Ajmer Road PV', 'Ajmer Road EV', 'Sitapura PV', 'Sitapura EV'] as const
export type PdiSlot = (typeof PDI_SLOTS)[number]

/**
 * open_job_cards.branch is constrained to 'Ajmer Road' | 'Sitapura PV' | 'Sitapura EV' (open_job_cards_branch_check),
 * so both Ajmer Road slots store as 'Ajmer Road'.
 */
export function openJobCardBranchForSlot(slot: PdiSlot): OpenJobCardBranch {
  return slot.startsWith('Ajmer Road') ? 'Ajmer Road' : (slot as 'Sitapura PV' | 'Sitapura EV')
}

export function resolvePdiOpenJobCardBranch(
  division: unknown,
  jobCardNumber: unknown,
): OpenJobCardBranch | null {
  const div = String(division ?? '').toUpperCase()
  if (div.startsWith('500A840')) return 'Sitapura EV'
  if (div.startsWith('3000840')) return 'Sitapura PV'
  if (div.startsWith('3001440')) return 'Ajmer Road'
  const jc = String(jobCardNumber ?? '').toUpperCase().replace(/\s+/g, '')
  if (jc.startsWith('JC-MBTPLT-JP2')) return 'Sitapura EV'
  if (jc.startsWith('JC-MBTPLT-JP1')) return 'Sitapura PV'
  if (jc.startsWith('JC-FSTMBL-FQ7')) return 'Ajmer Road'
  return null
}

export interface PdiOpenJobCardBuildResult {
  rows: Record<string, unknown>[]
  totalRows: number
  skippedNonPdi: number
  skippedNoJobCard: number
  unresolvedBranch: { rowLabel: string; jobCardNumber: string }[]
  /** Rows whose dealer code / JC prefix belongs to a different branch than the slot the file was dropped in. */
  branchMismatch: { rowLabel: string; jobCardNumber: string; fileBranch: OpenJobCardBranch }[]
  parseErrors: OpenJobCardsParseError[]
  duplicateInFile: number
  byBranch: Record<string, number>
}

const PDI_DATETIME_COLUMNS = new Set(['created_date_time', 'completed_date_time', 'closed_date_time', 'effective_final_delivery_estimate_date'])
const PDI_DATE_COLUMNS = new Set(['vehicle_sale_date', 'vehicle_delivery_date', 'insurance_expiry_date', 'tm_invoice_date'])

/**
 * Excel stores DMS/Tata timestamps as IST wall-clock serials. Convert them explicitly (to the second) instead of
 * relying on the reader's Date conversion, which drifts by seconds for Asia/Kolkata and would shift the instant.
 */
export function excelSerialToIst(serial: number, withTime: boolean): string {
  const wall = new Date(Math.round((serial - 25569) * 86400) * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const ymd = `${wall.getUTCFullYear()}-${p(wall.getUTCMonth() + 1)}-${p(wall.getUTCDate())}`
  if (!withTime) return ymd
  return `${ymd}T${p(wall.getUTCHours())}:${p(wall.getUTCMinutes())}:${p(wall.getUTCSeconds())}+05:30`
}

/**
 * Text exports (UTF-16 TSV "xls", CSV) carry timestamps as "DD-MM-YYYY HH:MM[:SS][ AM/PM]" IST wall-clock text.
 * Returns an ISO string with the +05:30 offset, or null when the text is not in that form.
 */
export function istDateTimeTextToIso(text: string): string | null {
  const m = text
    .trim()
    .match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/)
  if (!m) return null
  const [, d, mo, y, hh = '0', mi = '0', ss = '0', ampm] = m
  let hour = Number(hh)
  if (ampm) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (ampm.toUpperCase() === 'PM' ? 12 : 0)
  }
  const day = Number(d)
  const month = Number(mo)
  const check = new Date(Date.UTC(Number(y), month - 1, day))
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || Number(mi) > 59 || Number(ss) > 59) {
    return null
  }
  const p = (n: number | string) => String(n).padStart(2, '0')
  return `${y}-${p(month)}-${p(day)}T${p(hour)}:${p(mi)}:${p(ss)}+05:30`
}

export interface SheetRows {
  sheetName: string
  rows: Record<string, unknown>[]
}

// ─── File reading ──────────────────────────────────────────────────────────────

export function workbookToSheets(wb: XLSX.WorkBook): SheetRows[] {
  return wb.SheetNames.map((sheetName) => ({
    sheetName,
    rows: XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: null, raw: true }),
  }))
}

const hasRows = (sheets: SheetRows[]) => sheets.some((s) => s.rows.length > 0)

/**
 * Tata CRM / TM "xls" downloads are often UTF-16 (or UTF-8) tab-separated text, not real workbooks. Same decoding
 * order as ImportPage.parseWorkbook: BOM-indicated encoding first, then the others.
 */
export function sheetsFromText(data: Uint8Array): SheetRows[] | null {
  const le = data.length >= 2 && data[0] === 0xff && data[1] === 0xfe
  const be = data.length >= 2 && data[0] === 0xfe && data[1] === 0xff
  const attempts: Array<string | undefined> = le
    ? ['utf-16le', 'utf-8', 'utf-16be', undefined]
    : be
      ? ['utf-16be', 'utf-8', 'utf-16le', undefined]
      : [undefined, 'utf-8', 'utf-16le', 'utf-16be']
  for (const encoding of attempts) {
    try {
      const text = new TextDecoder(encoding).decode(data).replace(/^\uFEFF/, '')
      if (!text.trim() || text.includes('\u0000')) continue
      const wb = XLSX.read(text, { type: 'string', raw: true, dense: true, FS: text.includes('\t') ? '\t' : ',' })
      const sheets = workbookToSheets(wb)
      if (hasRows(sheets)) return sheets
    } catch {
      // Try the next encoding.
    }
  }
  return null
}

/**
 * Reads a PDI upload the same way ImportPage.parseWorkbook does: raw: true (xlsx ships without cptable, so codepage
 * decoding of legacy .xls throws "Cannot read properties of undefined (reading 'utils')"), then text fallback.
 */
export function readPdiSpreadsheet(data: Uint8Array, fileName: string): SheetRows[] {
  const isCsv = /\.(csv|txt)$/i.test(fileName)
  if (isCsv) {
    const sheets = sheetsFromText(data)
    if (sheets) return sheets
  }
  try {
    // Dates stay as Excel serials; buildPdiOpenJobCardRows converts them as IST wall-clock time.
    const sheets = workbookToSheets(XLSX.read(data, { type: 'array', raw: true, dense: true }))
    if (hasRows(sheets)) return sheets
  } catch {
    // Fall back to text decoding below.
  }
  const sheets = sheetsFromText(data)
  if (sheets) return sheets
  throw new Error('Could not read this file. Use the .xlsx / .xls / .csv downloaded from Tata Motors CRM.')
}

/**
 * Builds open_job_cards upsert rows from one or more sheets. Only rows whose SR Type / Service Type is PDI
 * are kept, so other job card populations (Accident, Mech, ...) in the same workbook are never touched.
 * Rows are de-duplicated on (job_card_number, branch) — the table's unique key — last row wins.
 */
export function buildPdiOpenJobCardRows(sheets: SheetRows[], slot?: PdiSlot): PdiOpenJobCardBuildResult {
  const slotBranch = slot ? openJobCardBranchForSlot(slot) : null
  const result: PdiOpenJobCardBuildResult = {
    rows: [],
    totalRows: 0,
    skippedNonPdi: 0,
    skippedNoJobCard: 0,
    unresolvedBranch: [],
    branchMismatch: [],
    parseErrors: [],
    duplicateInFile: 0,
    byBranch: {},
  }
  const byKey = new Map<string, Record<string, unknown>>()

  for (const sheet of sheets) {
    if (sheet.rows.length === 0) continue
    const headers = Object.keys(sheet.rows[0])
    let mapping: Record<string, string>
    try {
      mapping = mapOpenJobCardsHeaders(headers, PDI_OPEN_JOB_CARD_EXTRA_ALIASES)
    } catch {
      // Sheet without a job card column (e.g. a summary tab) — not a job card list.
      continue
    }
    if (!mapping.sr_type) {
      throw new Error(
        `Sheet "${sheet.sheetName}" has no "SR Type" / "Service Type" column, so PDI job cards cannot be identified.`,
      )
    }

    sheet.rows.forEach((raw, idx) => {
      result.totalRows += 1
      const rowNumber = idx + 2
      const srType = String(raw[mapping.sr_type] ?? '').trim().toUpperCase()
      if (srType !== 'PDI') {
        result.skippedNonPdi += 1
        return
      }
      const jobCard = String(raw[mapping.job_card_number] ?? '').trim()
      if (!jobCard) {
        result.skippedNoJobCard += 1
        return
      }
      const fileBranch = resolvePdiOpenJobCardBranch(mapping.division ? raw[mapping.division] : null, jobCard)
      if (slotBranch && fileBranch && fileBranch !== slotBranch) {
        result.branchMismatch.push({ rowLabel: `${sheet.sheetName} row ${rowNumber}`, jobCardNumber: jobCard, fileBranch })
        return
      }
      // The slot decides the branch; without a slot, fall back to the dealer code / JC prefix.
      const branch = slotBranch ?? fileBranch
      if (!branch) {
        result.unresolvedBranch.push({ rowLabel: `${sheet.sheetName} row ${rowNumber}`, jobCardNumber: jobCard })
        return
      }
      const prepared: Record<string, unknown> = { ...raw }
      for (const [dbCol, header] of Object.entries(mapping)) {
        const v = raw[header]
        if (typeof v === 'string' && PDI_DATETIME_COLUMNS.has(dbCol)) {
          const iso = istDateTimeTextToIso(v)
          if (iso) prepared[header] = iso
          continue
        }
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
        if (PDI_DATETIME_COLUMNS.has(dbCol)) prepared[header] = excelSerialToIst(v, true)
        else if (PDI_DATE_COLUMNS.has(dbCol)) prepared[header] = excelSerialToIst(v, false)
      }
      const built = buildOpenJobCardsInsertRow(prepared, branch, mapping, rowNumber)
      if (!built.row) {
        result.parseErrors.push(...built.errors)
        return
      }
      built.row.sr_type = 'PDI'
      built.row.job_card_number = jobCard
      const key = `${jobCard.toUpperCase()}|${branch}`
      if (byKey.has(key)) result.duplicateInFile += 1
      byKey.set(key, built.row)
    })
  }

  result.rows = [...byKey.values()]
  for (const row of result.rows) {
    const b = String(row.branch)
    result.byBranch[b] = (result.byBranch[b] ?? 0) + 1
  }
  return result
}

// ─── PDI Claim Data ────────────────────────────────────────────────────────────

export function toWarrantyColumnKey(input: string): string {
  return input
    .replace(/^[\uFEFF\s]+/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** Same normalisation the Import page applies to every warranty report row (keys snake_cased, values trimmed). */
export function normalizeWarrantyRow(row: Record<string, unknown>): Record<string, string> {
  const normalized: Record<string, string> = {}
  const usedKeys = new Map<string, number>()
  for (const [rawKey, rawValue] of Object.entries(row)) {
    const baseKey = toWarrantyColumnKey(rawKey) || 'column'
    const currentCount = usedKeys.get(baseKey) ?? 0
    const key = currentCount === 0 ? baseKey : `${baseKey}_${currentCount + 1}`
    usedKeys.set(baseKey, currentCount + 1)
    normalized[key] = rawValue == null ? '' : String(rawValue).trim()
  }
  return normalized
}

/**
 * Columns the existing PDI claim reporting reads (dashboardModel TABLE_FLAT_SELECTS for warranty_pdi_claim_data,
 * same keys as the Tata Prowac WC claim export). A file is accepted only when it carries a job card column and a
 * claim status column; nothing is guessed from other headers.
 */
export const PDI_CLAIM_REQUIRED_KEYS = [
  { label: 'Job Card No', keys: ['job_card_no'] },
  { label: 'Claim Status', keys: ['claim_status'] },
] as const

/**
 * Second accepted layout: the Tata service-request claim status export ("Claim Status, Chassis Number, Serial No,
 * Service Dealer Code, Chassis Type, SR #, …, Service Type, Sale Date, VCM Comments, SR Status"). It has no job card
 * or Prowac number; each row is keyed by its SR # instead. Same headers as the FSB claim upload, with Service Type 4 = PDI.
 */
export const PDI_CLAIM_SR_REQUIRED_KEYS = [
  { label: 'SR #', keys: ['sr'] },
  { label: 'Claim Status', keys: ['claim_status'] },
  { label: 'Chassis Number', keys: ['chassis_number'] },
] as const

export type PdiClaimLayout = 'prowac' | 'service_request'

/** Service Type "4" / "0004" = PDI on the Tata service-request exports (same rule as the FSB settlement report). */
export function isPdiServiceType(value: string): boolean {
  const m = String(value ?? '').match(/\d+/)
  return m ? Number(m[0]) === 4 : false
}

export const PDI_CLAIM_OPTIONAL_KEYS = [
  'prowac_no',
  'claim_category',
  'total_amount_jc',
  'total_amount',
  'material_amount',
  'labour_amount',
  'pcr_creation_date',
  'cmpl_report_date',
  'veh_repair_date',
  'chassis_no',
  'registration_number',
] as const

export function validatePdiClaimHeaders(
  headers: string[],
): { ok: true; layout: PdiClaimLayout } | { ok: false; missing: string[] } {
  const keys = new Set(headers.map(toWarrantyColumnKey))
  const missingFrom = (req: readonly { label: string; keys: readonly string[] }[]) =>
    req.filter((r) => !r.keys.some((k) => keys.has(k))).map((r) => r.label)
  const missing = missingFrom(PDI_CLAIM_REQUIRED_KEYS)
  if (missing.length === 0) return { ok: true, layout: 'prowac' }
  if (missingFrom(PDI_CLAIM_SR_REQUIRED_KEYS).length === 0) return { ok: true, layout: 'service_request' }
  return { ok: false, missing }
}

function fnv1a(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
  }
  return (hash >>> 0).toString(16)
}

/**
 * Business-key hash: one row per (job card, claim number). A re-upload of the same claim with a new status or
 * amount therefore updates the stored row (ON CONFLICT branch,portal,source_row_hash) instead of adding a second one.
 */
export function pdiClaimBusinessHash(row: Record<string, string>): string | null {
  const jc = (row.job_card_no ?? '').toUpperCase().replace(/\s+/g, '')
  if (jc) {
    const claimNo = (row.prowac_no ?? '').toUpperCase().replace(/\s+/g, '')
    return `pdi:${fnv1a(`${jc}|${claimNo}`)}`
  }
  // Service-request layout: one row per SR (with its chassis), so a re-upload updates the SR's status.
  const sr = (row.sr ?? '').toUpperCase().replace(/\s+/g, '')
  if (!sr) return null
  const chassis = (row.chassis_number ?? row.chassis_no ?? '').toUpperCase().replace(/\s+/g, '')
  return `pdi:sr:${fnv1a(`${sr}|${chassis}`)}`
}

export interface PdiClaimBuildResult {
  rows: {
    branch: string
    location: string
    portal: 'PV' | 'EV'
    source_row_number: number
    source_file_name: string
    source_row_hash: string
    source_row_data: Record<string, string>
  }[]
  totalRows: number
  /** Rows without a Job Card No (Prowac layout) or SR # (service-request layout). */
  skippedNoJobCard: number
  /** Service-request layout only: rows whose Service Type is not 4 (PDI), e.g. free-service rows. */
  skippedNonPdi: number
  duplicateInFile: number
}

export function buildPdiClaimRows(
  rawRows: Record<string, unknown>[],
  slot: 'Ajmer Road PV' | 'Ajmer Road EV' | 'Sitapura PV' | 'Sitapura EV',
  fileName: string,
): PdiClaimBuildResult {
  const portal: 'PV' | 'EV' = slot.endsWith('EV') ? 'EV' : 'PV'
  const location = slot.startsWith('Ajmer Road') ? 'Ajmer Road' : 'Sitapura'
  const byHash = new Map<string, PdiClaimBuildResult['rows'][number]>()
  let skippedNoJobCard = 0
  let skippedNonPdi = 0
  let duplicateInFile = 0
  rawRows.forEach((raw, idx) => {
    const data = normalizeWarrantyRow(raw)
    const isSrLayout = !('job_card_no' in data) && 'sr' in data
    if (isSrLayout && 'service_type' in data && data.service_type && !isPdiServiceType(data.service_type)) {
      skippedNonPdi += 1
      return
    }
    const hash = pdiClaimBusinessHash(data)
    if (!hash) {
      skippedNoJobCard += 1
      return
    }
    if (byHash.has(hash)) duplicateInFile += 1
    byHash.set(hash, {
      branch: slot,
      location,
      portal,
      source_row_number: idx + 2,
      source_file_name: fileName,
      source_row_hash: hash,
      source_row_data: data,
    })
  })
  return { rows: [...byHash.values()], totalRows: rawRows.length, skippedNoJobCard, skippedNonPdi, duplicateInFile }
}
