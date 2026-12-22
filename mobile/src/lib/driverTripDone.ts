/**
 * driverTripDone.ts — the driver's finished trips: which are listed and how many (DRIVER-001).
 * Counted on the day the trip was finished, not the day it was booked for: a trip booked
 * for the 12th and finished on the 22nd is one of the 22nd.
 */
import { istDateOf, type DriverTripStatus } from './driverTripStatus'

export type DoneFilter = 'today' | 'month' | 'total' | 'cancelled'
/** Counted by the server (the list on the phone holds only the latest trips). */
export type DoneCounts = { month: number; total: number; cancelled: number }
type Trip = { id: number; status: DriverTripStatus; completed_at: string | null; cancelled_at: string | null; updated_at: string }

export function doneTripView<T extends Trip>(input: {
  /** Latest finished and cancelled trips from the server. */
  recent: readonly T[]
  /** Finished on this phone, not in the server list yet. */
  justFinished: readonly T[]
  counts: DoneCounts | null
  /** IST day, YYYY-MM-DD. */
  today: string
}): { counts: DoneCounts & { today: number }; lists: Record<DoneFilter, T[]> } {
  const { recent, counts, today } = input
  const known = new Set(recent.map((t) => t.id))
  const fresh = input.justFinished.filter((t) => !known.has(t.id))
  const newestFirst = (a: T, b: T) =>
    Date.parse(b.completed_at ?? b.cancelled_at ?? b.updated_at) - Date.parse(a.completed_at ?? a.cancelled_at ?? a.updated_at)
  const total = [...fresh, ...recent.filter((t) => t.status === 'completed').sort(newestFirst)]
  const day = (t: T) => istDateOf(t.completed_at) ?? today
  const month = total.filter((t) => day(t).slice(0, 7) === today.slice(0, 7))
  const todayList = total.filter((t) => day(t) === today)
  const cancelled = recent.filter((t) => t.status === 'cancelled').sort(newestFirst)
  return {
    counts: {
      today: todayList.length,
      month: counts ? counts.month + fresh.length : month.length,
      total: counts ? counts.total + fresh.length : total.length,
      cancelled: counts ? counts.cancelled : cancelled.length,
    },
    lists: { today: todayList, month, total, cancelled },
  }
}
