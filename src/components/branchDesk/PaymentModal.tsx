import { useCallback, useEffect, useRef, useState } from 'react'
import { inr } from '../accounts/format'
import {
  MODE_LABEL,
  REFERENCE_LABEL,
  acceptBillAmount,
  attachDeskReceipt,
  captureDeskPayment,
  fetchDeskBill,
  looksLikeUtr,
  type BillParty,
  type DeskBill,
  type DeskCredit,
  type DeskFollowup,
  type DeskInboxPayment,
  type DeskMode,
  type DeskReceipt,
} from '../../lib/api/branchDesk'
import { CREDIT_LABEL, errorText, fmtDay, fmtWhen } from './format'
import { BillStatusChip, InboxPicker, Modal, ReasonModal, ReceiptVerifyCell } from './parts'
import { ReceiptActions } from './ReceiptActions'
import { printDeskReceipt } from './printReceipt'

type Line = { key: number; mode: DeskMode; amount: string; reference: string; date: string; payment: DeskInboxPayment | null }

const MODES = Object.keys(MODE_LABEL) as DeskMode[]
const NO_PARTY: BillParty = { reg_number: '', job_card_number: '', customer_name: '', customer_mobile: '' }

let nextKey = 1
const newLine = (today: string, amount = ''): Line => ({ key: nextKey++, mode: 'cash', amount, reference: '', date: today, payment: null })
const num = (s: string) => Math.round((Number(s) || 0) * 100) / 100

/** Payments of one bill: what came in, and new ones. Without a bill it takes money for a car whose bill is not in DMS yet. */
export default function PaymentModal({ branch, billId, today, canModify, onChanged, onClose }: {
  branch: string; billId: number | null; today: string; canModify: boolean; onChanged: (msg: string) => void; onClose: () => void
}) {
  const [bill, setBill] = useState<DeskBill | null>(null)
  const [receipts, setReceipts] = useState<DeskReceipt[]>([])
  const [history, setHistory] = useState<{ credits: DeskCredit[]; followups: DeskFollowup[] }>({ credits: [], followups: [] })
  const [roundOff, setRoundOff] = useState(0)
  const [lines, setLines] = useState<Line[]>(() => (billId == null ? [newLine(today)] : []))
  const [party, setParty] = useState<BillParty>(NO_PARTY)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detaching, setDetaching] = useState<DeskReceipt | null>(null)
  // Same id until it is saved, so a double click or a retry after a lost connection never saves twice.
  const requestId = useRef(crypto.randomUUID())

  const load = useCallback(async (startLine: boolean) => {
    if (billId == null) return
    const d = await fetchDeskBill(branch, billId)
    setBill(d.bill)
    setReceipts(d.receipts)
    setHistory({ credits: d.credits ?? [], followups: d.followups ?? [] })
    setRoundOff(Number(d.round_off_limit ?? 0))
    if (startLine) setLines(d.bill && d.bill.due > 0 && canModify ? [newLine(today, String(d.bill.due))] : [])
  }, [branch, billId, canModify, today])

  useEffect(() => {
    load(true).catch((e) => setError(errorText(e)))
  }, [load])

  const reloadAfter = (msg: string) => {
    onChanged(msg)
    load(true).catch((e) => setError(errorText(e)))
  }

  const set = (key: number, patch: Partial<Line>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  const total = num(String(lines.reduce((s, l) => s + num(l.amount), 0)))
  const after = bill ? num(String(bill.amount - bill.received - total)) : 0
  const over = bill != null && total > 0 && after <= -1
  const open = bill == null || (bill.amount > 0 && bill.status !== 'cancelled')

  const problem = (l: Line): string | null => {
    if (num(l.amount) <= 0) return 'Enter the amount'
    if ((l.mode === 'upi' || l.mode === 'card') && !l.payment) return 'Pick the payment below, or type its full ID. Save opens when it is found.'
    if (l.mode !== 'cash' && !l.payment && !l.reference.trim()) return 'Enter the reference'
    if (l.payment && num(l.amount) > Number(l.payment.left ?? l.payment.amount) + 1) return `Only ${inr(l.payment.left ?? l.payment.amount)} is left on this payment`
    if (!l.payment && l.date > today) return 'The date cannot be in the future'
    return null
  }
  const partyMissing = billId == null && !party.reg_number.trim() && !party.job_card_number.trim()
  const blocked = lines.length === 0 || lines.some((l) => problem(l)) || (over && !reason.trim()) || partyMissing

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await captureDeskPayment(
        branch,
        requestId.current,
        lines.map((l) => ({
          mode: l.mode,
          amount: num(l.amount),
          reference: l.mode === 'cash' || l.payment ? null : l.reference.trim(),
          received_date: l.payment ? null : l.date,
          payment_id: l.payment?.id ?? null,
        })),
        billId == null ? { party } : { billId },
        over ? reason.trim() : null,
      )
      requestId.current = crypto.randomUUID()
      setReason('')
      if (billId == null) {
        onChanged(`${inr(total)} saved for ${party.reg_number.trim().toUpperCase() || party.job_card_number.trim()}. It joins the bill when the bill arrives from DMS.`)
        onClose()
      } else {
        reloadAfter(`${inr(total)} saved on bill ${bill?.invoice_number ?? ''}.`)
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const live = receipts.filter((r) => r.verify !== 'voided')

  return (
    <Modal
      title={billId == null ? 'Receive before the bill' : `Payments · ${bill?.invoice_number ?? '…'}`}
      size="lg"
      busy={busy}
      onClose={onClose}
      foot={
        <>
          {bill && live.length > 0 && (
            <button type="button" className="btn" style={{ marginRight: 'auto' }} onClick={() => printDeskReceipt(bill, live)}>Print receipt</button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Close</button>
          {canModify && open && lines.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={busy || blocked} onClick={() => void save()}>{busy ? 'Saving…' : `Save ${inr(total)}`}</button>
          )}
        </>
      }
    >
      {billId != null && !bill && !error && <div className="adk-muted">Loading…</div>}
      {bill && (
        <>
          <div style={{ marginBottom: 12 }}>
            <strong>{bill.reg_number || '—'}</strong> · {bill.customer_name || '—'} · {bill.customer_mobile || 'no phone'}
            <span className="adk-muted"> · {bill.job_card_number || 'no JC'} · {fmtDay(bill.invoice_date)} </span>
            <BillStatusChip bill={bill} />
          </div>
          <div className="adk-head-tiles">
            <div><span>Bill</span><strong>{inr(bill.amount)}</strong></div>
            <div><span>Received</span><strong>{inr(bill.received)}</strong></div>
            <div><span>Balance</span><strong>{inr(bill.due)}</strong></div>
          </div>
          {bill.flag === 'amount_changed' && (
            <div className="adk-banner adk-banner--warn">
              <span>The bill was {inr(bill.amount_seen)} when the payment was saved. DMS now shows {inr(bill.amount)}.</span>
              {canModify && (
                <button type="button" className="btn btn--sm" onClick={() => {
                  acceptBillAmount(branch, bill.id).then(() => reloadAfter('New bill amount accepted.')).catch((e) => setError(errorText(e)))
                }}>Accept new amount</button>
              )}
            </div>
          )}
          {(bill.flag === 'cancelled_paid' || bill.flag === 'missing_paid') && (
            <div className="adk-banner adk-banner--bad">
              {bill.flag === 'cancelled_paid' ? 'This bill was cancelled in DMS' : 'This bill is no longer in DMS'} after money was received. Take the payment off this bill, then join it to the new bill from “Bill awaited”.
            </div>
          )}
        </>
      )}

      {receipts.length > 0 && (
        <div className="acct-table-scroll">
          <table className="brx-settle-table">
            <thead><tr><th>Receipt</th><th>Mode</th><th>Amount</th><th>Verification</th><th>Actions</th></tr></thead>
            <tbody>
              {receipts.map((r) => (
                <tr key={r.id} className={r.verify === 'voided' ? 'adk-voided' : undefined}>
                  <td>{r.voucher_no}<div className="adk-muted">{fmtDay(r.received_date)} · {r.captured_by_name}</div></td>
                  <td>{MODE_LABEL[r.payment_mode]}<div className="adk-muted bdk-ref">{r.reference}</div></td>
                  <td>{inr(r.amount)}{r.excess_reason && <div className="adk-muted">{r.excess_reason}</div>}</td>
                  <td className="adk-novoid">{r.verify === 'voided' ? <span className="adk-muted">Voided by {r.voided_by_name}: {r.void_reason}</span> : <ReceiptVerifyCell r={r} />}</td>
                  <td className="adk-novoid">
                    {canModify && r.verify !== 'voided' && (
                      <div className="bdk-actions">
                        <ReceiptActions branch={branch} receipt={r} onDone={reloadAfter} />
                        <button type="button" className="btn btn--sm" onClick={() => setDetaching(r)}>Take off bill</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(history.credits.length > 0 || history.followups.length > 0) && (
        <ul className="bdk-history">
          {history.credits.map((c) => (
            <li key={`c${c.id}`}>
              <strong>{CREDIT_LABEL[c.status]}</strong> · {inr(c.amount)} · pays by {fmtDay(c.expected_date)} · asked by {c.requested_by_name}: {c.note}
              {c.decided_by_name && ` · ${c.status === 'rejected' ? 'rejected' : 'approved'} by ${c.decided_by_name}${c.decision_note ? `: ${c.decision_note}` : ''}`}
              {c.revoke_reason && ` · revoked by ${c.revoked_by_name}: ${c.revoke_reason}`}
              {c.closed_reason && ` · ${c.closed_reason}`}
            </li>
          ))}
          {history.followups.map((f) => (
            <li key={`f${f.id}`}><strong>Follow-up</strong> · {fmtWhen(f.created_at)} · {f.created_by_name}: {f.note} · next {fmtDay(f.next_followup_date)}</li>
          ))}
        </ul>
      )}

      {canModify && billId == null && (
        <>
          <p className="adk-muted" style={{ marginTop: 0 }}>Use this when the customer pays before the bill reaches this desk. Cash goes into today&apos;s cash book, and the payment joins the bill by itself when it arrives.</p>
          <div className="brx-form-grid-2">
            <label className="brx-field"><span className="brx-field-label">Vehicle number</span>
              <input className="inp" autoFocus value={party.reg_number} placeholder="RJ14 AB 1234" onChange={(e) => setParty({ ...party, reg_number: e.target.value })} /></label>
            <label className="brx-field"><span className="brx-field-label">Job card number (if known)</span>
              <input className="inp" value={party.job_card_number} onChange={(e) => setParty({ ...party, job_card_number: e.target.value })} /></label>
            <label className="brx-field"><span className="brx-field-label">Customer name</span>
              <input className="inp" value={party.customer_name} onChange={(e) => setParty({ ...party, customer_name: e.target.value })} /></label>
            <label className="brx-field"><span className="brx-field-label">Mobile</span>
              <input className="inp" inputMode="tel" value={party.customer_mobile} onChange={(e) => setParty({ ...party, customer_mobile: e.target.value })} /></label>
          </div>
          {partyMissing && <div className="adk-line__err">Enter the vehicle number or the job card number.</div>}
        </>
      )}

      {canModify && open && (billId == null || bill) && (
        <div style={{ marginTop: 16 }}>
          {lines.map((l) => {
            const inbox = l.mode === 'upi' || l.mode === 'card' ? l.mode : null
            const p = problem(l)
            return (
              <div key={l.key} className="bdk-line">
                <div className="bdk-line__row">
                  <label className="brx-field"><span className="brx-field-label">Mode</span>
                    <select className="sel" value={l.mode} onChange={(e) => set(l.key, { mode: e.target.value as DeskMode, payment: null, reference: '' })}>
                      {MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                    </select></label>
                  <label className="brx-field"><span className="brx-field-label">Amount (₹)</span>
                    <input className="inp" type="number" min="0.01" step="0.01" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} /></label>
                  <label className="brx-field"><span className="brx-field-label">{l.mode === 'cash' ? 'Reference' : REFERENCE_LABEL[l.mode]}</span>
                    <input className="inp" disabled={l.mode === 'cash' || l.payment != null} value={l.payment ? l.payment.reference ?? 'Picked from Payment Inbox' : l.reference}
                      placeholder={l.mode === 'cash' ? 'Not needed' : ''} onChange={(e) => set(l.key, { reference: e.target.value })} /></label>
                  <label className="brx-field"><span className="brx-field-label">Received on</span>
                    <input className="inp" type="date" max={today} disabled={l.payment != null || inbox != null} title={inbox ? 'Taken from the Payment Inbox' : undefined} value={inbox && !l.payment ? '' : l.payment ? new Date(new Date(l.payment.received_at).getTime() + 19_800_000).toISOString().slice(0, 10) : l.date}
                      onChange={(e) => set(l.key, { date: e.target.value })} /></label>
                  <button type="button" className="btn btn--sm" onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))}>Remove</button>
                </div>
                {p && num(l.amount) > 0 && <div className="adk-line__err">{p}</div>}
                {l.mode === 'upi' && !l.payment && looksLikeUtr(l.reference) && (
                  <div className="adk-line__err">This is the 12-digit UTR. The Payment Inbox has the PhonePe ID that starts with T, so this will not be found. Pick the payment below or enter the T… ID.</div>
                )}
                {inbox && !l.payment && <div className="adk-muted bdk-note">{MODE_LABEL[inbox]} is saved only when the payment is in the Payment Inbox. Not there yet? Leave the bill due and save it when the payment arrives.</div>}
                {inbox && l.payment && (
                  <div className="adk-banner adk-banner--ok">
                    <span>Picked {inr(l.payment.amount)} from {l.payment.payer_name || l.payment.masked_card || 'the Payment Inbox'}. It is verified as soon as you save.</span>
                    <button type="button" className="btn btn--sm" onClick={() => set(l.key, { payment: null, reference: '' })}>Change</button>
                  </div>
                )}
                {inbox && !l.payment && (
                  <InboxPicker branch={branch} mode={inbox} amount={num(l.amount) || null} date={bill?.invoice_date ?? l.date} name={bill?.customer_name ?? party.customer_name} typedId={l.reference}
                    onPick={(pay) => set(l.key, { payment: pay, amount: num(l.amount) > 0 ? l.amount : String(pay.left ?? pay.amount) })} />
                )}
              </div>
            )
          })}
          <button type="button" className="btn btn--sm" onClick={() => setLines((all) => [...all, newLine(today, bill && after > 0 ? String(after) : '')])}>+ Add payment</button>
          {bill && total > 0 && (
            <p className="adk-muted">
              {over ? null : after <= 0 ? 'This settles the bill.' : after <= roundOff ? `Balance ${inr(after)} is within the round-off limit (${inr(roundOff)}): the bill will be settled.` : `Balance after this: ${inr(after)}.`}
            </p>
          )}
          {over && (
            <label className="brx-field"><span className="brx-field-label adk-overdue">{inr(-after)} more than the bill. Why?</span>
              <input className="inp" value={reason} placeholder="e.g. Customer paid extra, refund due" onChange={(e) => setReason(e.target.value)} /></label>
          )}
        </div>
      )}
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      {detaching && (
        <ReasonModal title={`Take ${detaching.voucher_no} off this bill`} text={`${inr(detaching.amount)} stays received (and in the cash book if it was cash). It waits under “Bill awaited” until you join it to the right bill.`}
          label="Reason" placeholder="e.g. Wrong bill" confirm="Take off bill" onClose={() => setDetaching(null)}
          onConfirm={async (why) => { await attachDeskReceipt(branch, detaching.id, null, why); setDetaching(null); reloadAfter(`${detaching.voucher_no} taken off the bill.`) }} />
      )}
    </Modal>
  )
}
