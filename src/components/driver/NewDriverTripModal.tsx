/**
 * NewDriverTripModal — the coordinator adds a pickup or a drop by hand (DRIVER-001 Phase 10),
 * e.g. a car the customer brought himself that has to be dropped at home.
 */
import { useState, type CSSProperties } from 'react'
import { createDriverTrip, lookupTripVehicle, type DriverEmployee, type DriverTrip } from '../../lib/api/driverTrips'
import type { DriverTripType } from '../../lib/driverTripStatus'

const input: CSSProperties = { width: '100%', boxSizing: 'border-box', padding: '0.5rem 0.65rem', border: '1.5px solid #cbd5e1', borderRadius: 8, fontSize: '0.85rem', background: '#fff', color: '#0f172a' }
const label: CSSProperties = { display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#334155' }

export default function NewDriverTripModal(props: {
  drivers: DriverEmployee[]
  branches: string[]
  /** Open trips per driver code, to mark who is full. */
  isFull: (code: string) => boolean
  onClose: () => void
  onCreated: (trip: DriverTrip) => void
}) {
  const [tripType, setTripType] = useState<DriverTripType>('drop')
  const [f, setF] = useState({ reg: '', name: '', phone: '', address: '', model: '', branch: '', when: '', driver: '', remarks: '' })
  const [carReady, setCarReady] = useState(true)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))

  async function lookup() {
    const reg = f.reg.trim()
    if (reg.replace(/[^a-z0-9]/gi, '').length < 6) return
    const res = await lookupTripVehicle(reg)
    const v = res.data
    if (!v) {
      setNote(res.error ? '' : 'New vehicle: fill in the customer details.')
      return
    }
    // Only fills what is still empty.
    setF((p) => (p.reg.trim() !== reg ? p : {
      ...p,
      name: p.name || v.customer_name || '', phone: p.phone || v.customer_phone || '', model: p.model || v.model || '',
      address: p.address || v.address || '',
      branch: p.branch || props.branches.find((b) => b.toLowerCase() === (v.branch ?? '').toLowerCase()) || '',
    }))
    if (v.in_workshop) setCarReady(v.floor_completed)
    setNote(!v.in_workshop ? 'Customer details filled from the last visit.' : v.floor_completed ? 'Car is in the workshop, work completed.' : 'Car is in the workshop, work not completed yet.')
  }

  async function save() {
    setBusy(true)
    setError('')
    const res = await createDriverTrip({
      tripType, regNumber: f.reg, customerName: f.name, customerPhone: f.phone, address: f.address, model: f.model, branch: f.branch,
      scheduledAt: f.when ? new Date(`${f.when}:00+05:30`).toISOString() : null,
      driverCode: f.driver || null, carReady: tripType === 'pickup' || carReady, remarks: f.remarks,
    })
    setBusy(false)
    if (res.error || !res.data) setError(res.error ?? 'Could not save')
    else props.onCreated(res.data)
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9500, padding: '1rem' }}>
      <form role="dialog" aria-label="New trip" onSubmit={(e) => { e.preventDefault(); void save() }}
        style={{ background: '#fff', borderRadius: 14, width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto', padding: '1.2rem', display: 'grid', gap: '0.8rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>New trip</h2>
          <button type="button" aria-label="Close" onClick={props.onClose} style={{ background: 'none', border: 'none', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
          {(['drop', 'pickup'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={tripType === k} onClick={() => setTripType(k)}
              style={{ padding: '0.55rem', borderRadius: 8, fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer', border: `2px solid ${tripType === k ? '#2563eb' : '#cbd5e1'}`, background: tripType === k ? '#eff6ff' : '#fff', color: tripType === k ? '#1d4ed8' : '#475569' }}>
              {k === 'drop' ? 'Drop to customer' : 'Pickup from customer'}
            </button>
          ))}
        </div>
        <label style={label}>Registration number *
          <input autoFocus required style={{ ...input, textTransform: 'uppercase' }} value={f.reg} onChange={set('reg')} onBlur={() => void lookup()} placeholder="RJ14AB1234" />
          {note && <span style={{ fontWeight: 600, color: '#15803d' }}>{note}</span>}
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.8rem' }}>
          <label style={label}>Customer name *<input required style={input} value={f.name} onChange={set('name')} /></label>
          <label style={label}>Phone *<input required inputMode="tel" style={input} value={f.phone} onChange={set('phone')} /></label>
        </div>
        <label style={label}>{tripType === 'drop' ? 'Drop address *' : 'Pickup address *'}
          <textarea required rows={2} style={{ ...input, resize: 'vertical' }} value={f.address} onChange={set('address')} placeholder="Address or Google Maps link" />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.8rem' }}>
          <label style={label}>Model<input style={input} value={f.model} onChange={set('model')} /></label>
          <label style={label}>Workshop
            <select style={input} value={f.branch} onChange={set('branch')}>
              <option value="">Select…</option>
              {props.branches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label style={label}>Date and time<input type="datetime-local" style={input} value={f.when} onChange={set('when')} /><span style={{ fontWeight: 500, color: '#64748b' }}>Empty means now</span></label>
          <label style={label}>Driver
            <select style={input} value={f.driver} onChange={set('driver')}>
              <option value="">Decide later</option>
              {props.drivers.map((d) => <option key={d.employee_code} value={d.employee_code} disabled={props.isFull(d.employee_code)}>{d.employee_name}{props.isFull(d.employee_code) ? ' (2 trips, full)' : ''}</option>)}
            </select>
          </label>
        </div>
        {tripType === 'drop' && (
          <label style={{ ...label, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={carReady} onChange={(e) => setCarReady(e.target.checked)} />
            <span>Car is ready to leave<span style={{ display: 'block', fontWeight: 500, color: '#64748b' }}>If not, it moves to Unassigned when the floor marks it completed.</span></span>
          </label>
        )}
        <label style={label}>Remarks<input style={input} value={f.remarks} onChange={set('remarks')} /></label>
        {error && <div role="alert" style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 8, padding: '0.5rem 0.7rem', fontSize: '0.82rem' }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
          <button type="button" onClick={props.onClose} style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: 8, padding: '0.5rem 1rem', fontWeight: 700, cursor: 'pointer' }}>Cancel</button>
          <button type="submit" disabled={busy} style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: 8, padding: '0.5rem 1.2rem', fontWeight: 800, cursor: busy ? 'wait' : 'pointer' }}>{busy ? 'Saving…' : 'Add trip'}</button>
        </div>
      </form>
    </div>
  )
}
