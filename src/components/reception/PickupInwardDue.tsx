import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { listReceptionPickupsDue, type ReceptionPickupDue } from '../../lib/api'

const REFRESH_MS = 60_000

function formatTime(value: string | null): string {
  if (!value) return ''
  return new Date(value).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata',
  })
}

/** "Pickup cars · inward due" bar and list. Picking a car fills the intake form. */
export default function PickupInwardDue({ refreshKey, onSelect }: {
  refreshKey: number
  onSelect: (trip: ReceptionPickupDue) => void
}) {
  const [trips, setTrips] = useState<ReceptionPickupDue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await listReceptionPickupsDue()
    setError(res.error)
    if (res.data) setTrips(res.data)
  }, [])

  useEffect(() => {
    void load()
    const tick = () => { if (document.visibilityState === 'visible') void load() }
    const timer = setInterval(tick, REFRESH_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [load, refreshKey])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const arrived = trips.filter((t) => t.status === 'completed')
  const onTheWay = trips.filter((t) => t.status !== 'completed')
  const due = arrived.length > 0

  const row = (t: ReceptionPickupDue) => (
    <button
      key={t.trip_id}
      type="button"
      onClick={() => { setOpen(false); onSelect(t) }}
      style={rowStyle}
    >
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontWeight: 800, fontSize: 15, color: '#0f172a' }}>
          {t.reg_number} <span style={{ fontWeight: 600, fontSize: 13, color: '#475569' }}>{[t.model, t.fuel_type].filter(Boolean).join(' · ')}</span>
        </span>
        <span style={{ display: 'block', fontSize: 13, color: '#334155', marginTop: 2 }}>
          {[t.customer_name, t.customer_phone].filter(Boolean).join(' · ') || 'Customer details missing'}
        </span>
        <span style={{ display: 'block', fontSize: 12, color: '#64748b', marginTop: 2 }}>
          {t.status === 'completed' ? `Handed over ${formatTime(t.handed_over_at)}` : `Picked up ${formatTime(t.picked_at)}`}
          {t.driver_name ? ` · Driver ${t.driver_name}` : ''}
          {t.handed_over_to_name ? ` · To ${t.handed_over_to_name}` : ''}
        </span>
      </span>
      <span style={{ color: '#2563eb', fontWeight: 800, fontSize: 13, whiteSpace: 'nowrap' }}>Fill entry →</span>
    </button>
  )

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); void load() }}
        style={{
          display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
          padding: '10px 14px', marginBottom: '0.5rem', borderRadius: 10, cursor: 'pointer',
          border: `1px solid ${due ? '#f59e0b' : 'var(--border)'}`,
          background: due ? '#fffbeb' : 'var(--surface)',
          color: due ? '#92400e' : 'var(--muted)', fontSize: 14, fontWeight: 700,
        }}
      >
        <span>🚗 Pickup cars · inward due</span>
        <span style={{ minWidth: 26, textAlign: 'center', padding: '2px 8px', borderRadius: 999, fontWeight: 800, background: due ? '#d97706' : '#e2e8f0', color: due ? '#fff' : '#475569' }}>
          {error && trips.length === 0 ? '!' : arrived.length}
        </span>
        {onTheWay.length > 0 && <span style={{ fontWeight: 600, fontSize: 12.5 }}>{onTheWay.length} on the way</span>}
        <span style={{ marginLeft: 'auto', fontSize: 13 }}>View list</span>
      </button>

      {open && (
        <div style={overlayStyle} onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Pickup cars, inward due" style={dialogStyle} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid #e2e8f0' }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>Pickup cars · inward due</div>
                <div style={{ fontSize: 12.5, color: '#64748b' }}>Choose a car. Then select only Service Type and SA, and save.</div>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" style={{ border: 0, background: 'none', fontSize: 20, cursor: 'pointer', color: '#475569' }}>✕</button>
            </div>
            <div style={{ overflowY: 'auto', padding: 12 }}>
              {error && <div className="alert alert--err" style={{ marginBottom: 8 }}>{error}</div>}
              {!error && trips.length === 0 && <div className="empty-state">No pickup car is waiting for inward.</div>}
              {arrived.map(row)}
              {onTheWay.length > 0 && <div style={{ fontSize: 12.5, fontWeight: 800, color: '#64748b', margin: '12px 4px 6px' }}>On the way to workshop</div>}
              {onTheWay.map(row)}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const rowStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left', cursor: 'pointer',
  padding: '10px 12px', marginBottom: 8, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff',
}
const overlayStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
}
const dialogStyle: CSSProperties = {
  background: '#fff', borderRadius: 14, width: 'min(620px, 100%)', maxHeight: '85vh',
  display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
}
