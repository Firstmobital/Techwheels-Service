import { useEffect, useMemo, useState } from 'react'
import {
  fetchRecoveryEmailCompose,
  sendRecoveryFollowUpEmail,
  type RecoveryEmailComposePack,
  type RecoveryEmailHistoryRow,
} from '../lib/api/bodyshopRecoveryEmail'
import {
  badRecoveryEmails,
  buildRecoveryFollowUpEmail,
  splitRecoveryEmailList,
  type RecoveryFollowUpParticulars,
} from '../lib/bodyshopRecoveryEmailContent'
import { CaseRecoveryReplies } from './BodyshopRecoveryReplies'

function inrFromPayload(v: unknown): string | null {
  if (v == null || !Number.isFinite(Number(v))) return null
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtDateIn(iso: unknown): string | null {
  if (!iso) return null
  const ymd = String(iso).slice(0, 10)
  const dt = new Date(`${ymd}T00:00:00+05:30`)
  if (Number.isNaN(dt.getTime())) return null
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}

function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

function particularsFromPack(p: Record<string, unknown> | undefined): RecoveryFollowUpParticulars {
  return {
    reg_number: p?.reg_number == null ? null : String(p.reg_number),
    insurance_company: p?.insurance_company == null ? null : String(p.insurance_company),
    policy_number: p?.policy_number == null ? null : String(p.policy_number),
    claim_number: p?.claim_number == null ? null : String(p.claim_number),
    invoice_number: p?.invoice_number == null ? null : String(p.invoice_number),
    invoice_date_display: fmtDateIn(p?.invoice_date),
    insurance_receivable_display: inrFromPayload(p?.insurance_receivable),
    amount_received_display: inrFromPayload(p?.amount_received),
    outstanding_display: inrFromPayload(p?.outstanding),
    ageing_days: p?.ageing_days == null ? null : Number(p.ageing_days),
  }
}

type Props = {
  cardId: number
  jobCardNo: string
  onClose: () => void
  onSent: () => void
}

export function BodyshopRecoveryEmailDialog({ cardId, jobCardNo, onClose, onSent }: Props) {
  const [pack, setPack] = useState<RecoveryEmailComposePack | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [subject, setSubject] = useState('')
  const [bodyText, setBodyText] = useState('')
  const [bodyHtml, setBodyHtml] = useState('')
  const [attachInvoice, setAttachInvoice] = useState(false)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<{ ok: boolean; msg: string } | null>(null)
  const [tab, setTab] = useState<'compose' | 'history'>('compose')

  useEffect(() => {
    let live = true
    void (async () => {
      setLoadError(null)
      const data = await fetchRecoveryEmailCompose(cardId)
      if (!live) return
      if (!data.ok) {
        setLoadError(data.error ?? 'Could not load compose data.')
        return
      }
      setPack(data)
      const suggested = data.suggested_recipients ?? []
      if (!to && suggested.length) {
        setTo(suggested.map((s) => s.email).join(', '))
      }
      const part = particularsFromPack(data.particulars)
      const built = buildRecoveryFollowUpEmail(part)
      setSubject(built.subject)
      setBodyText(built.text)
      setBodyHtml(built.html)
      setAttachInvoice(Boolean(data.attach_invoice_default))
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial load only
  }, [cardId])

  const toList = useMemo(() => splitRecoveryEmailList(to), [to])
  const ccList = useMemo(() => splitRecoveryEmailList(cc), [cc])
  const bad = useMemo(() => badRecoveryEmails([...toList, ...ccList]), [toList, ccList])

  const problems = [
    ...(toList.length === 0 ? ['Enter at least one To address.'] : []),
    ...(bad.length ? [`Check these addresses: ${bad.join(', ')}`] : []),
    ...(busy ? ['Sending…'] : []),
  ]

  async function send() {
    if (problems.length > 1 || (problems.length === 1 && problems[0] !== 'Sending…')) return
    setBusy(true)
    setFlash(null)
    const part = particularsFromPack(pack?.particulars)
    const htmlForSend = buildRecoveryFollowUpEmail(part).html
    const r = await sendRecoveryFollowUpEmail({
      cardId,
      to: toList,
      cc: ccList,
      subject: subject.trim(),
      html: htmlForSend,
      text: bodyText,
      previewText: bodyText,
      seenLastSent: pack?.seen_last_sent ?? pack?.last_sent_at ?? null,
      attachInvoice,
    })
    setBusy(false)
    if (!r.ok) {
      setFlash({ ok: false, msg: r.error })
      return
    }
    setFlash({
      ok: true,
      msg: r.warning ? `Recovery email sent. ${r.warning}` : 'Recovery email sent.',
    })
    onSent()
  }

  const history = (pack?.history ?? []) as RecoveryEmailHistoryRow[]

  return (
    <div className="modal-back" role="presentation" onClick={() => !busy && onClose()}>
      <div className="modal modal--xl" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3>Insurance recovery email · {jobCardNo}</h3>
          <button type="button" className="modal__x" onClick={() => !busy && onClose()} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal__body brx-recov-email">
          {loadError ? (
            <p className="brx-settle-banner is-error">{loadError}</p>
          ) : !pack ? (
            <p className="brx-settle-status">Loading compose…</p>
          ) : (
            <>
              <div className="brx-recov-email__tabs">
                <button type="button" className={`btn btn--sm ${tab === 'compose' ? 'btn--primary' : ''}`} onClick={() => setTab('compose')}>
                  Compose
                </button>
                <button type="button" className={`btn btn--sm ${tab === 'history' ? 'btn--primary' : ''}`} onClick={() => setTab('history')}>
                  History ({history.length})
                </button>
              </div>
              {flash ? <p className={flash.ok ? 'brx-settle-banner' : 'brx-settle-banner is-error'}>{flash.msg}</p> : null}
              {tab === 'compose' ? (
                <div className="brx-recov-email__compose">
                  <label className="brx-recov-email__field">
                    <span>From</span>
                    <input className="inp" readOnly value={pack.from ?? ''} />
                  </label>
                  <label className="brx-recov-email__field">
                    <span>To</span>
                    <input className="inp" value={to} onChange={(e) => setTo(e.target.value)} disabled={busy} />
                    {pack.suggested_recipients?.length ? (
                      <span className="brx-recov-email__hint">
                        Suggested:{' '}
                        {pack.suggested_recipients.map((s) => `${s.email} (${s.source})`).join(' · ')}
                      </span>
                    ) : null}
                  </label>
                  <label className="brx-recov-email__field">
                    <span>CC</span>
                    <input className="inp" value={cc} onChange={(e) => setCc(e.target.value)} disabled={busy} />
                  </label>
                  <label className="brx-recov-email__field">
                    <span>Subject</span>
                    <input className="inp" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={busy} />
                  </label>
                  <label className="brx-recov-email__field">
                    <span>Body (plain)</span>
                    <textarea
                      className="inp brx-recov-email__body"
                      rows={14}
                      value={bodyText}
                      onChange={(e) => {
                        setBodyText(e.target.value)
                        setBodyHtml(`<pre style="font-family:inherit;white-space:pre-wrap">${e.target.value.replace(/</g, '&lt;')}</pre>`)
                      }}
                      disabled={busy}
                    />
                  </label>
                  <details className="brx-recov-email__preview">
                    <summary>HTML preview</summary>
                    <div className="brx-recov-email__preview-pane" dangerouslySetInnerHTML={{ __html: bodyHtml }} />
                  </details>
                  {pack.invoice_document ? (
                    <label className="brx-recov-email__check">
                      <input
                        type="checkbox"
                        checked={attachInvoice}
                        onChange={(e) => setAttachInvoice(e.target.checked)}
                        disabled={busy}
                      />
                      Attach invoice copy ({String((pack.invoice_document as { file_name?: string }).file_name ?? 'invoice')})
                    </label>
                  ) : null}
                  {problems.length ? <p className="brx-settle-banner is-error">{problems.join(' ')}</p> : null}
                </div>
              ) : (
                <div className="acct-table-scroll brx-recov-email__history">
                  <CaseRecoveryReplies cardId={cardId} />
                  {history.length === 0 ? (
                    <p className="brx-settle-status">No recovery emails sent for this case yet.</p>
                  ) : (
                    <ul className="brx-recov-email__hist-list">
                      {history.map((h) => (
                        <li key={h.id}>
                          <strong>{h.status === 'sent' ? 'Sent' : 'Failed'}</strong> · {fmtDateTime(h.created_at)}
                          <br />
                          To: {h.to_emails.join(', ')}
                          {h.cc_emails?.length ? ` · CC: ${h.cc_emails.join(', ')}` : ''}
                          {h.error ? <div className="brx-settle-banner is-error">{h.error}</div> : null}
                          <div className="brx-recov-email__hist-subj">{h.subject}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn" onClick={() => !busy && onClose()} disabled={busy}>
            Cancel
          </button>
          {pack?.ok && tab === 'compose' ? (
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || problems.length > 0}
              onClick={() => void send()}
            >
              {busy ? 'Sending…' : 'Send Email'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}