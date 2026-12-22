/** Workshop and road KM of one trip, with the coordinator's corrections (DRIVER-001 Phase 9). */
import { useEffect, useState } from 'react'
import { listDriverWorkshops, setTripKm, setTripWorkshop, type DriverWorkshop, type RoadKmStatus } from '../../lib/api/driverPay'
import type { ApiResult } from '../../lib/api/types'
import type { DriverTrip } from '../../lib/api/driverTrips'

const STATUS_TEXT: Record<RoadKmStatus, string> = {
  no_location: 'No location was recorded. Type the KM.',
  no_workshop: 'Choose the workshop to get the KM.',
  queued: 'Waiting for Google.',
  processing: 'Waiting for Google.',
  done: 'By road, from Google.',
  failed: 'Google could not give the KM.',
  manual: 'Typed by a coordinator.',
}
const small: React.CSSProperties = { border: '1px solid #cbd5e1', background: '#fff', borderRadius: 6, padding: '0.3rem 0.6rem', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer' }

export default function DriverTripKmBox({ trip, onSaved }: { trip: DriverTrip; onSaved: () => void }) {
  const [workshops, setWorkshops] = useState<DriverWorkshop[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { void listDriverWorkshops().then((r) => setWorkshops(r.data ?? [])) }, [])

  async function run(fn: () => Promise<ApiResult<unknown>>) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (res.error) window.alert(res.error)
    onSaved()
  }

  const done = trip.trip_type === 'pickup' ? trip.picked_at : trip.completed_at
  const status = trip.road_km_status ?? null
  return (
    <div style={{ fontSize: '0.78rem', color: '#334155' }}>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        Workshop
        <select value={trip.workshop_id ?? ''} disabled={busy || trip.status === 'cancelled'}
          onChange={(e) => { const id = Number(e.target.value); if (id) void run(() => setTripWorkshop(trip.id, id)) }}
          style={{ padding: '0.3rem', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: '0.78rem' }}>
          <option value="">{trip.branch ? `${trip.branch} (from booking)` : 'Not chosen'}</option>
          {workshops.filter((w) => w.is_active || w.id === trip.workshop_id).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </label>
      {done && (
        <>
          <div style={{ marginTop: 8 }}>
            Road KM <b>{trip.road_km ?? '—'}</b> · {status ? STATUS_TEXT[status] : 'Not worked out yet.'}
            {status === 'failed' && trip.road_km_error ? ` ${trip.road_km_error}` : ''}
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', marginTop: 8 }}>
            <button type="button" disabled={busy} style={small} onClick={() => {
              const text = window.prompt('Road KM, one way:', trip.road_km ? String(trip.road_km) : '')
              if (!text) return
              const reason = window.prompt('Reason (saved in the timeline):')
              if (reason) void run(() => setTripKm(trip.id, Number(text), reason))
            }}>Type KM</button>
            <button type="button" disabled={busy} style={small} onClick={() => void run(() => setTripKm(trip.id, null))}>Ask Google again</button>
          </div>
        </>
      )}
    </div>
  )
}
