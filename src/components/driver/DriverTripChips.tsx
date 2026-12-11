/**
 * DriverTripChips — pickup/drop status chips + "Ready for drop" action (DRIVER-001 Phase 4).
 * Used on Service Booking and Service Advisor screens. Reads driver_trip_badges
 * (status only), so users do not need Driver Management access.
 */
import { useState } from 'react'
import { markReadyForDrop, type DriverTripBadge } from '../../lib/api/driverTrips'
import { isTripClosed } from '../../lib/driverTripStatus'
import { canMarkReadyForDrop, currentLegs, legLabel } from '../../lib/driverTripUi'

function chipColors(leg: DriverTripBadge): { bg: string; fg: string; border: string } {
  if (leg.status === 'completed') return { bg: '#dcfce7', fg: '#166534', border: '#86efac' }
  if (leg.status === 'cancelled') return { bg: '#f1f5f9', fg: '#64748b', border: '#e2e8f0' }
  if (leg.status === 'pending') return { bg: '#fff7ed', fg: '#9a3412', border: '#fed7aa' }
  if (leg.status === 'assigned' || leg.status === 'accepted') return { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' }
  return { bg: '#fef3c7', fg: '#92400e', border: '#fcd34d' }
}

export function DriverTripChips({ legs }: { legs: DriverTripBadge[] | undefined }) {
  if (!legs || legs.length === 0) return null
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {currentLegs(legs).map((leg) => {
        const c = chipColors(leg)
        const who = leg.driver_name && !isTripClosed(leg.status) ? ` · ${leg.driver_name}` : ''
        return (
          <span
            key={leg.id}
            title={`${leg.trip_type === 'pickup' ? 'Pickup' : 'Drop'} trip #${leg.id}`}
            style={{ fontSize: '0.66rem', fontWeight: 800, padding: '0.08rem 0.4rem', borderRadius: 6, background: c.bg, color: c.fg, border: `1px solid ${c.border}`, whiteSpace: 'nowrap' }}
          >
            {leg.trip_type === 'pickup' ? '🚐' : '🏠'} {legLabel(leg)}{who}
          </span>
        )
      })}
    </span>
  )
}

export function ReadyForDropButton(props: {
  legs: DriverTripBadge[] | undefined
  bookingId?: number | null
  receptionEntryId?: number | null
  onDone?: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!canMarkReadyForDrop(props.legs)) return null
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        if (!window.confirm('Vehicle is ready? This releases the drop trip to the driver coordinator.')) return
        setBusy(true)
        const res = await markReadyForDrop({ bookingId: props.bookingId, receptionEntryId: props.receptionEntryId })
        setBusy(false)
        if (res.error) {
          window.alert(`Could not mark ready for drop: ${res.error}`)
          return
        }
        props.onDone?.()
      }}
      style={{ fontSize: '0.68rem', fontWeight: 800, padding: '0.15rem 0.5rem', borderRadius: 6, border: '1px solid #a855f7', background: '#faf5ff', color: '#7e22ce', cursor: busy ? 'wait' : 'pointer', whiteSpace: 'nowrap' }}
    >
      {busy ? 'Saving…' : '🏠 Ready for drop'}
    </button>
  )
}
