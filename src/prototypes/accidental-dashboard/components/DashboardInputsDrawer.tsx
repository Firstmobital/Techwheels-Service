import { useEffect, useMemo, useState } from 'react'
import { useDashboard } from '../useAccidentalDashboard'
import {
  ATTENDANCE_STATUS_OPTIONS,
  DEFAULT_TAT_TARGETS,
  listAttendanceForDate,
  upsertAttendance,
  upsertBillingTarget,
  upsertFloorCapacity,
  upsertTatTargets,
  type AttendanceRow,
  type StageTatTarget,
} from '../../../lib/api/bodyshopDashboard360'
import { todayIstYmd } from '../data/timeUtils'

type Tab = 'targets' | 'tat' | 'attendance'

const FLOORS = ['Floor 2', 'Floor 3']

function floorRoleFromEmployeeRole(role: string | null | undefined): string {
  const r = String(role ?? '').toLowerCase()
  if (/dent/.test(r)) return 'dentor'
  if (/paint/.test(r)) return 'painter'
  if (/rubb|polish/.test(r)) return 'rubbing'
  if (/techn|fitter|electric/.test(r)) return 'technician'
  if (/incharge|supervis/.test(r)) return 'supervisor'
  return 'other'
}

export function DashboardInputsDrawer({ onClose }: { onClose: () => void }) {
  const { dataset, filters, filterOptions, refresh } = useDashboard()
  const [tab, setTab] = useState<Tab>('targets')
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const branches = filterOptions.workshops.length ? filterOptions.workshops : ['Sitapura']
  const [branch, setBranch] = useState(filters.branch !== 'all' ? filters.branch : branches[0])
  const month = (filters.reportingDate || todayIstYmd()).slice(0, 7)
  const [targetMonth, setTargetMonth] = useState(month)

  const existingTarget = dataset.extras.billingTargets.find(
    (t: { branch: string; target_month: string; target_amount: number }) =>
      t.branch === branch && String(t.target_month).slice(0, 7) === targetMonth,
  )
  const [targetAmount, setTargetAmount] = useState<string>(existingTarget ? String(existingTarget.target_amount) : '')
  useEffect(() => { setTargetAmount(existingTarget ? String(existingTarget.target_amount) : '') }, [existingTarget?.target_amount, branch, targetMonth])

  const [bays, setBays] = useState<Record<string, string>>({})
  useEffect(() => {
    const next: Record<string, string> = {}
    for (const f of FLOORS) {
      const row = dataset.extras.floorCapacity.find(
        (r: { branch: string; floor: string; bays: number }) => r.branch === branch && r.floor === f,
      )
      next[f] = row ? String(row.bays) : ''
    }
    setBays(next)
  }, [dataset.extras.floorCapacity, branch])

  const [tat, setTat] = useState<StageTatTarget[]>(dataset.extras.tatTargets.length ? dataset.extras.tatTargets : DEFAULT_TAT_TARGETS)

  const [attDate, setAttDate] = useState(filters.reportingDate || todayIstYmd())
  const [att, setAtt] = useState<Record<string, AttendanceRow['status']>>({})
  const employees = useMemo(
    () => [...dataset.extras.employees].sort((a, b) => floorRoleFromEmployeeRole(a.role).localeCompare(floorRoleFromEmployeeRole(b.role)) || String(a.employee_name).localeCompare(String(b.employee_name))),
    [dataset.extras.employees],
  )
  useEffect(() => {
    if (tab !== 'attendance') return
    let cancelled = false
    listAttendanceForDate(attDate)
      .then((rows) => { if (!cancelled) setAtt(Object.fromEntries(rows.map((r) => [r.employee_code, r.status]))) })
      .catch((e) => { if (!cancelled) setMsg({ text: e instanceof Error ? e.message : 'Could not load attendance', ok: false }) })
    return () => { cancelled = true }
  }, [attDate, tab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function run(fn: () => Promise<void>, ok: string) {
    setSaving(true)
    setMsg(null)
    try {
      await fn()
      setMsg({ text: ok, ok: true })
      refresh()
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'Save failed', ok: false })
    } finally {
      setSaving(false)
    }
  }

  const presentCount = Object.values(att).filter((s) => s === 'present').length

  return (
    <div className="bs360-drawer-backdrop" onClick={onClose}>
      <aside className="bs360-drawer" role="dialog" aria-modal="true" aria-label="Dashboard inputs" onClick={(e) => e.stopPropagation()}>
        <div className="bs360-drawer__head">
          <h2>Dashboard inputs</h2>
          <button type="button" className="bs360-btn" onClick={onClose}>Close</button>
        </div>
        <div className="bs360-drawer__tabs" role="tablist">
          {([['targets', 'Targets & capacity'], ['tat', 'Stage TAT targets'], ['attendance', 'Daily attendance']] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className="bs360-drawer__tab" onClick={() => { setTab(k); setMsg(null) }}>{l}</button>
          ))}
        </div>
        <div className="bs360-drawer__body">
          {msg ? <div className="bs360-banner" style={msg.ok ? { background: '#DCFCE7', borderColor: '#86EFAC', color: '#14532D' } : undefined} role="status">{msg.text}</div> : null}
          {!dataset.extras.inputsAvailable ? (
            <div className="bs360-banner">The input tables are not in the database yet. Apply the latest database update first, then save here.</div>
          ) : null}

          {tab === 'targets' ? (
            <>
              <div className="bs360-form">
                <label className="bs360-field">Branch
                  <select value={branch} onChange={(e) => setBranch(e.target.value)}>
                    {branches.map((b: string) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </label>
                <label className="bs360-field">Month
                  <input type="month" value={targetMonth} onChange={(e) => setTargetMonth(e.target.value)} />
                </label>
                <label className="bs360-field bs360-field--wide">Billing target for the month (₹)
                  <input type="number" min={0} step={1000} inputMode="numeric" value={targetAmount} onChange={(e) => setTargetAmount(e.target.value)} placeholder="e.g. 18000000" />
                </label>
              </div>
              <div>
                <button type="button" className="bs360-btn bs360-btn--primary" disabled={saving || !targetAmount} onClick={() => run(
                  () => upsertBillingTarget({ branch, target_month: `${targetMonth}-01`, target_amount: Number(targetAmount) }),
                  'Billing target saved.',
                )}>Save target</button>
              </div>
              <h3 className="bs360-h3 bs360-mt">Bay capacity — {branch}</h3>
              <div className="bs360-form">
                {FLOORS.map((f) => (
                  <label key={f} className="bs360-field">{f} — number of bays
                    <input type="number" min={0} step={1} value={bays[f] ?? ''} onChange={(e) => setBays((b) => ({ ...b, [f]: e.target.value }))} />
                  </label>
                ))}
              </div>
              <div>
                <button type="button" className="bs360-btn bs360-btn--primary" disabled={saving} onClick={() => run(
                  () => upsertFloorCapacity(FLOORS.filter((f) => bays[f] !== '' && bays[f] != null).map((f) => ({ branch, floor: f, bays: Number(bays[f]) }))),
                  'Bay capacity saved.',
                )}>Save capacity</button>
              </div>
            </>
          ) : null}

          {tab === 'tat' ? (
            <>
              <p className="bs360-note">Target time for each stage. The dashboard marks a stage On track at 85%+ within target, Watch at 70–85%, Breach below 70%.</p>
              <table className="bs360-tbl">
                <thead><tr><th>Stage</th><th className="num">Target (hours)</th></tr></thead>
                <tbody>
                  {tat.map((t, i) => (
                    <tr key={t.stage_key}>
                      <td>{t.label}</td>
                      <td className="num">
                        <input aria-label={`${t.label} target hours`} type="number" min={0.5} step={0.5} value={t.target_hours} style={{ width: 96, font: 'inherit', padding: '6px 8px', border: '1px solid #CBD5E1', borderRadius: 6, textAlign: 'right' }}
                          onChange={(e) => setTat((xs) => xs.map((x, j) => (j === i ? { ...x, target_hours: Number(e.target.value) } : x)))} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div>
                <button type="button" className="bs360-btn bs360-btn--primary" disabled={saving || tat.some((t) => !(t.target_hours > 0))} onClick={() => run(() => upsertTatTargets(tat), 'TAT targets saved.')}>Save TAT targets</button>
              </div>
            </>
          ) : null}

          {tab === 'attendance' ? (
            <>
              <div className="bs360-form">
                <label className="bs360-field">Date
                  <input type="date" value={attDate} max={todayIstYmd()} onChange={(e) => setAttDate(e.target.value)} />
                </label>
                <div className="bs360-field" style={{ justifyContent: 'flex-end' }}>
                  <span>{presentCount} present of {employees.length} · {Object.keys(att).length} marked</span>
                  <button type="button" className="bs360-btn" onClick={() => setAtt(Object.fromEntries(employees.map((e) => [e.employee_code, att[e.employee_code] ?? 'present'])))}>Mark unmarked as present</button>
                </div>
              </div>
              {employees.length === 0 ? <p className="bs360-empty">No active bodyshop employees found in Employee Master.</p> : (
                <table className="bs360-tbl">
                  <thead><tr><th>Employee</th><th>Role</th><th>Status</th></tr></thead>
                  <tbody>
                    {employees.map((e) => (
                      <tr key={e.employee_code}>
                        <td>{e.employee_name ?? e.employee_code}<div className="bs360-sub">{e.employee_code}</div></td>
                        <td>{e.role ?? '—'}</td>
                        <td>
                          <select aria-label={`Attendance for ${e.employee_name ?? e.employee_code}`} value={att[e.employee_code] ?? ''} style={{ font: 'inherit', padding: '6px 8px', border: '1px solid #CBD5E1', borderRadius: 6, minHeight: 36 }}
                            onChange={(ev) => setAtt((a) => ({ ...a, [e.employee_code]: ev.target.value as AttendanceRow['status'] }))}>
                            <option value="">Not marked</option>
                            {ATTENDANCE_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div>
                <button type="button" className="bs360-btn bs360-btn--primary" disabled={saving || Object.keys(att).length === 0} onClick={() => run(
                  () => upsertAttendance(employees.filter((e) => att[e.employee_code]).map((e) => ({
                    attendance_date: attDate,
                    branch,
                    employee_code: e.employee_code,
                    employee_name: e.employee_name,
                    floor_role: floorRoleFromEmployeeRole(e.role),
                    status: att[e.employee_code],
                  }))),
                  'Attendance saved.',
                )}>Save attendance</button>
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  )
}
