/**
 * TMI portal "ClaimStatusView" export -> rows for `apply_tmi_claim_status_import`.
 * Quirks handled: leading backtick on WorkshopCode / POLICY_NO / IC_CLAIM_NUMBER,
 * month-first dates in several formats, "-" placeholders, blank rows.
 */

export interface TmiClaimStatusParseError {
  rowNumber: number
  columnName: string
  value: string
  error: string
}

export interface TmiClaimStatusRowPayload {
  record_key: string
  oem: string | null
  claim_intimation_dealer: string | null
  workshop_name: string | null
  workshop_code: string | null
  ic_short_name: string | null
  customer_name: string | null
  policy_no: string | null
  ic_claim_number: string | null
  accident_date: string | null
  accident_date_raw: string | null
  claim_notification_date: string | null
  claim_notification_date_raw: string | null
  claim_notification_no: string | null
  claim_reg_date: string | null
  claim_reg_date_raw: string | null
  claim_reg_no: string | null
  policy_source: string | null
  claim_source: string | null
  status: string | null
  main_status: string | null
  veh_regist_no: string | null
  surveyor_appoint_date: string | null
  surveyor_appoint_date_raw: string | null
  surveyor_visit_date: string | null
  surveyor_visit_date_raw: string | null
  nature_of_loss: string | null
  claim_intimated_agent_id: string | null
  ic_status: string | null
  claim_drop_remarks: string | null
  source_row_number: number
  source_file_name: string
}

export interface BuildTmiClaimStatusRowsResult {
  rows: TmiClaimStatusRowPayload[]
  skippedBlankRows: number
  errors: TmiClaimStatusParseError[]
}

const FIELD_ALIASES: Record<string, string[]> = {
  oem: ['oem'],
  claimIntimationDealer: ['claimintimationdealer'],
  workshopName: ['workshopname'],
  workshopCode: ['workshopcode'],
  icShortName: ['icshortname'],
  customerName: ['customername'],
  policyNo: ['policyno', 'policynumber'],
  icClaimNumber: ['icclaimnumber', 'icclaimno'],
  accidentDate: ['accidentdate'],
  claimNotificationDate: ['claimnotificationdate'],
  claimNotificationNo: ['claimnotificationno'],
  claimRegDate: ['claimregdate'],
  claimRegNo: ['claimregno'],
  policySource: ['policysource'],
  claimSource: ['claimsource'],
  status: ['status'],
  mainStatus: ['mainstatus'],
  vehRegistNo: ['vehregistno', 'vehicleregno', 'vehregno'],
  surveyorAppointDate: ['surveyorappointdate'],
  surveyorVisitDate: ['surveyorvisitdate'],
  natureOfLoss: ['natureofloss'],
  claimIntimatedAgentId: ['claimintimatedagentid'],
  icStatus: ['icstatus'],
  claimDropRemarks: ['claimdropremarks'],
}

const REQUIRED_FIELDS = ['policyNo', 'icClaimNumber', 'vehRegistNo', 'claimRegNo'] as const

export type TmiClaimStatusHeaderMapping = Partial<Record<keyof typeof FIELD_ALIASES, string>>

function normalizeHeaderKey(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function mapTmiClaimStatusHeaders(
  headers: string[],
): { mapping: TmiClaimStatusHeaderMapping; missing: string[] } {
  const byNorm = new Map<string, string>()
  for (const h of headers) {
    const k = normalizeHeaderKey(String(h))
    if (k && !byNorm.has(k)) byNorm.set(k, h)
  }
  const mapping: TmiClaimStatusHeaderMapping = {}
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    for (const a of aliases) {
      const found = byNorm.get(a)
      if (found) { mapping[field] = found; break }
    }
  }
  const missing = REQUIRED_FIELDS.filter((f) => !mapping[f]).map((f) => FIELD_ALIASES[f][0].toUpperCase())
  return { mapping, missing }
}

/** Strips Excel text-escape backticks / quotes / whitespace; "-" and empty => null. */
export function cleanTmiText(value: unknown): string | null {
  if (value == null) return null
  const s = String(value).replace(/`/g, '').replace(/\s+/g, ' ').trim()
  if (!s || s === '-') return null
  return s
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

const pad = (n: number) => String(n).padStart(2, '0')

function year4(y: number): number {
  return y < 100 ? 2000 + y : y
}

function validParts(y: number, mo: number, d: number, h: number, mi: number, s: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

/**
 * Month-first TMI dates -> ISO string in IST (+05:30), or null when not parseable.
 * Supports: MM/DD/YYYY[ HH:mm[:ss]], MM/DD/YY, M/D/YYYY h:mm:ss AM/PM, DD-Mon-YY[YY].
 */
export function parseTmiDate(value: unknown): string | null {
  if (value == null || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  const s = String(value).replace(/`/g, '').trim()
  if (!s || s === '-') return null

  let y: number, mo: number, d: number
  let h = 0, mi = 0, sec = 0

  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/)
  if (m) {
    mo = Number(m[1]); d = Number(m[2]); y = year4(Number(m[3]))
    h = m[4] ? Number(m[4]) : 0
    mi = m[5] ? Number(m[5]) : 0
    sec = m[6] ? Number(m[6]) : 0
    if (m[7]) {
      const pm = m[7].toLowerCase() === 'pm'
      if (h < 1 || h > 12) return null
      h = (h % 12) + (pm ? 12 : 0)
    }
  } else {
    m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
    if (!m) return null
    const mon = MONTHS[m[2].toLowerCase()]
    if (!mon) return null
    d = Number(m[1]); mo = mon; y = year4(Number(m[3]))
    h = m[4] ? Number(m[4]) : 0
    mi = m[5] ? Number(m[5]) : 0
    sec = m[6] ? Number(m[6]) : 0
  }
  if (!validParts(y, mo, d, h, mi, sec)) return null
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(sec)}+05:30`
}

function rawDateText(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  const s = String(value).trim()
  return s && s !== '-' ? s : null
}

export function buildTmiClaimStatusRows(
  sheetRows: Record<string, unknown>[],
  mapping: TmiClaimStatusHeaderMapping,
  fileName: string,
): BuildTmiClaimStatusRowsResult {
  const rows: TmiClaimStatusRowPayload[] = []
  const errors: TmiClaimStatusParseError[] = []
  const seenKeys = new Set<string>()
  let skippedBlankRows = 0

  const get = (row: Record<string, unknown>, field: string) => {
    const col = mapping[field]
    return col ? row[col] : undefined
  }

  sheetRows.forEach((row, idx) => {
    const rowNumber = idx + 2 // header is row 1
    const hasData = Object.values(row).some((v) => String(v ?? '').trim() !== '')
    if (!hasData) { skippedBlankRows += 1; return }

    const claimRegNo = cleanTmiText(get(row, 'claimRegNo'))
    const notifNo = cleanTmiText(get(row, 'claimNotificationNo'))
    const icClaim = cleanTmiText(get(row, 'icClaimNumber'))
    const recordKey = claimRegNo
      ? `REG:${claimRegNo}`
      : notifNo
        ? `NOTIF:${notifNo}`
        : icClaim
          ? `IC:${icClaim}`
          : null
    if (!recordKey) {
      errors.push({ rowNumber, columnName: 'CLAIM_REG_NO', value: '', error: 'No claim reg no / notification no / IC claim no' })
      return
    }
    if (seenKeys.has(recordKey)) {
      errors.push({ rowNumber, columnName: 'CLAIM_REG_NO', value: recordKey, error: 'Duplicate record key in file' })
      return
    }
    seenKeys.add(recordKey)

    const dateField = (field: string, label: string) => {
      const raw = get(row, field)
      const iso = parseTmiDate(raw)
      const rawText = rawDateText(raw)
      if (rawText && !iso) {
        errors.push({ rowNumber, columnName: label, value: rawText, error: 'Unrecognised date format' })
      }
      return { iso, rawText }
    }
    const acc = dateField('accidentDate', 'ACCIDENTDATE')
    const notif = dateField('claimNotificationDate', 'CLAIM_NOTIFICATION_DATE')
    const reg = dateField('claimRegDate', 'CLAIM_REG_DATE')
    const sApp = dateField('surveyorAppointDate', 'SURVEYOR_APPOINT_DATE')
    const sVis = dateField('surveyorVisitDate', 'SURVEYOR_VISIT_DATE')

    rows.push({
      record_key: recordKey,
      oem: cleanTmiText(get(row, 'oem')),
      claim_intimation_dealer: cleanTmiText(get(row, 'claimIntimationDealer')),
      workshop_name: cleanTmiText(get(row, 'workshopName')),
      workshop_code: cleanTmiText(get(row, 'workshopCode')),
      ic_short_name: cleanTmiText(get(row, 'icShortName')),
      customer_name: cleanTmiText(get(row, 'customerName')),
      policy_no: cleanTmiText(get(row, 'policyNo')),
      ic_claim_number: icClaim,
      accident_date: acc.iso,
      accident_date_raw: acc.rawText,
      claim_notification_date: notif.iso,
      claim_notification_date_raw: notif.rawText,
      claim_notification_no: notifNo,
      claim_reg_date: reg.iso,
      claim_reg_date_raw: reg.rawText,
      claim_reg_no: claimRegNo,
      policy_source: cleanTmiText(get(row, 'policySource')),
      claim_source: cleanTmiText(get(row, 'claimSource')),
      status: cleanTmiText(get(row, 'status')),
      main_status: cleanTmiText(get(row, 'mainStatus')),
      veh_regist_no: cleanTmiText(get(row, 'vehRegistNo')),
      surveyor_appoint_date: sApp.iso,
      surveyor_appoint_date_raw: sApp.rawText,
      surveyor_visit_date: sVis.iso,
      surveyor_visit_date_raw: sVis.rawText,
      nature_of_loss: cleanTmiText(get(row, 'natureOfLoss')),
      claim_intimated_agent_id: cleanTmiText(get(row, 'claimIntimatedAgentId')),
      ic_status: cleanTmiText(get(row, 'icStatus')),
      claim_drop_remarks: cleanTmiText(get(row, 'claimDropRemarks')),
      source_row_number: rowNumber,
      source_file_name: fileName,
    })
  })

  return { rows, skippedBlankRows, errors }
}

export function formatTmiClaimStatusParseErrors(errors: TmiClaimStatusParseError[], limit = 5): string {
  const shown = errors.slice(0, limit).map((e) => `Row ${e.rowNumber} ${e.columnName}: ${e.error}${e.value ? ` (${e.value})` : ''}`)
  const more = errors.length > limit ? ` …and ${errors.length - limit} more` : ''
  return shown.join('; ') + more
}
