/**
 * DriverTracker — who picked up how many cars, where, how far, and what is to be paid
 * (DRIVER-001 Phase 9). Trips load for the last 3 days only; week and month load totals only,
 * and a row there opens its own trips.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  PAY_STATUS_LABEL,
  TRIP_FLAG_LABEL,
  loadDriverPeriods,
  loadDriverRegister,
  loadDriverTracker,
  roadKmText,
  sendDriverPayment,
  type DriverPayStatus,
  type DriverPeriodRow,
  type DriverRegister,
  type DriverRegisterTrip,
  type DriverTracker as Tracker,
} from '../../lib/api/driverPay'
import { tripStatusLabel } from '../../lib/driverTripStatus'
import { formatIst } from '../../lib/driverTripUi'

type View =
  | { kind: 'recent' }
  | { kind: 'week' }
  | { kind: 'month' }
  | { kind: 'due'; code: string | null; name: string }
  | { kind: 'range'; code: string; name: string; from: string; to: string; back: 'week' | 'month' }

const rupees = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN')}`)
const km = (n: number) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })
const day = (d: string | null) =>
  d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short' }) : '—'

const card: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden', marginBottom: '1rem' }
const th: React.CSSProperties = { padding: '0.55rem 0.7rem', textAlign: 'left', whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: '0.55rem 0.7rem', verticalAlign: 'top' }
const right: React.CSSProperties = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
const headRow: React.CSSProperties = { background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontSize: '0.72rem', fontWeight: 700 }
const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, color: '#1d4ed8', fontWeight: 700, cursor: 'pointer', fontSize: 'inherit', textAlign: 'inherit' }
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }

const PAY_COLOR: Record<DriverPayStatus, [string, string]> = {
  running: ['#f1f5f9', '#475569'], due: ['#fff7ed', '#9a3412'], sent: ['#fef3c7', '#92400e'], approved: ['#eff6ff', '#1d4ed8'],
  paid: ['#dcfce7', '#166534'], rejected: ['#fef2f2', '#b91c1c'], reversed: ['#fef2f2', '#b91c1c'],
}

export default function DriverTracker({ branch, refreshKey, onOpenTrip, onOpenSettings }: {
  branch: string | null
  refreshKey: number
  onOpenTrip: (id: number) => void
  onOpenSettings: () => void
}) {
  const [tracker, setTracker] = useState<Tracker | null>(null)
  const [view, setView] = useState<View>({ kind: 'recent' })
  const [register, setRegister] = useState<DriverRegister | null>(null)
  const [periods, setPeriods] = useState<DriverPeriodRow[] | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [sending, setSending] = useState(false)
  const [tick, setTick] = useState(0)

  const show = useCallback((v: View) => {
    setView(v)
    setRegister(null)
    setPeriods(null)
    setSelected(new Set())
  }, [])

  useEffect(() => {
    let live = true
    void (async () => {
      const list = view.kind === 'week' || view.kind === 'month'
        ? null
        : loadDriverRegister(
          view.kind === 'recent' ? { branch }
            : view.kind === 'due' ? { branch, driverCode: view.code, dueOnly: true }
              : { branch, driverCode: view.code, from: view.from, to: view.to })
      const totals = view.kind === 'week' || view.kind === 'month' ? loadDriverPeriods(view.kind, branch) : null
      const [t, r, p] = await Promise.all([loadDriverTracker(branch), list, totals])
      if (!live) return
      if (t.data) setTracker(t.data)
      if (r?.data) setRegister(r.data)
      if (p?.data) setPeriods(p.data)
      setError(t.error ?? r?.error ?? p?.error ?? '')
    })()
    return () => { live = false }
  }, [branch, view, tick, refreshKey])

  // A trip taken on a phone shows here within 20 seconds.
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setTick((n) => n + 1) }, 20_000)
    return () => window.clearInterval(timer)
  }, [])

  const canPick = (t: DriverRegisterTrip) => t.pay_status === 'due' && Number(t.road_km) > 0 && t.amount !== null
  const chosen = useMemo(() => (register?.trips ?? []).filter((t) => selected.has(t.trip_id) && canPick(t)), [register, selected])
  const total = chosen.reduce((s, t) => s + Number(t.amount), 0)
  const oneDriver = new Set(chosen.map((t) => t.driver_employee_code)).size <= 1
  const oneBranch = new Set(chosen.map((t) => t.branch)).size <= 1

  async function send() {
    setSending(true)
    const res = await sendDriverPayment(chosen.map((t) => t.trip_id), total)
    setSending(false)
    if (res.error || !res.data) {
      setError(res.error ?? 'Could not send the payment')
    } else {
      setError('')
      setMessage(`${rupees(res.data.amount)} for ${res.data.driver_name} sent to the ${res.data.branch} Cash Book for approval.`)
      setSelected(new Set())
    }
    setTick((n) => n + 1)
  }

  const toggle = (id: number) => setSelected((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  })

  if (!tracker) {
    return <div style={{ padding: '3rem 1rem', textAlign: 'center', color: error ? '#b91c1c' : '#475569' }}>{error || 'Loading the tracker…'}</div>
  }

  const pickable = (register?.trips ?? []).filter(canPick)
  const sum = (k: 'pickups_today' | 'pickups_week' | 'pickups_month' | 'drops_today' | 'drops_week' | 'drops_month' | 'km_today' | 'km_week' | 'km_month' | 'due_amount') =>
    tracker.drivers.reduce((s, d) => s + Number(d[k]), 0)

  return (
    <div>
      {error && <div role="alert" style={{ ...card, padding: '0.6rem 0.9rem', background: '#fef2f2', color: '#b91c1c', borderColor: '#fecaca' }}>{error}</div>}
      {message && <div role="status" style={{ ...card, padding: '0.6rem 0.9rem', background: '#f0fdf4', color: '#166534', borderColor: '#bbf7d0' }}>{message}</div>}
      {(tracker.rate_per_km === null || !tracker.maps_key_ready) && (
        <div style={{ ...card, padding: '0.6rem 0.9rem', background: '#fffbeb', color: '#92400e', borderColor: '#fde68a', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span>
            {[tracker.rate_per_km === null ? 'The rate per KM is not set, so no amount can be shown.' : '',
              tracker.maps_key_ready ? '' : 'The Google Maps key is not added, so road KM is waiting.'].filter(Boolean).join(' ')}
          </span>
          {tracker.is_admin ? <button type="button" style={link} onClick={onOpenSettings}>Open settings</button> : <span>An admin can add it.</span>}
        </div>
      )}

      {/* Tracker */}
      <div style={card}>
        <div className="table-scroll-pane">
          <table style={table}>
            <thead>
              <tr style={headRow}>
                <th style={th} rowSpan={2}>Driver</th>
                <th style={{ ...th, textAlign: 'center' }} colSpan={3}>Pickups</th>
                <th style={{ ...th, textAlign: 'center' }} colSpan={3}>Drops</th>
                <th style={{ ...th, textAlign: 'center' }} colSpan={3}>Road KM</th>
                <th style={{ ...th, ...right }} rowSpan={2}>Payment to send</th>
                <th style={th} rowSpan={2}>Now</th>
              </tr>
              <tr style={headRow}>
                {['p', 'd', 'k'].flatMap((g) => ['Today', 'Week', 'Month'].map((x) => <th key={g + x} style={{ ...th, ...right }}>{x}</th>))}
              </tr>
            </thead>
            <tbody>
              {tracker.drivers.length === 0 && <tr><td style={{ ...td, color: '#64748b' }} colSpan={12}>No driver has a trip this month yet.</td></tr>}
              {tracker.drivers.map((d) => (
                <tr key={d.code} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ ...td, fontWeight: 700 }}>{d.name}</td>
                  {[d.pickups_today, d.pickups_week, d.pickups_month, d.drops_today, d.drops_week, d.drops_month].map((n, i) => (
                    <td key={i} style={{ ...td, ...right, color: n ? '#0f172a' : '#94a3b8' }}>{n}</td>
                  ))}
                  {[d.km_today, d.km_week, d.km_month].map((n, i) => (
                    <td key={i} style={{ ...td, ...right, color: Number(n) ? '#0f172a' : '#94a3b8' }}>{km(n)}</td>
                  ))}
                  <td style={{ ...td, ...right }}>
                    {d.due_trips > 0
                      ? <button type="button" style={link} onClick={() => show({ kind: 'due', code: d.code, name: d.name })}>{rupees(d.due_amount)} · {d.due_trips} trip{d.due_trips === 1 ? '' : 's'}</button>
                      : <span style={{ color: '#94a3b8' }}>None</span>}
                  </td>
                  <td style={td}>
                    {d.current
                      ? <button type="button" style={link} onClick={() => onOpenTrip(d.current!.id)}>{d.current.reg_number} · {tripStatusLabel(d.current.trip_type, d.current.status)}</button>
                      : <span style={{ color: '#94a3b8' }}>No trip in hand</span>}
                  </td>
                </tr>
              ))}
              {tracker.drivers.length > 1 && (
                <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                  <td style={td}>All drivers</td>
                  {(['pickups_today', 'pickups_week', 'pickups_month', 'drops_today', 'drops_week', 'drops_month'] as const).map((k) => <td key={k} style={{ ...td, ...right }}>{sum(k)}</td>)}
                  {(['km_today', 'km_week', 'km_month'] as const).map((k) => <td key={k} style={{ ...td, ...right }}>{km(sum(k))}</td>)}
                  <td style={{ ...td, ...right }}>{rupees(sum('due_amount'))}</td>
                  <td style={td} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div style={{ padding: '0.45rem 0.7rem', fontSize: '0.72rem', color: '#64748b' }}>
          Week from {day(tracker.week_from)}, month from {day(tracker.month_from)}. A pickup counts when the car is picked up, a drop when it is delivered.
          Road KM is one way between the customer and the workshop.{tracker.rate_per_km !== null ? ` Rate ₹${tracker.rate_per_km} per KM.` : ''}{' '}
          {tracker.is_admin && <button type="button" style={link} onClick={onOpenSettings}>Change rate, workshops or Google key</button>}
        </div>
      </div>

      {/* View switch */}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem' }}>
        {([['recent', 'Last 3 days'], ['week', 'Week-wise'], ['month', 'Month-wise'], ['due', 'Payment to send']] as const).map(([k, label]) => {
          const on = view.kind === k || (view.kind === 'range' && view.back === k)
          return (
            <button key={k} type="button" aria-pressed={on}
              onClick={() => show(k === 'due' ? { kind: 'due', code: null, name: 'All drivers' } : { kind: k })}
              style={{ padding: '0.4rem 0.8rem', borderRadius: 8, border: `1px solid ${on ? '#2563eb' : '#cbd5e1'}`, background: on ? '#2563eb' : '#fff', color: on ? '#fff' : '#334155', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}>
              {label}
            </button>
          )
        })}
        {view.kind === 'range' && (
          <span style={{ fontSize: '0.8rem', color: '#334155' }}>
            {view.name} · {day(view.from)} to {day(view.to)} <button type="button" style={link} onClick={() => show({ kind: view.back })}>Back to totals</button>
          </span>
        )}
        {view.kind === 'due' && view.code && (
          <span style={{ fontSize: '0.8rem', color: '#334155' }}>{view.name} <button type="button" style={link} onClick={() => show({ kind: 'due', code: null, name: 'All drivers' })}>Show all drivers</button></span>
        )}
      </div>

      {/* Totals */}
      {(view.kind === 'week' || view.kind === 'month') && (
        <div style={card}>
          <div className="table-scroll-pane">
            <table style={table}>
              <thead>
                <tr style={headRow}>
                  <th style={th}>{view.kind === 'week' ? 'Week' : 'Month'}</th><th style={th}>Driver</th>
                  {['Pickups', 'Drops', 'Road KM', 'Amount', 'Paid'].map((x) => <th key={x} style={{ ...th, ...right }}>{x}</th>)}
                </tr>
              </thead>
              <tbody>
                {!periods && <tr><td style={td} colSpan={7}>Loading…</td></tr>}
                {periods?.length === 0 && <tr><td style={{ ...td, color: '#64748b' }} colSpan={7}>No finished trips in this period.</td></tr>}
                {periods?.map((r, i) => (
                  <tr key={r.period_from + r.code} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ ...td, fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {i === 0 || periods[i - 1]!.period_from !== r.period_from
                        ? view.kind === 'week'
                          ? `${day(r.period_from)} to ${day(r.period_to)}`
                          : new Date(`${r.period_from}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })
                        : ''}
                    </td>
                    <td style={td}>
                      <button type="button" style={link} title="Show the trips" onClick={() => show({ kind: 'range', code: r.code, name: r.name, from: r.period_from, to: r.period_to, back: view.kind as 'week' | 'month' })}>{r.name}</button>
                    </td>
                    <td style={{ ...td, ...right }}>{r.pickups}</td>
                    <td style={{ ...td, ...right }}>{r.drops}</td>
                    <td style={{ ...td, ...right }}>{km(r.km)}{r.km_missing > 0 ? <div style={{ fontSize: '0.7rem', color: '#9a3412' }}>{r.km_missing} without KM</div> : null}</td>
                    <td style={{ ...td, ...right }}>{rupees(r.amount)}</td>
                    <td style={{ ...td, ...right }}>{rupees(r.paid)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Trips */}
      {view.kind !== 'week' && view.kind !== 'month' && (
        <>
          {tracker.can_send && chosen.length > 0 && (
            <div style={{ ...card, padding: '0.6rem 0.9rem', display: 'flex', gap: '0.8rem', alignItems: 'center', flexWrap: 'wrap', position: 'sticky', top: 0, zIndex: 2, borderColor: '#93c5fd', background: '#eff6ff' }}>
              <span><b>{rupees(total)}</b> · {chosen.length} trip{chosen.length === 1 ? '' : 's'}{oneDriver ? ` · ${chosen[0]!.driver_name}` : ''}</span>
              {oneDriver && oneBranch
                ? <button type="button" disabled={sending} onClick={() => void send()} style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: 8, padding: '0.45rem 0.9rem', fontWeight: 700, cursor: 'pointer', opacity: sending ? 0.6 : 1 }}>{sending ? 'Sending…' : 'Send to Cash Book'}</button>
                : <span style={{ color: '#92400e' }}>Choose trips of one driver and one workshop at a time.</span>}
              <button type="button" style={link} onClick={() => setSelected(new Set())}>Clear</button>
            </div>
          )}
          <div style={card}>
            <div className="table-scroll-pane">
              <table style={table}>
                <thead>
                  <tr style={headRow}>
                    {tracker.can_send && (
                      <th style={th}>
                        <input type="checkbox" aria-label="Choose all payable trips" disabled={pickable.length === 0}
                          checked={pickable.length > 0 && pickable.every((t) => selected.has(t.trip_id))}
                          onChange={(e) => setSelected(e.target.checked ? new Set(pickable.map((t) => t.trip_id)) : new Set())} />
                      </th>
                    )}
                    <th style={th}>Driver</th><th style={th}>Car</th><th style={th}>Picked up / delivered</th><th style={th}>Workshop</th>
                    <th style={{ ...th, ...right }}>Road KM</th><th style={{ ...th, ...right }}>Amount</th><th style={th}>Payment</th>
                  </tr>
                </thead>
                <tbody>
                  {!register && <tr><td style={td} colSpan={8}>Loading…</td></tr>}
                  {register?.trips.length === 0 && (
                    <tr><td style={{ ...td, color: '#64748b' }} colSpan={8}>
                      {view.kind === 'due' ? 'Nothing is waiting to be sent.' : view.kind === 'recent' ? 'No driver has taken a trip in the last 3 days. Older trips are under Week-wise and Month-wise.' : 'No trips in this period.'}
                    </td></tr>
                  )}
                  {register?.trips.map((t) => {
                    const at = t.trip_type === 'pickup' ? t.picked_at : t.completed_at
                    const [bg, fg] = PAY_COLOR[t.pay_status]
                    return (
                      <tr key={t.trip_id} style={{ borderBottom: '1px solid #f1f5f9', background: selected.has(t.trip_id) ? '#f8fbff' : undefined }}>
                        {tracker.can_send && (
                          <td style={td}>{canPick(t) && <input type="checkbox" aria-label={`Choose ${t.reg_number}`} checked={selected.has(t.trip_id)} onChange={() => toggle(t.trip_id)} />}</td>
                        )}
                        <td style={{ ...td, fontWeight: 700 }}>{t.driver_name}</td>
                        <td style={td}>
                          <button type="button" style={link} onClick={() => onOpenTrip(t.trip_id)}>{t.reg_number}</button>
                          <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{t.trip_type === 'pickup' ? 'Pickup' : 'Drop'} · {t.customer_name || 'Customer'}</div>
                        </td>
                        <td style={td}>
                          {at ? formatIst(at) : <span style={{ color: '#1d4ed8', fontWeight: 700 }}>{tripStatusLabel(t.trip_type, t.status)}</span>}
                          {t.point_lat !== null && t.point_lng !== null && (
                            <div><a href={`https://www.google.com/maps/search/?api=1&query=${t.point_lat},${t.point_lng}`} target="_blank" rel="noreferrer" style={{ fontSize: '0.74rem', color: '#1d4ed8' }}>Location on map</a></div>
                          )}
                          {!at && t.assigned_at && <div style={{ fontSize: '0.74rem', color: '#64748b' }}>Taken {formatIst(t.assigned_at)}</div>}
                        </td>
                        <td style={td}>{t.workshop ?? t.branch ?? '—'}</td>
                        <td style={{ ...td, ...right }}>
                          <span title={t.road_km_error ?? undefined} style={{ color: t.road_km === null ? '#9a3412' : undefined }}>{at ? roadKmText(t, tracker.maps_key_ready) : ''}</span>
                          {t.road_km_status === 'manual' && <div style={{ fontSize: '0.7rem', color: '#92400e' }}>Typed</div>}
                        </td>
                        <td style={{ ...td, ...right, fontWeight: 700 }}>{at ? rupees(t.amount) : ''}</td>
                        <td style={td}>
                          <span style={{ background: bg, color: fg, borderRadius: 10, padding: '0.1rem 0.5rem', fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap' }}>{PAY_STATUS_LABEL[t.pay_status]}</span>
                          {t.flags.map((f) => <div key={f} style={{ fontSize: '0.72rem', color: '#b45309', marginTop: 3, maxWidth: 220 }}>⚠ {TRIP_FLAG_LABEL[f]}</div>)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {register?.truncated && <div style={{ padding: '0.5rem 0.7rem', fontSize: '0.76rem', color: '#92400e' }}>Only the latest 500 trips are shown.</div>}
          </div>
        </>
      )}
    </div>
  )
}
