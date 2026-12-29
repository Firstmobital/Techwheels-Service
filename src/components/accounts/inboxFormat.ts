/** Dates and small helpers shared by the Payment Inbox screens. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

export function day(value: string | null | undefined): string {
  if (!value) return '—'
  const d = value.length === 10 ? new Date(`${value}T12:00:00+05:30`) : new Date(value)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')
