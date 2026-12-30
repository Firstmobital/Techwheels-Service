// Steps 1–3 and 6 edits on the car screen: job card no., estimate, claim intimation, documents
// (upload, advisor check) and the re-inspection record. Replaces the classic page's SA / Approval / QC-RI tabs.
import { useEffect, useRef, useState } from 'react'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import {
  approveEstimate,
  decideCardDocument,
  rejectedDocReason,
  saveClaimIntimation,
  saveEstimate,
  getReceptionKm,
  saveCustomerDetails,
  SavedButNotFinished,
  saveJobCardAndKm,
  saveReinspection,
  saveFinalLabour,
  uploadCardDocument,
  type CustomerDetails,
  type EditableDocKey,
  type FlagDocKey,
  type ReinspectionBy,
} from '../../lib/api/bodyshopCarEdits'
import { fileViewUrl, type CardDocumentRow } from '../../lib/api/bodyshopCarDetail'
import { buildTwoSidedMergedPrintHtml, type TwoSidedPrintSide } from '../../lib/print/twoSidedMergedPrintHtml'
import type { PaymentType } from '../../lib/bodyshopSteps'
import { fmtDateTime, fromIstInput, inr, toIstInput } from './carFormat'
import type { CarDetail } from './useCarDetail'
import { useDraft } from './useDraft'
import { listActiveInsuranceCompanies, type InsuranceCompanyOption } from '../../lib/bodyshopInsurerIdentity'
import { stage5DocKeys } from '../../lib/bodyshopStageBlock'
import { ClaimIntimationBox } from './ClaimIntimation'
import { TmiIntimationBox } from './TmiIntimation'
import { ReinspectionPhotos } from './ReinspectionPhotos'

type Msg = { ok: boolean; text: string } | null

function useRunner(onSaved: () => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<Record<string, Msg>>({})
  const run = async (k: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(k)
    setMsg((x) => ({ ...x, [k]: null }))
    try {
      await fn()
      setMsg((x) => ({ ...x, [k]: { ok: true, text: ok } }))
      onSaved()
      return true
    } catch (e) {
      setMsg((x) => ({ ...x, [k]: { ok: false, text: e instanceof Error ? e.message : 'Could not save.' } }))
      if (e instanceof SavedButNotFinished) onSaved()
      return false
    } finally {
      setBusy(null)
    }
  }
  return { busy, msg, run }
}

function Feedback({ m }: { m: Msg | undefined }) {
  if (!m) return null
  return <span className={m.ok ? 'rtc-ok' : 'rtc-late'} role={m.ok ? 'status' : 'alert'}>{m.text}</span>
}

const num = (v: string) => Number(v.replace(/[,₹\s]/g, ''))

/** Job card no., estimate and claim intimation. */
export function CarBasicsForm({ data, paymentType, onSaved }: { data: CarDetail; paymentType: PaymentType | null; onSaved: () => void }) {
  const c = data.card
  const active = c.overall_status === 'active'
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  // DBL-0275: insurance details are needed before the floor (cars past the documents stage are not asked)
  const need = insurance && (c.operational_stage ?? 0) <= 5 && !c.pre_billing_stages_waived_at
  const star = need ? <span className="rtc-late"> *<span className="rtc-sr"> (required)</span></span> : null
  const { busy, msg, run } = useRunner(onSaved)
  const [jc, setJc] = useDraft(c.job_card_no ?? '')
  const [km, setKm] = useState('')
  const [kmSaved, setKmSaved] = useState<string>('')
  useEffect(() => {
    let off = false
    void getReceptionKm(c.reception_entry_id).then((v) => {
      if (off) return
      setKm(v == null ? '' : String(v))
      setKmSaved(v == null ? '' : String(v))
    })
    return () => { off = true }
  }, [c.reception_entry_id])
  const [insurers, setInsurers] = useState<InsuranceCompanyOption[]>([])
  useEffect(() => {
    if (!insurance) return
    let off = false
    void listActiveInsuranceCompanies().then((r) => { if (!off) setInsurers(r) }).catch(() => undefined)
    return () => { off = true }
  }, [insurance])
  const jcChanged = jc.trim().toUpperCase() !== (c.job_card_no ?? '').toUpperCase()
  const kmChanged = km.trim() !== kmSaved
  const custSaved: CustomerDetails = {
    customer_name: c.customer_name ?? '',
    customer_phone: c.customer_phone ?? '',
    insurance_company: c.insurance_company ?? '',
    insurance_policy_no: c.insurance_policy_no ?? '',
    insurance_valid_date: (c.insurance_valid_date ?? '').slice(0, 10),
    insurance_type: c.insurance_type ?? '',
  }
  const [cust, setCust] = useDraft(custSaved)
  const [est, setEst] = useDraft(c.estimated_amount != null ? String(c.estimated_amount) : '')
  const [claim, setClaim] = useDraft(c.claim_intimation_no ?? '')
  const [claimAt, setClaimAt] = useDraft(toIstInput(c.claim_intimated_at))
  const estFile = useRef<HTMLInputElement>(null)
  const estimateDoc = data.documents.find((d) => d.doc_key === 'doc_estimate') ?? null
  const dis = !active || busy !== null
  const approvedBy = String(c.estimation_approved_by ?? '').trim()

  return (
    <div className="rtc-box" id="basics">
      <b className="rtc-boxtitle">Job card, customer, estimate &amp; claim</b>
      <div className="rtc-row" id="bf-jobcard">
        <label className="rtc-field">
          Job card no.
          <input className="rtc-in" value={jc} disabled={dis} onChange={(e) => setJc(e.target.value)} />
        </label>
        {c.reception_entry_id != null && (
          <label className="rtc-field">
            KM reading
            <input className="rtc-in" inputMode="numeric" value={km} disabled={dis} onChange={(e) => setKm(e.target.value)} />
          </label>
        )}
        {active && (
          <button type="button" className="rtc-btn rtc-btn--primary" disabled={dis || (!jcChanged && !kmChanged) || (kmChanged && km.trim() === '')}
            title={kmChanged && km.trim() === '' ? 'The KM reading cannot be emptied' : undefined}
            onClick={() => void run('jc', async () => {
              await saveJobCardAndKm(c, {
                ...(jcChanged ? { jobCardNo: jc } : {}),
                ...(kmChanged ? { km: num(km) } : {}),
              })
              if (kmChanged) setKmSaved(km.trim())
            }, 'Saved.')}>{busy === 'jc' ? 'Saving…' : 'Save'}</button>
        )}
        <Feedback m={msg.jc} />
      </div>

      <div className="rtc-formgrid" id="bf-customer">
        <div className="rtc-field">Customer<b>{c.customer_name || '—'}{c.customer_phone ? ` · ${c.customer_phone}` : ''}</b>
          <span className="rtc-muted">From Reception; change it there.</span></div>
        {insurance && (
          <>
            <label className="rtc-field"><span>Insurance company{star}</span>
              <select className="rtc-in" aria-required={need || undefined} value={cust.insurance_company} disabled={dis} onChange={(e) => setCust((x) => ({ ...x, insurance_company: e.target.value }))}>
                <option value="">Select insurance company</option>
                {custSaved.insurance_company && !insurers.some((i) => i.display_name === custSaved.insurance_company) && (
                  <option value={custSaved.insurance_company}>{custSaved.insurance_company} (old name)</option>
                )}
                {insurers.map((i) => <option key={i.id} value={i.display_name}>{i.display_name}</option>)}
              </select>
            </label>
            <label className="rtc-field"><span>Policy type{star}</span>
              <select className="rtc-in" aria-required={need || undefined} value={cust.insurance_type} disabled={dis}
                onChange={(e) => setCust((x) => ({ ...x, insurance_type: e.target.value as CustomerDetails['insurance_type'] }))}>
                <option value="">{need ? 'Select policy type' : 'Not set'}</option>
                <option value="TMI">TMI</option>
                <option value="Non-TMI">Non-TMI</option>
              </select>
            </label>
            <label className="rtc-field"><span>Policy no.{star}</span><input className="rtc-in" aria-required={need || undefined} value={cust.insurance_policy_no} disabled={dis} onChange={(e) => setCust((x) => ({ ...x, insurance_policy_no: e.target.value }))} /></label>
            <label className="rtc-field"><span>Policy valid till{star}</span><input className="rtc-in" aria-required={need || undefined} type="date" value={cust.insurance_valid_date} disabled={dis} onChange={(e) => setCust((x) => ({ ...x, insurance_valid_date: e.target.value }))} /></label>
          </>
        )}
      </div>
      {active && insurance && (
        <div className="rtc-row">
          <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={dis || JSON.stringify(cust) === JSON.stringify(custSaved)}
            onClick={() => void run('cust', () => saveCustomerDetails(c, cust), 'Insurance details saved.')}>{busy === 'cust' ? 'Saving…' : 'Save insurance details'}</button>
          <Feedback m={msg.cust} />
        </div>
      )}

      <div className="rtc-row" id="bf-estimate">
        <label className="rtc-field">
          Estimate amount (₹)
          <input className="rtc-in" inputMode="decimal" value={est} disabled={dis} onChange={(e) => setEst(e.target.value)} />
        </label>
        {active && (
          <button type="button" className="rtc-btn rtc-btn--primary" disabled={dis || !(num(est) > 0) || num(est) === Number(c.estimated_amount)}
            onClick={() => void run('est', () => saveEstimate(c, num(est)), 'Estimate saved.')}>{busy === 'est' ? 'Saving…' : 'Save estimate'}</button>
        )}
        <span className="rtc-muted">
          Estimate file: {estimateDoc ? (
            <button type="button" className="rtc-linklike" onClick={() => void fileViewUrl(estimateDoc).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>
          ) : 'not uploaded'}
        </span>
        {active && (
          <button type="button" className="rtc-btn rtc-btn--small" disabled={dis} onClick={() => estFile.current?.click()}>
            {busy === 'estdoc' ? 'Uploading…' : estimateDoc ? 'Replace file' : 'Upload estimate'}
          </button>
        )}
        <input ref={estFile} type="file" accept="image/*,application/pdf" hidden onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void run('estdoc', () => uploadCardDocument(c, 'doc_estimate', f), 'Estimate file uploaded.')
        }} />
        <Feedback m={msg.est ?? msg.estdoc} />
      </div>
      {Number(c.estimated_amount ?? 0) > 0 && !estimateDoc && (
        <p className="rtc-warn" id="bf-estimate-file">Upload the estimate file (PDF or photo) too: it is sent to the surveyor later.</p>
      )}
      <div className="rtc-row" id="bf-estimate-ok">
        <span className="rtc-muted">
          Estimate approved: {approvedBy ? <b className="rtc-ok">✓ {approvedBy}</b> : 'not yet'}
          {c.estimated_amount != null ? ` · Saved estimate ${inr(c.estimated_amount)}` : ''}
          {' · '}Customer OK: {c.customer_approved ? <b className="rtc-ok">given</b> : 'not yet (in the customer app)'}
        </span>
        {active && !approvedBy && Number(c.estimated_amount ?? 0) > 0 && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={dis}
            onClick={() => void run('estok', () => approveEstimate(c), 'Estimate approved.')}>{busy === 'estok' ? 'Saving…' : 'Approve estimate'}</button>
        )}
        <Feedback m={msg.estok} />
      </div>

      {insurance && (
        <div className="rtc-row" id="bf-claim">
          <label className="rtc-field">
            Claim intimation no.
            <input className="rtc-in" value={claim} disabled={dis} onChange={(e) => setClaim(e.target.value)} />
          </label>
          <label className="rtc-field">
            Claim intimated at
            <input className="rtc-in" type="datetime-local" value={claimAt} disabled={dis} onChange={(e) => setClaimAt(e.target.value)} />
          </label>
          {active && (
            <button type="button" className="rtc-btn rtc-btn--primary"
              disabled={dis || !claim.trim() || (claim.trim() === (c.claim_intimation_no ?? '') && claimAt === toIstInput(c.claim_intimated_at))}
              onClick={() => void run('claim', () => saveClaimIntimation(c, claim, claimAt ? fromIstInput(claimAt) : null), 'Claim intimation saved.')}>
              {busy === 'claim' ? 'Saving…' : 'Save claim'}
            </button>
          )}
          <Feedback m={msg.claim} />
        </div>
      )}
      {insurance && <ClaimIntimationBox card={c} onSaved={onSaved} />}
      {insurance && <TmiIntimationBox card={c} onSaved={onSaved} />}
    </div>
  )
}

const DOCS: { key: FlagDocKey; label: string; need?: 'insurance' | 'firm'; required?: boolean }[] = [
  { key: 'doc_claim_form', label: 'Claim form', need: 'insurance', required: true },
  { key: 'doc_rc', label: 'RC (front)', required: true },
  { key: 'doc_rc_back', label: 'RC (back)' },
  { key: 'doc_dl', label: 'Driving licence (front)', need: 'insurance', required: true },
  { key: 'doc_dl_back', label: 'Driving licence (back)', need: 'insurance' },
  { key: 'doc_insurance', label: 'Policy', need: 'insurance', required: true },
  { key: 'doc_aadhaar', label: 'Aadhaar (front)' },
  { key: 'doc_aadhaar_back', label: 'Aadhaar (back)' },
  { key: 'doc_pan', label: 'PAN' },
  { key: 'doc_kyc', label: 'KYC', need: 'firm' },
  { key: 'doc_gst', label: 'GST certificate', need: 'firm' },
  { key: 'doc_company_pan', label: 'Company PAN', need: 'firm' },
  { key: 'doc_bank_detail', label: 'Bank details', need: 'firm' },
  { key: 'doc_tp_affidavit', label: 'T/P affidavit' },
  { key: 'doc_towing_bill', label: 'Towing bill' },
]

/** Front + back documents that print together on one A4 page (classic "merged 1-page print"). */
const PAIRS: Partial<Record<FlagDocKey, { back: FlagDocKey; name: string }>> = {
  doc_rc: { back: 'doc_rc_back', name: 'Registration Certificate (RC)' },
  doc_dl: { back: 'doc_dl_back', name: 'Driving Licence' },
  doc_aadhaar: { back: 'doc_aadhaar_back', name: 'Aadhaar Card' },
}

async function printSide(row: CardDocumentRow, alt: string): Promise<TwoSidedPrintSide | null> {
  const url = await fileViewUrl(row)
  if (!url) return null
  const pdf = /pdf/i.test(row.content_type ?? '') || /\.pdf$/i.test(row.file_name ?? '')
  return pdf ? { kind: 'pdf', src: url, alt } : { kind: 'image', src: url, alt, driveThumbnailFallback: '', driveUrl: row.drive_url }
}

async function printPair(front: CardDocumentRow, back: CardDocumentRow, name: string, regNo: string): Promise<string | null> {
  const tab = window.open('', '_blank')
  if (!tab) return 'Allow pop-ups to print.'
  const [f, b] = await Promise.all([printSide(front, 'Front'), printSide(back, 'Back')])
  if (!f || !b) { tab.close(); return 'Could not open the files.' }
  tab.document.write(buildTwoSidedMergedPrintHtml({
    title: `Merged 1-Page Print · ${name} - ${regNo}`,
    docName: name,
    regNo,
    front: f,
    back: b,
    driveLinks: { front: front.drive_url, back: back.drive_url },
  }))
  tab.document.close()
  return null
}

/** Documents: upload / replace, view, and the advisor's check (approve or reject with a reason). */
export function CarDocsForm({ data, paymentType, onSaved }: { data: CarDetail; paymentType: PaymentType | null; onSaved: () => void }) {
  const c = data.card
  const active = c.overall_status === 'active'
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  const firm = c.customer_group === 'firm'
  const { busy, msg, run } = useRunner(onSaved)
  const fileRef = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<EditableDocKey | null>(null)
  const [rejecting, setRejecting] = useState<FlagDocKey | null>(null)
  const [reason, setReason] = useState('')
  const [printErr, setPrintErr] = useState<string | null>(null)
  const flags = c as unknown as Record<string, unknown>
  const rows = DOCS.filter((d) => !d.need || (d.need === 'insurance' ? insurance : firm))
  const neededForFloor = new Set(stage5DocKeys(c.customer_type))
  const dis = !active || busy !== null

  return (
    <div className="rtc-box" id="docs-form">
      <b className="rtc-boxtitle">Documents</b>
      <div className="rtc-tablewrap">
        <table className="rtc-table">
          <thead><tr><th scope="col">Document</th><th scope="col">File</th><th scope="col">Checked</th><th scope="col"><span className="rtc-sr">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((d) => {
              const doc = data.documents.find((x) => x.doc_key === d.key) ?? null
              const ok = Boolean(flags[d.key])
              const rej = rejectedDocReason(c.doc_rejected_keys, d.key)
              return (
                <tr key={d.key} id={`doc-${d.key}`}>
                  <th scope="row">{d.label}{d.required || neededForFloor.has(d.key) ? '' : <span className="rtc-muted"> (if any)</span>}</th>
                  <td>
                    {doc ? (
                      <><button type="button" className="rtc-linklike" onClick={() => void fileViewUrl(doc).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>
                        <span className="rtc-muted"> · {fmtDateTime(doc.uploaded_at)}</span>
                        {PAIRS[d.key] && (() => {
                          const pair = PAIRS[d.key]!
                          const back = data.documents.find((x) => x.doc_key === pair.back)
                          return back ? (
                            <> · <button type="button" className="rtc-linklike"
                              onClick={() => void printPair(doc, back, pair.name, (c.reg_number ?? 'Vehicle').toUpperCase()).then((e) => { if (e) setPrintErr(e) })}>
                              Print front + back</button></>
                          ) : null
                        })()}</>
                    ) : <span className="rtc-muted">Not uploaded</span>}
                  </td>
                  <td>
                    {ok ? <span className="rtc-ok">✓ Approved</span>
                      : rej !== undefined ? <span className="rtc-late">Rejected{rej ? `: ${rej}` : ''}</span>
                        : doc ? <span className="rtc-warn">Waiting for check</span> : '—'}
                  </td>
                  <td>
                    {active && (
                      <div className="rtc-row">
                        <button type="button" className="rtc-btn rtc-btn--small" disabled={dis}
                          onClick={() => { setPending(d.key); fileRef.current?.click() }}>
                          {busy === `up:${d.key}` ? 'Uploading…' : doc ? 'Replace' : 'Upload'}
                        </button>
                        {doc && !ok && (
                          <>
                            <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={dis}
                              onClick={() => void run(`ok:${d.key}`, () => decideCardDocument(c, d.key, true), `${d.label} approved.`)}>Approve</button>
                            {rej === undefined && (
                              <button type="button" className="rtc-btn rtc-btn--small" disabled={dis} onClick={() => { setRejecting(d.key); setReason('') }}>Reject</button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                    {rejecting === d.key && (
                      <div className="rtc-row">
                        <input className="rtc-in" aria-label={`Why is the ${d.label} rejected?`} placeholder="Reason, e.g. photo blurred" value={reason} onChange={(e) => setReason(e.target.value)} />
                        <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={dis || reason.trim().length < 3}
                          onClick={() => void run(`ok:${d.key}`, async () => { await decideCardDocument(c, d.key, false, reason); setRejecting(null) }, `${d.label} rejected. The customer can upload again.`)}>Reject</button>
                        <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setRejecting(null)}>Cancel</button>
                      </div>
                    )}
                    <Feedback m={msg[`up:${d.key}`] ?? msg[`ok:${d.key}`]} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={(e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        const k = pending
        setPending(null)
        if (f && k) void run(`up:${k}`, () => uploadCardDocument(c, k, f), 'Uploaded.')
      }} />
      {printErr && <p className="rtc-late" role="alert">{printErr}</p>}
      <p className="rtc-muted">A file the advisor uploads first counts as checked. A new file over an existing one needs a new check (Approve).
        {neededForFloor.size > 0 && (c.operational_stage ?? 0) <= 5 && !c.pre_billing_stages_waived_at ? ' The system needs the claim form, RC (front and back), policy, DL (front and back), Aadhaar (front and back) and PAN' + (firm ? ', GST, company PAN and bank details' : '') + ' approved, and the insurance company, policy no. and policy valid till filled in, before the car can go to the floor.' : ''}</p>
    </div>
  )
}

/** The final labour amount: what the customer pays and what the insurance pays (DBL-0372). */
function useLabour(card: RepairCard) {
  const known = card.reinspection_final_labour_amount != null
  const savedCustomer = card.final_labour_customer_amount ?? (known ? 0 : null)
  const savedInsurance = card.final_labour_insurance_amount ?? (known ? card.reinspection_final_labour_amount ?? null : null)
  const [customer, setCustomer] = useDraft(savedCustomer != null ? String(savedCustomer) : '')
  const [insurance, setInsurance] = useDraft(savedInsurance != null ? String(savedInsurance) : '')
  const num = (s: string) => (s.trim() === '' ? NaN : Number(s))
  const c = num(customer), i = num(insurance)
  const good = (n: number) => Number.isFinite(n) && n >= 0
  const saved = savedCustomer != null && savedInsurance != null
    ? `customer ${inr(savedCustomer)} + insurance ${inr(savedInsurance)} = ${inr(savedCustomer + savedInsurance)}` : 'not entered'
  return { customer, setCustomer, insurance, setInsurance, c, i, ok: good(c) && good(i), saved, has: savedCustomer != null && savedInsurance != null }
}
function LabourFields({ l, disabled }: { l: ReturnType<typeof useLabour>; disabled: boolean }) {
  return (
    <>
      <label className="rtc-field">
        Final labour amount from customer (₹)
        <input className="rtc-in" type="number" min={0} step="0.01" inputMode="decimal" value={l.customer} disabled={disabled} onChange={(e) => l.setCustomer(e.target.value)} />
      </label>
      <label className="rtc-field">
        Final labour amount from insurance (₹)
        <input className="rtc-in" type="number" min={0} step="0.01" inputMode="decimal" value={l.insurance} disabled={disabled} onChange={(e) => l.setInsurance(e.target.value)} />
      </label>
    </>
  )
}

/** Cash car, step 7: it has no re-inspection step, so its labour is entered with the invoice. */
export function CashLabourForm({ card, onSaved }: { card: RepairCard; onSaved: () => void }) {
  const { busy, msg, run } = useRunner(onSaved)
  const l = useLabour(card)
  return (
    <div className="rtc-box" id="labour-form">
      <b className="rtc-boxtitle">Final labour amount</b>
      <div className="rtc-formgrid"><LabourFields l={l} disabled={false} /></div>
      <p className="rtc-muted">Before GST, 0 if none. Saved: {l.saved}.</p>
      <div className="rtc-row">
        <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={busy !== null || !l.ok}
          onClick={() => void run('lab', () => saveFinalLabour(card, null, l.c, l.i), 'Labour saved.')}>
          {busy === 'lab' ? 'Saving…' : 'Save labour'}
        </button>
        <Feedback m={msg.lab} />
      </div>
    </div>
  )
}

/** Re-inspection record (step 6), with the parts entry and the final labour amount (both needed to leave step 6). */
export function ReinspectionForm({ card, onSaved }: { card: RepairCard; onSaved: () => void }) {
  const active = card.overall_status === 'active'
  const { busy, msg, run } = useRunner(onSaved)
  const t = String(card.reinspection_type ?? '').toLowerCase()
  const [by, setBy] = useDraft<ReinspectionBy>(t === 'floor_incharge' || t === 'team_member' ? 'floor_incharge' : t === 'other' ? 'other' : 'surveyor')
  const [name, setName] = useDraft(card.reinspection_by ?? card.surveyor_name ?? '')
  const [at, setAt] = useState(() => toIstInput(card.reinspection_at ?? new Date().toISOString()))
  const done = String(card.reinspection_status ?? '').toLowerCase() === 'completed'
  const savedParts = card.reinspection_parts_entry_done === true
  const l = useLabour(card)
  const [parts, setParts] = useDraft(savedParts)
  // Labour is needed to save; the tick may be saved as not done (to undo a wrong tick). Both are needed to leave step 6.
  const extrasMissing = [!l.ok ? 'enter the final labour amount from the customer and from the insurance (0 if none)' : ''].filter(Boolean)
  if (!active && !done && !savedParts && !l.has) return null
  return (
    <div className="rtc-box" id="ri-form">
      <b>{done ? 'Re-inspection done' : 'Record the re-inspection'}</b>
      <div className="rtc-formgrid">
        <label className="rtc-field">
          Done by
          <select className="rtc-in" value={by} disabled={!active} onChange={(e) => setBy(e.target.value as ReinspectionBy)}>
            <option value="surveyor">Surveyor</option>
            <option value="floor_incharge">Floor incharge</option>
            <option value="other">Someone else</option>
          </select>
        </label>
        <label className="rtc-field">
          Name
          <input className="rtc-in" value={name} disabled={!active} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="rtc-field">
          When
          <input className="rtc-in" type="datetime-local" value={at} disabled={!active} onChange={(e) => setAt(e.target.value)} />
        </label>
      </div>
      {active && (
        <div className="rtc-row">
          <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={busy !== null || !fromIstInput(at)}
            onClick={() => void run('ri', () => saveReinspection(card, by, name, fromIstInput(at)!), 'Re-inspection saved.')}>
            {busy === 'ri' ? 'Saving…' : done ? 'Update' : 'Save: re-inspection done'}
          </button>
          <Feedback m={msg.ri} />
        </div>
      )}
      <ReinspectionPhotos cardId={card.id} />
      <b>Parts entry and labour</b>
      <div className="rtc-formgrid">
        <label className="rtc-field">
          <span>
            <input type="checkbox" checked={parts} disabled={!active} onChange={(e) => setParts(e.target.checked)} /> Parts entry done
          </span>
        </label>
        <LabourFields l={l} disabled={!active} />
      </div>
      <p className="rtc-muted">
        Saved: parts entry {savedParts ? 'done' : 'not done'} · final labour (before GST) {l.saved}.
        Both are needed before the car can leave step 6.
      </p>
      {active && (
        <div className="rtc-row">
          <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={busy !== null || extrasMissing.length > 0}
            onClick={() => void run('rix', () => saveFinalLabour(card, parts, l.c, l.i), 'Parts entry and labour saved.')}>
            {busy === 'rix' ? 'Saving…' : 'Save parts entry and labour'}
          </button>
          {extrasMissing.length > 0 && <span className="rtc-muted">To save: {extrasMissing.join(' and ')}.</span>}
          {extrasMissing.length === 0 && !parts && <span className="rtc-muted">The car moves on from step 6 only once "Parts entry done" is ticked.</span>}
          <Feedback m={msg.rix} />
        </div>
      )}
    </div>
  )
}
