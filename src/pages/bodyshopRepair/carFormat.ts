// Date and text helpers for the car screen. All times shown in India time.
const TZ = 'Asia/Kolkata'

function valid(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "14 Dec, 10:00 am" */
export function fmtDateTime(iso: string | null | undefined): string {
  const d = valid(iso)
  if (!d) return '—'
  const date = d.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' })
  return `${date}, ${fmtTime(d)}`
}

/** "9 Dec" */
export function fmtDate(iso: string | null | undefined): string {
  const d = valid(iso)
  if (!d) return '—'
  return d.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' })
}

/** "10:30 am" */
export function fmtTime(d: Date): string {
  return d.toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(AM|PM)$/i, (m) => ` ${m.trim().toLowerCase()}`)
}

function istYmd(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: TZ })
}

/** "today 4:00 pm" / "tomorrow 10:30 am" / "16 Dec, 10:30 am" */
export function fmtRelativeDay(iso: string | null | undefined, now = new Date()): string {
  const d = valid(iso)
  if (!d) return '—'
  const day = istYmd(d)
  if (day === istYmd(now)) return `today ${fmtTime(d)}`
  if (day === istYmd(new Date(now.getTime() + 86_400_000))) return `tomorrow ${fmtTime(d)}`
  if (day === istYmd(new Date(now.getTime() - 86_400_000))) return `yesterday ${fmtTime(d)}`
  return fmtDateTime(iso)
}

/** ISO → value for <input type="datetime-local"> in India time. */
export function toIstInput(iso: string | null | undefined): string {
  const d = valid(iso)
  if (!d) return ''
  const ist = new Date(d.getTime() + 330 * 60_000)
  return ist.toISOString().slice(0, 16)
}

/** <input type="datetime-local"> value (India time) → ISO with offset. */
export function fromIstInput(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null
  return `${v}:00+05:30`
}

export function inr(n: number | null | undefined): string {
  if (n == null || Number.isNaN(Number(n))) return '—'
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(Number(n)))}`
}

export function titleCase(s: string | null | undefined): string {
  const t = String(s ?? '').replace(/_/g, ' ').trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''
}

/** Damage size grouped into the three board colours. Total loss counts as major. */
export type DamageTone = 'minor' | 'medium' | 'major'
export const DAMAGE_TONES: DamageTone[] = ['minor', 'medium', 'major']
export const DAMAGE_TONE_LABEL: Record<DamageTone, string> = {
  minor: 'Minor damage',
  medium: 'Medium damage',
  major: 'Major damage',
}
export function damageTone(severity: string | null | undefined): DamageTone | null {
  if (severity === 'minor' || severity === 'medium' || severity === 'major') return severity
  if (severity === 'total_loss') return 'major'
  return null
}
