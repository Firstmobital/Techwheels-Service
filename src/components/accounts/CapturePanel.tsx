import { useMemo, useState } from 'react'
import './accountsDesk.css'
import {
  PAYMENT_MODE_LABEL,
  PAYMENT_MODE_OPTIONS,
  REFERENCE_HINT,
  capturePayment,
  istToday,
  owedAfterRoundOff,
  voidPaymentLine,
  type AccountsPermissions,
  type PaymentLine,
  type PaymentMode,
  type RowStatus,
} from '../../lib/api/accountsProcess'
import StatusChip from './StatusChip'
import Portal from './Portal'
import { inr } from './format'

type Draft = { key: string; mode: PaymentMode; amount: string; reference: string; date: string }

let draftSeq = 0
function emptyDraft(amount = ''): Draft {
  draftSeq += 1
  return { key: `d${draftSeq}`, mode: 'cash', amount, reference: '', date: istToday() }
}


function money(n: number): number {
  return Math.round(n * 100) / 100
}

function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${ymd.slice(0, 10)}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

function lineError(d: Draft): { amount?: string; reference?: string; date?: string } {
  const out: { amount?: string; reference?: string; date?: string } = {}
  const amt = Number(d.amount)
  if (d.amount.trim() !== '' && !(amt > 0)) out.amount = 'Amount must be more than ₹0'
  if (d.mode !== 'cash' && d.amount.trim() !== '' && !d.reference.trim()) out.reference = `Enter the ${REFERENCE_HINT[d.mode]}`
  if (d.date > istToday()) out.date = 'Date cannot be in the future'
  return out
}

/**
 * Payment capture for one job card. The server re-checks everything; the live totals here
 * only tell the cashier what will happen before they press Save.
 */
export default function CapturePanel({
  status,
  lines,
  perms,
  onSaved,
  onRequestCredit,
  flash,
}: {
  status: RowStatus
  lines: PaymentLine[]
  perms: AccountsPermissions | null
  /** called after any write with the new status (lines are re-read by the parent) */
  onSaved: (s: RowStatus) => void
  /** open the credit request form for this job card, prefilled with the amount still owed */
  onRequestCredit: (amount: number) => void
  flash: (msg: string, ok?: boolean) => void
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => [emptyDraft()])
  const [override, setOverride] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [voidTarget, setVoidTarget] = useState<PaymentLine | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voiding, setVoiding] = useState(false)

  const canModify = Boolean(perms?.modify || perms?.admin)
  // Anyone who can capture may accept more than the bill, with a reason (DBL-0240).
  const canOverride = canModify
  const billed = status.billed ?? 0
  const limit = Number(status.round_off_limit ?? 0)
  const already = Number(status.received ?? 0)
  const owedBefore = owedAfterRoundOff(status) ?? 0

  const filled = drafts.filter((d) => d.amount.trim() !== '')
  const newTotal = money(filled.reduce((s, d) => s + (Number(d.amount) > 0 ? Number(d.amount) : 0), 0))
  const after = money(already + newTotal)
  const gap = money(billed - after)
  const owedAfter = money(Math.max(owedBefore - newTotal, 0))
  const errors = drafts.map(lineError)
  const hasErrors = errors.some((e) => e.amount || e.reference || e.date)
  const overBill = newTotal > 0 && gap < 0
  const discount = Number(status.customer_discount ?? 0)
  const gapAfterDiscount = money(gap - discount)
  const willRoundOff = gapAfterDiscount > 0 && gapAfterDiscount <= limit
  const shortfall = owedAfter > limit

  const outcome = useMemo(() => {
    if (newTotal === 0) return null
    if (overBill) return { kind: 'info' as const, text: `Customer is paying ${inr(-gap)} more than the bill. Give a reason to accept it.` }
    if (owedAfter <= 0) return { kind: 'ok' as const, text: 'Fully paid. The gatepass can be issued.' }
    if (willRoundOff) return { kind: 'ok' as const, text: `${inr(gapAfterDiscount)} will be written off as round-off (limit ${inr(limit)}). The gatepass can be issued.` }
    return { kind: 'warn' as const, text: `${inr(owedAfter)} will still be owed — more than the ${inr(limit)} round-off limit. No gatepass until it is paid, discounted or credit is approved.` }
  }, [newTotal, overBill, owedAfter, willRoundOff, limit, gapAfterDiscount])

  const editable = canModify && status.can_capture
  const closedForCapture = status.status === 'settled' || status.status === 'settled_round_off'

  function patch(key: string, p: Partial<Draft>) {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...p, ...(p.mode === 'cash' ? { reference: '' } : {}) } : d)))
    setError(null)
  }

  async function save(thenRequestCredit: boolean) {
    if (hasErrors || filled.length === 0) return
    if (overBill && !override.trim()) {
      setError('Enter the reason for the extra amount.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await capturePayment(
        status.reception_entry_id,
        filled.map((d) => ({ mode: d.mode, amount: Number(d.amount), reference: d.reference, received_date: d.date })),
        overBill ? override : null,
      )
      setDrafts([emptyDraft()])
      setOverride('')
      onSaved(res.status)
      flash(res.status.status === 'settled_round_off' ? `Saved. ${inr(res.status.round_off)} booked as round-off.` : 'Payment saved')
      if (thenRequestCredit && res.status.can_request_credit) onRequestCredit(Number(res.status.gap ?? 0))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function confirmVoid() {
    if (!voidTarget || !voidReason.trim()) return
    setVoiding(true)
    try {
      const s = await voidPaymentLine(voidTarget.id, voidReason.trim())
      setVoidTarget(null)
      setVoidReason('')
      onSaved(s)
      flash('Payment voided')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Void failed', false)
    } finally {
      setVoiding(false)
    }
  }

  return (
    <div>
      <div className="adk-head-tiles">
        <div>
          <span>Billed</span>
          <strong>{inr(status.billed)}</strong>
        </div>
        <div>
          <span>Already received</span>
          <strong>{inr(already)}</strong>
          {Number(status.round_off) > 0 && <span>+ {inr(status.round_off)} round-off</span>}
        </div>
        <div>
          <span>Round-off limit</span>
          <strong>{inr(limit)}</strong>
          <span>
            {perms ? `${perms.settings.round_off_pct}% of bill, max ${inr(perms.settings.round_off_cap)}` : ''}
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <StatusChip status={status.status} creditExpectedDate={status.credit_expected_date} />
        {Number(owedAfterRoundOff(status)) > 0 && <span className="adk-muted">Still owed {inr(owedAfterRoundOff(status))}</span>}
        {status.status === 'credit_requested' && <span className="adk-muted">Waiting for credit approval</span>}
      </div>

      {!canModify ? (
        <div className="adk-banner adk-banner--info">You can view payments. Capturing needs Accounts modify access.</div>
      ) : status.billed == null ? (
        <div className="adk-banner adk-banner--info">Save the invoice number and billed amount first.</div>
      ) : status.status === 'no_charge' ? (
        <div className="adk-banner adk-banner--info">No charge job card — nothing to collect.</div>
      ) : billed === 0 ? (
        <div className="adk-banner adk-banner--warn">Billed is ₹0. The service advisor must pick a No-charge reason.</div>
      ) : closedForCapture ? (
        <div className="adk-banner adk-banner--ok">Fully settled. Void a line below if something was entered wrongly.</div>
      ) : editable ? (
        <>
          <div className="adk-line-head">
            <span>Mode</span>
            <span>Amount (₹)</span>
            <span>Reference</span>
            <span>Received on</span>
            <span />
          </div>
          <div className="adk-lines">
            {drafts.map((d, i) => {
              const err = errors[i]
              return (
                <div key={d.key}>
                  <div className="adk-line">
                    <select
                      className="sel"
                      aria-label={`Line ${i + 1} mode`}
                      value={d.mode}
                      onChange={(e) => patch(d.key, { mode: e.target.value as PaymentMode })}
                    >
                      {PAYMENT_MODE_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <div>
                      <input
                        className={`inp ${err.amount ? 'is-invalid' : ''}`}
                        type="number"
                        min="0.01"
                        step="0.01"
                        inputMode="decimal"
                        aria-label={`Line ${i + 1} amount`}
                        value={d.amount}
                        placeholder="0.00"
                        onChange={(e) => patch(d.key, { amount: e.target.value })}
                      />
                      {err.amount && <div className="adk-line__err">{err.amount}</div>}
                    </div>
                    <div>
                      <input
                        className={`inp ${err.reference ? 'is-invalid' : ''}`}
                        aria-label={`Line ${i + 1} reference`}
                        value={d.reference}
                        disabled={d.mode === 'cash'}
                        placeholder={d.mode === 'cash' ? 'Not needed for cash' : REFERENCE_HINT[d.mode]}
                        onChange={(e) => patch(d.key, { reference: e.target.value })}
                      />
                      {err.reference && <div className="adk-line__err">{err.reference}</div>}
                    </div>
                    <div>
                      <input
                        className={`inp ${err.date ? 'is-invalid' : ''}`}
                        type="date"
                        max={istToday()}
                        aria-label={`Line ${i + 1} date`}
                        value={d.date}
                        onChange={(e) => patch(d.key, { date: e.target.value })}
                      />
                      {err.date && <div className="adk-line__err">{err.date}</div>}
                    </div>
                    <button
                      type="button"
                      className="modal__x"
                      aria-label={`Remove line ${i + 1}`}
                      disabled={drafts.length === 1}
                      onClick={() => setDrafts((prev) => prev.filter((x) => x.key !== d.key))}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" className="linkbtn" onClick={() => setDrafts((prev) => [...prev, emptyDraft()])}>
              + Add payment line
            </button>
            {drafts.length === 1 && drafts[0].amount === '' && owedBefore > 0 && (
              <button type="button" className="linkbtn" onClick={() => patch(drafts[0].key, { amount: String(owedBefore) })}>
                Fill remaining {inr(owedBefore)}
              </button>
            )}
          </div>

          <div className="adk-totals">
            <div>
              <span>This entry</span>
              <strong>{inr(newTotal)}</strong>
            </div>
            <div>
              <span>Total received after save</span>
              <strong className={overBill ? 'is-bad' : undefined}>{inr(after)}</strong>
            </div>
            <div>
              <span>Remaining after save</span>
              <strong className={overBill ? 'is-bad' : shortfall ? 'is-warn' : 'is-good'}>{inr(owedAfter)}</strong>
              {willRoundOff && <span>{inr(gapAfterDiscount)} round-off</span>}
            </div>
          </div>

          {outcome && outcome.kind === 'warn' ? (
            <div className="adk-banner adk-banner--warn">
              <span>{outcome.text}</span>
              <button type="button" className="btn btn--sm" disabled={saving || hasErrors} onClick={() => void save(true)}>
                Save &amp; request credit
              </button>
            </div>
          ) : outcome ? (
            <div className={`adk-banner adk-banner--${outcome.kind}`}>{outcome.text}</div>
          ) : null}

          {overBill &&
            (canOverride ? (
              <label className="brx-field" style={{ marginTop: 8 }}>
                <span className="brx-field-label">Reason for the extra amount (required)</span>
                <input
                  className="inp"
                  value={override}
                  placeholder="e.g. Customer paid extra, adjust in next service"
                  onChange={(e) => setOverride(e.target.value)}
                />
              </label>
            ) : (
              <div className="adk-banner adk-banner--bad">Reduce the amount. You need modify access in Accounts to accept more than the bill.</div>
            ))}

          {error && <div className="adk-banner adk-banner--bad">{error}</div>}

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
            <button
              type="button"
              className="btn btn--primary"
              disabled={saving || hasErrors || filled.length === 0 || (overBill && (!canOverride || !override.trim()))}
              onClick={() => void save(false)}
            >
              {saving ? 'Saving…' : 'Save payment'}
            </button>
          </div>
        </>
      ) : null}

      {canModify && status.can_request_credit && newTotal === 0 && (
        <div className="adk-banner adk-banner--warn">
          <span>{inr(status.gap)} is still owed, above the round-off limit.</span>
          <button type="button" className="btn btn--sm" onClick={() => onRequestCredit(Number(status.gap ?? 0))}>
            Request credit
          </button>
        </div>
      )}

      {lines.length > 0 && (
        <div className="acct-modal-section" style={{ marginTop: 16 }}>
          <p className="acct-modal-kicker">Receipts</p>
          <div className="acct-pay-hist-wrap">
            <table className="acct-pay-hist">
              <thead>
                <tr>
                  <th>Received</th>
                  <th>Mode</th>
                  <th>Amount</th>
                  <th>Reference</th>
                  <th>Voucher</th>
                  <th>By</th>
                  {canModify && <th />}
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id} className={l.voided_at ? 'adk-voided' : undefined}>
                    <td>{fmtDate(l.payment_received_date ?? l.posted_at)}</td>
                    <td>
                      {PAYMENT_MODE_LABEL[l.payment_mode] ?? l.payment_mode}
                      {l.legacy_mode && <span className="adk-muted"> ({l.legacy_mode})</span>}
                    </td>
                    <td>{inr(l.amount)}</td>
                    <td>{l.reference || '—'}</td>
                    <td>{l.voucher_no || '—'}</td>
                    <td className="adk-novoid">
                      <span className="adk-muted">{l.posted_by || '—'}</span>
                      {l.override_reason && <div className="adk-muted">Override: {l.override_reason}</div>}
                      {l.voided_at && (
                        <div className="adk-muted">
                          Voided by {l.voided_by_name || '—'}: {l.void_reason}
                        </div>
                      )}
                    </td>
                    {canModify && (
                      <td className="adk-novoid">
                        {!l.voided_at && l.payment_mode !== 'round_off' && (
                          <button type="button" className="linkbtn linkbtn--sm linkbtn--danger" onClick={() => setVoidTarget(l)}>
                            Void
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {voidTarget && (
        <Portal>
        <div className="modal-back" role="presentation" onClick={() => !voiding && setVoidTarget(null)}>
          <div className="modal modal--sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>Void payment</h3>
              <button type="button" className="modal__x" aria-label="Close" onClick={() => setVoidTarget(null)}>
                ×
              </button>
            </div>
            <div className="modal__body">
              <p style={{ marginTop: 0 }}>
                {PAYMENT_MODE_LABEL[voidTarget.payment_mode] ?? voidTarget.payment_mode} {inr(voidTarget.amount)}
                {voidTarget.reference ? ` · ${voidTarget.reference}` : ''}. The line stays on record, marked voided, and the
                cash book entry is reversed. Any round-off on this job card is voided too.
              </p>
              <label className="brx-field">
                <span className="brx-field-label">Reason</span>
                <input className="inp" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="e.g. Entered twice" />
              </label>
            </div>
            <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={voiding} onClick={() => setVoidTarget(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn--primary" disabled={voiding || !voidReason.trim()} onClick={() => void confirmVoid()}>
                {voiding ? 'Voiding…' : 'Void payment'}
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}
    </div>
  )
}
