/**
 * "WhatsApp sending" card on the Settings tab (redesign phase 7). Main switch for bodyshop WhatsApps
 * (wa_agent_config.bodyshop_notify_enabled), the 8 templates and their Meta status, and what was
 * sent in the last 24 hours. App alerts do not need this: they follow the "App alerts" switch.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  BODYSHOP_WA_TEMPLATES,
  bodyshopWaReadiness,
  loadBodyshopWhatsApp,
  saveBodyshopWhatsAppEnabled,
  sendReasonLabel,
  submitBodyshopTemplate,
  type BodyshopWaSettings,
} from '../../lib/api/bodyshopWhatsApp'
import { titleCase } from './carFormat'

export default function WhatsAppSending() {
  const [data, setData] = useState<BodyshopWaSettings | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await loadBodyshopWhatsApp())
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not load WhatsApp settings.' })
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  async function act(key: string, fn: () => Promise<string | void>) {
    setBusy(key)
    setMsg(null)
    try {
      const text = await fn()
      setMsg({ ok: true, text: text || 'Saved.' })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setBusy(null)
    }
  }

  if (!data) {
    return (
      <section className="rtc-card" aria-labelledby="rts-sending">
        <h2 id="rts-sending">WhatsApp sending</h2>
        {msg ? <div className="rt-banner rt-banner--err" role="alert">{msg.text}</div> : <div className="rt-skeleton" aria-label="Loading" />}
      </section>
    )
  }

  const byName = new Map(data.templates.map((t) => [t.name, t]))
  const notReady = bodyshopWaReadiness(data)
  const s = data.stats24h

  return (
    <section className="rtc-card" aria-labelledby="rts-sending">
      <h2 id="rts-sending">WhatsApp sending</h2>
      {!data.installed ? (
        <p className="rtc-muted">Needs the phase 7 database update (DBL-0208). Until then nothing is sent.</p>
      ) : (
        <>
          <label className="rts-switch" htmlFor="wa-main">
            <input id="wa-main" type="checkbox" role="switch" checked={data.enabled} disabled={busy !== null}
              onChange={(e) => void act('main', () => saveBodyshopWhatsAppEnabled(e.target.checked))} />
            <span className="rts-switch__text">
              <span className="rts-switch__label">Send bodyshop WhatsApps</span>
              <span className="rtc-muted">Customer messages, team alerts and the morning summary. App alerts are sent either way.</span>
            </span>
          </label>
          {notReady.length > 0 && (
            <div className="rtc-note" role="status">
              <b>Before WhatsApps can go out:</b>
              <ul className="rts-list">{notReady.slice(0, 4).map((r) => <li key={r}>{r}</li>)}{notReady.length > 4 && <li>and {notReady.length - 4} more</li>}</ul>
            </div>
          )}
        </>
      )}
      {msg && <div className={`rt-banner${msg.ok ? '' : ' rt-banner--err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}

      <div className="rtc-tablewrap">
        <table className="rtc-table">
          <thead><tr><th scope="col">Template</th><th scope="col">For</th><th scope="col">Meta</th><th scope="col"><span className="rt-sr">Action</span></th></tr></thead>
          <tbody>
            {BODYSHOP_WA_TEMPLATES.map((t) => {
              const row = byName.get(t.name)
              const st = row?.status?.toLowerCase() ?? 'missing'
              return (
                <tr key={t.name}>
                  <td>{t.label}</td>
                  <td>{t.audience}</td>
                  <td className={st === 'approved' ? 'rtc-ok' : st === 'rejected' ? 'rtc-late' : undefined} title={row?.rejection_reason ?? undefined}>
                    {st === 'missing' ? 'Not installed' : titleCase(st)}
                  </td>
                  <td>
                    {row && (st === 'draft' || st === 'rejected') && (
                      <button type="button" className="rtc-btn rtc-btn--small" disabled={busy !== null}
                        onClick={() => void act(`s${row.id}`, () => submitBodyshopTemplate(row.id, 'submit'))}>Send to Meta</button>
                    )}
                    {row && st === 'pending' && (
                      <button type="button" className="rtc-btn rtc-btn--small" disabled={busy !== null}
                        onClick={() => void act(`c${row.id}`, () => submitBodyshopTemplate(row.id, 'sync_status'))}>Check</button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="rtc-muted">
        Last 24 hours: {s.sent} sent · {s.waiting} waiting · {s.skipped} skipped · {s.failed} failed · {s.pushes} app notifications
      </p>
      {data.recentIssues.length > 0 && (
        <ul className="rts-list rtc-muted">
          {data.recentIssues.map((i) => <li key={i.reason}>{sendReasonLabel(i.reason)} ({i.count})</li>)}
        </ul>
      )}
    </section>
  )
}
