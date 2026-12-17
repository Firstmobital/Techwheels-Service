import { useCallback, useEffect, useState } from 'react'
import {
  DISCOUNT_TYPE_LABEL, REFUND_STATUS_LABEL, REFUND_TYPE_LABEL, balanceDue, receivedExcess,
  addPaymentClaim, allocate, cancelDiscount, cancelRefund, cancelRenewal, closeRenewal, decideDiscount, decideRefund, documentUrl,
  fetchCaseDetail, fetchEmployees, fetchLedgerRow, fetchSettings, fetchTxnsByIds, recordDirectReceipt, recordRefundPayment, requestDiscount, requestRefund,
  duplicateUtrs, normUtr, readPaymentProofs, reverseAllocation, reverseRefundPayment, setOwner, suggestForRenewal, updatePaymentClaim, updateRefundBank,
  type BankTxn, type ReceiptDraft, type CaseDetail, type DiscountType, type LedgerRow, type Refund, type RefundType,
} from '../../lib/api/insuranceRenewalAccounts'
import { Field, ReconPill, askReason, errText, fmtDate, fmtDateTime, inr, todayYmd, type ViewProps } from './shared'

const mask = (acc: string | null) => (acc ? `••••${acc.slice(-4)}` : '—')

export function CaseDrawer({ id, onClose, roles, notify, refresh }: ViewProps & { id: number; onClose: () => void }) {
  const [row, setRow] = useState<LedgerRow | null>(null)
  const [d, setD] = useState<CaseDetail | null>(null)
  const [sugg, setSugg] = useState<Array<{ txn: BankTxn; score: number; reasons: string[] }>>([])
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let live = true
    Promise.all([fetchLedgerRow(id), fetchCaseDetail(id)])
      .then(async ([r, det]) => {
        if (!live) return
        setRow(r); setD(det)
        if (roles.isAccounts && r && (r.outstanding > 0 || r.claims_open > 0) && !['closed', 'cancelled', 'replaced'].includes(r.recon_status)) {
          const s = await suggestForRenewal(id, 5).catch(() => [])
          const txns = await fetchTxnsByIds(s.map((x) => x.bank_transaction_id)).catch(() => [] as BankTxn[])
          if (live) setSugg(s.map((x) => ({ txn: txns.find((t) => t.id === x.bank_transaction_id)!, score: x.score, reasons: x.reasons ?? [] })).filter((x) => x.txn).sort((a, b) => b.score - a.score))
        } else if (live) setSugg([])
      })
      .catch((e) => notify(errText(e, 'Could not load the case'), false))
    return () => { live = false }
  }, [id, tick, roles.isAccounts, notify])

  const run = useCallback(async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try { await fn(); setTick((t) => t + 1); refresh(ok) } catch (e) { notify(errText(e, 'Action failed'), false) } finally { setBusy(false) }
  }, [notify, refresh])

  if (!row || !d) {
    return <div className="ira-drawer-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}><div className="ira-drawer"><p className="ira-muted">Loading…</p></div></div>
  }
  const open = !['closed', 'cancelled', 'replaced'].includes(row.recon_status)
  const isMgr = roles.isInsuranceManager || roles.isAccountsManager

  return (
    <div className="ira-drawer-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="ira-drawer" role="dialog" aria-modal="true" aria-label={`Case ${row.renewal_no}`}>
        <div className="ira-drawer__head">
          <div>
            <h3>{row.customer_name ?? '—'} <ReconPill status={row.recon_status} /></h3>
            <span className="ira-sub">{row.renewal_no} · {row.insurer_name} · {row.policy_no} · {row.reg_no ?? row.chassis_no ?? ''} · {row.owner_employee_name ?? row.posp_name ?? 'No owner'} ({row.branch ?? '—'})</span>
          </div>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>×</button>
        </div>

        <div className="ira-money">
          <div><span>Policy amount</span><strong className="num">{inr(row.expected)}</strong></div>
          <div><span>Received</span><strong className="num">{inr(row.reported)}</strong></div>
          <div className="is-ok"><span>Verified received</span><strong className="num">{inr(row.verified_total)}</strong></div>
          <div className={balanceDue(row) > 0 ? 'is-due' : 'is-ok'}><span>Balance</span><strong className="num">{inr(balanceDue(row))}</strong></div>
          <div><span>Discount approved</span><strong className="num">{inr(row.discount_approved)}</strong></div>
          <div><span>Excess received</span><strong className="num">{inr(receivedExcess(row))}</strong></div>
          <div><span>Refund approved / paid</span><strong className="num">{inr(row.refund_approved)} / {inr(row.refund_paid)}</strong></div>
          <div className={row.refund_outstanding > 0 ? 'is-due' : ''}><span>Refund to pay</span><strong className="num">{inr(row.refund_outstanding)}</strong></div>
        </div>

        {open ? <BalancePanel row={row} roles={roles} busy={busy} run={run} /> : null}

        {roles.isAccounts && sugg.length ? (
          <div className="ira-section">
            <h4>Bank credits that may be this payment</h4>
            {sugg.map((s, i) => {
              const amt = Math.min(s.txn.unallocated, row.outstanding > 0 ? row.outstanding : s.txn.unallocated)
              return (
                <div key={s.txn.id} className={`ira-sugg ${i === 0 ? 'is-top' : ''}`}>
                  <div className="ira-actions" style={{ justifyContent: 'space-between' }}>
                    <div><span className="ira-score">{s.score}</span> · {fmtDate(s.txn.txn_date)} · <strong>{inr(s.txn.unallocated)}</strong> unallocated · {s.txn.payer_name ?? s.txn.narration?.slice(0, 50)} · UTR {s.txn.utr ?? '—'}</div>
                    <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => {
                      if (!window.confirm(`Confirm ${inr(amt, 2)} of this bank credit against ${row.renewal_no}?`)) return
                      void run(() => allocate(s.txn.id, [{ renewal_id: row.id, amount: amt, score: s.score, reasons: s.reasons }]), 'Payment verified against bank')
                    }}>Confirm {inr(amt)}</button>
                  </div>
                  <ul className="ira-reasons">{s.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              )
            })}
            <p className="ira-note">Score is a ranking aid from fixed rules, not a probability. A different amount or a split is done on Payment Reconciliation.</p>
          </div>
        ) : null}

        <Claims row={row} d={d} roles={roles} busy={busy} run={run} notify={notify} />
        <Allocations row={row} d={d} roles={roles} busy={busy} run={run} />
        <Discounts d={d} isMgr={isMgr} roles={roles} busy={busy} run={run} />
        <Refunds row={row} d={d} roles={roles} busy={busy} run={run} />

        <div className="ira-section">
          <h4>Policy details</h4>
          <dl className="ira-kv">
            <dt>Policy type</dt><dd>{row.policy_type ?? '—'}</dd>
            <dt>Period</dt><dd>{fmtDate(row.start_date)} – {fmtDate(row.expiry_date)} (issued {fmtDate(row.issue_date)})</dd>
            <dt>Mobile</dt><dd>{row.mobile ?? '—'}</dd>
            <dt>Vehicle</dt><dd>{row.reg_no ?? '—'} · {row.chassis_no ?? '—'} · {row.model ?? ''}</dd>
            <dt>Premium</dt><dd>Gross {inr(row.gross_premium)} · Net {inr(row.net_premium)} · Paid to insurer {inr(row.premium_paid_to_insurer)}</dd>
            <dt>Source</dt><dd>{row.source} · data {row.extraction_status.replace(/_/g, ' ')}</dd>
          </dl>
          <div className="ira-actions" style={{ justifyContent: 'flex-start', marginTop: 10 }}>
            {d.documents.map((doc) => (
              <button key={doc.id} type="button" className="btn btn--sm btn--ghost" onClick={() => { void documentUrl(doc.storage_path).then((u) => window.open(u, '_blank', 'noopener')).catch((e) => notify(errText(e, 'Could not open'), false)) }}>
                {doc.kind.replace('_', ' ')}: {doc.file_name?.slice(0, 24) ?? doc.id}
              </button>
            ))}
            {roles.isInsuranceManager && open ? <OwnerButton row={row} busy={busy} run={run} /> : null}
            {roles.isInsuranceManager && open ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for cancelling this case'); if (r) void run(() => cancelRenewal(row.id, r), 'Case cancelled') }}>Cancel case</button> : null}
            {roles.isAccounts && open ? <button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => void run(() => closeRenewal(row.id), 'Case closed')}>Close case</button> : null}
            {roles.isAccountsManager && row.recon_status === 'closed' ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void run(() => closeRenewal(row.id, true), 'Case reopened')}>Reopen</button> : null}
          </div>
        </div>

        <div className="ira-section">
          <h4>History</h4>
          <ul className="ira-audit">
            {d.audit.map((a) => (
              <li key={a.id}>
                <strong>{fmtDateTime(a.created_at)}</strong> · {a.actor_employee_code ?? 'system'} · {a.entity.replace('ira_', '').replace(/_/g, ' ')} {a.action}
                {a.reason ? ` — ${a.reason}` : ''}
                {a.action === 'update' && a.after ? <span className="ira-muted"> ({Object.keys(a.after).filter((k) => !['updated_by', 'decided_by', 'category_by', 'verified_by', 'reversed_by'].includes(k)).join(', ')})</span> : null}
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  )
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>
interface PartProps { row: LedgerRow; roles: ViewProps['roles']; busy: boolean; run: Run }

/** The two situations from the business: short payment → balance / discount; full payment → refund of a committed discount. */
function BalancePanel({ row, roles, busy, run }: PartProps) {
  const [amount, setAmount] = useState('')
  const [type, setType] = useState<DiscountType>('dealer_borne')
  const [reason, setReason] = useState('')
  const [showRefund, setShowRefund] = useState(false)
  const due = balanceDue(row)
  const maxDisc = Math.max(0, Math.min(due, row.outstanding) - row.discount_pending)
  const paidSomething = row.verified_total > 0 || row.reported > 0
  const [autoPct, setAutoPct] = useState(10)
  useEffect(() => { void fetchSettings().then((x) => setAutoPct(Number(x?.discount_auto_approve_pct ?? 10))).catch(() => null) }, [])
  // what can still be approved automatically on this case (DBL-0243: total discount up to autoPct % of the premium)
  const autoLeft = Math.max(0, Math.round(row.expected * autoPct) / 100 - row.discount_approved)

  if (due > 0 && paidSomething && roles.canEnter) {
    return (
      <div className="ira-section">
        <h4>Balance receivable from customer: {inr(due)}</h4>
        <p className="ira-note">
          Policy {inr(row.expected)} − received {inr(row.reported)}{row.discount_approved ? ` − discount ${inr(row.discount_approved)}` : ''}.
          {row.verified_total < row.reported ? ` ${inr(row.reported - row.verified_total)} received is not verified with the bank yet.` : ''}
          {row.discount_pending ? ` ${inr(row.discount_pending)} discount already waiting for approval.` : ''}
        </p>
        {maxDisc > 0 ? (
          <div className="ira-grid-4" style={{ alignItems: 'end' }}>
            <Field label="Mark as discount ₹"><input className="inp" inputMode="decimal" placeholder={String(maxDisc)} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Discount type">
              <select className="inp" value={type} onChange={(e) => setType(e.target.value as DiscountType)}>
                {Object.entries(DISCOUNT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Reason"><input className="inp" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Who allowed it and why" /></Field>
            <div className="ira-field">
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => {
                const amt = Number(amount || maxDisc)
                if (!(amt > 0 && amt <= maxDisc)) { window.alert(`Discount must be between 1 and ${maxDisc}`); return }
                if (!reason.trim()) { window.alert('Reason is required'); return }
                void run(() => requestDiscount(row.id, amt, type, reason.trim()), amt <= autoLeft + 0.005 ? `Discount of ${inr(amt)} approved (within ${autoPct}% of premium)` : `Discount of ${inr(amt)} sent for manager approval`).then(() => { setAmount(''); setReason('') })
              }}>Mark {inr(Number(amount || maxDisc))} as discount</button>
            </div>
          </div>
        ) : null}
        <p className="ira-note">{autoPct > 0 ? <>A discount up to <strong>{inr(autoLeft)}</strong> ({autoPct}% of the premium{row.discount_approved ? ', less discount already approved' : ''}) is approved at once and the balance drops to match. A bigger discount needs manager approval. </> : 'A discount needs manager approval and reduces the balance only once approved. '}Otherwise collect the balance and attach its proof below.</p>
      </div>
    )
  }

  if (row.outstanding === 0 && row.expected > 0 && roles.canEnter) {
    const excess = row.excess - row.refund_committed
    return (
      <div className="ira-section">
        <h4>Paid in full{row.excess > 0 ? ` (+${inr(row.excess)} excess)` : ''}</h4>
        {row.refund_committed > 0 && !showRefund ? <p className="ira-note">Refund already committed: {inr(row.refund_committed)} — see Refunds below.</p> : null}
        {!showRefund ? (
          <button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => setShowRefund(true)}>
            {excess > 0 ? `Refund excess ${inr(excess)}` : 'Refund committed discount to customer'}
          </button>
        ) : (
          <RefundForm defaultAmount={excess > 0 ? String(excess) : ''} defaultType={excess > 0 ? 'excess_payment' : 'insurer_discount'} customer={row.customer_name ?? ''} busy={busy}
            onCancel={() => setShowRefund(false)}
            onSubmit={(p) => void run(() => requestRefund(row.id, p), 'Refund sent for manager approval').then(() => setShowRefund(false))} />
        )}
      </div>
    )
  }
  return null
}

export function RefundForm({ defaultAmount, defaultType, customer, busy, onSubmit, onCancel, bankOnly }: {
  defaultAmount?: string; defaultType?: RefundType; customer: string; busy: boolean; bankOnly?: boolean
  onSubmit: (p: { amount: number; refund_type: RefundType; reason: string; approving_manager: string; beneficiary_name: string; account_no: string; ifsc: string; bank_name: string; upi_id: string; beneficiary_is_customer: boolean }) => void
  onCancel: () => void
}) {
  const [v, setV] = useState({ amount: defaultAmount ?? '', refund_type: defaultType ?? 'insurer_discount' as RefundType, reason: '', approving_manager: '', beneficiary_name: customer, account_no: '', ifsc: '', bank_name: '', upi_id: '', holder: true })
  const errs: string[] = []
  if (!bankOnly && !(Number(v.amount) > 0)) errs.push('Amount')
  if (!bankOnly && !v.reason.trim()) errs.push('Reason')
  const acc = v.account_no.replace(/\s/g, '')
  if (!acc && !v.upi_id.trim()) errs.push('Bank account or UPI ID')
  if (acc && !/^\d{6,20}$/.test(acc)) errs.push('Account number must be 6–20 digits')
  if (acc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.ifsc)) errs.push('IFSC looks wrong')
  const set = (k: keyof typeof v, val: string | boolean) => setV((p) => ({ ...p, [k]: val }))
  return (
    <div>
      {!bankOnly ? (
        <>
          <div className="ira-grid-3">
            <Field label="Refund amount ₹"><input className="inp" inputMode="decimal" value={v.amount} onChange={(e) => set('amount', e.target.value)} /></Field>
            <Field label="Type">
              <select className="inp" value={v.refund_type} onChange={(e) => set('refund_type', e.target.value)}>
                {Object.entries(REFUND_TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label="Committed / approved by"><input className="inp" value={v.approving_manager} onChange={(e) => set('approving_manager', e.target.value)} /></Field>
          </div>
          <Field label="Reason"><input className="inp" value={v.reason} onChange={(e) => set('reason', e.target.value)} placeholder="e.g. Insurer-approved discount promised at renewal" /></Field>
        </>
      ) : null}
      <div className="ira-grid-3">
        <Field label="Account holder"><input className="inp" value={v.beneficiary_name} onChange={(e) => set('beneficiary_name', e.target.value)} /></Field>
        <Field label="Account number"><input className="inp" inputMode="numeric" autoComplete="off" value={v.account_no} onChange={(e) => set('account_no', e.target.value)} /></Field>
        <Field label="IFSC"><input className="inp inp--uc" value={v.ifsc} onChange={(e) => set('ifsc', e.target.value.toUpperCase())} /></Field>
        <Field label="Bank name"><input className="inp" value={v.bank_name} onChange={(e) => set('bank_name', e.target.value)} /></Field>
        <Field label="or UPI ID"><input className="inp" value={v.upi_id} onChange={(e) => set('upi_id', e.target.value)} /></Field>
      </div>
      <label className="ira-muted"><input type="checkbox" checked={v.holder} onChange={(e) => set('holder', e.target.checked)} /> Account holder is the customer</label>
      {errs.length ? <div className="ira-warn" style={{ marginTop: 8 }}>Needed: {errs.join(' · ')}</div> : null}
      <div className="ira-actions" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
        <button type="button" className="btn btn--primary btn--sm" disabled={busy || errs.length > 0} onClick={() => onSubmit({ amount: Number(v.amount), refund_type: v.refund_type, reason: v.reason.trim(), approving_manager: v.approving_manager, beneficiary_name: v.beneficiary_name, account_no: acc, ifsc: v.ifsc, bank_name: v.bank_name, upi_id: v.upi_id.trim(), beneficiary_is_customer: v.holder })}>
          {bankOnly ? 'Save bank details' : 'Send refund for approval'}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
      </div>
      <p className="ira-note">No automatic bank payment: accounts pays from the bank and records the UTR; a second person verifies it against the bank debit.</p>
    </div>
  )
}

function Claims({ row, d, roles, busy, run, notify }: PartProps & { d: CaseDetail; notify: ViewProps['notify'] }) {
  const [add, setAdd] = useState(false)
  const [v, setV] = useState({ amount: '', paid_on: todayYmd(), mode: 'UPI', utr: '', payer_name: '' })
  const [drafts, setDrafts] = useState<ReceiptDraft[]>([])
  const [reading, setReading] = useState(false)
  const live = d.claims.filter((c) => c.status !== 'rejected')
  const reportedTotal = live.reduce((a, c) => a + c.amount, 0)
  const verifiedCount = live.filter((c) => c.status === 'verified').length
  const docPath = new Map(d.documents.map((x) => [x.id, x.storage_path]))
  const openDoc = (id: number | null) => {
    const path = id ? docPath.get(id) : undefined
    if (path) void documentUrl(path).then((u) => window.open(u, '_blank', 'noopener')).catch((e) => notify(errText(e, 'Could not open'), false))
  }
  const matchedBy = (claimId: number) => d.allocations.filter((a) => a.claim_id === claimId && a.status === 'active')
  // UTRs already on this case plus those in the drafts: the database refuses the same UTR twice on one case
  const existingUtrs = new Set(live.map((c) => normUtr(c.utr)).filter(Boolean))
  const draftDup = duplicateUtrs(drafts)
  const draftClash = (x: ReceiptDraft) => !!normUtr(x.utr) && (existingUtrs.has(normUtr(x.utr)) || draftDup.has(normUtr(x.utr)))
  const setDraft = (i: number, patch: Partial<ReceiptDraft>) => setDrafts((ds) => ds.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const onFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    setReading(true)
    try {
      const read = await readPaymentProofs(files, row.id)
      setDrafts((ds) => [...ds, ...read])
      notify(`${files.length} screenshot(s) attached · ${read.length} payment(s) found. Check them and save.`)
    } catch (e) { notify(errText(e, 'Upload failed'), false) } finally { setReading(false) }
  }
  const saveDrafts = () => run(async () => {
    const ok = drafts.filter((x) => Number(x.amount) > 0)
    for (const x of ok) {
      await addPaymentClaim(row.id, { amount: x.amount, paid_on: x.paid_on || null, mode: x.mode || null, utr: x.utr || null, payer_name: x.payer_name || null,
        payer_vpa: x.payer_vpa || null, document_id: x.document_id, source: x.document_id ? 'screenshot' : 'manual' })
      setDrafts((ds) => ds.filter((y) => y !== x)) // saved ones leave the list, so a retry after an error never saves twice
    }
    setDrafts((ds) => ds.filter((y) => Number(y.amount) > 0))
  }, 'Payment receipts added')

  const canAdd = roles.canEnter && !['closed', 'cancelled', 'replaced'].includes(row.recon_status)
  return (
    <div className="ira-section">
      <h4>Payment receipts received (evidence)</h4>
      {live.length ? (
        <p className="ira-note" style={{ marginTop: 0 }}>
          {live.length} receipt{live.length === 1 ? '' : 's'} · {inr(reportedTotal)} received · {verifiedCount} of {live.length} matched to the bank
          {reportedTotal < row.expected ? ` · ${inr(row.expected - reportedTotal)} not yet received` : ''}
        </p>
      ) : null}
      {d.claims.length ? (
        <table className="tbl ira-tbl">
          <thead><tr><th>#</th><th>Date</th><th>Mode</th><th>UTR</th><th>Payer</th><th className="num">Amount</th><th>Status</th><th>Matched to</th><th /></tr></thead>
          <tbody>
            {d.claims.map((c, i) => (
              <tr key={c.id} style={c.status === 'rejected' ? { opacity: 0.55 } : undefined}>
                <td>{i + 1}</td>
                <td>{fmtDate(c.paid_on)}</td><td>{c.mode ?? '—'}</td><td>{c.utr ?? '—'}</td><td>{c.payer_name ?? '—'}</td><td className="num">{inr(c.amount)}</td>
                <td><span className={`pill ${c.status === 'verified' ? 'g' : c.status === 'rejected' ? 'r' : 'w'}`}>{c.status}</span>
                  {c.document_id && docPath.has(c.document_id) ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => openDoc(c.document_id)}>screenshot</button> : c.source === 'screenshot' ? <span className="ira-sub">screenshot</span> : null}</td>
                <td>{matchedBy(c.id).map((a) => <span key={a.id} className="ira-sub">{a.kind === 'bank' ? 'Bank' : a.kind === 'cash' ? 'Cash' : 'Insurer'} {a.reference ?? ''} · {inr(a.amount)} · {fmtDate(a.confirmed_at)}</span>)}
                  {!matchedBy(c.id).length && c.status === 'reported' ? <span className="ira-muted">waiting for bank</span> : null}</td>
                <td>{roles.isAccounts && c.status === 'reported' ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Why reject this reported payment?'); if (r) void run(() => updatePaymentClaim(c.id, { status: 'rejected', note: r }, r), 'Reported payment rejected') }}>Reject</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="ira-muted">No payment received yet.</p>}

      {canAdd && drafts.length ? (
        <div style={{ marginTop: 10 }}>
          <p className="ira-note">New receipts read from the screenshots — check each one, then save.</p>
          {drafts.map((x, i) => (
            <div key={i} className="ira-grid-4" style={{ alignItems: 'end', borderTop: '1px solid var(--border)', paddingTop: 6 }}>
              <Field label={x.file ? x.file.slice(0, 22) : `Receipt ${i + 1}`}>{x.warning ? <small className="ira-low">{x.warning}</small> : <small className="ira-muted">read by AI</small>}</Field>
              <Field label="Amount ₹"><input className="inp" inputMode="decimal" value={x.amount} onChange={(e) => setDraft(i, { amount: e.target.value })} /></Field>
              <Field label="Paid on"><input className="inp" type="date" value={x.paid_on} onChange={(e) => setDraft(i, { paid_on: e.target.value })} /></Field>
              <Field label="UTR / ref."><input className={`inp ${draftClash(x) ? 'is-low' : ''}`} value={x.utr} onChange={(e) => setDraft(i, { utr: e.target.value })} />
                {draftClash(x) ? <small className="ira-low">Already entered on this case</small> : null}</Field>
              <Field label="Payer"><input className="inp" value={x.payer_name} onChange={(e) => setDraft(i, { payer_name: e.target.value })} /></Field>
              <div className="ira-field"><button type="button" className="btn btn--sm btn--ghost" onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}>Remove</button></div>
            </div>
          ))}
          <div className="ira-actions" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
            <button type="button" className="btn btn--sm btn--primary" disabled={busy || reading || drafts.some(draftClash) || !drafts.some((x) => Number(x.amount) > 0)} onClick={() => void saveDrafts()}>
              Save {drafts.filter((x) => Number(x.amount) > 0).length} receipt(s) · {inr(drafts.reduce((a, x) => a + (Number(x.amount) || 0), 0))}
            </button>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setDrafts([])}>Discard</button>
          </div>
        </div>
      ) : null}

      {canAdd ? (
        add ? (
          <div className="ira-grid-4" style={{ alignItems: 'end', marginTop: 8 }}>
            <Field label="Amount ₹"><input className="inp" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
            <Field label="Paid on"><input className="inp" type="date" value={v.paid_on} onChange={(e) => setV({ ...v, paid_on: e.target.value })} /></Field>
            <Field label="UTR / ref."><input className="inp" value={v.utr} onChange={(e) => setV({ ...v, utr: e.target.value })} /></Field>
            <Field label="Payer"><input className="inp" value={v.payer_name} onChange={(e) => setV({ ...v, payer_name: e.target.value })} /></Field>
            <div className="ira-field"><button type="button" className="btn btn--sm btn--primary" disabled={busy || !(Number(v.amount) > 0)} onClick={() => void run(() => addPaymentClaim(row.id, v), 'Payment received').then(() => { setAdd(false); setV({ amount: '', paid_on: todayYmd(), mode: 'UPI', utr: '', payer_name: '' }) })}>Save</button></div>
          </div>
        ) : (
          <div className="ira-actions" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
            <label className="btn btn--sm btn--soft">{reading ? 'Reading…' : 'Attach receipt screenshot(s)'}<input hidden type="file" multiple accept="image/*,application/pdf" disabled={reading} onChange={(e) => { void onFiles(e.target.files); e.target.value = '' }} /></label>
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setAdd(true)}>+ Type a payment</button>
          </div>
        )
      ) : null}
    </div>
  )
}

function Allocations({ row, d, roles, busy, run }: PartProps & { d: CaseDetail }) {
  return (
    <div className="ira-section">
      <h4>Verified receipts (accounts)</h4>
      {d.allocations.length ? (
        <table className="tbl ira-tbl">
          <thead><tr><th>Confirmed</th><th>Kind</th><th>Reference</th><th className="num">Amount</th><th>Status</th><th /></tr></thead>
          <tbody>
            {d.allocations.map((a) => (
              <tr key={a.id} style={a.status === 'reversed' ? { opacity: 0.55 } : undefined}>
                <td>{fmtDateTime(a.confirmed_at)}<span className="ira-sub">{a.confirmed_by_employee_code ?? ''}</span></td>
                <td>{a.kind === 'bank' ? 'Bank' : a.kind === 'cash' ? 'Cash' : 'Direct to insurer'}{a.score !== null ? <span className="ira-sub">score {a.score}</span> : null}</td>
                <td>{a.reference ?? '—'}</td>
                <td className="num">{inr(a.amount, 2)}</td>
                <td>{a.status === 'active' ? <span className="pill g">verified</span> : <span className="pill">reversed</span>}{a.reverse_reason ? <span className="ira-sub">{a.reverse_reason}</span> : null}</td>
                <td>{roles.isAccountsManager && a.status === 'active' ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for reversing this match'); if (r) void run(() => reverseAllocation(a.id, r), 'Match reversed') }}>Reverse</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="ira-muted">Nothing verified yet.</p>}
      {roles.isAccounts && !['closed', 'cancelled', 'replaced'].includes(row.recon_status) ? (
        <div className="ira-actions" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
          {(['direct_insurer', 'cash'] as const).map((k) => (
            <button key={k} type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => {
              const amt = Number(window.prompt(`${k === 'cash' ? 'Cash receipt' : 'Paid directly to insurer'} amount ₹`, String(row.outstanding || '')) ?? '')
              if (!(amt > 0)) return
              const ref = window.prompt(k === 'cash' ? 'Cash receipt number' : 'Insurer receipt / transaction reference')?.trim()
              if (!ref) return
              void run(() => recordDirectReceipt(row.id, k, amt, ref, ''), 'Receipt verified')
            }}>+ {k === 'cash' ? 'Cash receipt' : 'Paid directly to insurer'}</button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function Discounts({ d, isMgr, roles, busy, run }: { d: CaseDetail; isMgr: boolean; roles: ViewProps['roles']; busy: boolean; run: Run }) {
  if (!d.discounts.length) return null
  return (
    <div className="ira-section">
      <h4>Discounts on balance</h4>
      <table className="tbl ira-tbl">
        <thead><tr><th>Requested</th><th>Type</th><th>Reason</th><th className="num">Amount</th><th>Status</th><th /></tr></thead>
        <tbody>
          {d.discounts.map((x) => (
            <tr key={x.id}>
              <td>{fmtDateTime(x.requested_at)}<span className="ira-sub">{x.requested_by_employee_code ?? ''}</span></td>
              <td>{DISCOUNT_TYPE_LABEL[x.discount_type]}</td><td>{x.reason}{x.decision_note ? <span className="ira-sub">{x.decision_note}</span> : null}</td>
              <td className="num">{inr(x.amount, 2)}</td>
              <td><span className={`pill ${x.status === 'approved' ? 'g' : x.status === 'pending' ? 'w' : ''}`}>{x.status}</span></td>
              <td className="ira-actions">
                {isMgr && x.status === 'pending' ? <>
                  <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => void run(() => decideDiscount(x.id, true, 'Approved'), 'Discount approved')}>Approve</button>
                  <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for rejecting'); if (r) void run(() => decideDiscount(x.id, false, r), 'Discount rejected') }}>Reject</button>
                </> : null}
                {(x.status === 'pending' && roles.canEnter) || (x.status === 'approved' && isMgr) ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for cancelling'); if (r) void run(() => cancelDiscount(x.id, r), 'Discount cancelled') }}>Cancel</button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Refunds({ row, d, roles, busy, run }: PartProps & { d: CaseDetail }) {
  const [bankFor, setBankFor] = useState<Refund | null>(null)
  if (!d.refunds.length) return null
  return (
    <div className="ira-section">
      <h4>Refunds</h4>
      {d.refunds.map((f) => {
        const pays = d.refundPayments.filter((p) => p.refund_id === f.id)
        const paid = pays.filter((p) => p.status !== 'reversed').reduce((a, p) => a + p.amount, 0)
        return (
          <div key={f.id} className="ira-sugg">
            <div className="ira-actions" style={{ justifyContent: 'space-between' }}>
              <div>
                <strong>{inr(f.approved_amount ?? f.amount_committed, 2)}</strong> · {REFUND_TYPE_LABEL[f.refund_type]} · <span className="pill w">{REFUND_STATUS_LABEL[f.status] ?? f.status}</span>
                <span className="ira-sub">{f.reason}{f.approving_manager ? ` · committed by ${f.approving_manager}` : ''} · to {f.beneficiary_name ?? '—'} {mask(f.account_no)} {f.ifsc ?? ''} {f.upi_id ?? ''}{f.beneficiary_is_customer === false ? ' · NOT the customer' : ''}</span>
              </div>
              <div className="ira-actions">
                {roles.isInsuranceManager && f.status === 'committed' ? <>
                  <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => {
                    const a = window.prompt('Approve amount ₹', String(f.amount_committed)); if (a === null) return
                    void run(() => decideRefund(f.id, true, Number(a), 'Approved'), 'Refund approved')
                  }}>Approve</button>
                  <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for rejecting'); if (r) void run(() => decideRefund(f.id, false, null, r), 'Refund rejected') }}>Reject</button>
                </> : null}
                {roles.isAccounts && (f.status === 'approved' || f.status === 'paid') && paid < (f.approved_amount ?? 0) ? (
                  <button type="button" className="btn btn--sm btn--primary" disabled={busy || row.verified_total <= 0} title={row.verified_total <= 0 ? 'Customer payment is not verified yet' : ''} onClick={() => {
                    const left = (f.approved_amount ?? 0) - paid
                    const a = Number(window.prompt(`Refund paid ₹ (left ${left})`, String(left)) ?? ''); if (!(a > 0)) return
                    const utr = window.prompt('UTR / reference of the bank transfer')?.trim(); if (!utr) return
                    void run(() => recordRefundPayment(f.id, { amount: a, paid_on: todayYmd(), utr }), 'Refund payment recorded — a second person verifies it')
                  }}>Record payment</button>
                ) : null}
                {(f.status === 'committed' && roles.canEnter) || (f.status === 'approved' && roles.isInsuranceManager) ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => setBankFor(f)}>Bank details</button> : null}
                {(f.status === 'committed' || (f.status === 'approved' && roles.isInsuranceManager)) && !paid ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for cancelling the refund'); if (r) void run(() => cancelRefund(f.id, r), 'Refund cancelled') }}>Cancel</button> : null}
              </div>
            </div>
            {pays.length ? (
              <table className="tbl ira-tbl" style={{ marginTop: 6 }}>
                <tbody>
                  {pays.map((p) => (
                    <tr key={p.id} style={p.status === 'reversed' ? { opacity: 0.55 } : undefined}>
                      <td>{fmtDate(p.paid_on)}</td><td>UTR {p.utr ?? '—'}</td><td className="num">{inr(p.amount, 2)}</td>
                      <td><span className={`pill ${p.status === 'verified' ? 'g' : p.status === 'recorded' ? 'w' : ''}`}>{p.status}</span></td>
                      <td className="ira-actions">
                        {p.status === 'recorded' ? <span className="ira-muted">Verify on Refund Management (needs the bank debit)</span> : null}
                        {roles.isAccountsManager && p.status !== 'reversed' ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => { const r = askReason('Reason for reversing this refund payment'); if (r) void run(() => reverseRefundPayment(p.id, r), 'Refund payment reversed') }}>Reverse</button> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        )
      })}
      {bankFor ? (
        <div className="ira-section">
          <h4>Bank details for refund #{bankFor.id}</h4>
          <RefundForm bankOnly customer={bankFor.beneficiary_name ?? row.customer_name ?? ''} busy={busy} onCancel={() => setBankFor(null)}
            onSubmit={(p) => void run(() => updateRefundBank(bankFor.id, p), 'Bank details saved').then(() => setBankFor(null))} />
        </div>
      ) : null}
      <p className="ira-note">Verify with the bank debit on Refund Management to match the statement line. The person who recorded a payment cannot verify it. Bank details lock once the refund is approved.</p>
    </div>
  )
}

function OwnerButton({ row, busy, run }: { row: LedgerRow; busy: boolean; run: Run }) {
  const [emps, setEmps] = useState<Array<{ employee_code: string; employee_name: string; location: string | null }> | null>(null)
  const [code, setCode] = useState('')
  if (!emps) return <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void fetchEmployees().then(setEmps)}>Change owner</button>
  return (
    <span className="ira-actions">
      <select className="inp inp--compact" value={code} onChange={(e) => setCode(e.target.value)} aria-label="New owner">
        <option value="">Choose salesperson</option>
        {emps.map((e) => <option key={e.employee_code} value={e.employee_code}>{e.employee_name} · {e.location ?? ''}</option>)}
      </select>
      <button type="button" className="btn btn--sm btn--primary" disabled={busy || !code} onClick={() => { const r = askReason('Reason for changing the owner'); if (r) void run(() => setOwner(row.id, code, r), 'Owner changed') }}>Save</button>
    </span>
  )
}
