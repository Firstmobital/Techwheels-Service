import { useEffect, useMemo, useState } from 'react'
import {
  REFUND_STATUS_LABEL, REFUND_TYPE_LABEL, decideDiscount, decideRefund, fetchAllRefunds, fetchBankAccounts, fetchPendingDiscounts, fetchTxns, verifyRefundPayment,
  type BankTxn, type RefundPayment, type Discount, type Refund,
} from '../../lib/api/insuranceRenewalAccounts'
import { supabase } from '../../lib/supabase'
import { DISCOUNT_TYPE_LABEL } from '../../lib/api/insuranceRenewalAccounts'
import { Empty, askReason, errText, exportXlsx, fmtDate, inr, todayYmd, type ViewProps } from './shared'

type Row = Awaited<ReturnType<typeof fetchAllRefunds>>[number]

export function RefundsView({ roles, notify, refresh, refreshKey, openCase }: ViewProps) {
  const [rows, setRows] = useState<Row[]>([])
  const [disc, setDisc] = useState<Array<Discount & { renewal: { renewal_no: string; customer_name: string | null } | null }>>([])
  const [status, setStatus] = useState<string>('open')
  const [toVerify, setToVerify] = useState<Array<{ id: number; refund_id: number; amount: number; paid_on: string; utr: string | null }>>([])
  const [debits, setDebits] = useState<BankTxn[]>([])
  const [acctLabel, setAcctLabel] = useState<Map<number, string>>(new Map())

  useEffect(() => {
    fetchAllRefunds().then(setRows).catch((e) => notify(errText(e, 'Could not load refunds'), false))
    fetchPendingDiscounts().then(setDisc).catch(() => setDisc([]))
    fetchBankAccounts().then((a) => setAcctLabel(new Map(a.map((x) => [x.id, x.label])))).catch(() => setAcctLabel(new Map()))
    if (roles.isAccounts) {
      void supabase.from('ira_refund_payments').select('id, refund_id, amount, paid_on, utr').eq('status', 'recorded').then(({ data }) => setToVerify((data ?? []).map((p) => ({ ...p, amount: Number(p.amount) }))))
      void fetchTxns({ debitsOnly: true }).then(setDebits).catch(() => setDebits([]))
    }
  }, [refreshKey, roles.isAccounts, notify])

  const list = useMemo(() => rows.filter((r) => status === 'all' ? true : status === 'open' ? ['committed', 'approved', 'paid'].includes(r.status) : r.status === status), [rows, status])
  const isMgr = roles.isInsuranceManager || roles.isAccountsManager
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows])

  const approve = (r: Refund) => {
    const a = window.prompt('Approve amount ₹', String(r.amount_committed)); if (a === null) return
    decideRefund(r.id, true, Number(a), 'Approved').then(() => refresh('Refund approved')).catch((e) => notify(errText(e, 'Failed'), false))
  }

  return (
    <div>
      {disc.length ? (
        <div className="ira-section">
          <h4>Discounts on balance waiting for approval ({disc.length})</h4>
          <table className="tbl ira-tbl"><tbody>
            {disc.map((x) => (
              <tr key={x.id}>
                <td><button type="button" className="ira-link" onClick={() => openCase(x.renewal_id)}>{x.renewal?.renewal_no}</button> {x.renewal?.customer_name}</td>
                <td>{DISCOUNT_TYPE_LABEL[x.discount_type]}</td><td>{x.reason}</td><td className="num">{inr(x.amount, 2)}</td><td>{x.requested_by_employee_code}</td>
                <td className="ira-actions">{isMgr ? <>
                  <button type="button" className="btn btn--sm btn--primary" onClick={() => decideDiscount(x.id, true, 'Approved').then(() => refresh('Discount approved')).catch((e) => notify(errText(e, 'Failed'), false))}>Approve</button>
                  <button type="button" className="btn btn--sm btn--ghost" onClick={() => { const r = askReason('Reason for rejecting'); if (r) decideDiscount(x.id, false, r).then(() => refresh('Rejected')).catch((e) => notify(errText(e, 'Failed'), false)) }}>Reject</button>
                </> : null}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      ) : null}

      {roles.isAccounts && toVerify.length ? (
        <div className="ira-section">
          <h4>Refund payments to verify against the bank debit ({toVerify.length})</h4>
          <table className="tbl ira-tbl"><tbody>
            {toVerify.map((p) => {
              const r = byId.get(p.refund_id)
              const cands = debits.filter((t) => Math.abs(t.debit - p.amount) < 0.005)
              return (
                <tr key={p.id}>
                  <td>{r?.renewal?.renewal_no} · {r?.beneficiary_name}</td><td>{fmtDate(p.paid_on)} · UTR {p.utr ?? '—'}</td><td className="num">{inr(p.amount, 2)}</td>
                  <td className="ira-actions">
                    <select className="inp inp--compact" defaultValue="" id={`dbt-${p.id}`} aria-label="Bank debit">
                      <option value="">Bank debit (same amount)…</option>
                      {cands.map((t) => <option key={t.id} value={t.id}>{fmtDate(t.txn_date)} · {t.utr ?? t.narration?.slice(0, 30)}</option>)}
                    </select>
                    <button type="button" className="btn btn--sm btn--primary" onClick={() => {
                      const v = (document.getElementById(`dbt-${p.id}`) as HTMLSelectElement | null)?.value
                      verifyRefundPayment(p.id, v ? Number(v) : null).then(() => refresh('Refund verified')).catch((e) => notify(errText(e, 'Failed'), false))
                    }}>Verify</button>
                  </td>
                </tr>
              )
            })}
          </tbody></table>
        </div>
      ) : null}

      <div className="ira-bar">
        <select className="inp inp--compact" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="open">Open (approval / payment / verification)</option><option value="all">All</option>
          {Object.entries(REFUND_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span className="ira-bar__grow" />
        <button type="button" className="btn btn--sm btn--ghost" disabled={!list.length} onClick={() => exportXlsx(`ira-refunds-${todayYmd()}`, [{ name: 'Refunds', rows: list.map((r) => ({ 'Renewal no.': r.renewal?.renewal_no, Customer: r.renewal?.customer_name, Policy: r.renewal?.policy_no, Salesperson: r.renewal?.owner_employee_name, Branch: r.renewal?.branch, Type: REFUND_TYPE_LABEL[r.refund_type], Reason: r.reason, Committed: r.amount_committed, Approved: r.approved_amount, Paid: r.paid, 'Paid on': payList(r.payments, (p) => p.paid_on), 'Refund UTR': payList(r.payments, (p) => p.utr ?? ''), 'Paid from': payList(r.payments, (p) => (p.from_bank_account_id ? acctLabel.get(p.from_bank_account_id) : '') ?? ''), 'Payment status': payList(r.payments, (p) => PAY_LABEL[p.status]), 'Verified on': payList(r.payments, (p) => p.verified_at?.slice(0, 10) ?? ''), Status: REFUND_STATUS_LABEL[r.status] ?? r.status, Beneficiary: r.beneficiary_name, 'Account (last 4)': r.account_no ? r.account_no.slice(-4) : '', IFSC: r.ifsc, UPI: r.upi_id, Requested: r.requested_at })) }])}>Excel</button>
      </div>
      {list.length ? (
        <div className="tbl-wrap">
          <table className="tbl ira-tbl">
            <thead><tr><th>Case</th><th>Type / reason</th><th>To</th><th className="num">Committed</th><th className="num">Approved</th><th className="num">Paid</th><th>Payment details</th><th>Status</th><th /></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td><button type="button" className="ira-link" onClick={() => openCase(r.renewal_id)}>{r.renewal?.renewal_no}</button><span className="ira-sub">{r.renewal?.customer_name} · {r.renewal?.owner_employee_name ?? ''}</span></td>
                  <td>{REFUND_TYPE_LABEL[r.refund_type]}<span className="ira-sub">{r.reason}</span></td>
                  <td>{r.beneficiary_name ?? '—'}<span className="ira-sub">{r.account_no ? `••••${r.account_no.slice(-4)} ${r.ifsc ?? ''}` : r.upi_id ?? 'No bank details'}</span></td>
                  <td className="num">{inr(r.amount_committed, 2)}</td><td className="num">{r.approved_amount ? inr(r.approved_amount, 2) : '—'}</td><td className="num">{r.paid > 0 ? inr(r.paid, 2) : '—'}</td>
                  <td>{r.payments.length ? r.payments.map((p) => <PaymentLine key={p.id} p={p} from={p.from_bank_account_id ? acctLabel.get(p.from_bank_account_id) : undefined} />) : <span className="ira-muted">Not paid yet</span>}</td>
                  <td><span className="pill w">{REFUND_STATUS_LABEL[r.status] ?? r.status}</span></td>
                  <td className="ira-actions">
                    {roles.isInsuranceManager && r.status === 'committed' ? <>
                      <button type="button" className="btn btn--sm btn--primary" onClick={() => approve(r)}>Approve</button>
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => { const x = askReason('Reason for rejecting'); if (x) decideRefund(r.id, false, null, x).then(() => refresh('Rejected')).catch((e) => notify(errText(e, 'Failed'), false)) }}>Reject</button>
                    </> : <button type="button" className="btn btn--sm btn--ghost" onClick={() => openCase(r.renewal_id)}>Open</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No refunds in this view.</Empty>}
      <p className="ira-note">Flow: committed by sales → approved by insurance manager → paid by accounts (from bank, UTR recorded) → verified by a second person against the bank debit → completed. No automatic payments.</p>
    </div>
  )
}

const PAY_LABEL: Record<RefundPayment['status'], string> = { recorded: 'Paid, to verify', verified: 'Verified with bank', reversed: 'Reversed' }

/** One payment made against a refund: date, amount, UTR, our bank account and whether a second person verified it. */
function PaymentLine({ p, from }: { p: RefundPayment; from?: string }) {
  return (
    <div className={`ira-paydet${p.status === 'reversed' ? ' ira-paydet--rev' : ''}`}>
      <span>{fmtDate(p.paid_on)} · {inr(p.amount, 2)} · UTR {p.utr ?? '—'}</span>
      <span className="ira-sub">
        <span className={`pill ${p.status === 'verified' ? 'g' : p.status === 'recorded' ? 'w' : ''}`}>{PAY_LABEL[p.status]}</span>
        {from ? ` from ${from}` : ''}{p.verified_at ? ` · verified ${fmtDate(p.verified_at)}` : ''}{p.status === 'reversed' && p.reverse_reason ? ` · ${p.reverse_reason}` : ''}
      </span>
    </div>
  )
}

const payList = (ps: RefundPayment[], f: (p: RefundPayment) => string) => ps.map(f).join('; ')
