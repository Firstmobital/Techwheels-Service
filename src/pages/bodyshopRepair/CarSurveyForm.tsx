// Step 4 on the car screen: survey date, surveyor, approval copy (customer app approval), approved amount
// and approved parts. Replaces the classic page's Survey tab; saves the same columns the same way.
import { useEffect, useRef, useState } from 'react'
import {
  bypassCustomerSurveyApproval,
  parseApprovedParts,
  resendSurveyApproval,
  saveApprovedAmount,
  saveApprovedParts,
  saveSurvey,
  uploadCardDocument,
  SavedButNotFinished,
} from '../../lib/api/bodyshopCarEdits'
import { useDraft } from './useDraft'
import { CarDialog } from './CarDialog'
import { fileViewUrl } from '../../lib/api/bodyshopCarDetail'
import { listBodyshopSurveyors, type BodyshopSurveyor } from '../../lib/api/settings'
import { getSurveyorEmailSuggestion } from '../../lib/api/bodyshopSurveyorEmail'
import { fmtDateTime, inr } from './carFormat'
import type { CarDetail } from './useCarDetail'

type Msg = { ok: boolean; text: string } | null

function amountText(n: number | null | undefined): string {
  return n == null ? '' : String(n)
}

export function CarSurveyForm({ data, onSaved, isAdmin = false }: { data: CarDetail; onSaved: () => void; isAdmin?: boolean }) {
  const c = data.card
  const active = c.overall_status === 'active'
  const [surveyors, setSurveyors] = useState<BodyshopSurveyor[]>([])
  useEffect(() => {
    let off = false
    void listBodyshopSurveyors().then((r) => { if (!off) setSurveyors(r.data ?? []) })
    return () => { off = true }
  }, [])

  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<Record<string, Msg>>({})
  const say = (k: string, m: Msg) => setMsg((x) => ({ ...x, [k]: m }))
  const run = async (k: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(k)
    say(k, null)
    try {
      await fn()
      say(k, { ok: true, text: ok })
      onSaved()
    } catch (e) {
      say(k, { ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
      if (e instanceof SavedButNotFinished) onSaved()
    } finally {
      setBusy(null)
    }
  }

  // survey
  const [date, setDate] = useDraft(c.survey_date ?? '')
  const [name, setName] = useDraft(c.surveyor_name ?? '')
  const [phone, setPhone] = useDraft(c.surveyor_contact ?? '')
  const [email, setEmail] = useDraft(c.surveyor_email ?? '')
  // DBL-0300: the email last filled from the surveyor list (a pick, a typed name or the suggestion), so a later
  // pick of a surveyor without an email clears it instead of keeping the previous surveyor's address
  const [filledEmail, setFilledEmail] = useState<string | null>(null)
  const [emailNote, setEmailNote] = useState<string | null>(null)
  const [status, setStatus] = useDraft<'hold' | 'approved' | ''>(c.survey_status === 'hold' || c.survey_status === 'approved' ? c.survey_status : '')
  const [holdNote, setHoldNote] = useDraft(c.survey_hold_reason ?? '')
  const surveyChanged = date !== (c.survey_date ?? '') || name !== (c.surveyor_name ?? '') || phone !== (c.surveyor_contact ?? '')
    || email !== (c.surveyor_email ?? '')
    || status !== (c.survey_status === 'hold' || c.survey_status === 'approved' ? c.survey_status : '') || holdNote !== (c.survey_hold_reason ?? '')
  // fill the email from a surveyor list row; a row without an email clears only an email we filled earlier
  const fillEmail = (hit: BodyshopSurveyor) => {
    const e = hit.surveyor_email?.trim() ?? ''
    if (e) {
      setEmail(e)
      setFilledEmail(e)
      setEmailNote(null)
    } else if (filledEmail !== null && email === filledEmail) {
      setEmail('')
      setFilledEmail(null)
      setEmailNote(null)
    }
  }
  const pickName = (v: string) => {
    setName(v)
    const hit = surveyors.find((s) => s.surveyor_name.trim().toLowerCase() === v.trim().toLowerCase())
    if (hit?.surveyor_contact_number) setPhone(hit.surveyor_contact_number)
    if (hit) fillEmail(hit)
  }

  // DBL-0300: no email saved on the car yet, but a surveyor is: suggest one from the surveyor list or the last mail
  const savedEmail = c.surveyor_email ?? ''
  const hasSurveyor = !!(c.surveyor_name?.trim() || c.surveyor_contact?.trim())
  const [sugg, setSugg] = useState<{ email: string; note: string } | null>(null)
  useEffect(() => {
    if (!active || savedEmail.trim() || !hasSurveyor) return
    let off = false
    void getSurveyorEmailSuggestion(c.id).then((s) => {
      if (off || !s.email || (s.source !== 'surveyor_list' && s.source !== 'last_used')) return
      setSugg({
        email: s.email,
        note: s.source === 'surveyor_list'
          ? 'From the surveyor list. Save to keep it on this car.'
          : 'Last address used for this surveyor. Save to keep it on this car.',
      })
    })
    return () => { off = true }
  }, [active, c.id, savedEmail, hasSurveyor])
  // put the suggestion in the box once, and only if the box is still empty and the surveyor in the form is still the
  // saved one (the suggestion is for the saved surveyor; a pick made while it loaded must not get the old address)
  if (sugg) {
    setSugg(null)
    if (!email.trim() && name.trim() === (c.surveyor_name ?? '').trim() && phone.trim() === (c.surveyor_contact ?? '').trim()) {
      setEmail(sugg.email)
      setFilledEmail(sugg.email)
      setEmailNote(sugg.note)
    }
  }

  // left over from when the car was a cash job ("CASH JOB", "cash work", "N/A")
  const looksPlaceholder = (v: string | null | undefined) => /\bcash\b|^\s*n\/?a\s*$/i.test(String(v ?? ''))
  const placeholderSurveyor = (looksPlaceholder(c.surveyor_name) || looksPlaceholder(c.surveyor_contact))
    && name === (c.surveyor_name ?? '') && phone === (c.surveyor_contact ?? '')

  // approval copy
  const fileRef = useRef<HTMLInputElement>(null)
  const approvalDoc = data.documents.find((d) => d.doc_key === 'doc_survey_approval') ?? null
  const custStatus = String(c.customer_survey_approval_status ?? '').toLowerCase() || (approvalDoc ? 'pending' : '')
  // DBL-0235: an admin approved it on the customer's behalf
  const bypassed = custStatus === 'approved' && !!c.customer_survey_bypassed_at
  const [bypassOpen, setBypassOpen] = useState(false)
  const [bypassWhy, setBypassWhy] = useState('')

  // amount + parts
  const [amount, setAmount] = useDraft(amountText(c.insurance_approved_amount))
  const saved = parseApprovedParts(c.approved_parts)
  const [lines, setLines] = useDraft(saved.parts.length
    ? saved.parts.map((p) => ({ part_no: p.part_no, part_description: p.part_description }))
    : saved.text
      ? saved.text.split('\n').map((t) => t.trim()).filter(Boolean).map((t) => ({ part_no: '', part_description: t }))
      : [{ part_no: '', part_description: '' }])
  const [editParts, setEditParts] = useState(false)

  const dis = !active || busy !== null
  const amountN = Number(amount.replace(/[,₹\s]/g, ''))

  return (
    <div id="survey-form" className="rtc-box">
      <b className="rtc-boxtitle">Survey &amp; approval</b>

      <div className="rtc-formgrid">
        <label className="rtc-field" id="sf-date">
          Survey date
          <input className="rtc-in" type="date" value={date} disabled={dis} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="rtc-field" id="sf-surveyor">
          Surveyor name
          <input className="rtc-in" value={name} disabled={dis} onChange={(e) => pickName(e.target.value)} placeholder="Type the name or pick below" />
          {surveyors.length > 0 && (
            <select className="rtc-in" aria-label="Pick a surveyor from the list" value="" disabled={dis}
              onChange={(e) => {
                const hit = surveyors.find((s) => String(s.id) === e.target.value)
                if (hit) { setName(hit.surveyor_name); setPhone(hit.surveyor_contact_number ?? ''); fillEmail(hit) }
              }}>
              <option value="">Pick from the surveyor list…</option>
              {surveyors.map((s) => <option key={s.id} value={String(s.id)}>{s.surveyor_name}{s.surveyor_contact_number ? ` · ${s.surveyor_contact_number}` : ''}{s.surveyor_email ? ` · ${s.surveyor_email}` : ''}</option>)}
            </select>
          )}
        </label>
        <label className="rtc-field">
          Surveyor phone
          <input className="rtc-in" inputMode="tel" value={phone} disabled={dis} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="rtc-field" id="sf-surveyor-email">
          Surveyor email
          <input className="rtc-in" type="email" value={email} disabled={dis} placeholder="surveyor@example.com"
            onChange={(e) => { setEmail(e.target.value); setEmailNote(null) }} />
          {emailNote && email && email === filledEmail && <span className="rtc-hint">{emailNote}</span>}
        </label>
        <label className="rtc-field">
          Survey status
          <select className="rtc-in" value={status} disabled={dis} onChange={(e) => setStatus(e.target.value as 'hold' | 'approved' | '')}>
            <option value="">Not decided</option>
            <option value="approved">Approved</option>
            <option value="hold">Hold</option>
          </select>
        </label>
        {status === 'hold' && (
          <label className="rtc-field">
            Hold remark
            <input className="rtc-in" value={holdNote} disabled={dis} onChange={(e) => setHoldNote(e.target.value)} placeholder="Why the survey is on hold" />
          </label>
        )}
      </div>
      {active && placeholderSurveyor && (
        <div className="rtc-row">
          <span className="rtc-warn">The surveyor says "{c.surveyor_name || c.surveyor_contact}" but this is an insurance job. Enter the real surveyor.</span>
          <button type="button" className="rtc-btn rtc-btn--small" disabled={dis} onClick={() => { setName(''); setPhone(''); setEmail(''); setEmailNote(null) }}>Clear surveyor</button>
        </div>
      )}
      {active && (
        <div className="rtc-row">
          <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={dis || !surveyChanged}
            onClick={() => void run('survey', () => saveSurvey(c, { survey_date: date || null, surveyor_name: name, surveyor_contact: phone, surveyor_email: email, survey_status: status, survey_hold_reason: holdNote }), 'Survey details saved.')}>
            {busy === 'survey' ? 'Saving…' : 'Save survey details'}
          </button>
          <Feedback m={msg.survey} />
        </div>
      )}

      <div className="rtc-box" id="sf-approval">
        <b>Approval copy</b>
        <div className="rtc-row">
          <span>{approvalDoc ? (approvalDoc.file_name || 'Uploaded') : 'Not uploaded yet. Upload the insurer / surveyor approval (photo or PDF).'}</span>
          {approvalDoc && (
            <button type="button" className="rtc-btn rtc-btn--small" onClick={() => void fileViewUrl(approvalDoc).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>
          )}
          {active && (
            <button type="button" className="rtc-btn rtc-btn--small" disabled={dis} onClick={() => fileRef.current?.click()}>
              {busy === 'upload' ? 'Uploading…' : approvalDoc ? 'Replace' : 'Upload the approval copy'}
            </button>
          )}
          <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void run('upload', () => uploadCardDocument(c, 'doc_survey_approval', f), 'Approval copy uploaded and sent to the customer app for approval.')
            }} />
        </div>
        {(approvalDoc || custStatus) && (
          <div className="rtc-row">
            <span>Customer app:</span>
            <b className={custStatus === 'approved' ? 'rtc-ok' : custStatus === 'rejected' ? 'rtc-late' : 'rtc-warn'}>
              {bypassed ? `Bypassed by admin${c.customer_survey_bypassed_by_name ? ` (${c.customer_survey_bypassed_by_name})` : ''}`
                : custStatus === 'approved' ? 'Approved by customer' : custStatus === 'rejected' ? 'Rejected by customer' : 'Waiting for the customer to approve'}
            </b>
            {c.customer_survey_decided_at && <span className="rtc-muted">{fmtDateTime(c.customer_survey_decided_at)}</span>}
            {active && approvalDoc && custStatus !== 'pending' && (
              <button type="button" className="rtc-btn rtc-btn--small" disabled={dis}
                onClick={() => void run('upload', () => resendSurveyApproval(c), 'Sent to the customer app again.')}>Send to customer again</button>
            )}
            {active && isAdmin && approvalDoc && custStatus !== 'approved' && (
              <button type="button" className="rtc-btn rtc-btn--small" disabled={dis}
                onClick={() => { setBypassWhy(''); setBypassOpen(true) }}>Bypass customer approval (admin)</button>
            )}
          </div>
        )}
        {custStatus === 'rejected' && c.customer_survey_rejection_reason && <p className="rtc-late">Customer's remark: {c.customer_survey_rejection_reason}</p>}
        {bypassed && c.customer_survey_bypass_reason && <p className="rtc-muted">Bypass reason: {c.customer_survey_bypass_reason}</p>}
        <p className="rtc-muted">"Approval copy uploaded" ticks itself once the customer approves it in the customer app{isAdmin ? ', or when an admin bypasses the customer approval' : ''}.</p>
        <Feedback m={msg.upload} />
        {bypassOpen && (
          <CarDialog
            title="Bypass customer approval"
            submitLabel="Bypass and mark approved"
            danger
            submitDisabled={bypassWhy.trim().length < 5}
            busy={busy === 'bypass'}
            onClose={() => setBypassOpen(false)}
            onSubmit={() => void run('bypass', async () => {
              await bypassCustomerSurveyApproval(c, bypassWhy)
              setBypassOpen(false)
            }, 'Customer approval bypassed. The approval copy is now marked approved.')}
          >
            <p>Use this only when the customer cannot approve in the customer app. The approval copy is marked approved and the car can go to the floor. Your name and reason are saved.</p>
            <label className="rtc-field">
              Why are you bypassing it? <span className="rtc-muted">(for example: customer approved on the phone)</span>
              <textarea className="rtc-in" rows={3} value={bypassWhy} onChange={(e) => setBypassWhy(e.target.value)} />
            </label>
            <Feedback m={msg.bypass} />
          </CarDialog>
        )}
        {!bypassOpen && <Feedback m={msg.bypass} />}
      </div>

      <div className="rtc-row" id="sf-amount">
        <label className="rtc-field">
          Approved amount (₹)
          <input className="rtc-in" inputMode="decimal" value={amount} disabled={dis} onChange={(e) => setAmount(e.target.value)} />
        </label>
        {active && (
          <button type="button" className="rtc-btn rtc-btn--primary" disabled={dis || !(amountN > 0) || amountN === Number(c.insurance_approved_amount)}
            onClick={() => void run('amount', () => saveApprovedAmount(c, amountN), 'Approved amount saved.')}>
            {busy === 'amount' ? 'Saving…' : 'Save amount'}
          </button>
        )}
        {c.insurance_approved_amount != null && <span className="rtc-muted">Saved: {inr(c.insurance_approved_amount)}</span>}
        <Feedback m={msg.amount} />
      </div>

      <div className="rtc-box" id="sf-parts">
        <div className="rtc-row rtc-row--between">
          <b>Approved parts</b>
          {active && !editParts && (
            <button type="button" className="rtc-btn rtc-btn--small" disabled={dis} onClick={() => setEditParts(true)}>
              {saved.parts.length || saved.text ? 'Change the list' : 'Enter the approved parts'}
            </button>
          )}
        </div>
        {!editParts && (saved.parts.length ? (
          <ul className="rtc-text">
            {saved.parts.map((p, i) => <li key={`${i}-${p.part_no}`}>{p.part_no} · {p.part_description}</li>)}
          </ul>
        ) : saved.text ? <p className="rtc-prewrap">{saved.text}</p> : <p className="rtc-muted">Not entered yet. You can also use "Use parts list" after the approval copy is read.</p>)}
        {editParts && (
          <>
            {lines.map((l, i) => (
              <div key={i} className="rtc-row">
                <input className="rtc-in" style={{ maxWidth: 180 }} aria-label={`Part no. ${i + 1}`} placeholder="Part no." value={l.part_no}
                  onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, part_no: e.target.value } : y)))} />
                <input className="rtc-in" style={{ flex: 1, minWidth: 200 }} aria-label={`Description ${i + 1}`} placeholder="Description" value={l.part_description}
                  onChange={(e) => setLines((x) => x.map((y, j) => (j === i ? { ...y, part_description: e.target.value } : y)))} />
                <button type="button" className="rtc-btn rtc-btn--small" aria-label={`Remove part ${i + 1}`} disabled={lines.length === 1}
                  onClick={() => setLines((x) => x.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
            <div className="rtc-row">
              <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setLines((x) => [...x, { part_no: '', part_description: '' }])}>+ Add a part</button>
              <button type="button" className="rtc-btn rtc-btn--primary" disabled={dis}
                onClick={() => void run('parts', async () => { await saveApprovedParts(c, lines); setEditParts(false) }, 'Approved parts saved.')}>
                {busy === 'parts' ? 'Saving…' : 'Save parts list'}
              </button>
              <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setEditParts(false)}>Cancel</button>
            </div>
          </>
        )}
        <Feedback m={msg.parts} />
      </div>
    </div>
  )
}

function Feedback({ m }: { m: Msg | undefined }) {
  if (!m) return null
  return <span className={m.ok ? 'rtc-ok' : 'rtc-late'} role={m.ok ? 'status' : 'alert'}>{m.text}</span>
}
