// All dates and times in this project are India time (IST), whatever zone the
// device or server is set to. IST is UTC+5:30 with no daylight saving.
// Keep mobile/src/lib/ist.ts and supabase/functions/_shared/ist.ts the same as this file.
export const IST_TIME_ZONE = 'Asia/Kolkata'
const IST_OFFSET_MS = 330 * 60_000

type Instant = Date | string | number

/** `YYYY-MM-DDTHH:mm:ss` on the IST clock. Throws on an invalid date, like toISOString. */
export function istDateTime(at: Instant = new Date()): string {
  return new Date(new Date(at).getTime() + IST_OFFSET_MS).toISOString().slice(0, 19)
}

/** IST calendar date `YYYY-MM-DD` of an instant (default: today). */
export function istYmd(at: Instant = new Date()): string {
  return istDateTime(at).slice(0, 10)
}

/** Value for `<input type="datetime-local">` in IST. */
export function istInputValue(at: Instant = new Date()): string {
  return istDateTime(at).slice(0, 16)
}

/** Reads a date-time as IST unless the text names its own zone. */
export function parseIst(value: string): Date {
  const text = value.trim().replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(`${text}T00:00:00+05:30`)
  return new Date(/(z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}+05:30`)
}

/** Adds calendar days to a `YYYY-MM-DD` date. Text that is not a date comes back unchanged. */
export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return ymd
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Day of week of a `YYYY-MM-DD` date, 0 = Sunday. */
export function weekdayOfYmd(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay()
}

/**
 * A Date whose local fields (getFullYear, getMonth, getDate, getHours...) read as IST.
 * For calendar arithmetic only: it is not the same instant, so never save or send it.
 */
export function istWallClock(at: Instant = new Date()): Date {
  const u = new Date(new Date(at).getTime() + IST_OFFSET_MS)
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds())
}

/** Calendar date written in free text (`26 Dec 2026`), without shifting it through UTC. Null when unreadable. */
export function textDateYmd(raw: string): string | null {
  const text = raw.trim()
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) return null
  // ISO date-only text and text with its own zone are instants; anything else was read on the local clock.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) || /(z|gmt|utc|\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*[+-]\d{2}:?\d{2})$/i.test(text)) return istYmd(parsed)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`
}
