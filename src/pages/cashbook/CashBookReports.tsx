import { useEffect, useState } from 'react'
import {
  fetchHeadTotals,
  fetchStaffAdvances,
  fetchStaffDetail,
  fetchVehicleTotals,
  VOUCHER_TYPE_LABEL,
  type HeadTotal,
  type StaffAdvanceRow,
  type StaffDetail,
  type VehicleTotal,
} from '../../lib/api/cashBook'
import { formatDate, formatInr, formatMonth, normalizeReg } from '../../lib/cashBook/core'
import type { LedgerPreset } from './CashBookLedger'
import { Modal } from './CashBookForms'

type Range = { branch: string; from: string | null; to: string | null; refreshKey: number }

export function HeadsView({ branch, from, to, refreshKey, onOpen }: Range & { onOpen: (p: LedgerPreset) => void }) {
  const [rows, setRows] = useState<HeadTotal[]>([])
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchHeadTotals(branch, from, to)
      .then((r) => { if (live) { setRows(r); setErr(null) } })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load heads') })
    return () => { live = false }
  }, [branch, from, to, refreshKey])
  const total = rows.reduce((s, r) => s + r.amount, 0)
  const max = Math.max(1, ...rows.map((r) => r.amount))
  return (
    <div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <p className="cb-muted">
        {formatInr(total)} paid out in cash across {rows.length} heads. Salary and advances to all staff sit under one head; see Staff advances for each person.
      </p>
      <div className="cb-heads">
        {rows.map((r) => (
          <button
            key={`${r.head_id ?? r.head_name}`}
            type="button"
            className="cb-hrow"
            disabled={r.head_id == null}
            onClick={() => r.head_id != null && onOpen({ headId: r.head_id, label: r.head_name })}
          >
            <span>
              {r.head_name}
              {r.is_vehicle_related ? <span className="cb-pill">vehicle</span> : null}
              {r.kind === 'vendor' ? <span className="cb-pill">vendor</span> : null}
            </span>
            <span className="cb-hbar-track"><span className={`cb-hbar ${r.kind === 'salary' ? 'cb-hbar--dark' : ''}`} style={{ width: `${((r.amount / max) * 100).toFixed(1)}%` }} /></span>
            <span className="num cb-hamt">
              {formatInr(r.amount)} <span className="cb-muted">{total ? ((r.amount / total) * 100).toFixed(1) : '0'}% · {r.entries}</span>
            </span>
          </button>
        ))}
        {rows.length === 0 ? <div className="cb-empty">No payments in this period.</div> : null}
      </div>
    </div>
  )
}

function StaffDrill({ branch, code, onClose, onPay, onLedger, canPost }: {
  branch: string; code: string; onClose: () => void; onPay: (code: string) => void; onLedger: (p: LedgerPreset) => void; canPost: boolean
}) {
  const [d, setD] = useState<StaffDetail | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchStaffDetail(branch, code)
      .then((r) => { if (live) setD(r) })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load staff') })
    return () => { live = false }
  }, [branch, code])
  const name = d?.employee?.employee_name ?? code
  return (
    <Modal title={`${name} · ${code}`} sub={d ? `Advance outstanding ${formatInr(d.outstanding)}` : undefined} onClose={onClose} wide>
      <div className="modal__body">
        {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
        {d ? (
          <>
            <p className="acct-modal-kicker">Advances (payroll)</p>
            <div className="tbl-wrap">
              <table className="tbl cb-tbl">
                <thead><tr><th>#</th><th>Issued</th><th className="text-right">Amount</th><th className="text-right">Recovered</th><th className="text-right">Returned in cash</th><th>Status</th><th>Recovery plan</th></tr></thead>
                <tbody>
                  {d.advances.map((a) => (
                    <tr key={a.id}>
                      <td className="mono">{a.id}</td>
                      <td>{formatDate(a.issue_date)}</td>
                      <td className="text-right num">{formatInr(a.original_amount)}</td>
                      <td className="text-right num">{formatInr(a.recovered_amount)}</td>
                      <td className="text-right num">{a.cash_returns ? formatInr(a.cash_returns) : ''}</td>
                      <td><span className={`badge ${a.status === 'active' ? 'badge--active' : 'badge--muted'}`}>{a.status}</span></td>
                      <td className="cb-wrap cb-small">
                        {a.schedules.map((s) => (
                          <span key={s.payroll_month} className="cb-sched">
                            {formatMonth(s.payroll_month)} {formatInr(s.status === 'applied' ? s.applied_amount : s.scheduled_amount)} {s.status}
                            {s.by_cash_book ? ' (cash book)' : ''}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                  {d.advances.length === 0 ? <tr><td colSpan={7} className="cb-empty">No advances.</td></tr> : null}
                </tbody>
              </table>
            </div>
            <p className="acct-modal-kicker cb-mt">Cash book entries</p>
            <div className="tbl-wrap">
              <table className="tbl cb-tbl">
                <thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Details</th><th className="text-right">In</th><th className="text-right">Out</th></tr></thead>
                <tbody>
                  {d.entries.map((e) => (
                    <tr key={e.id} className={e.status === 'reversed' ? 'cb-row-reversed' : ''}>
                      <td>{formatDate(e.entry_date)}</td>
                      <td className="mono">{e.voucher_no}</td>
                      <td>{e.reverses_entry_id ? 'Reversal' : e.staff_payment_type ?? VOUCHER_TYPE_LABEL[e.voucher_type]}</td>
                      <td className="cb-wrap cb-small">
                        {e.salary_month ? `Salary ${formatMonth(e.salary_month)} · ` : ''}
                        {e.advance_recovered ? `${formatInr(e.advance_recovered)} recovered · ` : ''}
                        {e.narration ?? ''}
                      </td>
                      <td className="text-right num cb-in">{e.cash_in ? formatInr(e.cash_in) : ''}</td>
                      <td className="text-right num cb-out">{e.cash_out ? formatInr(e.cash_out) : ''}</td>
                    </tr>
                  ))}
                  {d.entries.length === 0 ? <tr><td colSpan={6} className="cb-empty">No cash book entries.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </>
        ) : !err ? <p>Loading…</p> : null}
      </div>
      <div className="modal__foot">
        <button type="button" className="btn btn--ghost" onClick={() => { onLedger({ employeeCode: code, label: name }); onClose() }}>Open in ledger</button>
        {canPost ? <button type="button" className="btn btn--primary" onClick={() => { onPay(code); onClose() }}>Pay / advance</button> : null}
      </div>
    </Modal>
  )
}

export function StaffAdvancesView({ branch, from, to, refreshKey, canPost, onPay, onLedger }: Range & {
  canPost: boolean; onPay: (code: string) => void; onLedger: (p: LedgerPreset) => void
}) {
  const [rows, setRows] = useState<StaffAdvanceRow[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    let live = true
    fetchStaffAdvances(branch, from, to)
      .then((r) => { if (live) { setRows(r); setErr(null) } })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load staff advances') })
    return () => { live = false }
  }, [branch, from, to, refreshKey])
  const s = q.trim().toLowerCase()
  const shown = s ? rows.filter((r) => `${r.employee_name} ${r.employee_code}`.toLowerCase().includes(s)) : rows
  const sum = (k: keyof StaffAdvanceRow) => shown.reduce((a, r) => a + Number(r[k] ?? 0), 0)
  return (
    <div>
      <div className="toolbar">
        <input className="inp inp--compact" placeholder="Search staff" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="cb-muted cb-small">Advances and recoveries are lifetime totals from payroll. Salary and allowance columns are for the selected period.</span>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr>
              <th>Staff</th><th className="text-right">Advance given</th><th className="text-right">Recovered (salary)</th><th className="text-right">Returned in cash</th>
              <th className="text-right">Outstanding</th><th className="text-right">Salary paid (cash)</th><th className="text-right">Allowance</th><th>Last activity</th><th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.employee_code} className="cb-click" onClick={() => setOpen(r.employee_code)}>
                <td><span className="strong">{r.employee_name}</span><span className="cb-sub">{r.employee_code}{r.location ? ` · ${r.location}` : ''}</span></td>
                <td className="text-right num">{r.advance_given ? formatInr(r.advance_given) : ''}</td>
                <td className="text-right num">{r.recovered_from_salary ? formatInr(r.recovered_from_salary) : ''}</td>
                <td className="text-right num">{r.returned_in_cash ? formatInr(r.returned_in_cash) : ''}</td>
                <td className="text-right num strong">{formatInr(r.outstanding)}</td>
                <td className="text-right num">{r.salary_paid_cash ? formatInr(r.salary_paid_cash) : ''}</td>
                <td className="text-right num">{r.allowance_paid ? formatInr(r.allowance_paid) : ''}</td>
                <td>{formatDate(r.last_activity)}</td>
                <td>
                  {canPost ? (
                    <button type="button" className="btn btn--sm btn--quiet" onClick={(e) => { e.stopPropagation(); onPay(r.employee_code) }}>Pay / advance</button>
                  ) : null}
                </td>
              </tr>
            ))}
            {shown.length > 0 ? (
              <tr className="cb-total">
                <td>Total</td>
                <td className="text-right num">{formatInr(sum('advance_given'))}</td>
                <td className="text-right num">{formatInr(sum('recovered_from_salary'))}</td>
                <td className="text-right num">{formatInr(sum('returned_in_cash'))}</td>
                <td className="text-right num">{formatInr(sum('outstanding'))}</td>
                <td className="text-right num">{formatInr(sum('salary_paid_cash'))}</td>
                <td className="text-right num">{formatInr(sum('allowance_paid'))}</td>
                <td colSpan={2} />
              </tr>
            ) : <tr><td colSpan={9} className="cb-empty">No staff advances or cash payments.</td></tr>}
          </tbody>
        </table>
      </div>
      {open ? <StaffDrill branch={branch} code={open} canPost={canPost} onClose={() => setOpen(null)} onPay={onPay} onLedger={onLedger} /> : null}
    </div>
  )
}

export function VehiclesView({ branch, from, to, refreshKey, onOpen }: Range & { onOpen: (p: LedgerPreset) => void }) {
  const [rows, setRows] = useState<VehicleTotal[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(normalizeReg(q)), 300)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    let live = true
    fetchVehicleTotals(branch, from, to, debounced || null)
      .then((r) => { if (live) { setRows(r); setErr(null) } })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load vehicle expenses') })
    return () => { live = false }
  }, [branch, from, to, debounced, refreshKey])
  const total = rows.reduce((s, r) => s + r.spent, 0)
  return (
    <div>
      <div className="toolbar">
        <input className="inp inp--compact inp--uc" placeholder="Search registration" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="cb-muted cb-small">{rows.length} vehicles · {formatInr(total)} of cash spent on vehicles. Every payment under a vehicle head carries its registration number.</span>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr><th>Vehicle</th><th className="text-right">Payments</th><th className="text-right">Cash spent</th><th className="text-right">Cash received</th><th>Heads</th><th>Last paid</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.vehicle_reg_no} className="cb-click" onClick={() => onOpen({ vehicle: r.vehicle_reg_no, label: r.vehicle_reg_no })}>
                <td>
                  <span className="cb-veh">{r.vehicle_reg_no}</span>
                  {!r.in_master ? <span className="cb-pill cb-pill--warn" title="Not found in the vehicle master">not in master</span> : null}
                </td>
                <td className="text-right num">{r.payments}</td>
                <td className="text-right num strong">{formatInr(r.spent)}</td>
                <td className="text-right num">{r.receipts ? formatInr(r.receipts) : ''}</td>
                <td className="cb-wrap cb-small">{r.heads}</td>
                <td>{formatDate(r.last_paid)}</td>
              </tr>
            ))}
            {rows.length === 0 ? <tr><td colSpan={6} className="cb-empty">No vehicle payments match.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}
