import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  loadStaffTaskWhatsAppSettings,
  saveStaffTaskNotifyEnabled,
  staffTaskWaReadiness,
  submitStaffTaskTemplate,
  syncStaffTaskTemplateStatus,
  type StaffTaskWaSettings,
} from '../../lib/api/staffTaskWhatsAppSettings'
import {
  notifyStaffTaskWhatsApp,
  staffTaskWhatsAppToast,
  type StaffTask,
} from '../../lib/api/tasks'

type Props = {
  canManage: boolean
  tasks: StaffTask[]
  onMessage: (msg: string, ok: boolean) => void
}

function statusClass(status: string | undefined): string {
  const s = (status ?? '').toLowerCase()
  if (s === 'approved') return 'tm-wa-panel__pill--ok'
  if (s === 'pending') return 'tm-wa-panel__pill--warn'
  if (s === 'rejected') return 'tm-wa-panel__pill--err'
  return 'tm-wa-panel__pill--muted'
}

export function StaffTaskWhatsAppPanel({ canManage, tasks, onMessage }: Props) {
  const [open, setOpen] = useState(true)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [settings, setSettings] = useState<StaffTaskWaSettings | null>(null)
  const [testTaskId, setTestTaskId] = useState('')

  const refresh = useCallback(async (autoSync = false) => {
    if (!canManage) return
    setLoading(true)
    try {
      let snap = await loadStaffTaskWhatsAppSettings()
      const tpl = snap.template
      if (
        autoSync &&
        tpl &&
        tpl.status !== 'approved' &&
        (tpl.status === 'pending' || tpl.meta_template_id)
      ) {
        const synced = await syncStaffTaskTemplateStatus(tpl.id)
        if (synced.ok) snap = await loadStaffTaskWhatsAppSettings()
      }
      setSettings(snap)
      const readiness = staffTaskWaReadiness(snap)
      if (!readiness.ready && snap.template?.status === 'pending') {
        setOpen(true)
      }
    } finally {
      setLoading(false)
    }
  }, [canManage])

  useEffect(() => {
    void refresh(true)
  }, [refresh])

  if (!canManage) return null

  const readiness = settings ? staffTaskWaReadiness(settings) : { ready: false, reasons: ['Loading…'] }
  const tpl = settings?.template
  const recentForTest = tasks
    .filter((t) => t.status !== 'cancelled')
    .slice(0, 8)

  async function toggleEnabled(next: boolean) {
    setBusy('save')
    const err = await saveStaffTaskNotifyEnabled(next)
    setBusy(null)
    if (err) onMessage(err, false)
    else {
      onMessage(next ? 'WhatsApp task alerts enabled' : 'WhatsApp task alerts disabled', true)
      await refresh(false)
    }
  }

  async function onSync() {
    if (!tpl) return
    setBusy('sync')
    const res = await syncStaffTaskTemplateStatus(tpl.id)
    setBusy(null)
    if (!res.ok) onMessage(res.error ?? 'Sync failed', false)
    else onMessage(`Template status: ${res.status ?? 'unknown'}`, true)
    await refresh(false)
  }

  async function onSubmit() {
    if (!tpl) return
    setBusy('submit')
    const res = await submitStaffTaskTemplate(tpl.id)
    setBusy(null)
    if (!res.ok) onMessage(res.error ?? 'Submit failed', false)
    else onMessage(res.message ?? 'Submitted to Meta', true)
    await refresh(false)
  }

  async function onTestSend() {
    const id = Number(testTaskId)
    if (!Number.isFinite(id) || id <= 0) {
      onMessage('Pick a task to test', false)
      return
    }
    setBusy('test')
    const wa = await notifyStaffTaskWhatsApp(id)
    setBusy(null)
    const msg = staffTaskWhatsAppToast(wa)
    onMessage(msg ?? (wa.ok ? 'WhatsApp sent' : wa.error ?? 'WhatsApp not sent'), wa.ok)
    await refresh(false)
  }

  return (
    <section
      className={`tm-wa-panel ${readiness.ready ? 'tm-wa-panel--ready' : 'tm-wa-panel--pending'}`}
      aria-label="WhatsApp task alerts"
    >
      <button
        type="button"
        className="tm-wa-panel__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="tm-wa-panel__title">WhatsApp assignee alerts</span>
        <span className={`tm-wa-panel__pill ${readiness.ready ? 'tm-wa-panel__pill--ok' : 'tm-wa-panel__pill--warn'}`}>
          {readiness.ready ? 'Live' : 'Setup needed'}
        </span>
        <span className="tm-wa-panel__chev">{open ? '▾' : '▸'}</span>
      </button>

      {open && (
        <div className="tm-wa-panel__body">
          <p className="tm-wa-panel__lead">
            On <strong>create</strong> or <strong>reassign</strong>, assignees get a WhatsApp message when Meta template{' '}
            <code className="tm-wa-panel__code">staff_task_assigned_v1</code> is approved and Employee Master has their mobile.
          </p>

          {loading && !settings ? (
            <p className="tm-wa-panel__muted">Loading…</p>
          ) : (
            <>
              <div className="tm-wa-panel__checks">
                <span
                  className={`tm-wa-panel__pill ${settings?.notifyEnabled ? 'tm-wa-panel__pill--ok' : 'tm-wa-panel__pill--muted'}`}
                >
                  Alerts {settings?.notifyEnabled ? 'ON' : 'OFF'}
                </span>
                <span
                  className={`tm-wa-panel__pill ${settings?.metaConfigured ? 'tm-wa-panel__pill--ok' : 'tm-wa-panel__pill--err'}`}
                >
                  Meta API {settings?.metaConfigured ? 'OK' : 'missing'}
                </span>
                <span className={`tm-wa-panel__pill ${statusClass(tpl?.status)}`}>
                  Template {tpl?.status ?? '—'}
                </span>
              </div>

              {!readiness.ready && (
                <ul className="tm-wa-panel__issues">
                  {readiness.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}

              {tpl?.rejection_reason && (
                <p className="tm-wa-panel__err">Rejected: {tpl.rejection_reason}</p>
              )}

              <label className="tm-wa-panel__toggle">
                <input
                  type="checkbox"
                  checked={settings?.notifyEnabled ?? true}
                  disabled={busy === 'save'}
                  onChange={(e) => void toggleEnabled(e.target.checked)}
                />
                <span>Send WhatsApp when tasks are assigned or reassigned</span>
              </label>

              <div className="tm-wa-panel__actions">
                {tpl && ['draft', 'rejected'].includes(tpl.status) && (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busy !== null}
                    onClick={() => void onSubmit()}
                  >
                    {busy === 'submit' ? 'Submitting…' : 'Submit for Meta approval'}
                  </button>
                )}
                {tpl && tpl.status === 'pending' && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy !== null}
                    onClick={() => void onSync()}
                  >
                    {busy === 'sync' ? 'Syncing…' : 'Sync approval status'}
                  </button>
                )}
                {tpl && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy !== null || loading}
                    onClick={() => void refresh(true)}
                  >
                    Refresh
                  </button>
                )}
                <Link className="btn btn--ghost btn--sm" to="/wa-agent">
                  WA AI Agent → Templates
                </Link>
              </div>

              <div className="tm-wa-panel__test">
                <span className="tm-wa-panel__test-label">Test send (recent task)</span>
                <div className="tm-wa-panel__test-row">
                  <select
                    className="sel"
                    value={testTaskId}
                    onChange={(e) => setTestTaskId(e.target.value)}
                  >
                    <option value="">— Select task —</option>
                    {recentForTest.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.task_no} · {t.assigned_to_name} · {t.title.slice(0, 40)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy !== null || !testTaskId}
                    onClick={() => void onTestSend()}
                  >
                    {busy === 'test' ? 'Sending…' : 'Test WhatsApp'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}