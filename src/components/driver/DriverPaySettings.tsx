/** DriverPaySettings — rate per KM, Google key and workshop pins (DRIVER-001 Phase 9). Admin only; the server checks. */
import { useCallback, useEffect, useState } from 'react'
import {
  listDriverPayRates,
  listDriverWorkshops,
  loadDriverTracker,
  saveDriverWorkshop,
  setDriverMapsKey,
  setDriverPayRate,
  type DriverPayRate,
  type DriverWorkshop,
} from '../../lib/api/driverPay'
import type { ApiResult } from '../../lib/api/types'
import { parseLocationDetails } from '../../lib/locationParser'
import { formatIst } from '../../lib/driverTripUi'

const input: React.CSSProperties = { padding: '0.4rem 0.6rem', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: '0.84rem' }
const primary: React.CSSProperties = { background: '#2563eb', color: '#fff', border: 'none', borderRadius: 8, padding: '0.45rem 0.9rem', fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer' }
const ghost: React.CSSProperties = { ...primary, background: '#fff', color: '#334155', border: '1px solid #cbd5e1' }
const section: React.CSSProperties = { borderTop: '1px solid #e2e8f0', padding: '0.9rem 0' }
const hint: React.CSSProperties = { fontSize: '0.76rem', color: '#64748b', margin: '0.3rem 0 0' }

type Draft = { id: number | null; name: string; branch: string; place: string; isActive: boolean }

export default function DriverPaySettings({ branches, onClose }: { branches: string[]; onClose: () => void }) {
  const [rates, setRates] = useState<DriverPayRate[]>([])
  const [workshops, setWorkshops] = useState<DriverWorkshop[]>([])
  const [keyReady, setKeyReady] = useState<boolean | null>(null)
  const [rate, setRate] = useState('')
  const [key, setKey] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)

  const load = useCallback(async () => {
    const [r, w, t] = await Promise.all([listDriverPayRates(), listDriverWorkshops(), loadDriverTracker(null)])
    if (r.data) setRates(r.data)
    if (w.data) setWorkshops(w.data)
    if (t.data) setKeyReady(t.data.maps_key_ready)
    const error = r.error ?? w.error ?? t.error
    if (error) setNote({ text: error, ok: false })
  }, [])
  useEffect(() => { void load() }, [load])

  async function run(fn: () => Promise<ApiResult<unknown>>, done: string): Promise<boolean> {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    setNote(res.error ? { text: res.error, ok: false } : { text: done, ok: true })
    if (!res.error) await load()
    return !res.error
  }

  async function saveDraft(d: Draft) {
    const p = parseLocationDetails(d.place)
    if (p.lat === null || p.lng === null) {
      setNote({ text: 'Write the location as latitude, longitude, for example 26.777567, 75.839215. Short maps.app.goo.gl links do not contain it.', ok: false })
      return
    }
    const { lat, lng } = p
    if (await run(() => saveDriverWorkshop({ id: d.id, name: d.name, branch: d.branch, lat, lng, isActive: d.isActive }), `${d.name} saved.`)) setDraft(null)
  }

  const current = rates[0]
  return (
    <div role="dialog" aria-label="Rate and workshops" style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}>
      <div style={{ background: '#fff', borderRadius: 14, width: '100%', maxWidth: 640, maxHeight: '90vh', overflowY: 'auto', padding: '1.2rem 1.4rem', fontSize: '0.86rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Rate & workshops</h2>
          <button type="button" onClick={onClose} style={ghost}>Close</button>
        </div>
        {note && <div role="status" style={{ padding: '0.5rem 0.7rem', borderRadius: 8, marginBottom: '0.7rem', background: note.ok ? '#f0fdf4' : '#fef2f2', color: note.ok ? '#166534' : '#b91c1c' }}>{note.text}</div>}

        <div style={section}>
          <b>Driver rate per KM</b>
          <div style={{ margin: '0.4rem 0' }}>{current ? <>Now <b>₹{current.rate_per_km}</b> per KM</> : 'Not set yet'}</div>
          <form style={{ display: 'flex', gap: '0.5rem' }} onSubmit={(e) => {
            e.preventDefault()
            void run(() => setDriverPayRate(Number(rate)), `Rate is now ₹${Number(rate)} per KM.`).then((saved) => { if (saved) setRate('') })
          }}>
            <input style={{ ...input, width: 130 }} type="number" min="0.5" max="1000" step="0.5" placeholder="Rupees" aria-label="New rate per KM" value={rate} onChange={(e) => setRate(e.target.value)} />
            <button type="submit" style={primary} disabled={busy || !(Number(rate) > 0)}>Save rate</button>
          </form>
          <p style={hint}>A new rate applies to every trip not yet sent to the Cash Book. Payments already sent keep their amount.</p>
          {rates.length > 1 && <p style={hint}>Earlier: {rates.slice(1).map((r) => `₹${r.rate_per_km} (${formatIst(r.set_at)})`).join(', ')}</p>}
        </div>

        <div style={section}>
          <b>Google Maps key</b>
          <div style={{ margin: '0.4rem 0' }}>{keyReady === null ? 'Checking…' : keyReady ? 'Added. Road KM fills by itself.' : 'Not added. Road KM waits until it is.'}</div>
          <form style={{ display: 'flex', gap: '0.5rem' }} onSubmit={(e) => {
            e.preventDefault()
            void run(() => setDriverMapsKey(key), 'Key saved. Waiting trips get their KM in a few minutes.').then((saved) => { if (saved) setKey('') })
          }}>
            <input style={{ ...input, flex: 1 }} type="password" autoComplete="off" placeholder="Paste the key" aria-label="Google Maps key" value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" style={primary} disabled={busy || key.trim().length < 20}>{keyReady ? 'Replace key' : 'Save key'}</button>
          </form>
          <p style={hint}>In Google Cloud, enable Routes API, create an API key and restrict it to Routes API. The saved key is never shown again.</p>
        </div>

        <div style={section}>
          <b>Workshops</b>
          {workshops.map((w) => (
            <div key={w.id} style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', padding: '0.5rem 0', borderBottom: '1px solid #f1f5f9' }}>
              <span style={{ flex: 1, minWidth: 180 }}>
                <b>{w.name}</b>{w.is_active ? '' : ' (off)'}<br />
                <a href={`https://www.google.com/maps/search/?api=1&query=${w.gps_lat},${w.gps_lng}`} target="_blank" rel="noreferrer">{w.gps_lat}, {w.gps_lng}</a>
                {!w.confirmed_at && <span style={{ color: '#92400e' }}> · open the map and check this point</span>}
              </span>
              {!w.confirmed_at && (
                <button type="button" style={primary} disabled={busy}
                  onClick={() => void run(() => saveDriverWorkshop({ id: w.id, name: w.name, branch: w.branch, lat: w.gps_lat, lng: w.gps_lng, isActive: w.is_active }), `${w.name} location confirmed.`)}>
                  Location is right
                </button>
              )}
              <button type="button" style={ghost} onClick={() => setDraft({ id: w.id, name: w.name, branch: w.branch, place: `${w.gps_lat}, ${w.gps_lng}`, isActive: w.is_active })}>Edit</button>
            </div>
          ))}
          {draft ? (
            <form style={{ display: 'grid', gap: '0.5rem', marginTop: '0.7rem' }} onSubmit={(e) => { e.preventDefault(); void saveDraft(draft) }}>
              <label>Name<br /><input style={{ ...input, width: '100%' }} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
              <label>Branch (its Cash Book pays the driver)<br />
                <select style={{ ...input, width: '100%' }} required value={draft.branch} onChange={(e) => setDraft({ ...draft, branch: e.target.value })}>
                  <option value="">Choose</option>
                  {[...new Set([...branches, draft.branch].filter(Boolean))].map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
              <label>Latitude, longitude<br /><input style={{ ...input, width: '100%' }} required value={draft.place} onChange={(e) => setDraft({ ...draft, place: e.target.value })} /></label>
              <p style={hint}>In Google Maps, right-click the workshop gate and click the numbers to copy them. Moving a point works out the KM again for trips not yet sent.</p>
              <label><input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} /> Drivers can choose this workshop</label>
              <span style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="submit" style={primary} disabled={busy}>Save workshop</button>
                <button type="button" style={ghost} onClick={() => setDraft(null)}>Cancel</button>
              </span>
            </form>
          ) : (
            <button type="button" style={{ ...ghost, marginTop: '0.7rem' }} onClick={() => setDraft({ id: null, name: '', branch: '', place: '', isActive: true })}>Add workshop</button>
          )}
        </div>
      </div>
    </div>
  )
}
