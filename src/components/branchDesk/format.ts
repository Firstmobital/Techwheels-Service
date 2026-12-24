export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

export function fmtDay(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${ymd.slice(0, 10)}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}
