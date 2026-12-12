/**
 * WARRANTY-001 — PDI imports (Import page → Warranty Reports).
 *
 * Two separate populations:
 *  1. PDI Open Job Cards  → public.open_job_cards (existing table; rows with SR/Service Type = PDI only)
 *     Feeds the Warranty Dashboard "PDI open job cards" tab (open = closed_date_time IS NULL).
 *  2. PDI Claim Data      → public.warranty_pdi_claim_data (DBL-0203; raw rows kept verbatim in JSONB)
 *     Source: the Tata PDI claim report keyed by SR # (permanent format, see the PDI Claim Data section below).
 *     Feeds the Warranty Dashboard PDI claim type (breakdown, register). No job card / Prowac no in this report.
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
//
// PERMANENT SOURCE FORMAT (management decision, WARRANTY-001, 2026-12-12):
// the Tata PDI claim report, one file per branch, e.g. "output (58).csv" for Sitapura PV. Downloads are UTF-16 LE
// (BOM) tab-separated text with a .csv extension (readPdiSpreadsheet / sheetsFromText decode that). 18 columns:
//   Claim Status, Chassis Number, Serial No, Service Dealer Code, Chassis Type, SR #, Chassis Manu Mth,
//   Chassis Manu Year, Chassis Serial, Selling Dealer Code, Kms, Invoice No, Invoice Date, Service Date,
//   Service Type, Sale Date, VCM Comments, SR Status
// Claim identity = branch slot + portal + SR #. The report has NO Job Card No and NO Prowac No: do not make either
// of them required again (the earlier Prowac-layout contract for this section was wrong and has been replaced).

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

/** Headers every PDI claim report must carry (matched by name, any order). Values may still be blank. */
export const PDI_CLAIM_REQUIRED_KEYS = [
  { label: 'SR #', keys: ['sr'] },
  { label: 'Claim Status', keys: ['claim_status'] },
  { label: 'SR Status', keys: ['sr_status'] },
  { label: 'Chassis Number', keys: ['chassis_number'] },
  { label: 'Service Type', keys: ['service_type'] },
  { label: 'Service Date', keys: ['service_date'] },
  { label: 'Invoice No', keys: ['invoice_no'] },
] as const

/** Remaining approved columns; stored verbatim when present, blank values accepted. */
export const PDI_CLAIM_OPTIONAL_KEYS = [
  'serial_no',
  'service_dealer_code',
  'chassis_type',
  'chassis_manu_mth',
  'chassis_manu_year',
  'chassis_serial',
  'selling_dealer_code',
  'kms',
  'invoice_date',
  'sale_date',
  'vcm_comments',
] as const

export function validatePdiClaimHeaders(headers: string[]): { ok: true } | { ok: false; missing: string[] } {
  const keys = new Set(headers.map(toWarrantyColumnKey))
  const missing = PDI_CLAIM_REQUIRED_KEYS.filter((r) => !r.keys.some((k) => keys.has(k))).map((r) => r.label)
  return missing.length ? { ok: false, missing } : { ok: true }
}

/** Service Type "4" / "0004" = PDI (same rule as the FSB settlement report); 1–3 are free services. */
export function isPdiServiceType(value: string): boolean {
  const m = String(value ?? '').match(/\d+/)
  return m ? Number(m[0]) === 4 : false
}

/**
 * Service Dealer Code → branch, verified on production rows (see resolvePdiOpenJobCardBranch). Used only to refuse a
 * file dropped in the wrong branch slot; unknown codes are not guessed.
 */
export function pdiDealerCodeBranch(code: string): OpenJobCardBranch | null {
  return resolvePdiOpenJobCardBranch(code, null)
}

function fnv1a(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
  }
  return (hash >>> 0).toString(16)
}

export function normalizePdiSr(value: string): string {
  return String(value ?? '').toUpperCase().replace(/\s+/g, '')
}

/**
 * Claim identity: SR # within the branch slot (the table's unique key adds branch + portal). One SR is one PDI claim
 * (48 SRs / 48 rows in the approved sample; the FSB rollup already de-duplicates the same report family on SR).
 * Chassis is deliberately not part of the key: one vehicle can have more than one claim.
 */
export function pdiClaimBusinessHash(row: Record<string, string>): string | null {
  const sr = normalizePdiSr(row.sr ?? '')
  return sr ? `pdi:sr:${fnv1a(sr)}` : null
}

export interface PdiClaimRow {
  branch: string
  location: string
  portal: 'PV' | 'EV'
  source_row_number: number
  source_file_name: string
  source_row_hash: string
  source_row_data: Record<string, string>
}

export interface PdiClaimBuildResult {
  rows: PdiClaimRow[]
  totalRows: number
  /** Rows with a blank SR #. */
  skippedNoSr: number
  /** Rows whose Service Type is filled and is not 4 (PDI). */
  skippedNonPdi: number
  /** Extra copies of an SR already seen in the same file (last copy kept). */
  duplicateInFile: number
  /** Rows whose Service Dealer Code belongs to a different branch than the slot. The whole file is refused. */
  branchMismatch: { rowNumber: number; sr: string; dealerCode: string; fileBranch: OpenJobCardBranch }[]
}

export function buildPdiClaimRows(
  rawRows: Record<string, unknown>[],
  slot: PdiSlot,
  fileName: string,
): PdiClaimBuildResult {
  const portal: 'PV' | 'EV' = slot.endsWith('EV') ? 'EV' : 'PV'
  const location = slot.startsWith('Ajmer Road') ? 'Ajmer Road' : 'Sitapura'
  const slotBranch = openJobCardBranchForSlot(slot)
  const byHash = new Map<string, PdiClaimRow>()
  const result: PdiClaimBuildResult = {
    rows: [],
    totalRows: rawRows.length,
    skippedNoSr: 0,
    skippedNonPdi: 0,
    duplicateInFile: 0,
    branchMismatch: [],
  }
  rawRows.forEach((raw, idx) => {
    const data = normalizeWarrantyRow(raw)
    const rowNumber = idx + 2
    if (data.service_type && !isPdiServiceType(data.service_type)) {
      result.skippedNonPdi += 1
      return
    }
    const hash = pdiClaimBusinessHash(data)
    if (!hash) {
      result.skippedNoSr += 1
      return
    }
    const fileBranch = pdiDealerCodeBranch(data.service_dealer_code ?? '')
    if (fileBranch && fileBranch !== slotBranch) {
      result.branchMismatch.push({ rowNumber, sr: data.sr, dealerCode: data.service_dealer_code, fileBranch })
      return
    }
    if (byHash.has(hash)) result.duplicateInFile += 1
    byHash.set(hash, {
      branch: slot,
      location,
      portal,
      source_row_number: rowNumber,
      source_file_name: fileName,
      source_row_hash: hash,
      source_row_data: data,
    })
  })
  result.rows = [...byHash.values()]
  return result
}

/**
 * Update rule for a re-uploaded SR: filled values from the new file replace stored ones; a blank value in the new
 * file never erases a stored value (no source rule says blank means "cleared"). Keys only in the stored row are kept.
 */
export function mergePdiClaimRowData(
  existing: Record<string, string> | null | undefined,
  incoming: Record<string, string>,
): Record<string, string> {
  if (!existing) return incoming
  const merged: Record<string, string> = { ...existing }
  for (const [k, v] of Object.entries(incoming)) {
    if (v !== '' || !(k in merged) || merged[k] === '') merged[k] = v
  }
  return merged
}

/** True when the merged row would not change what is stored. */
export function pdiClaimRowUnchanged(existing: Record<string, string>, merged: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(existing), ...Object.keys(merged)])
  for (const k of keys) if ((existing[k] ?? '') !== (merged[k] ?? '')) return false
  return true
}
