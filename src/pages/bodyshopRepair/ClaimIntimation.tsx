// Claim intimation mail for Non-TMI cars (DBL-0302). The form opens filled from the tracker and from the driving
// licence and claim form; the employee checks and corrects it, sees the mail, and sends it from the workshop's mailbox.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import {
  getClaimIntimation, listClaimReplies, readClaimDocuments, saveClaimIntimationDraft, sendClaimIntimation,
  type ClaimReplyField, type ClaimReplyRow,
} from '../../lib/api/bodyshopClaimIntimation'
import { listSurveyorEmails, type SurveyorEmailRow } from '../../lib/api/bodyshopSurveyorEmail'
import {
  buildIntimationEmail, dmy, filesSignature, fillBlanks, formatRegNumber, initialDetails, intimationAttachments, intimationConfirmReason,
  intimationProblems, intimationWarnings, mb, nowInIndia, splitEmails,
  type IntimationDetails, type IntimationFacts, type IntimationKey,
} from '../../lib/bodyshopSteps'
import { fmtDateTime, inr } from './carFormat'
import { OpenFile } from './OpenFile'

const REPLY_FIELD: Record<ClaimReplyField, string> = {
  claim_no: 'Claim intimation no.', surveyor_name: 'Surveyor name', surveyor_contact: 'Surveyor phone', surveyor_email: 'Surveyor email',
}
const REPLY_WHY = {
  other: 'the car already has another value', check: 'read from a picture or PDF: check it', sender: 'the sender is not known: check it', closed: 'the car was closed',
}

/** The insurer's answers and what was taken from them (DBL-0306). */
function Replies({ rows }: { rows: ClaimReplyRow[] }) {
  return rows.map((r) => (
    <div key={r.id} className="rtc-preview">
      <span className={r.filled.length ? 'rtc-ok' : 'rtc-muted'}>Reply from {r.from_address ?? 'unknown'}{r.received_at ? `, ${fmtDateTime(r.received_at)}` : ''}</span>
      {r.filled.length > 0 && <p className="rtc-break">Filled in on the car: {r.filled.map((x) => `${REPLY_FIELD[x.field]} ${x.value}${x.old ? ` (was ${x.old})` : ''}`).join(' · ')}</p>}
      {r.not_filled.map((x) => <p key={x.field} className="rtc-warn rtc-break">Not filled in: {REPLY_FIELD[x.field]} {x.value} ({REPLY_WHY[x.why]})</p>)}
      {r.status === 'waiting' && <p className="rtc-muted">Being read…</p>}
      {r.status === 'failed' && <p className="rtc-late">This reply could not be read. Look at it in Gmail.</p>}
      {r.status === 'done' && !r.filled.length && !r.not_filled.length && <p className="rtc-muted">Nothing new about the claim no. or surveyor.</p>}
    </div>
  ))
}

/** Car screen: button and history under the claim no. Only for policy type Non-TMI. */
export function ClaimIntimationBox({ card, onSaved }: { card: RepairCard; onSaved: () => void }) {
  const [log, setLog] = useState<SurveyorEmailRow[]>([])
  const [replies, setReplies] = useState<ClaimReplyRow[]>([])
  const [open, setOpen] = useState(false)
  const nonTmi = card.insurance_type === 'Non-TMI'
  useEffect(() => {
    let off = false
    void listSurveyorEmails(card.id, 'claim_intimation').then((r) => { if (!off) setLog(r) }).catch(() => undefined)
    void listClaimReplies(card.id).then((r) => { if (!off) setReplies(r) }).catch(() => undefined)
    return () => { off = true }
  }, [card.id, open])
  const active = card.overall_status === 'active'
  const sent = log.some((e) => e.status === 'sent')
  if (!nonTmi && log.length === 0) {
    return active && !card.insurance_type
      ? <p className="rtc-muted" id="bf-intimation">Choose the policy type above. For Non-TMI the claim intimation mail can be sent from here.</p> : null
  }
  return (
    <div className="rtc-field" id="bf-intimation">
      <b>Claim intimation mail to the insurance company</b>
      {log.map((e) => (
        <details key={e.id} className="rtc-preview">
          <summary className={e.status === 'sent' ? 'rtc-ok' : 'rtc-late'}>
            {e.status === 'sent' ? `✓ Sent on ${fmtDateTime(e.created_at)} to ${e.to_emails.join(', ')}` : `Not sent (${fmtDateTime(e.created_at)}): ${e.error ?? 'unknown error'}`}
          </summary>
          <p className="rtc-break">{e.subject}</p>
          {e.cc_emails.length > 0 && <p className="rtc-muted rtc-break">CC: {e.cc_emails.join(', ')}</p>}
          <p className="rtc-muted rtc-break">Attached: {e.attachments.map((a) => a.filename).join(', ') || 'nothing'}</p>
        </details>
      ))}
      <Replies rows={replies} />
      {sent && replies.length === 0 && <p className="rtc-muted">No reply yet. When the insurance company replies, the claim intimation no. and surveyor are filled in here.</p>}
      {active && nonTmi && (
        <button type="button" className={`rtc-btn rtc-selfstart${sent ? '' : ' rtc-btn--primary'}`} onClick={() => setOpen(true)}>
          {sent ? 'Send a corrected mail' : 'Prepare claim intimation mail'}
        </button>
      )}
      {open && <Dialog card={card} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </div>
  )
}

function Dialog({ card, onClose, onSaved }: { card: RepairCard; onClose: () => void; onSaved: () => void }) {
  const [facts, setFacts] = useState<IntimationFacts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  useEffect(() => {
    let off = false
    getClaimIntimation(card.id).then((f) => { if (!off) setFacts(f) }).catch((e: unknown) => { if (!off) setError(e instanceof Error ? e.message : 'Could not prepare the mail.') })
    return () => { off = true }
  }, [card.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])
  return (
    <div className="rtc-overlay">
      <div className="rtc-dialog rtc-dialog--wide" role="dialog" aria-modal="true" aria-labelledby="intimation-title" ref={ref} tabIndex={-1}>
        <h2 id="intimation-title">Claim intimation mail · {formatRegNumber(card.reg_number)}</h2>
        {facts ? <Composer initial={facts} busy={busy} setBusy={setBusy} onClose={onClose} onSaved={onSaved} /> : (
          <>
            <p className={error ? 'rtc-late' : 'rtc-muted'} role={error ? 'alert' : 'status'}>{error ?? 'Preparing the mail…'}</p>
            <div className="rtc-dialog__actions"><button type="button" className="rtc-btn" onClick={onClose}>Close</button></div>
          </>
        )}
      </div>
    </div>
  )
}

type Field = { key: IntimationKey; label: string; type?: 'date' | 'datetime-local' | 'textarea'; optional?: boolean; hint?: string }
const GROUPS: { title: string; fields: Field[] }[] = [
  { title: 'Accident', fields: [
    { key: 'accident_at', label: 'Date and time of accident', type: 'datetime-local' },
    { key: 'place', label: 'Place of accident', hint: 'Type it from the claim form' },
    { key: 'cause', label: 'Cause of loss', type: 'textarea', hint: 'Type in English what the claim form says' },
    { key: 'loss_type', label: 'Loss type' },
    { key: 'police_no', label: 'Police GD / FIR no. and date', optional: true },
    { key: 'injury', label: 'Injury to driver, occupant or third party', optional: true },
    { key: 'spot_surveyor', label: 'Spot surveyor name and mobile', optional: true },
  ] },
  { title: 'Driver and insured', fields: [
    { key: 'driver_name', label: 'Driver name' },
    { key: 'dl_no', label: 'Driving licence no.' },
    { key: 'dl_expiry', label: 'Licence valid till', type: 'date', optional: true },
    { key: 'insured_name', label: 'Insured name' },
    { key: 'insured_mobile', label: 'Insured mobile no.' },
    { key: 'insured_email', label: 'Insured email', optional: true },
  ] },
  { title: 'Policy, car and sender', fields: [
    { key: 'period_from', label: 'Policy start date', type: 'date' },
    { key: 'idv', label: 'IDV (₹)', hint: 'Compare with the policy' },
    { key: 'make_model', label: 'Make and model' },
    { key: 'intimator_name', label: 'Intimator name' },
    { key: 'intimator_mobile', label: 'Intimator mobile no.' },
  ] },
]

const DOC_LINKS = [
  ['doc_claim_form', 'Open claim form'], ['doc_dl', 'Open licence front'], ['doc_dl_back', 'Open licence back'], ['doc_estimate', 'Open estimate'],
] as const

function Composer({ initial, busy, setBusy, onClose, onSaved }: {
  initial: IntimationFacts; busy: boolean; setBusy: (b: boolean) => void; onClose: () => void; onSaved: () => void
}) {
  const [facts, setFacts] = useState(initial)
  const [d, setD] = useState<IntimationDetails>(() => initialDetails(initial))
  const [to, setTo] = useState(initial.insurer?.email ?? initial.insurer?.claim_email ?? '')
  const [cc, setCc] = useState((initial.saved?.cc ?? initial.workshop?.intimation_cc ?? []).join(', '))
  const [checked, setChecked] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const c = facts.card
  const docs = facts.documents
  const canRead = Boolean(docs.doc_claim_form || docs.doc_dl || docs.doc_dl_back)

  const read = useCallback(async () => {
    setReading(true)
    setErr(null)
    try {
      const r = await readClaimDocuments(initial.card.id)
      setFacts((f) => ({ ...f, saved: { ...(f.saved ?? { details: {}, cc: null, status: 'draft', error: null, sent_at: null, sent_count: 0, version: 1 }), reading: r } }))
      setD((x) => fillBlanks(x, r.fields))
      setChecked(false)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The documents could not be read. Please type the details.')
    } finally {
      setReading(false)
    }
  }, [initial.card.id])

  // read once by itself when there is no reading yet, or a document was replaced since
  const auto = useRef(false)
  useEffect(() => {
    if (auto.current || !canRead || initial.saved?.sent_at || initial.saved?.reading?.files === filesSignature(initial.documents)) return
    auto.current = true
    void read()
  }, [canRead, initial, read])

  const set = (k: IntimationKey, v: string) => { setD((x) => ({ ...x, [k]: v })); setChecked(false) }
  const toList = splitEmails(to)
  const ccList = splitEmails(cc).filter((e) => !toList.includes(e))
  const problems = intimationProblems(facts, d, toList, ccList)
  const warnings = intimationWarnings(facts, d)
  const confirmReason = intimationConfirmReason(facts)
  const files = intimationAttachments(facts)
  const email = buildIntimationEmail(facts, d)
  const read_ = facts.saved?.reading?.fields ?? {}
  const locked = busy || reading

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true)
    setErr(null)
    setNote(null)
    try { await fn() } catch (e) { setErr(e instanceof Error ? e.message : 'Something went wrong.') } finally { setBusy(false) }
  }
  const saveDraft = () => attempt(async () => {
    await saveClaimIntimationDraft(c.id, d, toList, ccList)
    setNote('Draft saved.')
  })
  const send = () => attempt(async () => {
    await saveClaimIntimationDraft(c.id, d, toList, ccList)
    const warning = await sendClaimIntimation(c.id, email.text, facts.saved?.sent_at ?? null, confirmed)
    onSaved()
    if (warning) throw new Error(warning)
    onClose()
  })

  return (
    <>
      <div className="rtc-dialog__body">
        {confirmReason && <p className="rtc-warn" role="status">{confirmReason}</p>}
        {facts.saved?.status === 'failed' && facts.saved.error && <p className="rtc-late">Last try was not sent: {facts.saved.error}</p>}
        <div className="rtc-row rtc-row--between rtc-wrap">
          <span className="rtc-muted" role="status">
            {reading ? 'Reading the driving licence and claim form…' : canRead ? 'Some boxes are filled from the driving licence and claim form. Check them, and type place, cause, police and injury details yourself.' : 'Upload the driving licence and claim form to have the boxes filled.'}
          </span>
          {canRead && <button type="button" className="rtc-btn rtc-btn--small" disabled={locked} onClick={() => void read()}>{reading ? 'Reading…' : 'Read documents again'}</button>}
        </div>

        <div className="rtc-row rtc-wrap">
          {DOC_LINKS.map(([k, label]) => { const doc = docs[k]; return doc && <OpenFile key={k} row={doc}>{label}</OpenFile> })}
        </div>

        <div className="rtc-formgrid">
          <label className="rtc-field"><span>To: insurance company<span className="rtc-late"> *</span></span>
            <input className="rtc-in" value={to} disabled={busy} onChange={(e) => { setTo(e.target.value); setChecked(false) }} placeholder="Not saved yet: type it" />
            <span className="rtc-hint">{facts.insurer ? `Saved for all cars of ${facts.insurer.name}` : `${c.insurance_company || 'Insurance company'} is not in the list`}</span>
          </label>
          <label className="rtc-field">Copy to (CC)
            <input className="rtc-in" value={cc} disabled={busy} onChange={(e) => { setCc(e.target.value); setChecked(false) }} placeholder="Separate with commas" />
            <span className="rtc-hint">From: {facts.workshop?.email ?? 'not set'}</span>
          </label>
        </div>

        <p className="rtc-muted rtc-break">
          From the car: {formatRegNumber(c.reg_number)} · Policy {c.policy_no || 'missing'} · Valid till {c.policy_valid_till ? dmy(c.policy_valid_till) : 'missing'} · Estimate {c.estimate_amount ? inr(c.estimate_amount) : 'missing'}
        </p>

        {GROUPS.map((g) => (
          <fieldset key={g.title} className="rtc-fieldset">
            <legend>{g.title}</legend>
            <div className="rtc-formgrid">
              {g.fields.map((f) => {
                const v = d[f.key]
                const fromDoc = v !== '' && read_[f.key] === v
                const props = { className: 'rtc-in', value: v, disabled: busy, 'aria-required': !f.optional || undefined }
                return (
                  <label key={f.key} className="rtc-field">
                    <span>{f.label}{f.optional ? <span className="rtc-muted"> (if any)</span> : <span className="rtc-late"> *</span>}</span>
                    {f.type === 'textarea' ? <textarea {...props} rows={2} onChange={(e) => set(f.key, e.target.value)} />
                      : <input {...props} type={f.type ?? 'text'} max={f.type === 'datetime-local' ? nowInIndia() : undefined} onChange={(e) => set(f.key, e.target.value)} />}
                    {(fromDoc || f.hint) && <span className="rtc-hint">{fromDoc ? 'Read from the documents: check' : f.hint}</span>}
                  </label>
                )
              })}
            </div>
          </fieldset>
        ))}

        <p className="rtc-break">
          <b>Attached:</b>{' '}
          {files.length ? files.map((a) => `${a.filename}${a.bytes ? ` (${mb(a.bytes)})` : ''}`).join(', ') : 'nothing uploaded yet'}
        </p>
        <details className="rtc-preview">
          <summary>See the mail: {email.subject}</summary>
          <pre className="rtc-prewrap">{email.text}</pre>
        </details>

        {warnings.length > 0 && <ul className="rts-list rtc-warn">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        {problems.length > 0 && <ul className="rts-list rtc-late">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {confirmReason && (
          <label className="rtc-row rtc-check-inline"><input type="checkbox" checked={confirmed} disabled={locked} onChange={(e) => setConfirmed(e.target.checked)} /> Send the mail anyway</label>
        )}
        <label className="rtc-row rtc-check-inline">
          <input type="checkbox" checked={checked} disabled={locked || problems.length > 0} onChange={(e) => setChecked(e.target.checked)} /> I have checked all details. Wrong details stop the surveyor.
        </label>
        {note && <p className="rtc-ok" role="status">{note}</p>}
        {err && <p className="rtc-late" role="alert">{err}</p>}
      </div>
      <div className="rtc-dialog__actions">
        <button type="button" className="rtc-btn" disabled={busy} onClick={onClose}>Close</button>
        <button type="button" className="rtc-btn" disabled={locked} onClick={() => void saveDraft()}>Save draft</button>
        <button type="button" className="rtc-btn rtc-btn--primary" disabled={locked || problems.length > 0 || !checked || (confirmReason !== null && !confirmed)} onClick={() => void send()}>
          {busy ? 'Please wait…' : 'Send mail'}
        </button>
      </div>
    </>
  )
}
