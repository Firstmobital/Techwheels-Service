/**
 * DriverTripWhatsAppPanel — customer WhatsApp trip updates setup (DRIVER-001 Phase 5).
 * Switch on/off, submit / sync the 5 Meta templates, see the last 24 h of sends.
 */
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  DRIVER_TRIP_WA_TEMPLATES,
  driverTripWaReadiness,
  loadDriverTripWhatsAppSettings,
  notifyReasonLabel,
  saveDriverTripNotifyEnabled,
  submitDriverTripTemplate,
  syncDriverTripTemplate,
  type DriverTripWaSettings,
} from '../../lib/api/driverTripWhatsApp'

function pill(status: string | undefined): React.CSSProperties {
  const s = (status ?? '').toLowerCase()
  const c = s === 'approved' ? ['#dcfce7', '#166534'] : s === 'pending' ? ['#fef3c7', '#92400e'] : s === 'rejected' ? ['#fef2f2', '#b91c1c'] : ['#f1f5f9', '#475569']
  return { fontSize: '0.68rem', fontWeight: 800, padding: '0.1rem 0.45rem', borderRadius: 10, background: c[0], color: c[1], whiteSpace: 'nowrap' }
}

const smallBtn: React.CSSProperties = {
  fontSize: '0.72rem', fontWeight: 800, padding: '0.25rem 0.6rem', borderRadius: 6,
  border: '1px solid #cbd5e1', background: '#fff', color: '#334155', cursor: 'pointer',
}

export default function DriverTripWhatsAppPanel({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<DriverTripWaSettings | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const [preview, setPreview] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const res = await loadDriverTripWhatsAppSettings()
    if (res.data) {
      setSettings(res.data)
      setError('')
    } else {
      setError(res.error ?? 'Failed to load')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function run(key: string, fn: () => Promise<{ ok: boolean; message: string }>) {
    setBusy(key)
    const res = await fn()
    setBusy(null)
    setMessage({ text: res.message, ok: res.ok })
    await refresh()
  }

  async function toggle(next: boolean) {
    if (next && settings && !driverTripWaReadiness({ ...settings, enabled: true }).ready) {
      if (!window.confirm('Some templates are not approved yet. Messages for those moments will be skipped until Meta approves them. Switch on anyway?')) return
    }
    setBusy('toggle')
    const err = await saveDriverTripNotifyEnabled(next)
    setBusy(null)
    setMessage(err ? { text: err, ok: false } : { text: next ? 'Customer updates switched ON' : 'Customer updates switched OFF', ok: true })
    await refresh()
  }

  const readiness = settings ? driverTripWaReadiness(settings) : null
  const byName = new Map((settings?.templates ?? []).map((t) => [t.name, t]))

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9500, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: '100%', maxWidth: 720, maxHeight: '90vh', overflowY: 'auto', padding: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
          <div>
            <div style={{ fontWeight: 900, fontSize: '1.05rem' }}>💬 Customer WhatsApp updates</div>
            <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
              Customers get a WhatsApp at each pickup / drop milestone, with the driver’s name and mobile.
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
        </div>

        {error && <div style={{ background: '#fef2f2', color: '#b91c1c', padding: '0.5rem 0.75rem', borderRadius: 8, fontSize: '0.8rem', marginBottom: '0.5rem' }}>⚠️ {error}</div>}
        {message && (
          <div style={{ background: message.ok ? '#f0fdf4' : '#fef2f2', color: message.ok ? '#166534' : '#b91c1c', padding: '0.45rem 0.75rem', borderRadius: 8, fontSize: '0.78rem', marginBottom: '0.5rem' }}>
            {message.text}
          </div>
        )}

        {!settings ? (
          <div style={{ color: '#64748b', fontSize: '0.85rem' }}>{error ? '' : 'Loading…'}</div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', background: settings.enabled ? '#f0fdf4' : '#f8fafc', border: `1px solid ${settings.enabled ? '#bbf7d0' : '#e2e8f0'}`, borderRadius: 10, padding: '0.65rem 0.8rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, fontSize: '0.85rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={settings.enabled} disabled={busy !== null} onChange={(e) => void toggle(e.target.checked)} />
                Send trip updates to customers
              </label>
              <span style={pill(readiness?.ready ? 'approved' : settings.enabled ? 'pending' : 'draft')}>
                {readiness?.ready ? 'Live' : settings.enabled ? 'On — setup incomplete' : 'Off'}
              </span>
            </div>

            {readiness && !readiness.ready && (
              <ul style={{ margin: '0.6rem 0 0', paddingLeft: '1.1rem', fontSize: '0.76rem', color: '#92400e' }}>
                {readiness.reasons.map((r) => <li key={r}>{r}</li>)}
              </ul>
            )}

            <div style={{ marginTop: '0.9rem', fontSize: '0.7rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>Templates (Meta approval needed for each)</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', marginTop: '0.35rem' }}>
              <tbody>
                {DRIVER_TRIP_WA_TEMPLATES.map((t) => {
                  const row = byName.get(t.name)
                  const st = row?.status?.toLowerCase()
                  return (
                    <tr key={t.name} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '0.45rem 0.3rem' }}>
                        <div style={{ fontWeight: 800 }}>{t.label}</div>
                        <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{t.when} · <code>{t.name}</code></div>
                        {row?.rejection_reason && <div style={{ fontSize: '0.68rem', color: '#b91c1c' }}>Rejected: {row.rejection_reason}</div>}
                      </td>
                      <td style={{ padding: '0.45rem 0.3rem', whiteSpace: 'nowrap' }}><span style={pill(row?.status)}>{row?.status ?? 'missing'}</span></td>
                      <td style={{ padding: '0.45rem 0.3rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {row && (
                          <button type="button" style={{ ...smallBtn, marginRight: 4 }} onClick={() => setPreview(preview === t.name ? null : t.name)}>
                            {preview === t.name ? 'Hide' : 'Preview'}
                          </button>
                        )}
                        {row && (st === 'draft' || st === 'rejected') && (
                          <button type="button" disabled={busy !== null} style={{ ...smallBtn, background: '#2563eb', color: '#fff', border: 'none' }}
                            onClick={() => void run(`submit:${t.name}`, () => submitDriverTripTemplate(row.id))}>
                            {busy === `submit:${t.name}` ? 'Submitting…' : 'Submit to Meta'}
                          </button>
                        )}
                        {row && st === 'pending' && (
                          <button type="button" disabled={busy !== null} style={smallBtn}
                            onClick={() => void run(`sync:${t.name}`, () => syncDriverTripTemplate(row.id))}>
                            {busy === `sync:${t.name}` ? 'Syncing…' : 'Sync status'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {preview && byName.get(preview) && (
              <pre style={{ whiteSpace: 'pre-wrap', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '0.6rem', fontSize: '0.76rem', marginTop: '0.5rem', fontFamily: 'inherit' }}>
                {byName.get(preview)!.body_text}
              </pre>
            )}

            <div style={{ marginTop: '0.9rem', fontSize: '0.7rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>Last 24 hours</div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.35rem', flexWrap: 'wrap' }}>
              {([['Sent', settings.stats24h.sent, 'approved'], ['Skipped', settings.stats24h.skipped, 'draft'], ['Failed', settings.stats24h.failed, 'rejected'], ['Queued', settings.stats24h.queued, 'pending']] as [string, number, string][]).map(([label, n, tone]) => (
                <span key={label} style={{ ...pill(tone), fontSize: '0.75rem', padding: '0.2rem 0.6rem' }}>{label}: {n}</span>
              ))}
            </div>
            {settings.recentIssues.length > 0 && (
              <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.1rem', fontSize: '0.74rem', color: '#475569' }}>
                {settings.recentIssues.map((i) => <li key={i.reason}>{notifyReasonLabel(i.reason)} — {i.count}</li>)}
              </ul>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem' }}>
              <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>
                Driver mobile comes from Employee Master; if missing, the service centre number is used.
              </span>
              <span style={{ display: 'flex', gap: 6 }}>
                <button type="button" style={smallBtn} disabled={busy !== null} onClick={() => void refresh()}>Refresh</button>
                <Link to="/wa-agent" style={{ ...smallBtn, textDecoration: 'none' }}>WA AI Agent →</Link>
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
