// Lower sections of the car screen: photos, survey & parts, floor team, QC, money, messages, history.
// Read-only in phase 3; the edit forms stay in the classic view (money moves here in phase 4).
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { STAGE_LABELS } from '../../lib/api/bodyshopRepair'
import { applyDocRead, fileViewUrl, photoThumbUrls, requestDocRead, type CardDocumentRow } from '../../lib/api/bodyshopCarDetail'
import { sendReasonLabel } from '../../lib/api/bodyshopWhatsApp'
import { HOLD_REASONS, stepDef, type PaymentType } from '../../lib/bodyshopSteps'
import { fmtDate, fmtDateTime, inr, titleCase } from './carFormat'
import type { CarDetail } from './useCarDetail'
import { CarMoney } from './CarMoney'
import { SurveyorEmail } from './SurveyorEmail'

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

function OpenFile({ row, children }: { row: { storage_bucket: string | null; storage_path: string | null; drive_url: string | null }; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="rtc-linklike"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        const url = await fileViewUrl(row)
        setBusy(false)
        if (url) window.open(url, '_blank', 'noopener,noreferrer')
      }}
    >
      {busy ? 'Opening…' : children}
    </button>
  )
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
  classicHref,
  currentStep,
  onSaved,
}: {
  data: CarDetail
  paymentType: PaymentType | null
  classicHref: string
  currentStep: number
  onSaved: () => void
}) {
  const c = data.card
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  return (
    <>
      <PhotosSection data={data} />

      <section id="survey" className="rtc-card">
        <div className="rtc-card__head">
          <h2>Survey &amp; parts</h2>
          {!insurance && <span className="rtc-muted">{paymentType === 'cash' ? 'Cash' : 'FOC'} job: no survey</span>}
        </div>
        {insurance && (
          <div className="rtc-facts">
            <Fact label="Claim intimation no.">{c.claim_intimation_no || '—'}</Fact>
            <Fact label="Claim intimated at">{c.claim_intimated_at ? fmtDateTime(c.claim_intimated_at) : '—'}</Fact>
            <Fact label="Surveyor">{[c.surveyor_name, c.surveyor_contact].filter(Boolean).join(' · ') || '—'}</Fact>
            <Fact label="Survey date">{c.survey_date ? fmtDate(c.survey_date) : '—'}</Fact>
            <Fact label="Survey status">{titleCase(c.survey_status) || '—'}</Fact>
            <Fact label="Approved amount">{c.insurance_approved_amount != null ? inr(c.insurance_approved_amount) : '—'}</Fact>
            <Fact label="Approval copy">{c.doc_survey_approval ? 'Uploaded' : 'Not uploaded'}</Fact>
            <div className="rtc-fact">
              Customer told their share
              <b className={c.customer_told_share_at ? 'rtc-ok' : undefined}>
                {c.customer_told_share_at ? `✓ ${inr(c.customer_told_share_amount)} · ${fmtDate(c.customer_told_share_at)}` : 'Not yet'}
              </b>
            </div>
          </div>
        )}
        {c.approved_parts && (
          <div className="rtc-note rtc-prewrap">
            <b>Approved parts / work:</b> {c.approved_parts}
          </div>
        )}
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
        <div className="rtc-note rtc-note--warn">
          <b>Extra approvals:</b> {c.additional_approval ? titleCase(c.additional_approval) : 'none so far'}. Extra damage → extra estimate → surveyor told →
          approval uploaded. While waiting, put the car "On hold: insurance approval" so the floor's clock stops.
        </div>
      </section>

      <FloorSection data={data} classicHref={classicHref} />

      <section id="qc" className="rtc-card">
        <h2>Quality check &amp; re-inspection</h2>
        <div className="rtc-facts">
          <Fact label="QC status">{c.qc_status ? titleCase(c.qc_status) : 'Not done yet'}</Fact>
          <Fact label="QC checked by / at">{c.qc_checked_by || c.qc_passed_by ? `${c.qc_passed_by || c.qc_checked_by} · ${fmtDateTime(c.qc_passed_at || c.qc_checked_at)}` : '—'}</Fact>
          <Fact label="If QC failed: defect">{c.qc_defect_type ? titleCase(c.qc_defect_type) : c.qc_fail_reason || '—'}</Fact>
          {insurance && <Fact label="Re-inspection">{c.reinspection_status ? `${titleCase(c.reinspection_status)}${c.reinspection_type ? ` · ${titleCase(c.reinspection_type)}` : ''}` : 'Not done yet'}</Fact>}
          {insurance && <Fact label="Re-inspection by / at">{c.reinspection_by ? `${c.reinspection_by} · ${fmtDateTime(c.reinspection_at)}` : '—'}</Fact>}
        </div>
        <p className="rtc-muted">A failed QC sends the car back to the floor with the defect noted, and the rework time is counted for the floor team.</p>
        {insurance && <SurveyorEmail data={data} currentStep={currentStep} onSaved={onSaved} />}
      </section>

      <CarMoney
        key={`${c.updated_at}|${data.settlement?.updated_at ?? ''}|${data.shortReasons.map((r) => r.id).join(',')}|${data.checklistItems.length}`}
        data={data}
        paymentType={paymentType}
        currentStep={currentStep}
        onSaved={onSaved}
        classicHref={classicHref}
      />

      <MessagesSection data={data} paymentType={paymentType} />

      <HistorySection data={data} />
    </>
  )
}

function PhotosSection({ data }: { data: CarDetail }) {
  const [thumbs, setThumbs] = useState<Map<number, string>>(new Map())
  const [showAll, setShowAll] = useState(false)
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
          {photos.length} car photo{photos.length === 1 ? '' : 's'} at receiving (need {minPhotos}) · After photos are ticked in step 5 before QC
        </span>
      </div>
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

function FloorSection({ data, classicHref }: { data: CarDetail; classicHref: string }) {
  const f = data.floor
  const c = data.card
  const pendingParts = data.parts.filter((p) => String(p.status ?? '').toLowerCase() === 'ordered').length
  return (
    <section id="floor" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Floor team</h2>
        <div className="rtc-row">
          {['Floor 2', 'Floor 3'].map((fl) => (
            <span key={fl} className={`rtc-floor${(c.bodyshop_floor ?? '').toLowerCase() === fl.toLowerCase() ? ' rtc-floor--on' : ''}`}>
              {fl}{(c.bodyshop_floor ?? '').toLowerCase() === fl.toLowerCase() ? ' ✓' : ''}
            </span>
          ))}
        </div>
      </div>
      {!f ? (
        <p className="rtc-muted">No floor team assigned yet. <Link to={classicHref}>Assign in the classic view</Link>.</p>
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
}

const PLANNED: { type: string; text: string; when: string; insuranceOnly?: boolean; cashOnly?: boolean }[] = [
  { type: 'customer_received', text: 'Your car is received at our bodyshop. Job card no., your advisor and their number.', when: 'When the car is received' },
  { type: 'customer_estimate', text: 'Your estimate is ready: amount. Please approve to start work.', when: 'When the estimate is saved', cashOnly: true },
  { type: 'customer_approved', text: 'Insurance has approved your claim. Your expected share; work starts.', when: 'When step 4 is done', insuranceOnly: true },
  { type: 'customer_work_started', text: 'Repair work on your car has started. Expected delivery date.', when: 'When the floor starts work' },
  { type: 'customer_ready', text: 'Your car is ready. Contact your advisor for payment; bring the original RC.', when: 'At step 9' },
]

function MessagesSection({ data, paymentType }: { data: CarDetail; paymentType: PaymentType | null }) {
  const rows = data.alerts.filter((a) => a.recipients === 'customer')
  const queued = new Set(rows.map((a) => a.alert_type))
  const planned = PLANNED.filter((p) => !queued.has(p.type)
    && !(p.insuranceOnly && (paymentType === 'cash' || paymentType === 'foc'))
    && !(p.cashOnly && paymentType !== 'cash'))
  return (
    <section id="messages" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Customer messages (WhatsApp)</h2>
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
