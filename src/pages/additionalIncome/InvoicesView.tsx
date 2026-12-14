import { useState } from 'react'
import { branchLabel, cancelInvoice, markInvoiceReceived, rateLabel, type IncomeInvoice } from '../../lib/api/additionalIncome'
import { openAdditionalIncomeInvoicePrint } from '../../lib/accounts/additionalIncomeInvoicePrint'
import { errText, formatDate, formatInr, formatQty, Modal, monthLabel, StatusPill, todayYmd } from './shared'

export function InvoicesView({ invoices, loading, canModify, onChanged, onError }: {
  invoices: IncomeInvoice[]
  loading: boolean
  canModify: boolean
  onChanged: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [receive, setReceive] = useState<IncomeInvoice | null>(null)
  const [cancel, setCancel] = useState<IncomeInvoice | null>(null)
  const [showCancelled, setShowCancelled] = useState(false)

  const list = invoices.filter((i) => showCancelled || i.status !== 'cancelled')
  const live = invoices.filter((i) => i.status !== 'cancelled')
  const pending = live.filter((i) => i.status === 'raised')

  const print = (inv: IncomeInvoice) => {
    try { openAdditionalIncomeInvoicePrint(inv) } catch (e) { onError(errText(e, 'Could not open the invoice')) }
  }

  if (loading) return <div className="ai-empty">Loading…</div>

  return (
    <>
      <div className="ai-bar">
        <span className="ai-muted">
          {live.length} invoice{live.length === 1 ? '' : 's'} · {formatInr(live.reduce((a, i) => a + i.total_amount, 0))} billed ·{' '}
          <strong>{formatInr(pending.reduce((a, i) => a + i.total_amount, 0))}</strong> yet to receive
        </span>
        <label className="ai-check"><input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled</label>
      </div>
      {list.length === 0 ? <div className="ai-empty">No invoices in this period. Raise one from the Monthly payout tab.</div> : (
        <div className="tbl-wrap">
          <table className="tbl ai-tbl">
            <thead>
              <tr>
                <th>Invoice</th><th>Company</th><th>Period</th>
                <th className="text-right">Qty</th><th className="text-right">Rate</th>
                <th className="text-right">Taxable</th><th className="text-right">GST</th><th className="text-right">Total</th>
                <th>Status</th><th />
              </tr>
            </thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} className={i.status === 'cancelled' ? 'ai-row-cancelled' : ''}>
                  <td><span className="mono strong">{i.invoice_no}</span><span className="ai-sub">{formatDate(i.invoice_date)}</span></td>
                  <td>{i.company_name}<span className="ai-sub">{branchLabel(i.branch_scope)}</span></td>
                  <td>{monthLabel(i.period_month)}</td>
                  <td className="text-right num">{formatQty(i.quantity)} {i.unit_label === 'Litre' ? 'L' : i.unit_label}</td>
                  <td className="text-right num">{rateLabel(i.basis, i.rate, i.unit_label)}</td>
                  <td className="text-right num">{formatInr(i.taxable_amount, 2)}</td>
                  <td className="text-right num">{formatInr(i.cgst_amount + i.sgst_amount + i.igst_amount, 2)}</td>
                  <td className="text-right num strong">{formatInr(i.total_amount, 2)}</td>
                  <td>
                    <StatusPill status={i.status} />
                    {i.status === 'received' ? <span className="ai-sub">{formatInr(i.received_amount, 2)} on {formatDate(i.received_date)}{i.received_ref ? ` · ${i.received_ref}` : ''}</span> : null}
                    {i.status === 'cancelled' && i.cancel_reason ? <span className="ai-sub">{i.cancel_reason}</span> : null}
                  </td>
                  <td className="text-right ai-actions">
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => print(i)}>Print</button>
                    {canModify && i.status === 'raised' ? (
                      <>
                        <button type="button" className="btn btn--sm btn--soft" onClick={() => setReceive(i)}>Received</button>
                        <button type="button" className="btn btn--sm btn--quiet" onClick={() => setCancel(i)}>Cancel</button>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {receive ? (
        <ReceiveModal inv={receive} onClose={() => setReceive(null)} onDone={() => { setReceive(null); onChanged(`${receive.invoice_no} marked received`) }} />
      ) : null}
      {cancel ? (
        <CancelModal inv={cancel} onClose={() => setCancel(null)} onDone={() => { setCancel(null); onChanged(`${cancel.invoice_no} cancelled`) }} />
      ) : null}
    </>
  )
}

function ReceiveModal({ inv, onClose, onDone }: { inv: IncomeInvoice; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(String(inv.total_amount))
  const [date, setDate] = useState(todayYmd())
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true); setErr(null)
    try {
      await markInvoiceReceived(inv.id, Number(amount), date, ref.trim() || null)
      onDone()
    } catch (e) { setErr(errText(e, 'Could not save')); setBusy(false) }
  }
  return (
    <Modal title={`Payment received · ${inv.invoice_no}`} sub={`${inv.company_name} · invoice total ${formatInr(inv.total_amount, 2)}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit() }} noValidate>
        <div className="modal__body">
          <div className="ai-grid-2">
            <label className="field"><span className="label">Amount received (₹)</span>
              <input className="inp" type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label className="field"><span className="label">Received on</span>
              <input className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          </div>
          <label className="field"><span className="label">Reference (UTR / credit note no.)</span>
            <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
          {Number(amount) && Math.abs(Number(amount) - inv.total_amount) > 0.5 ? (
            <div className="ai-note">Differs from the invoice total by {formatInr(Number(amount) - inv.total_amount, 2)} (e.g. TDS deducted).</div>
          ) : null}
          {err ? <div className="brx-settle-banner is-error ai-mt">{err}</div> : null}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={busy || !(Number(amount) > 0)}>{busy ? 'Saving…' : 'Mark received'}</button>
        </div>
      </form>
    </Modal>
  )
}

function CancelModal({ inv, onClose, onDone }: { inv: IncomeInvoice; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true); setErr(null)
    try { await cancelInvoice(inv.id, reason); onDone() } catch (e) { setErr(errText(e, 'Could not cancel')); setBusy(false) }
  }
  return (
    <Modal title={`Cancel ${inv.invoice_no}?`} sub="The number stays used. You can then raise a fresh invoice for this month." onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit() }} noValidate>
        <div className="modal__body">
          <label className="field"><span className="label">Reason</span>
            <input className="inp" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
          {err ? <div className="brx-settle-banner is-error ai-mt">{err}</div> : null}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Keep invoice</button>
          <button type="submit" className="btn btn--primary" disabled={busy || !reason.trim()}>{busy ? 'Cancelling…' : 'Cancel invoice'}</button>
        </div>
      </form>
    </Modal>
  )
}
