// Step 6: "Car ready for re-inspection" email to the insurance surveyor, with the estimate file
// (step 2, when uploaded) and photos attached (DBL-0209). The invoice is made after the re-inspection
// (step 7, DBL-0269), so its copy is attached only when one already exists. Sent through the existing send-transactional-email function; each
// attempt is logged on the car and a sent email ticks "Re-inspection email sent to surveyor".
import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { getCachedSession } from '../../lib/session'
import {
  estimateDocument,
  getSurveyorEmailSuggestion,
  invoiceDocument,
  listEmailPhotos,
  listSurveyorEmails,
  sendReinspectionEmail,
  type EmailPhoto,
  type SurveyorEmailRow,
} from '../../lib/api/bodyshopSurveyorEmail'
import { extractGoogleDriveFileId } from '../../lib/api/bodyshopFloorRoleWorkLog'
import {
  attachmentName,
  badEmails,
  buildReinspectionEmail,
  checkAttachments,
  defaultPhotoPick,
  mb,
  REINSPECTION_MAX_BYTES,
  REINSPECTION_MAX_PHOTOS,
  splitEmails,
  type AttachmentPlan,
} from '../../lib/bodyshopSteps'
import { fmtDate, fmtDateTime } from './carFormat'
import type { CarDetail } from './useCarDetail'

type Flash = { ok: boolean; msg: string } | null

export function SurveyorEmail({ data, currentStep, onSaved }: { data: CarDetail; currentStep: number; onSaved: () => void }) {
  const c = data.card
  const invoice = invoiceDocument(data.documents)
  const estimate = estimateDocument(data.documents)
  const active = c.overall_status === 'active'
  const canSend = active && data.stepsInstalled && currentStep >= 6

  const [log, setLog] = useState<SurveyorEmailRow[] | null>(null)
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState('')
  const [toSource, setToSource] = useState<'surveyor_list' | 'last_used' | 'none' | null>(null)
  const [cc, setCc] = useState('')
  const [senderName, setSenderName] = useState('')
  const [senderPhone, setSenderPhone] = useState('')
  const [replyTo, setReplyTo] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<EmailPhoto[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [withEstimate, setWithEstimate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState<Flash>(null)

  useEffect(() => {
    let off = false
    if (!data.stepsInstalled) return
    void listSurveyorEmails(c.id).then((r) => { if (!off) setLog(r) }).catch(() => { if (!off) setLog([]) })
    return () => { off = true }
  }, [c.id, data.stepsInstalled, c.updated_at])

  const prepare = async () => {
    setOpen(true)
    setFlash(null)
    const [sugg, session, list] = await Promise.all([
      getSurveyorEmailSuggestion(c.id),
      getCachedSession(),
      listEmailPhotos(c, data.photos).catch(() => [] as EmailPhoto[]),
    ])
    if (!to) { setTo(sugg.email ?? ''); setToSource(sugg.source) }
    const user = session.data.session?.user
    setReplyTo(user?.email ?? null)
    if (!senderPhone) setSenderPhone(user?.phone ? `+${user.phone.replace(/^\+/, '')}` : '')
    if (user?.id && !senderName) {
      const { data: me } = await supabase.from('users').select('full_name').eq('id', user.id).maybeSingle()
      setSenderName((me as { full_name?: string | null } | null)?.full_name?.trim() || user.email?.split('@')[0] || '')
    }
    setPhotos(list)
    setPicked(defaultPhotoPick(list, REINSPECTION_MAX_BYTES - docBytes))
  }

  const reg = (c.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
  const estimateOn = Boolean(estimate && withEstimate)
  const docBytes = (invoice ? invoice.file_size_bytes ?? 2 * 1024 * 1024 : 0)
    + (estimate && withEstimate ? estimate.file_size_bytes ?? 2 * 1024 * 1024 : 0)
  const chosen = useMemo(() => (photos ?? []).filter((p) => picked.has(p.key)), [photos, picked])
  const plan: AttachmentPlan[] = useMemo(() => [
    ...(invoice ? [{ kind: 'invoice' as const, filename: attachmentName(reg, 'invoice', null, invoice.file_name, 'pdf'), bytes: invoice.file_size_bytes ?? null }] : []),
    ...(estimate && estimateOn ? [{ kind: 'estimate' as const, filename: attachmentName(reg, 'estimate', null, estimate.file_name || estimate.storage_path, 'pdf'), bytes: estimate.file_size_bytes ?? null }] : []),
    ...chosen.map((p, i) => ({ kind: 'photo' as const, filename: attachmentName(reg, p.when, i + 1, p.storagePath, 'jpg'), bytes: p.bytes })),
  ], [invoice, estimate, estimateOn, chosen, reg])
  const check = checkAttachments(plan)
  const toList = splitEmails(to)
  const ccList = splitEmails(cc)
  const bad = badEmails([...toList, ...ccList])
  const email = buildReinspectionEmail({
    regNumber: c.reg_number,
    jobCardNo: c.job_card_no,
    customerName: c.customer_name,
    insuranceCompany: c.insurance_company,
    claimNo: c.claim_intimation_no,
    surveyorName: c.surveyor_name,
    surveyDate: c.survey_date,
    invoiceNumber: data.settlement?.invoice_number ?? null,
    invoiceDate: data.settlement?.invoice_date ?? null,
    invoiceAmount: data.settlement?.invoice_amount ?? c.billed_amount ?? null,
    estimateAmount: c.estimated_amount ?? null,
    branch: c.branch,
    senderName,
    senderPhone,
    note,
  }, plan)
  const problems = [
    ...(toList.length === 0 ? ['Enter the surveyor’s email.'] : []),
    ...(bad.length ? [`Check these addresses: ${bad.join(', ')}`] : []),
    ...check.problems,
  ]

  const send = async () => {
    if (problems.length) return
    setBusy(true)
    setFlash(null)
    const invoiceDrive = invoice ? extractGoogleDriveFileId(invoice.drive_file_id) || extractGoogleDriveFileId(invoice.drive_url) : null
    const fileOf = (kind: 'invoice' | 'estimate') => plan.find((a) => a.kind === kind)?.filename ?? ''
    const photoPlans = plan.filter((a) => a.kind === 'photo')
    const r = await sendReinspectionEmail({
      cardId: c.id,
      to: toList,
      cc: ccList,
      replyTo,
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: [
        ...(invoice ? [{
          kind: 'invoice' as const, filename: fileOf('invoice'), storagePath: invoice.storage_path ?? '', bucket: invoice.storage_bucket ?? undefined,
          driveFileId: invoiceDrive, bytes: invoice.file_size_bytes ?? null,
        }] : []),
        ...(estimate && estimateOn ? [{
          kind: 'estimate' as const, filename: fileOf('estimate'), storagePath: estimate.storage_path ?? '', bucket: estimate.storage_bucket ?? undefined,
          driveFileId: extractGoogleDriveFileId(estimate.drive_file_id) || extractGoogleDriveFileId(estimate.drive_url),
          bytes: estimate.file_size_bytes ?? null,
        }] : []),
        ...chosen.map((p, i) => ({
          kind: 'photo' as const, filename: photoPlans[i].filename, storagePath: p.storagePath ?? '', bucket: p.bucket ?? undefined,
          driveFileId: p.driveFileId, bytes: p.bytes,
        })),
      ],
    })
    setBusy(false)
    if (r.ok) {
      setFlash({ ok: true, msg: `Email sent to ${toList.join(', ')}.` })
      setOpen(false)
      onSaved()
    } else {
      setFlash({ ok: false, msg: r.error })
    }
    void listSurveyorEmails(c.id).then(setLog).catch(() => undefined)
  }

  const last = log?.find((e) => e.status === 'sent') ?? null
  const lastFailed = log?.[0]?.status === 'failed' ? log[0] : null
  const toggle = (k: string) => setPicked((s) => {
    const n = new Set(s)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    return n
  })

  return (
    <div className="rtc-box" id="reinspection-email">
      <div className="rtc-row rtc-row--between rtc-wrap">
        <b className="rtc-boxtitle">Re-inspection email to the surveyor · Step 6</b>
        <span className="rtc-muted">Estimate and photos attached</span>
      </div>
      {!data.stepsInstalled ? (
        <p className="rtc-muted">Comes with the 9-step update.</p>
      ) : (
        <>
          {last ? (
            <p className="rtc-ok">
              ✓ Sent to {last.to_emails.join(', ')} on {fmtDateTime(last.created_at)}
              {' · '}{last.attachments.filter((a) => a.kind === 'photo').length} photos{last.attachments.some((a) => a.kind === 'invoice') ? ' + invoice' : ''}{last.attachments.some((a) => a.kind === 'estimate') ? ' + estimate' : ''}
            </p>
          ) : <p className="rtc-muted">Not sent yet.</p>}
          {lastFailed && <p className="rtc-late" role="alert">Last try failed ({fmtDate(lastFailed.created_at)}): {lastFailed.error}</p>}
          {!open && canSend && (
            <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" onClick={() => void prepare()}>
              {last ? 'Send again…' : 'Prepare the email…'}
            </button>
          )}
          {!canSend && active && <p className="rtc-muted">Opens once the car reaches step 6 (re-inspection).</p>}
          {open && (
            <div className="rtc-compose">
              <div className="rtc-formgrid">
                <label className="rtc-field">
                  To (surveyor)
                  <input className="rtc-in" type="email" multiple value={to} onChange={(e) => setTo(e.target.value)} placeholder="surveyor@example.com" />
                  <span className="rtc-hint">
                    {c.surveyor_name ? `${c.surveyor_name}${c.surveyor_contact ? ` · ${c.surveyor_contact}` : ''} · ` : ''}
                    {toSource === 'surveyor_list' ? 'from the surveyor list' : toSource === 'last_used' ? 'last address used for this surveyor' : 'not in the surveyor list: type it'}
                  </span>
                </label>
                <label className="rtc-field">
                  Copy to (optional)
                  <input className="rtc-in" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Separate with commas" />
                </label>
                <label className="rtc-field">
                  Your name
                  <input className="rtc-in" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
                </label>
                <label className="rtc-field">
                  Your phone (for the surveyor)
                  <input className="rtc-in" inputMode="tel" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} />
                </label>
              </div>
              <label className="rtc-field">
                Note (optional)
                <textarea className="rtc-in" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. The car is parked at Floor 2; please visit before Friday." />
              </label>

              {invoice && <p className="rtc-ok rtc-break">✓ Invoice copy attached: {invoice.file_name || 'invoice'}</p>}
              {estimate ? (
                <label className="rtc-row rtc-wrap">
                  <input type="checkbox" checked={withEstimate} onChange={(e) => setWithEstimate(e.target.checked)} />
                  <span className="rtc-break">Attach the estimate: {estimate.file_name || 'estimate'}</span>
                </label>
              ) : (
                <p className="rtc-muted">No estimate file on this car. Upload it in step 2 (Enter the estimate) to attach it here.</p>
              )}
              <div className="rtc-row rtc-row--between rtc-wrap">
                <b>Photos</b>
                <span className={check.bytes > REINSPECTION_MAX_BYTES ? 'rtc-late' : 'rtc-muted'}>
                  {check.photos} of {photos?.length ?? 0} chosen (max {REINSPECTION_MAX_PHOTOS}) · {invoice ? 'invoice + ' : ''}{estimateOn ? 'estimate + ' : ''}{mb(check.bytes)} of {mb(REINSPECTION_MAX_BYTES)}
                </span>
              </div>
              {photos == null ? <p className="rtc-muted">Loading photos…</p> : photos.length === 0 ? (
                <p className="rtc-late">No photos found for this car. Floor teams add after-repair photos in Floor Work.</p>
              ) : (
                <>
                  {!photos.some((p) => p.when === 'after') && (
                    <p className="rtc-muted">No after-repair photos you can see (Floor Work). Showing the photos taken at receiving.</p>
                  )}
                  <div className="rtc-photos rtc-pick" role="group" aria-label="Photos to attach">
                    {photos.map((p) => {
                      const on = picked.has(p.key)
                      return (
                        <label key={p.key} className={`rtc-photo rtc-pick__item${on ? ' rtc-pick__item--on' : ''}`}>
                          <input type="checkbox" checked={on} onChange={() => toggle(p.key)} aria-label={`${p.when === 'after' ? 'After repair' : 'At receiving'} photo ${p.label} ${fmtDate(p.takenAt)}`} />
                          {p.thumb ? <img src={p.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>Photo</span>}
                          <span className="rtc-photo__cap">{p.when === 'after' ? 'After' : 'Before'} {fmtDate(p.takenAt)}</span>
                        </label>
                      )
                    })}
                  </div>
                  <div className="rtc-row rtc-wrap">
                    <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setPicked(defaultPhotoPick(photos, REINSPECTION_MAX_BYTES - docBytes))}>Newest after-repair</button>
                    <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setPicked(new Set())}>Clear</button>
                  </div>
                </>
              )}

              <details className="rtc-preview">
                <summary>Preview: {email.subject}</summary>
                <pre className="rtc-prewrap">{email.text}</pre>
              </details>

              {problems.length > 0 && (
                <ul className="rts-list rtc-late" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
              )}
              <div className="rtc-row rtc-row--between rtc-wrap">
                <button type="button" className="rtc-btn" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
                <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy || problems.length > 0} onClick={() => void send()}>
                  {busy ? 'Sending…' : `Send email (${check.photos} photo${check.photos === 1 ? '' : 's'}${invoice ? ' + invoice' : ''}${estimateOn ? ' + estimate' : ''})`}
                </button>
              </div>
            </div>
          )}
          {flash && <p className={flash.ok ? 'rtc-ok' : 'rtc-late'} role={flash.ok ? 'status' : 'alert'}>{flash.msg}</p>}
          {log && log.length > 1 && (
            <details>
              <summary className="rtc-muted">All tries ({log.length})</summary>
              <ul className="rts-list">
                {log.map((e) => (
                  <li key={e.id}>{fmtDateTime(e.created_at)} · {e.status === 'sent' ? 'Sent' : 'Failed'} · {e.to_emails.join(', ')}{e.error ? ` · ${e.error}` : ''}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  )
}
