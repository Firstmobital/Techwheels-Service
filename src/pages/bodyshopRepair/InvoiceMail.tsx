// "Send mail to insurance company & surveyor" once the invoice is made and the DO is pending (DBL-0295).
// Opened from the tracker board card and from the invoice section of the car screen. The mail is filled in
// (addresses, CC, invoice copy, photos), the user checks it and presses Send; date and time are kept on the car.
import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { getCachedSession } from '../../lib/session'
import {
  getInvoiceMailDefaults,
  getSurveyorEmailSuggestion,
  invoiceDocument,
  listEmailPhotos,
  listSurveyorEmails,
  reserveInvoiceMail,
  sendSurveyorEmail,
  uploadInvoiceCopy,
  uploadMailFile,
  type EmailPhoto,
  type SurveyorEmailRow,
  type SurveyorEmailSuggestion,
} from '../../lib/api/bodyshopSurveyorEmail'
import { extractGoogleDriveFileId } from '../../lib/api/bodyshopFloorRoleWorkLog'
import {
  attachmentName,
  badEmails,
  buildInvoiceEmail,
  checkAttachments,
  defaultPhotoPick,
  formatRegNumber,
  mb,
  needsInvoiceMail,
  REINSPECTION_MAX_BYTES,
  REINSPECTION_MAX_PHOTOS,
  splitEmails,
  type AttachmentPlan,
} from '../../lib/bodyshopSteps'
import { fmtDateTime } from './carFormat'
import { EmailPhotoPicker } from './EmailPhotoPicker'
import { useCarDetail, type CarDetail } from './useCarDetail'

/** Car screen: button and "sent on" line inside the invoice section. */
export function InvoiceMailBox({ data, onSaved }: { data: CarDetail; onSaved: () => void }) {
  const c = data.card
  const [log, setLog] = useState<SurveyorEmailRow[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let off = false
    void listSurveyorEmails(c.id, 'invoice_do').then((r) => { if (!off) setLog(r) }).catch(() => undefined)
    return () => { off = true }
  }, [c.id, open])
  const sent = log.filter((e) => e.status === 'sent')
  const failed = log[0]?.status === 'failed' ? log[0] : null
  const canSend = needsInvoiceMail({
    paymentType: c.payment_type ?? null, overallStatus: c.overall_status,
    invoiceNumber: data.settlement?.invoice_number, doAmount: data.settlement?.do_amount ?? c.do_amount,
  })
  if (!canSend && log.length === 0) return null
  return (
    <section id="invoice-mail" className="rtc-card">
      <h2>Invoice mail to insurance company &amp; surveyor</h2>
      {sent.map((e) => <p key={e.id} className="rtc-ok">✓ Mail sent on {fmtDateTime(e.created_at)} to {e.to_emails.join(', ')}</p>)}
      {failed && <p className="rtc-late" role="alert">Last try failed ({fmtDateTime(failed.created_at)}): {failed.error}</p>}
      {canSend && (
        <button type="button" className={`rtc-btn rtc-selfstart${sent.length ? '' : ' rtc-btn--primary'}`} onClick={() => setOpen(true)}>
          {sent.length ? 'Send mail again' : 'Send mail to insurance company & surveyor'}
        </button>
      )}
      {open && <InvoiceMailDialog cardId={c.id} onClose={() => setOpen(false)} onSent={onSaved} />}
    </section>
  )
}

export function InvoiceMailDialog({ cardId, onClose, onSent }: { cardId: number; onClose: () => void; onSent: () => void }) {
  const { data, error, reload } = useCarDetail(cardId)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])
  return (
    <div className="rtc-overlay">
      <div className="rtc-dialog rtc-dialog--wide" role="dialog" aria-modal="true" aria-labelledby="invoice-mail-title" ref={ref} tabIndex={-1}>
        <h2 id="invoice-mail-title">Mail to insurance company &amp; surveyor{data ? ` · ${formatRegNumber(data.card.reg_number)}` : ''}</h2>
        {data ? <Composer data={data} reload={reload} busy={busy} setBusy={setBusy} onClose={onClose} onSent={onSent} />
          : (
            <>
              <p className={error ? 'rtc-late' : 'rtc-muted'} role={error ? 'alert' : 'status'}>{error ?? 'Preparing the mail…'}</p>
              <div className="rtc-dialog__actions"><button type="button" className="rtc-btn" onClick={onClose}>Close</button></div>
            </>
          )}
      </div>
    </div>
  )
}

type ExtraFile = { filename: string; bytes: number; bucket: string; storagePath: string }

function Composer({ data, reload, busy, setBusy, onClose, onSent }: {
  data: CarDetail; reload: () => void; busy: boolean; setBusy: (b: boolean) => void; onClose: () => void; onSent: () => void
}) {
  const c = data.card
  const s = data.settlement
  const invoice = invoiceDocument(data.documents)
  const doPending = (s?.do_amount ?? c.do_amount) == null

  const [ready, setReady] = useState(false)
  const [blocked, setBlocked] = useState<string | null>(null)
  const [insurerTo, setInsurerTo] = useState('')
  const [surveyorTo, setSurveyorTo] = useState('')
  const [surveyorSource, setSurveyorSource] = useState<SurveyorEmailSuggestion['source'] | null>(null)
  const [cc, setCc] = useState('')
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [senderName, setSenderName] = useState('')
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<EmailPhoto[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [extra, setExtra] = useState<ExtraFile[]>([])
  const [lastSent, setLastSent] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const invInput = useRef<HTMLInputElement>(null)
  const extraInput = useRef<HTMLInputElement>(null)

  // Filled once when the dialog opens: a reload after an upload must not overwrite what the user typed.
  useEffect(() => {
    let off = false
    void (async () => {
      const [defaults, surveyor, session, list, log] = await Promise.all([
        getInvoiceMailDefaults(c.id),
        getSurveyorEmailSuggestion(c.id),
        getCachedSession(),
        listEmailPhotos(c, data.photos).catch(() => [] as EmailPhoto[]),
        listSurveyorEmails(c.id, 'invoice_do'),
      ])
      const uid = session.data.session?.user?.id
      const me = uid ? (await supabase.from('users').select('full_name').eq('id', uid).maybeSingle()).data as { full_name?: string | null } | null : null
      if (off) return
      if (!defaults.ok) setBlocked(defaults.error ?? 'You cannot send this mail.')
      setInsurerTo(defaults.insurer_email ?? '')
      setSurveyorTo(surveyor.email ?? '')
      setSurveyorSource(surveyor.email ? surveyor.source : null)
      setCc((defaults.cc ?? []).join(', '))
      setReplyTo(defaults.reply_to ?? null)
      setSenderName(me?.full_name?.trim() ?? '')
      setPhotos(list)
      setPicked(defaultPhotoPick(list, REINSPECTION_MAX_BYTES - (invoice?.file_size_bytes ?? 2 * 1024 * 1024), REINSPECTION_MAX_PHOTOS))
      setLastSent(log.find((e) => e.status === 'sent')?.created_at ?? null)
      setReady(true)
    })().catch((e: unknown) => { if (!off) { setBlocked(e instanceof Error ? e.message : 'Could not prepare the mail.'); setReady(true) } })
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id])

  const reg = (c.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
  const chosen = useMemo(() => photos.filter((p) => picked.has(p.key)), [photos, picked])
  const attachments = [
    ...(invoice ? [{
      kind: 'invoice' as const, filename: attachmentName(reg, 'invoice', null, invoice.file_name, 'pdf'), bytes: invoice.file_size_bytes ?? null,
      storagePath: invoice.storage_path ?? '', bucket: invoice.storage_bucket ?? undefined,
      driveFileId: extractGoogleDriveFileId(invoice.drive_file_id) || extractGoogleDriveFileId(invoice.drive_url),
    }] : []),
    ...extra.map((x) => ({ kind: 'other' as const, ...x })),
    ...chosen.map((p, i) => ({
      kind: 'photo' as const, filename: attachmentName(reg, p.when, i + 1, p.storagePath, 'jpg'), bytes: p.bytes,
      storagePath: p.storagePath ?? '', bucket: p.bucket ?? undefined, driveFileId: p.driveFileId,
    })),
  ]
  const plan: AttachmentPlan[] = attachments
  const check = checkAttachments(plan, false)
  const toList = splitEmails(`${insurerTo},${surveyorTo}`)
  const ccList = splitEmails(cc).filter((e) => !toList.includes(e))
  const bad = badEmails([...toList, ...ccList])
  const email = buildInvoiceEmail({
    regNumber: c.reg_number, jobCardNo: c.job_card_no, customerName: c.customer_name, insuranceCompany: c.insurance_company,
    claimNo: c.claim_intimation_no, invoiceNumber: s?.invoice_number ?? null, invoiceDate: s?.invoice_date ?? null,
    invoiceAmount: s?.invoice_amount ?? null, doPending, senderName, senderPhone: null, note,
  }, plan)
  const problems = [
    ...(blocked ? [blocked] : []),
    ...(!s?.invoice_number?.trim() ? ['Save the invoice number first.'] : []),
    ...(!invoice ? ['Upload the invoice copy.'] : []),
    ...(toList.length === 0 ? ['Enter the insurance company’s or the surveyor’s email.'] : []),
    ...(bad.length ? [`Check these addresses: ${bad.join(', ')}`] : []),
    ...check.problems,
  ]

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true)
    setErr(null)
    try {
      await fn()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }
  const send = () => attempt(async () => {
    const busyReason = await reserveInvoiceMail(c.id, lastSent)
    if (busyReason) throw new Error(busyReason)
    const r = await sendSurveyorEmail({
      kind: 'invoice_do', cardId: c.id, to: toList, cc: ccList, replyTo,
      subject: email.subject, html: email.html, text: email.text, attachments,
    })
    if (!r.ok) throw new Error(r.error)
    onSent()
    onClose()
  })

  if (!ready) return <p className="rtc-muted" role="status">Preparing the mail…</p>
  return (
    <>
      <div className="rtc-dialog__body">
        {lastSent && <p className="rtc-ok">✓ Mail already sent on {fmtDateTime(lastSent)}. Sending now sends it again.</p>}
        <div className="rtc-formgrid">
          <label className="rtc-field">
            To: insurance company
            <input className="rtc-in" value={insurerTo} onChange={(e) => setInsurerTo(e.target.value)} placeholder="Not saved yet: type it" />
            <span className="rtc-hint">{c.insurance_company || 'Insurance company not set'}</span>
          </label>
          <label className="rtc-field">
            To: surveyor
            <input className="rtc-in" value={surveyorTo} onChange={(e) => setSurveyorTo(e.target.value)} placeholder="Not saved yet: type it" />
            <span className="rtc-hint">
              {[c.surveyor_name, c.surveyor_contact].filter(Boolean).join(' · ') || 'Surveyor not set'}
              {surveyorSource === 'card' ? ' · saved on this car' : surveyorSource === 'surveyor_list' ? ' · from the surveyor list' : surveyorSource === 'last_used' ? ' · last address used for this surveyor' : ''}
            </span>
          </label>
          <label className="rtc-field">Copy to (CC)
            <input className="rtc-in" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Separate with commas" />
          </label>
          <label className="rtc-field">Your name
            <input className="rtc-in" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
          </label>
        </div>
        <label className="rtc-field">Note (optional)
          <textarea className="rtc-in" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>

        <div className="rtc-row rtc-row--between rtc-wrap">
          {invoice ? <span className="rtc-ok rtc-break">✓ Invoice copy: {invoice.file_name || 'invoice'}</span> : <span className="rtc-late">Invoice copy not uploaded</span>}
          {!invoice && (
            <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy} onClick={() => invInput.current?.click()}>Upload invoice copy</button>
          )}
          <input ref={invInput} type="file" accept="application/pdf,image/*" hidden aria-label="Upload invoice copy" onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void attempt(async () => {
              if (f.size > 10 * 1024 * 1024) throw new Error('The invoice copy is larger than 10 MB.')
              await uploadInvoiceCopy(c, f)
              reload()
            })
          }} />
        </div>
        <div className="rtc-row rtc-row--between rtc-wrap">
          <span className="rtc-break">
            {extra.length === 0 ? <span className="rtc-muted">Labour assessment sheet or any other file</span> : extra.map((x) => (
              <span key={x.storagePath} className="rtc-row">✓ {x.filename}
                <button type="button" className="rtc-linklike" onClick={() => setExtra((l) => l.filter((y) => y !== x))}>Remove</button>
              </span>
            ))}
          </span>
          <button type="button" className="rtc-btn rtc-btn--small" disabled={busy} onClick={() => extraInput.current?.click()}>Add a file</button>
          <input ref={extraInput} type="file" accept="application/pdf,image/*,.xlsx,.xls,.csv,.doc,.docx" hidden aria-label="Add a file" onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void attempt(async () => {
              if (f.size > 10 * 1024 * 1024) throw new Error('The file is larger than 10 MB.')
              const up = await uploadMailFile(c.id, f)
              setExtra((l) => [...l, { filename: f.name, bytes: f.size, ...up }])
            })
          }} />
        </div>

        <div className="rtc-row rtc-row--between rtc-wrap">
          <b>Photos</b>
          <span className={check.bytes > REINSPECTION_MAX_BYTES ? 'rtc-late' : 'rtc-muted'}>
            {check.photos} of {photos.length} chosen (max {REINSPECTION_MAX_PHOTOS}) · {mb(check.bytes)} of {mb(REINSPECTION_MAX_BYTES)}
          </span>
        </div>
        {photos.length === 0 ? <p className="rtc-muted">No photos found for this car. The mail can go without them.</p>
          : <EmailPhotoPicker photos={photos} picked={picked} setPicked={setPicked} />}

        <details className="rtc-preview" open>
          <summary>Preview: {email.subject}</summary>
          <pre className="rtc-prewrap">{email.text}</pre>
        </details>
        {problems.length > 0 && <ul className="rts-list rtc-late" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {err && <p className="rtc-late" role="alert">{err}</p>}
      </div>
      <div className="rtc-dialog__actions">
        <button type="button" className="rtc-btn" disabled={busy} onClick={onClose}>Close</button>
        <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy || problems.length > 0} onClick={() => void send()}>
          {busy ? 'Please wait…' : lastSent ? 'Send mail again' : 'Send mail'}
        </button>
      </div>
    </>
  )
}
