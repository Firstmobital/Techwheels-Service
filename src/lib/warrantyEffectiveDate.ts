/** Shared warranty report month logic: invc → posting → activity dates → TML week ref. */

export type WarrantyDateInputs = {
  invcDate?: string | null
  postingDate?: string | null
  tmlReference?: string | null
  cmplReportDate?: string | null
  vehRepairDate?: string | null
  pcrCreationDate?: string | null
  serviceDate?: string | null
  invoiceDate?: string | null
  dealerInvoiceDate?: string | null
}

function isBlankDateText(value: string): boolean {
  const text = value.trim()
  return !text || text === '0000-00-00' || text.startsWith('0000-00-00')
}

export function parseWarrantyReportDate(value: unknown): string | null {
  const text = String(value ?? '').trim()
  if (!text || isBlankDateText(text)) return null

  const numericDate = Number(text)
  if (Number.isFinite(numericDate) && numericDate > 30000 && numericDate < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30)).getTime()
    const date = new Date(epoch + numericDate * 24 * 60 * 60 * 1000)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }

  const yyyymmdd = text.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (yyyymmdd) {
    const year = Number(yyyymmdd[1])
    const month = Number(yyyymmdd[2]) - 1
    const day = Number(yyyymmdd[3])
    const parsed = new Date(Date.UTC(year, month, day))
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }

  const ddmmyyyyWithTime = text.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i,
  )
  if (ddmmyyyyWithTime) {
    const day = Number(ddmmyyyyWithTime[1])
    const month = Number(ddmmyyyyWithTime[2]) - 1
    const year = Number(ddmmyyyyWithTime[3].length === 2 ? `20${ddmmyyyyWithTime[3]}` : ddmmyyyyWithTime[3])

    let hours = Number(ddmmyyyyWithTime[4] ?? '0')
    const minutes = Number(ddmmyyyyWithTime[5] ?? '0')
    const seconds = Number(ddmmyyyyWithTime[6] ?? '0')
    const ampm = String(ddmmyyyyWithTime[7] ?? '').toUpperCase()

    if (ampm === 'AM' && hours === 12) hours = 0
    else if (ampm === 'PM' && hours < 12) hours += 12

    const parsed = new Date(Date.UTC(year, month, day, hours, minutes, seconds))
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }

  const direct = new Date(text)
  if (!Number.isNaN(direct.getTime())) {
    return direct.toISOString()
  }

  const ddmmyyyy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/)
  if (ddmmyyyy) {
    const day = Number(ddmmyyyy[1])
    const month = Number(ddmmyyyy[2]) - 1
    const year = Number(ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3])
    const parsed = new Date(Date.UTC(year, month, day))
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }

  return null
}

/** TML ref suffix WWYYYY → YYYY-MM-01 for grouping (ISO week approximation). */
export function deriveMonthFromTmlReference(ref: string | null | undefined): string | null {
  if (!ref) return null
  const match = ref.match(/(\d{2})(\d{4})$/)
  if (!match) return null
  const week = parseInt(match[1], 10)
  const year = parseInt(match[2], 10)
  if (isNaN(week) || isNaN(year) || week < 1 || week > 53) return null
  const jan4 = new Date(year, 0, 4)
  const monday = new Date(jan4)
  monday.setDate(jan4.getDate() - jan4.getDay() + 1)
  monday.setDate(monday.getDate() + (week - 1) * 7)
  const y = monday.getFullYear()
  const m = String(monday.getMonth() + 1).padStart(2, '0')
  const d = String(monday.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function resolveWarrantyReportDateIso(input: WarrantyDateInputs): string | null {
  const fields = [
    input.invcDate,
    input.invoiceDate,
    input.dealerInvoiceDate,
    input.postingDate,
    input.cmplReportDate,
    input.vehRepairDate,
    input.pcrCreationDate,
    input.serviceDate,
  ]
  for (const raw of fields) {
    if (raw == null) continue
    const text = String(raw).trim()
    if (isBlankDateText(text)) continue
    const parsed = parseWarrantyReportDate(text)
    if (parsed) return parsed
  }
  const fromRef = deriveMonthFromTmlReference(input.tmlReference)
  if (!fromRef) return null
  const parsed = parseWarrantyReportDate(fromRef)
  return parsed ?? `${fromRef}T00:00:00.000Z`
}

export function resolveWarrantyReportDateYmd(input: WarrantyDateInputs): string | null {
  const iso = resolveWarrantyReportDateIso(input)
  if (!iso) return null
  return iso.slice(0, 10)
}

export function resolveWarrantyReportYearMonth(input: WarrantyDateInputs): string | null {
  const ymd = resolveWarrantyReportDateYmd(input)
  if (!ymd || ymd.length < 7) return null
  return ymd.slice(0, 7)
}

export function warrantySettlementRowDates(row: Record<string, unknown>): WarrantyDateInputs {
  const str = (v: unknown) => (v == null ? '' : String(v).trim())
  return {
    invcDate: str(row.invc_date_yyyy_mm_dd),
    postingDate: str(row.posting_date_yyyy_mm_dd),
    tmlReference: str(row.tml_reference_number),
  }
}

export function warrantyDerivedRowDates(row: {
  invc_date?: string | null
  posting_date?: string | null
  tml_reference_number?: string | null
}): WarrantyDateInputs {
  return {
    invcDate: row.invc_date ?? '',
    postingDate: row.posting_date ?? '',
    tmlReference: row.tml_reference_number ?? '',
  }
}