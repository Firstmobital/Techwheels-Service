import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

/** Enquiries sent from the public website (service.techwheels.in), DBL-0274. Bookings from the site are normal bookings. */
interface Enquiry {
  id: number; ref: string; kind: string; name: string | null; phone: string
  reg_number: string | null; message: string | null; details: Record<string, string>
  upload_token: string; status: string; staff_note: string | null
  handled_by: string | null; created_at: string
}

const BUCKET = 'website-enquiries'
const STATUSES = ['New', 'In progress', 'Closed']
const KIND: Record<string, string> = {
  status: 'Car status', parts: 'Spare part', accident: 'Accident repair', estimate: 'Service estimate',
  warranty: 'Extended warranty', insurance: 'Insurance renewal', complaint: 'Complaint',
}
const btn: React.CSSProperties = {
  background: '#fff', color: '#334155', border: '1px solid #e2e8f0', borderRadius: '8px',
  padding: '0.45rem 0.9rem', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
}

export function WebsiteEnquiries() {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Enquiry[]>([])
  const [newCount, setNewCount] = useState(0)
  const [filter, setFilter] = useState('Open')
  const [error, setError] = useState('')
  const [photos, setPhotos] = useState<Record<number, string[]>>({})

  const load = useCallback(async () => {
    const { count } = await supabase.from('website_enquiries')
      .select('id', { count: 'exact', head: true }).eq('status', 'New')
    setNewCount(count ?? 0)
    if (!open) return
    let q = supabase.from('website_enquiries').select('*').order('created_at', { ascending: false }).limit(200)
    if (filter === 'Open') q = q.neq('status', 'Closed')
    const { data, error: err } = await q
    setError(err ? err.message : '')
    setRows((data ?? []) as Enquiry[])
  }, [open, filter])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 60000)
    return () => window.clearInterval(timer)
  }, [load])

  async function save(row: Enquiry, change: Partial<Pick<Enquiry, 'status' | 'staff_note'>>) {
    const { data, error: err } = await supabase.from('website_enquiries').update(change).eq('id', row.id).select('id')
    setError(err ? err.message : data?.length ? '' : 'You do not have permission to change enquiries.')
    await load()
  }

  async function showPhotos(row: Enquiry) {
    const { data, error: err } = await supabase.storage.from(BUCKET).list(row.upload_token)
    if (err) { setError(err.message); return }
    const paths = (data ?? []).map((f) => `${row.upload_token}/${f.name}`)
    const signed = paths.length ? await supabase.storage.from(BUCKET).createSignedUrls(paths, 600) : { data: [] }
    setPhotos((p) => ({ ...p, [row.id]: (signed.data ?? []).map((s) => s.signedUrl).filter((u): u is string => !!u) }))
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        style={newCount ? { ...btn, borderColor: '#2563eb', color: '#2563eb' } : btn}>
        Website enquiries{newCount ? ` (${newCount} new)` : ''}
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label="Website enquiries"
          onClick={() => setOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.5)', display: 'flex', justifyContent: 'flex-end' }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ background: '#f8fafc', width: 'min(640px, 100%)', height: '100%', overflowY: 'auto', padding: '1rem', color: '#1e293b' }}>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.75rem' }}>
              <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, flex: 1 }}>Website enquiries</h2>
              <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)} style={btn}>
                <option>Open</option><option>All</option>
              </select>
              <button type="button" style={btn} onClick={() => setOpen(false)}>Close</button>
            </div>
            {error && <p style={{ color: '#b91c1c', fontSize: '0.82rem' }}>{error}</p>}
            {!rows.length && !error && <p style={{ color: '#64748b', fontSize: '0.85rem' }}>No enquiries to show.</p>}
            {rows.map((r) => (
              <div key={r.id} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.8rem', marginBottom: '0.6rem', fontSize: '0.84rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ flex: 1 }}>{KIND[r.kind] ?? r.kind}{r.reg_number ? `, ${r.reg_number}` : ''}</strong>
                  <span style={{ color: '#64748b' }}>{r.ref}, {new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                </div>
                <p style={{ margin: '0.35rem 0' }}>{r.name || 'No name'}, <a href={`tel:+91${r.phone}`}>{r.phone}</a></p>
                {Object.entries(r.details).map(([k, v]) => (
                  <div key={k} style={{ color: '#475569' }}>{k.replace('_', ' ')}: {v}</div>
                ))}
                {r.message && <p style={{ margin: '0.35rem 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.message}</p>}
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
                  <select aria-label={`Status of ${r.ref}`} value={r.status} onChange={(e) => void save(r, { status: e.target.value })} style={btn}>
                    {STATUSES.map((s) => <option key={s}>{s}</option>)}
                  </select>
                  <input aria-label={`Note for ${r.ref}`} placeholder="Note" defaultValue={r.staff_note ?? ''}
                    onBlur={(e) => { if (e.target.value !== (r.staff_note ?? '')) void save(r, { staff_note: e.target.value }) }}
                    style={{ ...btn, fontWeight: 400, cursor: 'text', flex: '1 1 160px' }} />
                  {(r.kind === 'accident' || r.kind === 'parts') && (
                    <button type="button" style={btn} onClick={() => void showPhotos(r)}>Photos</button>
                  )}
                </div>
                {photos[r.id] && (photos[r.id].length
                  ? <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                      {photos[r.id].map((u, i) => (
                        <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={`Photo ${i + 1}`} style={{ height: '96px', borderRadius: '6px' }} /></a>
                      ))}
                    </div>
                  : <p style={{ color: '#64748b', margin: '0.4rem 0 0' }}>No photos were sent.</p>)}
                {r.handled_by && <p style={{ color: '#94a3b8', margin: '0.4rem 0 0', fontSize: '0.74rem' }}>Last changed by {r.handled_by}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
