import { useState } from 'react'
import { inr } from '../accounts/format'
import { matchDeskReceipt, unverifyDeskReceipt, verifyDeskReceiptBank, voidDeskReceipt, type DeskInboxPayment, type DeskReceipt } from '../../lib/api/branchDesk'
import { errorText, fmtDay } from './format'
import { InboxPicker, Modal, ReasonModal } from './parts'

type Action = 'match' | 'bank' | 'unverify' | 'void'

/** Verify, undo and void buttons of one live receipt. */
export function ReceiptActions({ branch, receipt: r, onDone }: { branch: string; receipt: DeskReceipt; onDone: (msg: string) => void }) {
  const [action, setAction] = useState<Action | null>(null)
  const inbox = r.payment_mode === 'upi' || r.payment_mode === 'card' ? r.payment_mode : null
  const done = (msg: string) => { setAction(null); onDone(msg) }
  const canUndo = r.verify === 'verified' && (r.verified_how === 'bank_statement' || r.verified_how === 'picked')
  return (
    <>
      {inbox && (r.verify === 'pending' || r.verify === 'mismatch') && <button type="button" className="btn btn--sm btn--primary" onClick={() => setAction('match')}>Match</button>}
      {r.verify === 'bank_pending' && <button type="button" className="btn btn--sm btn--primary" onClick={() => setAction('bank')}>Seen in bank</button>}
      {canUndo && <button type="button" className="btn btn--sm" onClick={() => setAction('unverify')}>Undo verify</button>}
      <button type="button" className="btn btn--sm" onClick={() => setAction('void')}>Void</button>
      {action === 'match' && inbox && <MatchModal branch={branch} mode={inbox} receipt={r} onClose={() => setAction(null)} onDone={done} />}
      {action === 'bank' && (
        <ReasonModal title={`Verify ${r.voucher_no}`} text={`${inr(r.amount)} · ${r.reference}. Confirm only after you see this amount in the bank statement.`}
          label="Where you saw it" placeholder="e.g. SBI statement, 24 Dec" confirm="Mark verified" onClose={() => setAction(null)}
          onConfirm={async (note) => { await verifyDeskReceiptBank(branch, r.id, note); done(`${r.voucher_no} verified.`) }} />
      )}
      {action === 'unverify' && (
        <ReasonModal title={`Undo verification of ${r.voucher_no}`} text="The receipt stays. It goes back to the list of payments to verify."
          label="Reason" placeholder="e.g. Matched to the wrong payment" confirm="Undo" onClose={() => setAction(null)}
          onConfirm={async (why) => { await unverifyDeskReceipt(branch, r.id, why); done(`${r.voucher_no} is to be verified again.`) }} />
      )}
      {action === 'void' && (
        <ReasonModal title={`Void ${r.voucher_no}`} text={`${inr(r.amount)} no longer counts as received.${r.payment_mode === 'cash' ? ' The cash book entry is reversed.' : ''} The receipt stays visible as voided.`}
          label="Reason" placeholder="e.g. Entered twice" confirm="Void receipt" onClose={() => setAction(null)}
          onConfirm={async (why) => { await voidDeskReceipt(branch, r.id, why); done(`${r.voucher_no} voided.`) }} />
      )}
    </>
  )
}

function MatchModal({ branch, mode, receipt: r, onClose, onDone }: { branch: string; mode: 'upi' | 'card'; receipt: DeskReceipt; onClose: () => void; onDone: (msg: string) => void }) {
  const [pick, setPick] = useState<DeskInboxPayment | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    if (!pick) return
    setBusy(true)
    setError(null)
    try {
      await matchDeskReceipt(branch, r.id, pick.id)
      onDone(`${r.voucher_no} verified.`)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title={`Match ${r.voucher_no}`} size="lg" busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn--primary" disabled={busy || !pick} onClick={() => void go()}>{busy ? 'Saving…' : 'Match and verify'}</button>
      </>}>
      <p style={{ marginTop: 0 }}>
        <strong>{inr(r.amount)}</strong> · {r.reg_number || '—'} · {r.customer_name || '—'} · {fmtDay(r.received_date)} · typed ID {r.reference}
      </p>
      {r.verify === 'mismatch' && <div className="adk-banner adk-banner--warn">The typed ID is in the Payment Inbox with {inr(r.payment_amount)}. If the receipt amount is wrong, void it and capture it again.</div>}
      <InboxPicker branch={branch} mode={mode} amount={r.amount} date={r.received_date} name={r.customer_name} selectedId={pick?.id} onPick={setPick} />
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}
