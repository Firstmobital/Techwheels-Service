import { parseIst } from './ist.ts'

/**
 * Clock reading of a Date that xlsx made with `cellDates: true`, held as if it were UTC.
 * xlsx builds it on the device's local clock and drops the seconds of the zone's 1899 offset, so in
 * India midnight arrives as 23:59:50 of the day before. This puts those seconds back.
 */
function cellClock(cell: Date): Date {
  const base = new Date(1899, 11, 30)
  const lostMs = Date.UTC(1899, 11, 30) - (base.getTime() - base.getTimezoneOffset() * 60_000)
  return new Date(cell.getTime() - cell.getTimezoneOffset() * 60_000 + lostMs)
}

/** Calendar date `YYYY-MM-DD` of an Excel date cell. */
export function excelCellDateYmd(cell: Date): string {
  return cellClock(cell).toISOString().slice(0, 10)
}

/** Instant of an Excel date-time cell, whose clock reading is India time. */
export function excelCellIso(cell: Date): string {
  return parseIst(cellClock(cell).toISOString().slice(0, 19)).toISOString()
}

/** Instant of a date-time text. Text without a zone is India time. Returns null when it is not a date. */
export function textIso(raw: string): string | null {
  const text = raw.trim()
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return parseIst(text).toISOString()
  if (/(z|gmt|utc|:\d{2}(\.\d+)?\s*[+-]\d{2}:?\d{2})$/i.test(text)) return parsed.toISOString()
  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000 - 330 * 60_000).toISOString()
}
