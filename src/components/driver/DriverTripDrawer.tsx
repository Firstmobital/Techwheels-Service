/**
 * DriverTripDrawer — coordinator view of one pickup/drop leg (DRIVER-001 Phase 4):
 * details, assign + schedule, proof (KM, fuel, photos, signature), timeline with
 * GPS links, ready-for-drop, cancel, and a logged coordinator override.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  assignDriverTrip,
  cancelDriverTrip,
  getDriverTripDetail,
  markReadyForDrop,
  retryDriverTripVoiceNote,
  transitionDriverTrip,
  type DriverEmployee,
  type DriverTrip,
  type DriverTripDetail,
} from '../../lib/api/driverTrips'
import {
  canReassign,
  isTripClosed,
  minutesLate,
  nextStatuses,
  transitionActionLabel,
  tripStatusLabel,
  type DriverTripPhotoType,
  type DriverTripStatus,
} from '../../lib/driverTripStatus'
import { parseLocationDetails } from '../../lib/locationParser'
import { eventTitle, formatIst, tripLabel } from '../../lib/driverTripUi'
import DriverTripKmBox from './DriverTripKmBox'
import { notifyReasonLabel } from '../../lib/api/driverTripWhatsApp'

const PHOTO_LABEL: Record<DriverTripPhotoType, string> = {
  front: 'Front', rear: 'Rear', left: 'Left', right: 'Right', odometer: 'Odometer',
  fuel: 'Fuel', damage: 'Damage', signature: 'Signature', other: 'Other',
}

/** ISO -> value for <input type="datetime-local"> in IST. */
function toIstInput(iso: string | null): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  return new Date(t + 330 * 60_000).toISOString().slice(0, 16)
}

function fromIstInput(v: string): string | null {
  if (!v) return null
  const t = Date.parse(`${v}:00+05:30`)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

const box: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.75rem', marginBottom: '0.75rem' }
const h: React.CSSProperties = { fontSize: '0.7rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.45rem' }
const btn = (bg: string, fg: string, border = bg): React.CSSProperties => ({
  background: bg, color: fg, border: `1px solid ${border}`, borderRadius: 6, padding: '0.35rem 0.7rem',
  fontSize: '0.75rem', fontWeight: 800, cursor: 'pointer',
})

export default function DriverTripDrawer(props: {
  tripId: number
  drivers: DriverEmployee[]
  onClose: () => void
  onChanged: (trip: DriverTrip) => void
}) {
  const { tripId, drivers, onClose, onChanged } = props
  const [detail, setDetail] = useState<DriverTripDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [driverCode, setDriverCode] = useState('')
  const [schedule, setSchedule] = useState('')

  const load = useCallback(async () => {
    const res = await getDriverTripDetail(tripId)
    if (res.data) {
      setDetail(res.data)
      setDriverCode(res.data.trip.driver_employee_code ?? '')
      setSchedule(toIstInput(res.data.trip.scheduled_at))
      setError('')
    } else {
      setError(res.error ?? 'Failed to load trip')
    }
  }, [tripId])

  useEffect(() => {
    setDetail(null)
    void load()
  }, [load])

  // The text of a new recording arrives a few seconds after it.
  const waitingForText = (detail?.voiceNotes ?? []).some((v) => v.transcript_status === 'queued' || v.transcript_status === 'processing')
  useEffect(() => {
    if (!waitingForText) return
    const timer = window.setInterval(() => void load(), 10_000)
    return () => window.clearInterval(timer)
  }, [waitingForText, load])

  async function act(fn: () => Promise<{ data: DriverTrip | null; error: string | null }>) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (res.error || !res.data) {
      window.alert(res.error ?? 'Update failed')
      return
    }
    onChanged(res.data)
    await load()
  }

  const trip = detail?.trip
  const closed = trip ? isTripClosed(trip.status) : true
  const beforeStart = trip ? ['pending', 'assigned', 'accepted'].includes(trip.status) : false
  const loc = parseLocationDetails(trip?.address)
  const mapsUrl = trip && trip.gps_lat !== null && trip.gps_lng !== null
    ? `https://www.google.com/maps/search/?api=1&query=${trip.gps_lat},${trip.gps_lng}`
    : loc.mapsUrl
  const late = trip && !closed ? minutesLate(trip.scheduled_at, new Date().toISOString()) : null
  const overrideTargets: DriverTripStatus[] = trip ? nextStatuses(trip.trip_type, trip.status).filter((s) => s !== 'pending') : []
  const stagePhotos = detail?.photos ?? []
  const scheduleChanged = trip ? fromIstInput(schedule) !== (trip.scheduled_at ? new Date(trip.scheduled_at).toISOString() : null) : false
  const driverChanged = trip ? (driverCode || null) !== (trip.driver_employee_code || null) : false

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9000, display: 'flex', justifyContent: 'flex-end', background: 'rgba(15,23,42,0.35)' }} onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: 'min(560px, 100%)', height: '100%', overflowY: 'auto', background: '#f8fafc', boxShadow: '-8px 0 24px rgba(0,0,0,0.15)', padding: '1rem' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '1.05rem', color: '#0f172a' }}>
              {trip ? `${trip.trip_type === 'pickup' ? '🚐 Pickup' : '🏠 Drop'} · ${trip.reg_number}` : 'Trip'}
            </div>
            {trip && (
              <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                Trip #{trip.id}
                {trip.booking_id ? ` · Booking #${trip.booking_id}` : ''}
                {trip.reception_entry_id ? ` · Reception #${trip.reception_entry_id}` : ''}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
        </div>

        {error && <div style={{ ...box, color: '#b91c1c', background: '#fef2f2', borderColor: '#fecaca' }}>⚠️ {error}</div>}
        {!trip && !error && <div style={{ color: '#64748b', fontSize: '0.85rem' }}>Loading…</div>}

        {trip && (
          <>
            <div style={box}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 900, color: '#1d4ed8', fontSize: '0.85rem' }}>{tripLabel(trip)}</span>
                {late !== null && late > 0 && ['pending', 'assigned', 'accepted'].includes(trip.status) && (
                  <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 6, padding: '0.1rem 0.4rem' }}>
                    {late} min late to start
                  </span>
                )}
              </div>
              <div style={{ marginTop: 6, fontSize: '0.82rem', color: '#1e293b', fontWeight: 700 }}>{trip.customer_name || 'Customer'}</div>
              {trip.customer_phone && <a href={`tel:${trip.customer_phone}`} style={{ fontSize: '0.75rem', color: '#2563eb' }}>📞 {trip.customer_phone}</a>}
              <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 4 }}>{trip.model || 'Vehicle'}{trip.branch ? ` · ${trip.branch}` : ''}</div>
              <div style={{ fontSize: '0.75rem', color: '#334155', marginTop: 4 }}>📍 {loc.cleanAddress}</div>
              {mapsUrl && <a href={mapsUrl} target="_blank" rel="noreferrer" style={{ fontSize: '0.72rem', color: '#15803d', fontWeight: 800 }}>Open map ↗</a>}
              {trip.alt_phone && <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 4 }}>Alternate: <a href={`tel:${trip.alt_phone}`} style={{ color: '#2563eb' }}>{trip.alt_phone}</a></div>}
              {(trip.service_type || trip.complaint_description) && (
                <div style={{ fontSize: '0.75rem', color: '#334155', marginTop: 4 }}>🔧 {[trip.service_type, trip.complaint_description].filter(Boolean).join(' — ')}</div>
              )}
              {trip.special_requests && <div style={{ fontSize: '0.75rem', color: '#334155', marginTop: 4 }}>Special request: {trip.special_requests}</div>}
              {trip.remarks && <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 4 }}>📝 {trip.remarks}</div>}
              {trip.cancel_reason && <div style={{ fontSize: '0.74rem', color: '#b91c1c', marginTop: 4 }}>Cancelled: {trip.cancel_reason}</div>}
            </div>

            {/* Assign + schedule */}
            <div style={box}>
              <div style={h}>Driver & schedule</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                <select
                  value={driverCode}
                  disabled={busy || !canReassign(trip.trip_type, trip.status)}
                  onChange={(e) => setDriverCode(e.target.value)}
                  style={{ padding: '0.35rem', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: '0.78rem', fontWeight: 700 }}
                >
                  <option value="">— Unassigned —</option>
                  {drivers.map((d) => <option key={d.employee_code} value={d.employee_code}>{d.employee_name}</option>)}
                  {trip.driver_employee_code && !drivers.some((d) => d.employee_code === trip.driver_employee_code) && (
                    <option value={trip.driver_employee_code}>{trip.driver_name ?? trip.driver_employee_code}</option>
                  )}
                </select>
                <input
                  type="datetime-local"
                  value={schedule}
                  disabled={busy || !beforeStart}
                  onChange={(e) => setSchedule(e.target.value)}
                  style={{ padding: '0.3rem', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: '0.78rem' }}
                />
              </div>
              {canReassign(trip.trip_type, trip.status) ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem' }}>
                  <button
                    type="button"
                    disabled={busy || (!driverChanged && !scheduleChanged)}
                    style={{ ...btn('#2563eb', '#fff'), opacity: busy || (!driverChanged && !scheduleChanged) ? 0.5 : 1 }}
                    onClick={() => {
                      if (!beforeStart && !window.confirm(`${trip.driver_name ?? 'The driver'} has already started this trip. Tell them before you change it. Continue?`)) return
                      void act(() => assignDriverTrip(trip.id, driverCode || null, fromIstInput(schedule)))
                    }}
                  >
                    Save
                  </button>
                  {trip.status === 'accepted' && (driverChanged || scheduleChanged) && (
                    <span style={{ fontSize: '0.7rem', color: '#92400e' }}>The driver will have to accept again.</span>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: '0.7rem', color: '#64748b', marginTop: 6 }}>Driver can no longer be changed — {trip.trip_type === 'pickup' ? 'the pickup is done' : 'the car has left'}.</div>
              )}
              <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 6 }}>
                Assigned {formatIst(trip.assigned_at)} · Accepted {formatIst(trip.accepted_at)}
              </div>
            </div>

            <div style={box}>
              <div style={h}>Workshop & road KM</div>
              <DriverTripKmBox trip={trip} onSaved={() => { onChanged(trip); void load() }} />
            </div>

            {/* Proof */}
            <div style={box}>
              <div style={h}>Proof</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.4rem', fontSize: '0.75rem', color: '#334155' }}>
                <div>KM start: <b>{trip.odometer_start ?? '—'}</b></div>
                <div>KM end: <b>{trip.odometer_end ?? '—'}</b></div>
                <div>Fuel: <b>{trip.fuel_level_start ?? trip.fuel_level_end ?? '—'}{(trip.fuel_level_start ?? trip.fuel_level_end) !== null ? '%' : ''}</b></div>
              </div>
              {trip.customer_signed_name && <div style={{ fontSize: '0.75rem', marginTop: 4 }}>Signed by <b>{trip.customer_signed_name}</b></div>}
              {trip.handed_over_to_name && <div style={{ fontSize: '0.75rem', marginTop: 4 }}>Handed over at workshop to <b>{trip.handed_over_to_name}</b></div>}
              {stagePhotos.length === 0 ? (
                <div style={{ fontSize: '0.74rem', color: '#94a3b8', marginTop: 6 }}>No photos yet.</div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.4rem', marginTop: '0.5rem' }}>
                  {stagePhotos.map((p) => (
                    <a key={p.id} href={p.url ?? undefined} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }} title={formatIst(p.captured_at)}>
                      <div style={{ aspectRatio: '1', background: p.photo_type === 'signature' ? '#fff' : '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 6, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {p.url ? <img src={p.url} alt={p.photo_type} style={{ width: '100%', height: '100%', objectFit: p.photo_type === 'signature' ? 'contain' : 'cover' }} /> : '📷'}
                      </div>
                      <div style={{ fontSize: '0.64rem', color: '#475569', textAlign: 'center', marginTop: 2 }}>
                        {p.stage === 'drop' ? 'Drop · ' : ''}{PHOTO_LABEL[p.photo_type] ?? p.photo_type}
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Spoken remarks */}
            {(detail?.voiceNotes ?? []).length > 0 && (
              <div style={box}>
                <div style={h}>Driver&apos;s spoken remarks</div>
                {(detail?.voiceNotes ?? []).map((v) => (
                  <div key={v.id} style={{ padding: '0.35rem 0', borderBottom: '1px solid #f1f5f9' }}>
                    <div style={{ fontSize: '0.8rem', color: '#1e293b', whiteSpace: 'pre-wrap' }}>
                      {v.transcript_status === 'done'
                        ? v.transcript || 'No words were heard. Play the recording to check.'
                        : v.transcript_status === 'failed'
                          ? 'The recording could not be written as text.'
                          : 'Writing the text…'}
                      {v.transcript_status === 'failed' && (
                        <button type="button" title={v.transcript_error ?? undefined} style={{ ...btn('#fff', '#2563eb', '#bfdbfe'), marginLeft: 8 }}
                          onClick={() => void retryDriverTripVoiceNote(v.id).then((r) => (r.error ? window.alert(r.error) : load()))}>
                          Try again
                        </button>
                      )}
                    </div>
                    {v.url && <audio controls preload="none" src={v.url} style={{ width: '100%', height: 34, marginTop: 4 }} />}
                    <div style={{ fontSize: '0.66rem', color: '#94a3b8' }}>
                      {v.stage === 'drop' ? 'Drop · ' : ''}{formatIst(v.recorded_at)} · written by computer from the recording
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Timeline */}
            <div style={box}>
              <div style={h}>Timeline</div>
              {(detail?.events ?? []).length === 0 && <div style={{ fontSize: '0.74rem', color: '#94a3b8' }}>No events.</div>}
              {(detail?.events ?? []).map((e) => {
                const md = e.metadata ?? {}
                const note = [md.override_reason ? `Override: ${String(md.override_reason)}` : '', md.remarks ? String(md.remarks) : '', md.reason ? String(md.reason) : '']
                  .filter(Boolean).join(' · ')
                const phoneTime = typeof md.device_time === 'string' && Date.parse(e.created_at) - Date.parse(md.device_time) > 120_000 ? md.device_time : null
                return (
                  <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', padding: '0.35rem 0', borderBottom: '1px solid #f1f5f9', fontSize: '0.74rem' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, color: '#1e293b' }}>
                        {eventTitle(trip.trip_type, e)}
                      </div>
                      <div style={{ color: '#64748b' }}>
                        {e.actor_name ?? ''}
                        {note ? ` · ${note}` : ''}
                      </div>
                      {e.notify_status && (
                        <div style={{ fontSize: '0.68rem', marginTop: 1, color: e.notify_status === 'sent' ? '#15803d' : e.notify_status === 'failed' ? '#b91c1c' : '#64748b' }}>
                          💬 Customer WhatsApp:{' '}
                          {e.notify_status === 'sent'
                            ? `sent ${formatIst(e.notified_at)}`
                            : e.notify_status === 'pending' || e.notify_status === 'sending'
                              ? 'sending…'
                              : `${e.notify_status} — ${notifyReasonLabel(e.notify_error)}`}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ color: '#475569' }}>{formatIst(e.created_at)}</div>
                      {phoneTime && <div style={{ color: '#92400e', fontSize: '0.66rem' }}>done {formatIst(phoneTime)}, sent late</div>}
                      {e.gps_lat !== null && e.gps_lng !== null && (
                        <a href={`https://www.google.com/maps/search/?api=1&query=${e.gps_lat},${e.gps_lng}`} target="_blank" rel="noreferrer" style={{ color: '#15803d', fontWeight: 800 }}>
                          📍 GPS
                        </a>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Actions */}
            {!closed && (
              <div style={box}>
                <div style={h}>Actions</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {trip.trip_type === 'drop' && !trip.ready_for_drop_at && (
                    <button type="button" disabled={busy} style={btn('#faf5ff', '#7e22ce', '#a855f7')}
                      onClick={() => {
                        if (!window.confirm('Mark the vehicle ready for drop?')) return
                        void act(() => markReadyForDrop({ bookingId: trip.booking_id, receptionEntryId: trip.booking_id ? null : trip.reception_entry_id }))
                      }}>
                      🏠 Ready for drop
                    </button>
                  )}
                  {overrideTargets.map((to) => (
                    <button key={to} type="button" disabled={busy} style={btn('#fff', '#334155', '#cbd5e1')}
                      onClick={() => {
                        const reason = window.prompt(`Move to "${tripStatusLabel(trip.trip_type, to)}" on the driver's behalf.\nReason (saved in the timeline):`)
                        if (!reason || !reason.trim()) return
                        void act(() => transitionDriverTrip(trip.id, to, { override_reason: reason.trim() }))
                      }}>
                      ⏭ {transitionActionLabel(trip.trip_type, to)}
                    </button>
                  ))}
                  <button type="button" disabled={busy} style={btn('#fef2f2', '#b91c1c', '#fecaca')}
                    onClick={() => {
                      const reason = window.prompt('Cancel this trip. Reason:')
                      if (!reason || !reason.trim()) return
                      void act(() => cancelDriverTrip(trip.id, reason.trim()))
                    }}>
                    ✕ Cancel trip
                  </button>
                </div>
                <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginTop: 6 }}>
                  Step buttons skip the driver app and need a reason; missing photos/signature are allowed but logged.
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
