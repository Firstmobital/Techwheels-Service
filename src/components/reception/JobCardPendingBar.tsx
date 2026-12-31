import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { checkJobCardNow, forceJobCardRetry, jobCardStatusText, listJobCardPending, pauseJobCardRetry, resumeJobCardRetry, type JobCardPending } from '../../lib/api/jobCardPending'

const REFRESH_MS = 60_000
const CHECKING_REFRESH_MS = 10_000

/** "Job card pending" bar and list: accident cars the AI employee could not finish. Mobile twin: components/staff. */
export default function JobCardPendingBar() {
  const [rows, setRows] = useState<JobCardPending[]>([])
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<{ id: number; kind: 'check' | 'pause' | 'resume' | 'force' } | null>(null)
  const [message, setMessage] = useState<{ id: number; text: string } | null>(null)

  const load = useCallback(async () => {
    const res = await listJobCardPending()
    setError(res.error)
    if (res.data) setRows(res.data)
  }, [])

  const checking = rows.some((r) => r.checking)
  useEffect(() => {
    void load()
    const tick = () => { if (document.visibilityState === 'visible') void load() }
    const timer = setInterval(tick, checking ? CHECKING_REFRESH_MS : REFRESH_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [load, checking])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const checkNow = async (id: number) => {
    setBusy({ id, kind: 'check' })
    setMessage(null)
    const res = await checkJobCardNow(id)
    const problem = res.error ?? res.data
    if (problem) setMessage({ id, text: problem })
    await load()
    setBusy(null)
  }

  const dontRetry = async (row: JobCardPending) => {
    const reg = row.reg_number?.trim() || 'this car'
    if (!window.confirm(`Stop automatic AI retries for ${reg}?\n\nUse "Resume automatic retry" or "Fixed, check now" when you want it to run again.`)) return
    setBusy({ id: row.reception_entry_id, kind: 'pause' })
    setMessage(null)
    const res = await pauseJobCardRetry(row.reception_entry_id)
    if (res.error) setMessage({ id: row.reception_entry_id, text: res.error })
    await load()
    setBusy(null)
  }

  const resumeRetry = async (id: number) => {
    setBusy({ id, kind: 'resume' })
    setMessage(null)
    const res = await resumeJobCardRetry(id)
    const problem = res.error ?? res.data
    if (problem) setMessage({ id, text: problem })
    await load()
    setBusy(null)
  }

  const forceRetry = async (row: JobCardPending) => {
    const reg = row.reg_number?.trim() || 'this car'
    if (!window.confirm(`Force the AI to try ${reg} again now? (Bypasses the 3-try limit.)`)) return
    setBusy({ id: row.reception_entry_id, kind: 'force' })
    setMessage(null)
    const res = await forceJobCardRetry(row.reception_entry_id)
    const problem = res.error ?? res.data
    if (problem) setMessage({ id: row.reception_entry_id, text: problem })
    await load()
    setBusy(null)
  }

  if (rows.length === 0 && !open) return null

  return (
    <>
      <button type="button" onClick={() => { setOpen(true); void load() }} style={barStyle}>
        <span>📋 Job card pending</span>
        <span style={{ minWidth: 26, textAlign: 'center', padding: '2px 8px', borderRadius: 999, fontWeight: 800, background: '#dc2626', color: '#fff' }}>{rows.length}</span>
        <span style={{ marginLeft: 'auto', fontSize: 13 }}>See what to do</span>
      </button>

      {open && (
        <div style={overlayStyle} onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Job card pending" style={dialogStyle} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid #e2e8f0' }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>Job card pending</div>
                <div style={{ fontSize: 12.5, color: '#64748b' }}>Accident cars where the AI could not open the job card.</div>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" style={{ border: 0, background: 'none', fontSize: 20, cursor: 'pointer', color: '#475569' }}>✕</button>
            </div>
            <div style={{ overflowY: 'auto', padding: 12 }}>
              {error && <div className="alert alert--err" style={{ marginBottom: 8 }}>{error}</div>}
              {!error && rows.length === 0 && <div className="empty-state">No job card is pending.</div>}
              {rows.map((r) => (
                <div key={r.reception_entry_id} style={rowStyle}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: '#0f172a' }}>
                    {r.reg_number} <span style={{ fontWeight: 600, fontSize: 13, color: '#475569' }}>{[r.model, r.employee, r.sa_name].filter(Boolean).join(' · ')}</span>
                  </div>
                  <div style={{ fontSize: 13, color: '#334155', marginTop: 4, overflowWrap: 'anywhere' }}><b>Problem:</b> {r.reason}</div>
                  <div style={{ fontSize: 13, color: '#92400e', marginTop: 4 }}><b>What to do:</b> {r.todo}</div>
                  <div style={{ marginTop: 8, gap: 8, display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 12, color: '#64748b' }}>{jobCardStatusText(r)}</span>
                    {!r.checking && (r.can_pause || r.can_check || r.can_resume || r.can_force) ? (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {r.can_force ? (
                          <button type="button" className="btn" disabled={busy !== null} onClick={() => void forceRetry(r)}>
                            {busy?.id === r.reception_entry_id && busy.kind === 'force' ? 'Queueing…' : 'Force AI try'}
                          </button>
                        ) : null}
                        {r.can_resume ? (
                          <button type="button" className="btn" disabled={busy !== null} onClick={() => void resumeRetry(r.reception_entry_id)}>
                            {busy?.id === r.reception_entry_id && busy.kind === 'resume' ? 'Resuming…' : 'Resume automatic retry'}
                          </button>
                        ) : null}
                        {r.can_pause && !r.retry_paused ? (
                          <button type="button" className="btn" disabled={busy !== null} onClick={() => void dontRetry(r)}>
                            {busy?.id === r.reception_entry_id && busy.kind === 'pause' ? 'Pausing…' : "Don't retry"}
                          </button>
                        ) : null}
                        {r.can_check ? (
                          <button type="button" className="btn btn--primary" disabled={busy !== null} onClick={() => void checkNow(r.reception_entry_id)}>
                            {busy?.id === r.reception_entry_id && busy.kind === 'check' ? 'Starting…' : 'Fixed, check now'}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {message?.id === r.reception_entry_id && <div role="alert" style={{ fontSize: 12.5, color: '#b91c1c', marginTop: 6 }}>{message.text}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const barStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '10px 14px', marginBottom: '0.5rem',
  borderRadius: 10, cursor: 'pointer', border: '1px solid #f87171', background: '#fef2f2', color: '#991b1b', fontSize: 14, fontWeight: 700,
}
const rowStyle: CSSProperties = { padding: '10px 12px', marginBottom: 8, borderRadius: 10, border: '1px solid #e2e8f0', background: '#fff' }
const overlayStyle: CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
}
const dialogStyle: CSSProperties = {
  background: '#fff', borderRadius: 14, width: 'min(620px, 100%)', maxHeight: '85vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
}
