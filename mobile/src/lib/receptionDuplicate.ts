/** Same file in web (src/lib) and app (mobile/src/lib). Repeat Accident entry, as answered by create_reception_entry (DBL-0315). */

export type ReceptionDuplicate = {
  entryId: number
  message: string
  saName: string | null
  /** false: the earlier entry still needs its job card, so it must be updated instead. */
  canAddNew: boolean
}

export const REPEAT_REASON_MIN = 5

/** The earlier entry when the server refused a repeat; null for any other error. */
export function parseReceptionDuplicate(error: unknown): ReceptionDuplicate | null {
  const e = error as { code?: unknown; details?: unknown } | null
  if (!e || e.code !== 'RD001' || typeof e.details !== 'string') return null
  try {
    const d = JSON.parse(e.details) as Record<string, unknown>
    const entryId = Number(d.entry_id)
    if (!Number.isFinite(entryId) || entryId <= 0) return null
    return {
      entryId,
      message: String(d.message ?? 'This car is already entered as Accident.'),
      saName: d.sa_name ? String(d.sa_name) : null,
      canAddNew: d.can_add_new === true,
    }
  } catch {
    return null
  }
}

/** What was typed for the car fills only what the earlier entry does not have. */
export function fillBlanks<T extends { km_reading: number | null; jc_number: string | null }>(
  entry: T,
  typed: { km_reading: number | null; jc_number: string | null },
): T {
  return {
    ...entry,
    km_reading: entry.km_reading || typed.km_reading,
    jc_number: entry.jc_number?.trim() || typed.jc_number?.trim() || null,
  }
}
