// Lower sections of the car screen: photos, survey & parts, floor team, QC, money, messages, history.
// Every edit lives here now (the classic page is no longer needed for a car).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { STAGE_LABELS } from '../../lib/api/bodyshopRepair'
import { applyDocRead, fileViewUrl, photoThumbUrls, requestDocRead, type CardDocumentRow } from '../../lib/api/bodyshopCarDetail'
import { sendReasonLabel } from '../../lib/api/bodyshopWhatsApp'
import { HOLD_REASONS, stepDef, type PaymentType } from '../../lib/bodyshopSteps'
import { fmtDate, fmtDateTime, inr, titleCase } from './carFormat'
import type { CarDetail } from './useCarDetail'
import { CarMoney } from './CarMoney'
import { InvoiceMailBox } from './InvoiceMail'
import { SurveyorEmail } from './SurveyorEmail'
import { OpenFile } from './OpenFile'
import { decideExtraApproval, parseExtraApprovals, sendToFloor, uploadIntakePhotos, type BodyshopFloorName } from '../../lib/api/bodyshopCarEdits'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import { AiInvoiceBox } from './AiInvoice'
import { CarBasicsForm, CarDocsForm, CashLabourForm, ReinspectionForm } from './CarIntakeForms'
import { BodyshopSettlementPanel } from '../../components/BodyshopSettlementPanel'
import BodyshopDashboardFieldsPanel from '../../components/BodyshopDashboardFieldsPanel'
import { CarClaimsFact } from './CarClaimsFact'
import { CarSurveyForm } from './CarSurveyForm'

const DOC_LABEL: Record<string, string> = {
  claim_form: 'Claim form',
  doc_claim_form: 'Claim form',
  job_card: 'Job card',
  doc_job_card: 'Job card',
  doc_rc: 'RC (front)',
  doc_rc_back: 'RC (back)',
  doc_dl: 'Driving licence',
  doc_dl_back: 'Driving licence (back)',
  doc_insurance: 'Policy',
  doc_survey_approval: 'Approval copy',
  survey_approval: 'Approval copy',
  estimate: 'Estimate',
  doc_estimate: 'Estimate',
  do_copy: 'DO copy',
  doc_invoice: 'Invoice copy',
}

function docLabel(key: string): string {
  return DOC_LABEL[key] ?? titleCase(key.replace(/^doc_/, ''))
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="rtc-fact">{label}<b>{children}</b></div>
}

function statusTone(s: string | null): string {
  const v = String(s ?? '').toLowerCase()
  if (/done|complete|pass|received/.test(v)) return 'ok'
  if (/work|progress|start/.test(v)) return 'info'
  if (/pending|hold|wait|ordered/.test(v)) return 'warn'
  if (/fail|reject/.test(v)) return 'late'
  return ''
}

export function CarSections({
  data,
  paymentType,
  currentStep,
  onSaved,
  onChangePaymentType,
  isAdmin = false,
}: {
  data: CarDetail
  paymentType: PaymentType | null
  currentStep: number
  onSaved: () => void
  onChangePaymentType?: () => void
  /** admin: may bypass the customer's app approval of the approval copy */
  isAdmin?: boolean
}) {
  const c = data.card
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  return (
    <>
      <PhotosSection data={data} onSaved={onSaved} />

      <section id="intake" className="rtc-card">
        <h2>Job card, estimate &amp; documents</h2>
        <CarBasicsForm key={`b|${c.id}`} data={data} paymentType={paymentType} onSaved={onSaved} />
        <CarDocsForm key={`d|${c.id}`} data={data} paymentType={paymentType} onSaved={onSaved} />
      </section>

      <section id="survey" className="rtc-card">
        <div className="rtc-card__head">
          <h2>Survey &amp; parts</h2>
          {!insurance && (
            <span className="rtc-row">
              <span className="rtc-muted">{paymentType === 'cash' ? 'Cash' : 'FOC'} job: no survey</span>
              {onChangePaymentType && (
                <button type="button" className="rtc-btn rtc-btn--small" onClick={onChangePaymentType}>Change to insurance</button>
              )}
            </span>
          )}
        </div>
        {insurance && (
          <div className="rtc-facts">
            <Fact label="Claim intimation no.">{c.claim_intimation_no || '—'}</Fact>
            <CarClaimsFact cardId={c.id} claimNo={c.claim_intimation_no} />
            <Fact label="Claim intimated at">{c.claim_intimated_at ? fmtDateTime(c.claim_intimated_at) : '—'}</Fact>
            <div className="rtc-fact">
              Customer told their share
              <b className={c.customer_told_share_at ? 'rtc-ok' : undefined}>
                {c.customer_told_share_at ? `✓ ${inr(c.customer_told_share_amount)} · ${fmtDate(c.customer_told_share_at)}` : 'Not yet'}
              </b>
            </div>
          </div>
        )}
        {insurance && <CarSurveyForm key={`s|${c.id}`} data={data} onSaved={onSaved} isAdmin={isAdmin} />}
        {insurance && <ApprovalReading data={data} onSaved={onSaved} />}
        {data.parts.length > 0 ? (
          <div className="rtc-tablewrap">
            <table className="rtc-table">
              <thead>
                <tr><th scope="col">Part no.</th><th scope="col">Part</th><th scope="col">Qty</th><th scope="col">Ordered</th><th scope="col">Part arrived?</th></tr>
              </thead>
              <tbody>
                {data.parts.map((p) => {
                  const st = String(p.status ?? '').toLowerCase()
                  return (
                    <tr key={p.id}>
                      <td>{p.part_number || '—'}</td>
                      <td>{p.part_description || '—'}{p.remarks ? <span className="rtc-muted"> · {p.remarks}</span> : null}</td>
                      <td>{p.quantity ?? '—'}</td>
                      <td>{p.ordered_at ? fmtDate(p.ordered_at) : '—'}</td>
                      <td>
                        {st === 'received' ? <span className="rtc-ok">Yes{p.received_at ? ` · ${fmtDate(p.received_at)}` : ''}</span>
                          : st === 'cancelled' ? 'Cancelled'
                          : <span className="rtc-warn">Ordered{p.eta_date ? ` · due ${fmtDate(p.eta_date)}` : ''}</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rtc-muted">No parts ordered for this car.</p>
        )}
        <ExtraApprovals key={`x|${c.id}`} card={c} onSaved={onSaved} />
      </section>

      <FloorSection data={data} paymentType={paymentType} onSaved={onSaved} />

      <section id="qc" className="rtc-card">
        <h2>Quality check &amp; re-inspection</h2>
        <div className="rtc-facts">
          <Fact label="QC status">{c.qc_status ? titleCase(c.qc_status) : 'Not done yet'}</Fact>
          <Fact label="QC checked by / at">{c.qc_checked_by || c.qc_passed_by ? `${c.qc_passed_by || c.qc_checked_by} · ${fmtDateTime(c.qc_passed_at || c.qc_checked_at)}` : '—'}</Fact>
          <Fact label="If QC failed: defect">{c.qc_defect_type ? titleCase(c.qc_defect_type) : c.qc_fail_reason || '—'}</Fact>
          {insurance && <Fact label="Re-inspection">{c.reinspection_status ? `${titleCase(c.reinspection_status)}${c.reinspection_type ? ` · ${titleCase(c.reinspection_type)}` : ''}` : 'Not done yet'}</Fact>}
          {insurance && <Fact label="Re-inspection by / at">{c.reinspection_by ? `${c.reinspection_by} · ${fmtDateTime(c.reinspection_at)}` : '—'}</Fact>}
          {insurance && <Fact label="Parts entry done">{c.reinspection_parts_entry_done ? 'Yes' : 'No'}</Fact>}
          <Fact label="Final labour amount from customer">{c.final_labour_customer_amount != null ? inr(c.final_labour_customer_amount) : '—'}</Fact>
          <Fact label="Final labour amount from insurance">{c.final_labour_insurance_amount != null ? inr(c.final_labour_insurance_amount) : insurance && c.reinspection_final_labour_amount != null ? inr(c.reinspection_final_labour_amount) : '—'}</Fact>
        </div>
        <p className="rtc-muted">A failed QC sends the car back to the floor with the defect noted, and the rework time is counted for the floor team.</p>
        {insurance && <SurveyorEmail data={data} currentStep={currentStep} onSaved={onSaved} />}
        {insurance && <ReinspectionForm key={`r|${c.id}`} card={c} onSaved={onSaved} />}
      </section>

      {currentStep === 7 && c.overall_status === 'active' && paymentType === 'cash' && (
        <section className="rtc-card"><CashLabourForm key={`l|${c.id}`} card={c} onSaved={onSaved} /></section>
      )}
      <AiInvoiceBox key={`ai|${c.id}`} card={c} currentStep={currentStep} onSaved={onSaved} />

      <CarMoney
        key={`${c.updated_at}|${data.settlement?.updated_at ?? ''}|${data.shortReasons.map((r) => r.id).join(',')}|${data.checklistItems.length}`}
        data={data}
        paymentType={paymentType}
        currentStep={currentStep}
        onSaved={onSaved}
      />

      {insurance && <InvoiceMailBox data={data} onSaved={onSaved} />}

      <PaymentsSection data={data} paymentType={paymentType} currentStep={currentStep} onSaved={onSaved} />

      <MoreDetailsSection data={data} onSaved={onSaved} />

      <MessagesSection data={data} paymentType={paymentType} />

      <HistorySection data={data} />
    </>
  )
}

function PhotosSection({ data, onSaved }: { data: CarDetail; onSaved: () => void }) {
  const [thumbs, setThumbs] = useState<Map<number, string>>(new Map())
  const [showAll, setShowAll] = useState(false)
  const [upBusy, setUpBusy] = useState(false)
  const [upMsg, setUpMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const addPhotos = async (files: File[]) => {
    if (!files.length) return
    setUpBusy(true)
    setUpMsg(null)
    try {
      const n = await uploadIntakePhotos(data.card, files)
      setUpMsg({ ok: true, text: `${n} photo${n === 1 ? '' : 's'} added.` })
      onSaved()
    } catch (e) {
      setUpMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not upload.' })
      onSaved()
    } finally {
      setUpBusy(false)
    }
  }
  const photos = data.photos
  const docs = useMemo(() => {
    const seen = new Set<string>()
    return data.documents.filter((d: CardDocumentRow) => (seen.has(d.doc_key) ? false : (seen.add(d.doc_key), true)))
  }, [data.documents])
  useEffect(() => {
    let off = false
    void photoThumbUrls(photos.slice(0, 60)).then((m) => { if (!off) setThumbs(m) })
    return () => { off = true }
  }, [photos])
  const minPhotos = data.config?.min_receive_photos ?? 8
  const shown = showAll ? photos : photos.slice(0, 12)
  return (
    <section id="photos" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Photos &amp; documents</h2>
        <span className="rtc-muted">
          {photos.length} car photo{photos.length === 1 ? '' : 's'} (need {minPhotos}, or an approved AI estimate) · After photos are ticked in step 5 before QC
        </span>
      </div>
      {data.card.overall_status === 'active' && (
        <div className="rtc-row" id="add-photos">
          <button type="button" className="rtc-btn rtc-btn--small" disabled={upBusy} onClick={() => photoInput.current?.click()}>
            {upBusy ? 'Uploading…' : '+ Add car photos'}
          </button>
          <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void addPhotos(files)
          }} />
          {upMsg && <span className={upMsg.ok ? 'rtc-ok' : 'rtc-late'} role={upMsg.ok ? 'status' : 'alert'}>{upMsg.text}</span>}
        </div>
      )}
      {photos.length === 0 ? (
        <p className="rtc-muted">No car photos yet.</p>
      ) : (
        <div className="rtc-photos">
          {shown.map((p) => {
            const url = thumbs.get(p.id)
            return (
              <button key={p.id} type="button" className="rtc-photo" onClick={() => void fileViewUrl(p).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}
                aria-label={`Open photo ${p.file_name ?? ''} taken ${fmtDateTime(p.uploaded_at)}`}>
                {url ? <img src={url} alt="" loading="lazy" /> : <span>{p.drive_url ? 'Open in Drive' : 'Photo'}</span>}
                <span className="rtc-photo__cap">{fmtDate(p.uploaded_at)}</span>
              </button>
            )
          })}
        </div>
      )}
      {photos.length > 12 && (
        <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer photos' : `Show all ${photos.length} photos`}
        </button>
      )}
      {docs.length > 0 && (
        <div className="rtc-docs">
          {docs.map((d) => (
            <span key={d.id} className="rtc-doc">
              <b>{docLabel(d.doc_key)}</b>
              <span className="rtc-muted">{fmtDate(d.uploaded_at)}</span>
              <OpenFile row={d}>View</OpenFile>
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

/** Classic "Send to Floor 2 / Floor 3": puts the car on the Floor page. */
export function FloorPicker({ card, paymentType, onSaved }: { card: RepairCard; paymentType: PaymentType | null; onSaved: () => void }) {
  const [busy, setBusy] = useState(false)
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null)
  const cur = (card.bodyshop_floor ?? '').trim()
  const active = card.overall_status === 'active'
  const send = async (fl: BodyshopFloorName) => {
    setBusy(true)
    setM(null)
    try {
      await sendToFloor(card, fl, paymentType)
      setM({ ok: true, text: `Sent to ${fl}. The floor incharge now sees it on the Floor page.` })
      onSaved()
    } catch (e) {
      setM({ ok: false, text: e instanceof Error ? e.message : 'Could not send to the floor.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rtc-row" id="floor-pick">
      {(['Floor 2', 'Floor 3'] as const).map((fl) => {
        const on = cur.toLowerCase() === fl.toLowerCase()
        return active && !on ? (
          <button key={fl} type="button" className="rtc-btn rtc-btn--small" disabled={busy} onClick={() => void send(fl)}>
            {busy ? 'Saving…' : cur ? `Move to ${fl}` : `Send to ${fl}`}
          </button>
        ) : (
          <span key={fl} className={`rtc-floor${on ? ' rtc-floor--on' : ''}`}>{fl}{on ? ' ✓' : ''}</span>
        )
      })}
      {m && <span className={m.ok ? 'rtc-ok' : 'rtc-late'} role={m.ok ? 'status' : 'alert'}>{m.text}</span>}
    </div>
  )
}

function FloorSection({ data, paymentType, onSaved }: { data: CarDetail; paymentType: PaymentType | null; onSaved: () => void }) {
  const f = data.floor
  const c = data.card
  const pendingParts = data.parts.filter((p) => String(p.status ?? '').toLowerCase() === 'ordered').length
  return (
    <section id="floor" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Floor team</h2>
        <FloorPicker card={c} paymentType={paymentType} onSaved={onSaved} />
      </div>
      {!f ? (
        <p className="rtc-muted">
          {c.bodyshop_floor
            ? <>No floor team assigned yet. <Link to={`/bodyshop-floor/car/${c.id}`}>Assign the team on the Floor page</Link>.</>
            : 'Send the car to Floor 2 or Floor 3 (above) once the survey is approved; then the floor incharge assigns the team.'}
        </p>
      ) : (
        <>
          <div className="rtc-tablewrap">
            <table className="rtc-table">
              <thead><tr><th scope="col">Role</th><th scope="col">Person</th><th scope="col">Status</th><th scope="col">Started</th><th scope="col">Finished</th></tr></thead>
              <tbody>
                {f.roles.filter((r) => r.name || r.status).map((r) => {
                  const status = r.key === 'parts_incharge' && pendingParts > 0 && !/done|complete/i.test(r.status ?? '')
                    ? `${pendingParts} part${pendingParts === 1 ? '' : 's'} pending`
                    : titleCase(r.status) || 'Waiting'
                  return (
                    <tr key={r.key}>
                      <th scope="row">{r.label}</th>
                      <td>{r.name || '—'}</td>
                      <td><span className={`rtc-tone rtc-tone--${statusTone(status)}`}>{status}</span>{r.remark ? <span className="rtc-muted"> · {r.remark}</span> : null}</td>
                      <td>{r.inAt ? fmtDateTime(r.inAt) : '—'}</td>
                      <td>{r.outAt ? fmtDateTime(r.outAt) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="rtc-muted">
            Assigned {fmtDateTime(f.assignedAt)}
            {f.completedAt ? ` · Floor work finished ${fmtDateTime(f.completedAt)}` : ''}
            {f.reopenCount > 0 ? ` · Reopened ${f.reopenCount}×${f.lastReopenReason ? ` (last: ${f.lastReopenReason})` : ''}` : ''}
          </p>
        </>
      )}
    </section>
  )
}

const ALERT_TEXT: Record<string, string> = {
  promised_changed: 'Promised delivery changed',
  moved_back: 'Moved back a step',
  on_hold: 'Put on hold',
  hold_cleared: 'Hold ended',
  overdue: 'Overdue alert',
  extra_damage: 'Extra damage reported',
  data_problem: 'Data problem',
  customer_received: 'Car received',
  customer_estimate: 'Estimate ready',
  customer_approved: 'Insurance approved',
  customer_work_started: 'Repair started',
  customer_ready: 'Car ready',
  customer_estimate_started: 'Estimate being made',
  customer_insurer_informed: 'Insurance company informed',
  customer_survey: 'Survey and approval',
  customer_reinspection: 'Repair done, re-inspection',
  customer_invoice_started: 'Repair done, invoice being made',
  customer_invoice_done: 'Invoice done, waiting for DO',
  customer_do_received: 'DO received, collect your car',
  customer_delivered: 'Car delivered',
}

const PLANNED: { type: string; text: string; when: string; insuranceOnly?: boolean; cashOnly?: boolean; notInsurance?: boolean }[] = [
  { type: 'customer_received', text: 'Your car is received at our bodyshop. Job card no., your advisor and their number.', when: 'When the car is received' },
  { type: 'customer_estimate_started', text: 'Your car has been checked; the estimate is being made.', when: 'At step 2' },
  { type: 'customer_estimate', text: 'Your estimate is ready: amount. Please approve to start work.', when: 'When the estimate is saved', cashOnly: true },
  { type: 'customer_insurer_informed', text: 'Your insurance company has been told about the claim; waiting for the surveyor.', when: 'At step 3', insuranceOnly: true },
  { type: 'customer_survey', text: 'Survey and insurance approval are in progress.', when: 'At step 4', insuranceOnly: true },
  { type: 'customer_approved', text: 'Insurance has approved your claim. Your expected share; work starts.', when: 'When step 4 is done', insuranceOnly: true },
  { type: 'customer_work_started', text: 'Repair work on your car has started. Expected delivery date.', when: 'When the floor starts work' },
  { type: 'customer_reinspection', text: 'Repair is done; the insurance surveyor will re-inspect the car, then the invoice is made.', when: 'At step 6', insuranceOnly: true },
  { type: 'customer_invoice_started', text: 'Repair is done; the invoice is being made.', when: 'At step 7' },
  { type: 'customer_invoice_done', text: 'Invoice done (amount). Now waiting for the DO from your insurance company.', when: 'At step 8', insuranceOnly: true },
  { type: 'customer_do_received', text: 'DO received. Your share to pay; you can collect your car, bring the original RC.', when: 'At step 9', insuranceOnly: true },
  { type: 'customer_ready', text: 'Your car is ready. Contact your advisor for payment; bring the original RC.', when: 'At step 9', notInsurance: true },
  { type: 'customer_delivered', text: 'Your car has been delivered. Thank you.', when: 'When staff mark it delivered' },
]

function MessagesSection({ data, paymentType }: { data: CarDetail; paymentType: PaymentType | null }) {
  const rows = data.alerts.filter((a) => a.recipients === 'customer')
  const queued = new Set(rows.map((a) => a.alert_type))
  const planned = PLANNED.filter((p) => !queued.has(p.type)
    && !(p.insuranceOnly && (paymentType === 'cash' || paymentType === 'foc'))
    && !(p.cashOnly && paymentType !== 'cash')
    && !(p.notInsurance && paymentType !== 'cash' && paymentType !== 'foc'))
  return (
    <section id="messages" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Customer messages (app + WhatsApp)</h2>
        <span className="rtc-muted">Sent automatically, once per car</span>
      </div>
      <div className="rtc-tablewrap">
        <table className="rtc-table">
          <thead><tr><th scope="col">When</th><th scope="col">Message</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td>{fmtDateTime(a.sent_at ?? a.created_at)}</td>
                <td>{ALERT_TEXT[a.alert_type] ?? titleCase(a.alert_type)}{a.step ? ` · step ${a.step}` : ''}</td>
                <td className={a.status === 'sent' ? 'rtc-ok' : a.status === 'failed' ? 'rtc-late' : a.status === 'skipped' ? 'rtc-muted' : undefined}>
                  {a.status === 'pending' ? 'Waiting to send'
                    : a.status === 'sent' ? 'Sent'
                    : `${a.status === 'failed' ? 'Failed' : 'Not sent'}${a.error ? `: ${sendReasonLabel(a.error.split('; ')[0])}` : ''}`}
                </td>
              </tr>
            ))}
            {planned.map((p) => (
              <tr key={p.type}>
                <td>—</td>
                <td>{p.text}</td>
                <td className="rtc-muted">{p.when}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rtc-muted">Messages go out from the workshop’s WhatsApp number when “Send bodyshop WhatsApps” is on in Settings.</p>
    </section>
  )
}

/** Approval copy read by the computer (phase 7). Nothing changes on the card until someone presses Use. */
function ApprovalReading({ data, onSaved }: { data: CarDetail; onSaved: () => void }) {
  const c = data.card
  const read = data.docReads.find((d) => d.doc_key === 'doc_survey_approval') ?? null
  const hasDoc = Boolean(c.doc_survey_approval) || data.documents.some((d) => d.doc_key === 'doc_survey_approval')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  if (!hasDoc && !read) return null

  const run = async (key: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(key)
    setMsg(null)
    try {
      const r = await fn()
      if (!r.ok) throw new Error(r.error ?? 'Could not save.')
      setMsg({ ok: true, text: done })
      onSaved()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setBusy(null)
    }
  }
  const readAgain = (
    <button type="button" className="rtc-btn rtc-btn--small" disabled={busy !== null}
      onClick={() => void run('read', () => requestDocRead(c.id), 'Reading the approval copy. Check back in a minute.')}>
      {read ? 'Read again' : 'Read the approval copy'}
    </button>
  )
  const r = read?.status === 'done' ? read.result : null
  const lines = r?.lines ?? []
  const amount = r?.approved_amount ?? null
  const partsCount = lines.filter((l) => l.kind === 'part').length
  const applied = new Set(read?.applied_fields ?? [])

  return (
    <div className="rtc-read" aria-live="polite">
      <div className="rtc-read__head">
        <b>Read from the approval copy</b>
        {read?.status === 'done' && read.read_at && <span className="rtc-muted">{fmtDateTime(read.read_at)}</span>}
      </div>
      {!read && <p className="rtc-muted">Not read yet.</p>}
      {(read?.status === 'queued' || read?.status === 'reading') && (
        <p className="rtc-muted">Reading… this takes about a minute. <button type="button" className="rtc-linklike" onClick={onSaved}>Refresh</button></p>
      )}
      {read?.status === 'failed' && <p className="rtc-late">Could not read it: {read.error || 'unknown error'}</p>}
      {r && (
        <>
          {(r.checks?.claim_matches === false || r.checks?.reg_matches === false) && (
            <p className="rtc-late" role="alert">
              {r.checks?.claim_matches === false ? `Claim no. on the copy (${r.claim_no}) differs from the card. ` : ''}
              {r.checks?.reg_matches === false ? `Registration on the copy (${r.reg_number}) differs from the card.` : ''}
              {' '}Check that this is the right document.
            </p>
          )}
          <div className="rtc-facts">
            <Fact label="Approved amount">{amount != null ? inr(amount) : 'Not found'}</Fact>
            <Fact label="Insurer">{r.insurer || '—'}</Fact>
            <Fact label="Claim no. on copy">{r.claim_no || '—'}</Fact>
            <Fact label="Depreciation · excess">{[r.depreciation_amount, r.excess_amount].map((v) => (v != null ? inr(v) : '—')).join(' · ')}</Fact>
          </div>
          {lines.length > 0 && (
            <div className="rtc-tablewrap">
              <table className="rtc-table">
                <thead><tr><th scope="col">Approved line</th><th scope="col">Work</th><th scope="col">Amount</th></tr></thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={`${i}-${l.description}`}>
                      <td>{l.description}</td>
                      <td>{titleCase(l.action ?? l.kind)}</td>
                      <td>{l.amount != null ? inr(l.amount) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {r.notes && <p className="rtc-muted">{r.notes}</p>}
          <p className="rtc-muted">Read by computer: check it against the copy before using it.</p>
        </>
      )}
      <div className="rtc-row">
        {r && amount != null && amount > 0 && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary"
            disabled={busy !== null || (applied.has('approved_amount') && Number(c.insurance_approved_amount) === amount)}
            onClick={() => void run('amt', () => applyDocRead(read!.id, ['approved_amount']), 'Approved amount saved.')}>
            Use amount {inr(amount)}
          </button>
        )}
        {r && partsCount > 0 && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy !== null || applied.has('approved_parts')}
            onClick={() => void run('parts', () => applyDocRead(read!.id, ['approved_parts']), 'Approved parts list saved.')}>
            Use parts list ({partsCount})
          </button>
        )}
        {read?.status !== 'queued' && read?.status !== 'reading' && readAgain}
      </div>
      {msg && <p className={msg.ok ? 'rtc-ok' : 'rtc-late'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </div>
  )
}

type HistoryRow = { at: string; what: string; by: string; how: string }

const SOURCE_TEXT: Record<string, string> = {
  app: 'App', web: 'Web', automation: 'Automatic', system: 'System', migration: 'Set up',
  reconcile: 'Automatic', direct_update: 'Web', baseline: 'Set up', migration_close_stale: 'Set up',
}

function HistorySection({ data }: { data: CarDetail }) {
  const [showOld, setShowOld] = useState(false)
  const rows = useMemo(() => {
    const name = (id: string | null) => (id ? data.userNames.get(id) || 'Staff' : '—')
    const out: HistoryRow[] = []
    for (const m of data.moves) {
      const to = stepDef(m.to_step)?.name ?? ''
      const what = m.direction === 'initial'
        ? `Started on step ${m.to_step} · ${to}`
        : m.direction === 'back'
          ? `Moved back to step ${m.to_step} · ${to}${m.reason ? ` · Reason: ${m.reason}` : ''}`
          : `Step ${m.to_step} started · ${to}`
      out.push({ at: m.created_at, what, by: name(m.actor), how: SOURCE_TEXT[m.source] ?? titleCase(m.source) })
    }
    for (const p of data.promisedChanges) {
      out.push({ at: p.changed_at, what: `Promised delivery ${p.old_at ? `${fmtDate(p.old_at)} → ` : 'set to '}${fmtDateTime(p.new_at)}${p.reason ? ` · ${p.reason}` : ''}`, by: name(p.changed_by), how: 'Web' })
    }
    for (const h of data.holds) {
      const label = HOLD_REASONS.find((x) => x.value === h.reason_code)?.label ?? titleCase(h.reason_code)
      out.push({ at: h.started_at, what: `On hold: ${label}`, by: name(h.actor), how: '—' })
      if (h.ended_at) out.push({ at: h.ended_at, what: `Hold ended: ${label}`, by: '—', how: '—' })
    }
    if (data.card.customer_told_share_at) {
      out.push({ at: data.card.customer_told_share_at, what: `Customer told share ${inr(data.card.customer_told_share_amount)}`, by: name(data.card.customer_told_share_by ?? null), how: 'Web' })
    }
    if (data.card.received_at || data.card.created_at) {
      out.push({ at: data.card.received_at ?? data.card.created_at, what: `Car received · ${data.photos.length} photos`, by: data.card.created_by || '—', how: '—' })
    }
    if (showOld) {
      for (const h of data.stageHistory) {
        out.push({
          at: h.created_at,
          what: `Old stage ${h.from_stage ?? '—'} → ${h.to_stage} · ${STAGE_LABELS[h.to_stage] ?? ''}${h.reason ? ` · ${h.reason}` : ''}`,
          by: name(h.actor),
          how: SOURCE_TEXT[h.source] ?? titleCase(h.source),
        })
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at))
  }, [data, showOld])
  return (
    <section id="history" className="rtc-card">
      <div className="rtc-card__head">
        <h2>History</h2>
        {data.stageHistory.length > 0 && (
          <label className="rtc-row rtc-muted">
            <input type="checkbox" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} /> Show old 18-stage changes
          </label>
        )}
      </div>
      <div className="rtc-tablewrap">
        <table className="rtc-table">
          <thead><tr><th scope="col">When</th><th scope="col">What happened</th><th scope="col">By</th><th scope="col">How</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}><td>{fmtDateTime(r.at)}</td><td>{r.what}</td><td>{r.by}</td><td>{r.how}</td></tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={4} className="rtc-muted">Nothing recorded yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function PanelFlash({ m }: { m: { ok: boolean; text: string } | null }) {
  if (!m) return null
  return <p className={m.ok ? 'rtc-ok' : 'rtc-late'} role={m.ok ? 'status' : 'alert'}>{m.text}</p>
}

/** Payments received (insurer DO payment, customer payment, refunds): the existing settlement panel. */
function PaymentsSection({ data, paymentType, currentStep, onSaved }: { data: CarDetail; paymentType: PaymentType | null; currentStep: number; onSaved: () => void }) {
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null)
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  const open = currentStep >= 7 || !data.stepsInstalled || data.card.overall_status !== 'active'
  const toast = (text: string, ok = true) => setM({ ok, text })
  // Each panel reports the card once when it opens. Reloading the whole car for that (twice, one per panel)
  // made the car screen slow; reload only when the card really changed then (e.g. invoice synced from DMS),
  // and always after a save.
  const opened = useRef(new Set<string>())
  const sameCard = JSON.stringify(data.card)
  const onCardChange = (panel: string) => (next: RepairCard) => {
    const key = `${panel}|${data.card.updated_at}`
    if (!opened.current.has(key)) {
      opened.current.add(key)
      if (JSON.stringify(next) === sameCard) return
    }
    onSaved()
  }
  return (
    <section id="payments" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Payments received</h2>
        <span className="rtc-muted">{insurance ? 'Insurer (DO) payment and customer payment' : 'Customer payment'}</span>
      </div>
      {!open ? (
        <p className="rtc-muted">Opens at step 7, once the invoice is made.</p>
      ) : (
        <>
          <PanelFlash m={m} />
          {insurance && <BodyshopSettlementPanel key={`do|${data.card.updated_at}`} card={data.card} variant="do_payment" toast={toast} onCardChange={onCardChange('do')} />}
          <BodyshopSettlementPanel key={`cu|${data.card.updated_at}`} card={data.card} variant="customer_payment" toast={toast} onCardChange={onCardChange('cu')} />
        </>
      )}
    </section>
  )
}

/** Damage size, panels, standard hours, parts ordered and the other 360° dashboard inputs. */
function MoreDetailsSection({ data, onSaved }: { data: CarDetail; onSaved: () => void }) {
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null)
  return (
    <section id="details" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Parts ordered &amp; more details</h2>
        <span className="rtc-muted">Damage size, panels, standard hours, parts per car</span>
      </div>
      <PanelFlash m={m} />
      <BodyshopDashboardFieldsPanel card={data.card} notify={(text, ok = true) => setM({ ok, text })} onSaved={() => onSaved()} />
    </section>
  )
}

/** Extra approvals asked by the floor: approval photo + approve / reject per part (classic Survey tab). */
function ExtraApprovals({ card, onSaved }: { card: RepairCard; onSaved: () => void }) {
  const x = parseExtraApprovals(card.additional_approval)
  const active = card.overall_status === 'active'
  const [busy, setBusy] = useState<string | null>(null)
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [photoFor, setPhotoFor] = useState<number | null>(null)
  const go = async (k: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(k)
    setM(null)
    try {
      await fn()
      setM({ ok: true, text: ok })
      onSaved()
    } catch (e) {
      setM({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setBusy(null)
    }
  }
  const open = (f: { bucket: string | null; path: string }) => void fileViewUrl({ storage_bucket: f.bucket, storage_path: f.path, drive_url: null }).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))
  if (!x.parts.length && !x.text) {
    return (
      <div className="rtc-note rtc-note--warn" id="extra-approvals">
        <b>Extra approvals:</b> none so far. Extra damage → extra estimate → surveyor told → approval uploaded. While waiting, put the car
        "On hold: insurance approval" so the floor's clock stops.
      </div>
    )
  }
  return (
    <div className="rtc-box rtc-box--warn" id="extra-approvals">
      <b>Extra approvals</b>
      {x.text && <p className="rtc-prewrap">{x.text}</p>}
      {x.parts.length > 0 && (
        <div className="rtc-tablewrap">
          <table className="rtc-table">
            <thead><tr><th scope="col">Part</th><th scope="col">Why</th><th scope="col">Approval photo</th><th scope="col">Decision</th></tr></thead>
            <tbody>
              {x.parts.map((p) => (
                <tr key={p.index}>
                  <td>{[p.part_no, p.part_description].filter(Boolean).join(' · ') || `Part ${p.index + 1}`}
                    {p.image && <> · <button type="button" className="rtc-linklike" onClick={() => open(p.image!)}>photo</button></>}</td>
                  <td>{p.reason || '—'}</td>
                  <td>
                    {p.photo ? <button type="button" className="rtc-linklike" onClick={() => open(p.photo!)}>View</button> : <span className="rtc-muted">None</span>}
                    {active && p.status === 'pending' && (
                      <> · <button type="button" className="rtc-linklike" disabled={busy !== null} onClick={() => { setPhotoFor(p.index); fileRef.current?.click() }}>
                        {busy === `ph${p.index}` ? 'Uploading…' : p.photo ? 'Replace' : 'Upload'}</button></>
                    )}
                  </td>
                  <td>
                    {p.status === 'pending' ? (
                      active ? (
                        <div className="rtc-row">
                          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy !== null || !p.photo} title={p.photo ? undefined : 'Upload the approval photo first'}
                            onClick={() => void go(`d${p.index}`, () => decideExtraApproval(card, p.index, { status: 'approved' }), 'Approved.')}>Approve</button>
                          <button type="button" className="rtc-btn rtc-btn--small" disabled={busy !== null}
                            onClick={() => void go(`d${p.index}`, () => decideExtraApproval(card, p.index, { status: 'rejected' }), 'Rejected.')}>Reject</button>
                        </div>
                      ) : <span className="rtc-warn">Waiting</span>
                    ) : (
                      <span className={p.status === 'approved' ? 'rtc-ok' : 'rtc-late'}>
                        {p.status === 'approved' ? 'Approved' : 'Rejected'}{p.decided_at ? ` · ${fmtDate(p.decided_at)}` : ''}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        const i = photoFor
        setPhotoFor(null)
        if (f && i != null) void go(`ph${i}`, () => decideExtraApproval(card, i, { photo: f }), 'Approval photo uploaded.')
      }} />
      {m && <span className={m.ok ? 'rtc-ok' : 'rtc-late'} role={m.ok ? 'status' : 'alert'}>{m.text}</span>}
      <p className="rtc-muted">While waiting, put the car "On hold: insurance approval" so the floor's clock stops.</p>
    </div>
  )
}
