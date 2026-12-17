import { useEffect, useMemo, useState } from 'react'
import { balanceDue, fetchLedger, fetchTxns, receivedExcess, type BankTxn, type LedgerRow } from '../../lib/api/insuranceRenewalAccounts'
import { normKey, readGrid } from '../../lib/ira/parsers'
import { Empty, addDays, errText, exportXlsx, fmtDate, inr, ledgerExportRow, todayYmd, type ViewProps } from './shared'

type Rep = 'summary' | 'exceptions' | 'completeness'

interface Group { key: string; count: number; expected: number; reported: number; verified: number; outstanding: number; excess: number; refundDue: number; discount: number }

function groupBy(rows: LedgerRow[], key: (r: LedgerRow) => string): Group[] {
  const m = new Map<string, Group>()
  for (const r of rows) {
    const k = key(r) || '—'
    const g = m.get(k) ?? { key: k, count: 0, expected: 0, reported: 0, verified: 0, outstanding: 0, excess: 0, refundDue: 0, discount: 0 }
    g.count++; g.expected += r.expected; g.reported += r.reported; g.verified += r.verified_total; g.outstanding += balanceDue(r)
    g.excess += receivedExcess(r); g.refundDue += r.refund_outstanding; g.discount += r.discount_approved
    m.set(k, g)
  }
  return [...m.values()].sort((a, b) => b.expected - a.expected)
}

const groupRow = (label: string) => (g: Group) => ({ [label]: g.key, Cases: g.count, Expected: g.expected, Received: g.reported, Verified: g.verified, 'Discount approved': g.discount, Balance: g.outstanding, Excess: g.excess, 'Refund to pay': g.refundDue, 'Collected %': g.expected ? Math.round((g.verified / g.expected) * 1000) / 10 : 0 })

export function ReportsView({ roles, notify, refreshKey, openCase }: ViewProps) {
  const [rep, setRep] = useState<Rep>('summary')
  const [from, setFrom] = useState(addDays(todayYmd(), -30))
  const [to, setTo] = useState(todayYmd())
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [txns, setTxns] = useState<BankTxn[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    setLoading(true)
    Promise.all([fetchLedger({ from, to }), roles.isAccounts ? fetchTxns({ category: 'open' }) : Promise.resolve([] as BankTxn[])])
      .then(([l, t]) => { if (live) { setRows(l.filter((r) => !['cancelled', 'replaced'].includes(r.recon_status))); setTxns(t) } })
      .catch((e) => notify(errText(e, 'Could not load'), false))
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [from, to, refreshKey, roles.isAccounts, notify])

  const bySales = useMemo(() => groupBy(rows, (r) => r.owner_employee_name ?? (r.posp_name ? `${r.posp_name} (POSP)` : 'Not assigned')), [rows])
  const byBranch = useMemo(() => groupBy(rows, (r) => r.branch ?? 'No branch'), [rows])
  const byInsurer = useMemo(() => groupBy(rows, (r) => r.insurer_name ?? '—'), [rows])

  const exceptions = useMemo(() => {
    const out: Array<{ type: string; id?: number; ref: string; who: string; amount: number; age: number }> = []
    for (const r of rows) {
      const who = r.owner_employee_name ?? r.posp_name ?? '—'
      if (r.recon_status === 'payment_pending' && r.pending_days > 3) out.push({ type: 'No payment received', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.outstanding, age: r.pending_days })
      if (r.recon_status === 'reported_unverified' && r.pending_days > 3) out.push({ type: 'Received, no bank match', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.reported, age: r.pending_days })
      if (r.recon_status === 'partial' && r.pending_days > 7) out.push({ type: 'Balance still receivable', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.outstanding, age: r.pending_days })
      if (r.excess > 0 && r.refund_committed < r.excess) out.push({ type: 'Excess received, no refund', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.excess - r.refund_committed, age: r.pending_days })
      if (r.refunds_pending_approval > 0) out.push({ type: 'Refund waiting for approval', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.refund_committed - r.refund_approved, age: r.pending_days })
      if (r.refund_outstanding > 0) out.push({ type: 'Approved refund not paid', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.refund_outstanding, age: r.pending_days })
      if (r.refund_paid > r.refund_verified) out.push({ type: 'Refund paid, not verified', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.refund_paid - r.refund_verified, age: r.pending_days })
      if (r.discount_pending > 0) out.push({ type: 'Discount waiting for approval', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.discount_pending, age: r.pending_days })
      if (r.extraction_status === 'review_required' || r.extraction_status === 'failed') out.push({ type: 'Policy data to check', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.expected, age: r.pending_days })
      if (r.verified_total > 0 && r.premium_paid_to_insurer === null) out.push({ type: 'Paid to insurer not recorded', id: r.id, ref: `${r.renewal_no} ${r.customer_name ?? ''}`, who, amount: r.expected, age: r.pending_days })
    }
    const seenChassis = new Map<string, LedgerRow>()
    for (const r of rows) {
      const k = normKey(r.chassis_no)
      if (!k) continue
      const prev = seenChassis.get(k)
      if (prev) out.push({ type: 'Same chassis, two policies', id: r.id, ref: `${prev.renewal_no} & ${r.renewal_no} ${r.chassis_no}`, who: r.owner_employee_name ?? '—', amount: r.expected, age: r.pending_days })
      else seenChassis.set(k, r)
    }
    for (const t of txns) if (t.credit > 0 && t.unallocated > 0 && t.age_days > 3) out.push({ type: 'Bank credit not matched', ref: `${fmtDate(t.txn_date)} ${t.payer_name ?? t.narration?.slice(0, 40) ?? ''} ${t.utr ?? ''}`, who: '—', amount: t.unallocated, age: t.age_days })
    return out.sort((a, b) => a.type.localeCompare(b.type) || b.age - a.age)
  }, [rows, txns])

  return (
    <div>
      <div className="ira-bar">
        <div className="tabs">
          <button type="button" className={`tab ${rep === 'summary' ? 'is-active' : ''}`} onClick={() => setRep('summary')}>Summaries &amp; export</button>
          <button type="button" className={`tab ${rep === 'exceptions' ? 'is-active' : ''}`} onClick={() => setRep('exceptions')}>Daily exceptions</button>
          <button type="button" className={`tab ${rep === 'completeness' ? 'is-active' : ''}`} onClick={() => setRep('completeness')}>Policy completeness</button>
        </div>
        <span className="ira-bar__grow" />
        <label className="ira-muted">Issued <input className="inp inp--compact" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ira-muted">to <input className="inp inp--compact" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {loading ? <span className="ira-muted">Loading…</span> : null}
      </div>

      {rep === 'summary' ? (
        <>
          <div className="ira-actions" style={{ justifyContent: 'flex-start', marginBottom: 10 }}>
            <button type="button" className="btn btn--primary btn--sm" disabled={!rows.length} onClick={() => exportXlsx(`insurance-renewal-report-${from}-to-${to}`, [
              { name: 'All Renewals', rows: rows.map(ledgerExportRow) },
              { name: 'Salesperson-wise', rows: bySales.map(groupRow('Salesperson')) },
              { name: 'Branch-wise', rows: byBranch.map(groupRow('Branch')) },
              { name: 'Insurer-wise', rows: byInsurer.map(groupRow('Insurer')) },
            ])}>Download Excel (all sheets)</button>
            <span className="ira-muted">Historical policies: upload older dealer-portal reports on New Insurance Entry → Bulk upload; duplicates are skipped.</span>
          </div>
          {[['Salesperson-wise', bySales], ['Branch-wise', byBranch], ['Insurer-wise', byInsurer]].map(([title, list]) => (
            <div key={title as string} className="ira-section">
              <h4>{title as string}</h4>
              <div className="tbl-wrap">
                <table className="tbl ira-tbl">
                  <thead><tr><th>Name</th><th className="num">Cases</th><th className="num">Expected</th><th className="num">Received</th><th className="num">Verified</th><th className="num">Discount</th><th className="num">Balance</th><th className="num">Excess</th><th className="num">Refund to pay</th></tr></thead>
                  <tbody>
                    {(list as Group[]).map((g) => (
                      <tr key={g.key}><td>{g.key}</td><td className="num">{g.count}</td><td className="num">{inr(g.expected)}</td><td className="num">{inr(g.reported)}</td><td className="num">{inr(g.verified)}</td><td className="num">{inr(g.discount)}</td><td className="num">{inr(g.outstanding)}</td><td className="num">{inr(g.excess)}</td><td className="num">{inr(g.refundDue)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      ) : null}

      {rep === 'exceptions' ? (
        <>
          <div className="ira-actions" style={{ justifyContent: 'flex-start', marginBottom: 10 }}>
            <button type="button" className="btn btn--sm btn--ghost" disabled={!exceptions.length} onClick={() => exportXlsx(`ira-exceptions-${todayYmd()}`, [{ name: 'Exceptions', rows: exceptions.map((x) => ({ Exception: x.type, Case: x.ref, Salesperson: x.who, Amount: x.amount, 'Age days': x.age })) }])}>Excel</button>
            <span className="ira-muted">{exceptions.length} items</span>
          </div>
          {exceptions.length ? (
            <div className="tbl-wrap">
              <table className="tbl ira-tbl">
                <thead><tr><th>Exception</th><th>Case / credit</th><th>Salesperson</th><th className="num">Amount</th><th className="num">Age</th></tr></thead>
                <tbody>
                  {exceptions.map((x, i) => (
                    <tr key={i} className={x.id ? 'ira-click' : ''} onClick={() => { if (x.id) openCase(x.id) }}>
                      <td>{x.type}</td><td>{x.ref}</td><td>{x.who}</td><td className="num">{inr(x.amount)}</td><td className="num">{x.age}d</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty>No exceptions in this period.</Empty>}
        </>
      ) : null}

      {rep === 'completeness' ? <Completeness rows={rows} notify={notify} openCase={openCase} /> : null}
    </div>
  )
}

/** Compare an insurer / portal register (policy numbers) with what is entered here, both ways. */
function Completeness({ rows, notify, openCase }: { rows: LedgerRow[]; notify: ViewProps['notify']; openCase: (id: number) => void }) {
  const [reg, setReg] = useState<Array<{ policy: string; insurer: string; customer: string; premium: string }> | null>(null)
  const [name, setName] = useState('')
  const onFile = async (f: File | undefined) => {
    if (!f) return
    try {
      const grid = await readGrid(f)
      const h = grid.findIndex((r) => r.some((c) => /POLICY.?(NO|NUMBER)/i.test(c)))
      if (h < 0) throw new Error('No “Policy No” column found in the register')
      const keys = grid[h].map((c) => c.toUpperCase())
      const pi = keys.findIndex((c) => /POLICY.?(NO|NUMBER)/.test(c))
      const ii = keys.findIndex((c) => /PRODUCT.?NAME|INSURER|COMPANY/.test(c))
      const ci = keys.findIndex((c) => /CUSTOMER|INSURED.?NAME/.test(c))
      const gi = keys.findIndex((c) => /GROSS|TOTAL.?PREMIUM/.test(c))
      setReg(grid.slice(h + 1).filter((r) => r[pi]).map((r) => ({ policy: r[pi].replace(/^'+/, ''), insurer: ii >= 0 ? r[ii] : '', customer: ci >= 0 ? r[ci] : '', premium: gi >= 0 ? r[gi] : '' })))
      setName(f.name)
    } catch (e) { notify(errText(e, 'Could not read the register'), false) }
  }
  const res = useMemo(() => {
    if (!reg) return null
    const crm = new Map(rows.map((r) => [normKey(r.policy_no), r]))
    const inReg = new Set(reg.map((r) => normKey(r.policy)))
    return {
      missingHere: reg.filter((r) => !crm.has(normKey(r.policy))),
      notInRegister: rows.filter((r) => r.policy_no && !inReg.has(normKey(r.policy_no))),
      matched: reg.filter((r) => crm.has(normKey(r.policy))).length,
    }
  }, [reg, rows])
  return (
    <div>
      <div className="ira-drop">
        Upload the insurer / dealer-portal register for the same period (any file with a Policy No column). Compared with renewals entered here for the dates above.
        <div><input type="file" accept=".csv,.xls,.xlsx" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = '' }} /></div>
      </div>
      {res ? (
        <>
          <div className="ira-cards" style={{ marginTop: 12 }}>
            <div className="ira-card ira-card--ok"><span>Matched</span><strong>{res.matched}</strong></div>
            <div className="ira-card ira-card--bad"><span>In register, not entered here</span><strong>{res.missingHere.length}</strong></div>
            <div className="ira-card ira-card--warn"><span>Entered here, not in register</span><strong>{res.notInRegister.length}</strong></div>
          </div>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => exportXlsx(`ira-completeness-${todayYmd()}`, [
            { name: 'Not entered here', rows: res.missingHere.map((r) => ({ 'Policy no.': r.policy, Insurer: r.insurer, Customer: r.customer, Premium: r.premium })) },
            { name: 'Not in register', rows: res.notInRegister.map(ledgerExportRow) },
          ])}>Excel</button>
          <div className="ira-split" style={{ marginTop: 10 }}>
            <div className="ira-pane"><div className="ira-pane__head">In {name}, not entered here</div><div className="ira-pane__body">
              <table className="tbl ira-tbl"><tbody>{res.missingHere.slice(0, 300).map((r, i) => <tr key={i}><td>{r.policy}</td><td>{r.insurer}</td><td>{r.customer}</td><td className="num">{r.premium}</td></tr>)}</tbody></table>
            </div></div>
            <div className="ira-pane"><div className="ira-pane__head">Entered here, not in the register</div><div className="ira-pane__body">
              <table className="tbl ira-tbl"><tbody>{res.notInRegister.slice(0, 300).map((r) => <tr key={r.id} className="ira-click" onClick={() => openCase(r.id)}><td>{r.renewal_no}</td><td>{r.policy_no}</td><td>{r.customer_name}</td><td className="num">{inr(r.expected)}</td></tr>)}</tbody></table>
            </div></div>
          </div>
        </>
      ) : null}
    </div>
  )
}
