/**
 * useDriverTripBadges — status chips data for bookings / reception entries (DRIVER-001 Phase 4).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { listDriverTripBadges, type DriverTripBadge } from '../lib/api/driverTrips'

export function useDriverTripBadges(input: { bookingIds?: number[]; receptionEntryIds?: number[] }) {
  const bookingKey = (input.bookingIds ?? []).slice().sort((a, b) => a - b).join(',')
  const receptionKey = (input.receptionEntryIds ?? []).slice().sort((a, b) => a - b).join(',')
  const [badges, setBadges] = useState<DriverTripBadge[]>([])

  const reload = useCallback(async () => {
    const bookingIds = bookingKey ? bookingKey.split(',').map(Number) : []
    const receptionEntryIds = receptionKey ? receptionKey.split(',').map(Number) : []
    const res = await listDriverTripBadges({ bookingIds, receptionEntryIds })
    // No access / function missing: just show no chips.
    setBadges(res.data ?? [])
  }, [bookingKey, receptionKey])

  useEffect(() => {
    void reload()
  }, [reload])

  const maps = useMemo(() => {
    const byBooking = new Map<number, DriverTripBadge[]>()
    const byReception = new Map<number, DriverTripBadge[]>()
    for (const b of badges) {
      if (b.booking_id !== null) byBooking.set(b.booking_id, [...(byBooking.get(b.booking_id) ?? []), b])
      if (b.reception_entry_id !== null) byReception.set(b.reception_entry_id, [...(byReception.get(b.reception_entry_id) ?? []), b])
    }
    return { byBooking, byReception }
  }, [badges])

  return { badges, ...maps, reload }
}
