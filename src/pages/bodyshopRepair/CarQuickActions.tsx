// Checklist-row actions on the car screen: an upload item opens the file picker right there, a value item
// opens a small box on top of the page. Nothing navigates away. Saves go through the same helpers as the
// full forms further down (bodyshopCarEdits.ts), so the result is identical.
import { useEffect, useRef, useState } from 'react'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import {
  decideCardDocument,
  FLAG_DOC_KEYS,
  rejectedDocReason,
  saveApprovedAmount,
  sendToFloor,
  saveClaimIntimation,
  saveEstimate,
  saveJobCardAndKm,
  saveSurvey,
  uploadCardDocument,
  uploadIntakePhotos,
} from '../../lib/api/bodyshopCarEdits'
import { uploadInvoiceCopy } from '../../lib/api/bodyshopSurveyorEmail'
import { listBodyshopSurveyors, type BodyshopSurveyor } from '../../lib/api/settings'
import { CarDialog } from './CarDialog'
import { EDITS, UPLOADS, type EditKind } from './carQuickKeys'
import { fromIstInput, toIstInput } from './carFormat'

type Run = (key: string, fn: () => Promise<unknown>, okMsg: string) => void

const num = (v: string) => Number(v.replace(/[,₹\s]/g, ''))

export function QuickAction({ itemKey, card, docKeys, disabled, run }: { itemKey: string; card: RepairCard; docKeys: string[]; disabled: boolean; run: Run }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const up = UPLOADS[itemKey]
  const ed = EDITS[itemKey]
  if (itemKey === 'floor_team') {
    return (
      <span className="rtc-row">
        {(['Floor 2', 'Floor 3'] as const).map((fl) => (
          <button key={fl} type="button" className="rtc-btn rtc-btn--small" disabled={disabled}
            onClick={() => run(`floor:${fl}`, () => sendToFloor(card, fl, card.payment_type ?? null), `Sent to ${fl}. The floor incharge now assigns the team on the Floor page.`)}>
            Send to {fl}</button>
        ))}
      </span>
    )
  }
  if (up) {
    // A flag document whose file is in but not checked yet (customer upload, or uploaded before the system
    // allowed the tick): approve it here; the upload button stays for a better file.
    const flag = up.doc !== 'photos' && up.doc !== 'invoice' && (FLAG_DOC_KEYS as readonly string[]).includes(up.doc) ? up.doc as (typeof FLAG_DOC_KEYS)[number] : null
    const waiting = flag && docKeys.includes(flag) && !(card as unknown as Record<string, unknown>)[flag] && rejectedDocReason(card.doc_rejected_keys, flag) === undefined
    return (
      <>
        {waiting && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={disabled}
            onClick={() => run(`ok:${itemKey}`, () => decideCardDocument(card, flag, true), 'Approved.')}>Approve the file</button>
        )}
        <button type="button" className="rtc-btn rtc-btn--small" disabled={disabled} onClick={() => fileRef.current?.click()}>{waiting ? 'Upload again' : up.label}</button>
        <input ref={fileRef} type="file" accept={up.accept} multiple={up.multiple} hidden aria-label={up.label}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (!files.length) return
            run(`up:${itemKey}`, async () => {
              if (up.doc === 'photos') await uploadIntakePhotos(card, files)
              else if (up.doc === 'invoice') await uploadInvoiceCopy(card, files[0])
              else await uploadCardDocument(card, up.doc, files[0])
            }, up.doc === 'photos' ? `${files.length} car photo${files.length === 1 ? '' : 's'} added.` : up.ok)
          }} />
      </>
    )
  }
  if (!ed) return null
  return (
    <>
      <button type="button" className="rtc-btn rtc-btn--small" disabled={disabled} onClick={() => setOpen(true)}>{ed.label}</button>
      {open && <EditDialog kind={ed.kind} card={card} hasEstimateFile={docKeys.includes('doc_estimate')} run={run} onClose={() => setOpen(false)} />}
    </>
  )
}

function EditDialog({ kind, card, hasEstimateFile, run, onClose }: { kind: EditKind; card: RepairCard; hasEstimateFile: boolean; run: Run; onClose: () => void }) {
  // Estimate: the PDF or photo goes with the amount (the surveyor is sent it later); needed when none is on the car yet.
  const [estFile, setEstFile] = useState<File | null>(null)
  const [a, setA] = useState(() => {
    switch (kind) {
      case 'jobcard': return card.job_card_no ?? ''
      case 'estimate': return card.estimated_amount != null ? String(card.estimated_amount) : ''
      case 'claim': return card.claim_intimation_no ?? ''
      case 'survey_date': return card.survey_date ?? ''
      case 'surveyor': return card.surveyor_name ?? ''
      case 'approved_amount': return card.insurance_approved_amount != null ? String(card.insurance_approved_amount) : ''
    }
  })
  const [b, setB] = useState(() => (kind === 'surveyor' ? card.surveyor_contact ?? '' : kind === 'claim' ? toIstInput(card.claim_intimated_at) : ''))
  const [surveyors, setSurveyors] = useState<BodyshopSurveyor[]>([])
  useEffect(() => {
    if (kind !== 'surveyor') return
    let off = false
    void listBodyshopSurveyors().then((r) => { if (!off) setSurveyors(r.data ?? []) })
    return () => { off = true }
  }, [kind])

  // DBL-0300: the list surveyor's email; a different surveyor not in the list (or without an email) clears the old one
  const quickSurveyorEmail = () => {
    const hit = surveyors.find((x) => x.surveyor_name.trim().toLowerCase() === a.trim().toLowerCase())
    if (hit?.surveyor_email?.trim()) return hit.surveyor_email.trim()
    return a.trim().toLowerCase() === (card.surveyor_name ?? '').trim().toLowerCase() ? card.surveyor_email ?? '' : ''
  }
  const survey = (patch: { survey_date?: string | null; surveyor_name?: string; surveyor_contact?: string; surveyor_email?: string }) => saveSurvey(card, {
    survey_date: patch.survey_date !== undefined ? patch.survey_date : card.survey_date,
    surveyor_name: patch.surveyor_name ?? card.surveyor_name ?? '',
    surveyor_contact: patch.surveyor_contact ?? card.surveyor_contact ?? '',
    surveyor_email: patch.surveyor_email ?? card.surveyor_email ?? '',
    survey_status: card.survey_status === 'hold' || card.survey_status === 'approved' ? card.survey_status : '',
    survey_hold_reason: card.survey_hold_reason ?? '',
  })

  const spec: Record<EditKind, { title: string; ok: boolean; save: () => Promise<unknown>; msg: string }> = {
    jobcard: { title: 'Job card number', ok: a.trim().length >= 25, save: () => saveJobCardAndKm(card, { jobCardNo: a }), msg: 'Job card number saved.' },
    estimate: {
      title: 'Estimate',
      ok: num(a) > 0 && (hasEstimateFile || estFile != null),
      save: async () => {
        if (estFile) await uploadCardDocument(card, 'doc_estimate', estFile)
        await saveEstimate(card, num(a))
      },
      msg: estFile ? 'Estimate and its file saved.' : 'Estimate saved.',
    },
    claim: { title: 'Claim intimation', ok: a.trim().length > 0, save: () => saveClaimIntimation(card, a, b ? fromIstInput(b) : null), msg: 'Claim intimation saved.' },
    survey_date: { title: 'Survey date', ok: /^\d{4}-\d{2}-\d{2}$/.test(a), save: () => survey({ survey_date: a }), msg: 'Survey date saved.' },
    surveyor: { title: 'Surveyor', ok: a.trim().length > 0 && b.trim().length > 0, save: () => survey({ surveyor_name: a, surveyor_contact: b, surveyor_email: quickSurveyorEmail() }), msg: 'Surveyor saved.' },
    approved_amount: { title: 'Approved amount', ok: num(a) > 0, save: () => saveApprovedAmount(card, num(a)), msg: 'Approved amount saved.' },
  }
  const s = spec[kind]
  return (
    <CarDialog title={s.title} submitLabel="Save" submitDisabled={!s.ok} onClose={onClose}
      onSubmit={() => { run(`edit:${kind}`, s.save, s.msg); onClose() }}>
      {kind === 'jobcard' && (
        <label className="rtc-field">Job card no.
          <input className="rtc-in" value={a} onChange={(e) => setA(e.target.value)} placeholder="JC-MBTPLT-JP1-2627-001234" />
          <span className="rtc-muted">At least 25 characters. Saved on the Reception entry too.</span>
        </label>
      )}
      {(kind === 'estimate' || kind === 'approved_amount') && (
        <label className="rtc-field">Amount (₹)
          <input className="rtc-in" inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} />
        </label>
      )}
      {kind === 'estimate' && (
        <label className="rtc-field">Estimate file (PDF or photo){hasEstimateFile ? ' — optional, replaces the one on the car' : ''}
          <input className="rtc-in" type="file" accept="application/pdf,image/*"
            onChange={(e) => setEstFile(e.target.files?.[0] ?? null)} />
          <span className="rtc-muted">{hasEstimateFile ? 'An estimate file is already on the car.' : 'Needed: it is sent to the surveyor later.'}</span>
        </label>
      )}
      {kind === 'claim' && (
        <>
          <label className="rtc-field">Claim intimation no.<input className="rtc-in" value={a} onChange={(e) => setA(e.target.value)} /></label>
          <label className="rtc-field">Intimated at (optional)<input className="rtc-in" type="datetime-local" value={b} onChange={(e) => setB(e.target.value)} /></label>
        </>
      )}
      {kind === 'survey_date' && (
        <label className="rtc-field">Survey date<input className="rtc-in" type="date" value={a} onChange={(e) => setA(e.target.value)} /></label>
      )}
      {kind === 'surveyor' && (
        <>
          <label className="rtc-field">Surveyor name
            <input className="rtc-in" list="rtc-quick-surveyors" value={a} placeholder="Type to search"
              onChange={(e) => {
                setA(e.target.value)
                const hit = surveyors.find((x) => x.surveyor_name.trim().toLowerCase() === e.target.value.trim().toLowerCase())
                if (hit?.surveyor_contact_number) setB(hit.surveyor_contact_number)
              }} />
            <datalist id="rtc-quick-surveyors">
              {surveyors.map((x) => <option key={x.id} value={x.surveyor_name} label={x.surveyor_contact_number} />)}
            </datalist>
          </label>
          <label className="rtc-field">Surveyor phone<input className="rtc-in" inputMode="tel" value={b} onChange={(e) => setB(e.target.value)} /></label>
        </>
      )}
    </CarDialog>
  )
}
