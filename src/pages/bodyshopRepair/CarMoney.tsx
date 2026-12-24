// Invoice, DO and short payment on the car screen (redesign phase 4). Mockup: CarDetail.dc.html "#money".
// Invoice and DO save through the existing settlement RPC (same DMS check, permissions and recalculation
// as the classic Billing tab). Paint/consumables and short-payment reasons use the 9-step RPCs.
import { useMemo, useRef, useState } from 'react'
import { upsertBodyshopSettlementHeader } from '../../lib/api/bodyshopSettlement'
import {
  fileViewUrl,
  saveInvoiceExtras,
  saveShortPayment,
  SHORT_REASONS,
  uploadDoCopy,
  type ShortReasonCode,
} from '../../lib/api/bodyshopCarDetail'
import { tickStepItem } from '../../lib/api/bodyshopSteps'
import { invoiceDocument, uploadInvoiceCopy } from '../../lib/api/bodyshopSurveyorEmail'
import { AUTODOC_BUCKET } from '../../lib/autodocStorage'
import type { PaymentType } from '../../lib/bodyshopSteps'
import { fmtDate, inr, titleCase } from './carFormat'
import type { CarDetail } from './useCarDetail'

type Flash = { ok: boolean; msg: string } | null

function num(v: string): number | null {
  const t = v.replace(/[,₹\s]/g, '')
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}
function numText(n: number | null | undefined): string {
  return n == null ? '' : new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(n))
}
function parseJson(v: string | null): Record<string, string> {
  try {
    const o = JSON.parse(v ?? '{}')
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

type ReasonDraft = { code: ShortReasonCode | ''; amount: string; note: string }

export function CarMoney({
  data,
  paymentType,
  currentStep,
  onSaved,
}: {
  data: CarDetail
  paymentType: PaymentType | null
  currentStep: number
  onSaved: () => void
}) {
  const c = data.card
  const s = data.settlement
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  const active = c.overall_status === 'active'
  // step 7 = invoice (made after the step 6 re-inspection, DBL-0269), step 8 = DO
  const editable = active && (currentStep >= 7 || !data.stepsInstalled)
  const dms = data.dmsInvoice
  const dmsAmount = dms?.total_invoice_amount ?? s?.invoice_dms_amount_at_save ?? null
  const items = data.checklistItems
  const invoiceCopy = invoiceDocument(data.documents)
  const doItem = items.find((i) => i.step === 8 && i.item_key === 'do_copy')
  const doMeta = parseJson(doItem?.value ?? null)
  // phase 7: DO email from the insurance mailbox feed (offered, never saved by itself)
  const mail = insurance ? data.mailboxDo : null
  const readAmount = data.config?.do_email?.read_amount !== false

  // invoice
  const [invNo, setInvNo] = useState(s?.invoice_number ?? '')
  const [invDate, setInvDate] = useState(s?.invoice_date ?? '')
  const [invAmt, setInvAmt] = useState(numText(s?.invoice_amount ?? c.billed_amount))
  const [paint, setPaint] = useState(numText(c.paint_material_amount))
  const [cons, setCons] = useState(numText(c.consumables_amount))
  const [variance, setVariance] = useState(s?.invoice_amount_variance_reason ?? '')
  // DO
  const [doAmt, setDoAmt] = useState(numText(s?.do_amount ?? c.do_amount))
  const [doRef, setDoRef] = useState(s?.do_reference ?? '')
  const [doDate, setDoDate] = useState(doMeta.do_date ?? '')
  const [doEmail, setDoEmail] = useState(doMeta.email_received_on ?? '')
  const [doFile, setDoFile] = useState<File | null>(null)
  const invInput = useRef<HTMLInputElement>(null)
  const doInput = useRef<HTMLInputElement>(null)
  // short payment
  const [reasons, setReasons] = useState<ReasonDraft[]>(() =>
    data.shortReasons.length
      ? data.shortReasons.map((r) => ({ code: r.reason_code, amount: numText(r.amount), note: r.note ?? '' }))
      : [{ code: '', amount: '', note: '' }],
  )

  const [busy, setBusy] = useState<string | null>(null)
  const [flash, setFlash] = useState<Record<string, Flash>>({})
  const say = (k: string, f: Flash) => setFlash((x) => ({ ...x, [k]: f }))

  const invN = num(invAmt)
  const doN = num(doAmt)
  const differsFromDms = invN != null && !Number.isNaN(invN) && dmsAmount != null && Math.abs(invN - dmsAmount) > 0.5
  const savedInvoice = s?.invoice_amount ?? c.billed_amount ?? null
  const savedDo = s?.do_amount ?? c.do_amount ?? null
  const doReleased = s?.do_released_amount ?? null
  const mailMatchesSaved =
    mail?.do_amount != null &&
    savedDo != null &&
    Math.abs(Number(savedDo) - Number(mail.do_amount)) <= 1
  const ledgerReleasedDiffersFromDo =
    doReleased != null &&
    savedDo != null &&
    Math.abs(Number(doReleased) - Number(savedDo)) > 1
  const short = savedInvoice != null && savedDo != null ? Math.round((savedInvoice - savedDo) * 100) / 100 : null
  const reasonsTotal = useMemo(() => reasons.reduce((t, r) => t + (num(r.amount) || 0), 0), [reasons])
  const reasonsFilled = reasons.filter((r) => r.code || r.amount.trim() || r.note.trim())
  const addsUp = short != null && (short <= 0.5 ? reasonsTotal === 0 || Math.abs(reasonsTotal - short) <= 1 : Math.abs(reasonsTotal - short) <= 1)

  const saveInvoice = async () => {
    if (!invNo.trim() || !invDate || invN == null || Number.isNaN(invN) || invN <= 0) {
      say('inv', { ok: false, msg: 'Enter invoice no., date and amount.' })
      return
    }
    if (differsFromDms && variance.trim().length < 3) {
      say('inv', { ok: false, msg: `Invoice differs from the DMS invoice (${inr(dmsAmount)}). Write the reason to save.` })
      return
    }
    const p = num(paint)
    const k = num(cons)
    if ((p != null && Number.isNaN(p)) || (k != null && Number.isNaN(k))) {
      say('inv', { ok: false, msg: 'Paint & material and consumables must be numbers.' })
      return
    }
    setBusy('inv')
    say('inv', null)
    try {
      const usesDms = dms != null && dmsAmount != null && Math.abs(invN - dmsAmount) <= 0.5 && dms.invoice_number === invNo.trim()
      await upsertBodyshopSettlementHeader({
        repairCardId: c.id,
        invoiceNumber: invNo.trim(),
        invoiceDate: invDate,
        invoiceAmount: invN,
        invoiceSource: usesDms ? 'psf_revenue_dms' : 'manual',
        invoiceAccount: usesDms ? dms?.account ?? null : null,
        invoiceAmountReason: differsFromDms ? variance.trim() : null,
      })
      let extrasMsg = ''
      if (data.stepsInstalled && p != null && k != null) {
        const r = await saveInvoiceExtras(c.id, p, k)
        if (!r.ok) extrasMsg = ` Paint & consumables not saved: ${r.error}`
      } else if (p == null || k == null) {
        extrasMsg = ' Enter paint & material and consumables too (0 if none).'
      }
      say('inv', { ok: !extrasMsg, msg: `Invoice saved.${extrasMsg}` })
      onSaved()
    } catch (e) {
      say('inv', { ok: false, msg: e instanceof Error ? e.message : 'Could not save the invoice.' })
    } finally {
      setBusy(null)
    }
  }

  const saveInvoiceCopy = async (invFile: File) => {
    if (invFile.size > 10 * 1024 * 1024) {
      say('invcopy', { ok: false, msg: 'The invoice copy is larger than 10 MB.' })
      return
    }
    setBusy('invcopy')
    say('invcopy', null)
    try {
      await uploadInvoiceCopy(c, invFile)
      say('invcopy', { ok: true, msg: 'Invoice copy saved.' })
      onSaved()
    } catch (e) {
      say('invcopy', { ok: false, msg: e instanceof Error ? e.message : 'Could not upload the invoice copy.' })
    } finally {
      setBusy(null)
    }
  }

  const saveDo = async () => {
    if (doN == null || Number.isNaN(doN) || doN < 0) {
      say('do', { ok: false, msg: 'Enter the DO amount.' })
      return
    }
    if (doFile && doFile.size > 15 * 1024 * 1024) {
      say('do', { ok: false, msg: 'The DO copy is larger than 15 MB.' })
      return
    }
    setBusy('do')
    say('do', null)
    try {
      await upsertBodyshopSettlementHeader({ repairCardId: c.id, doAmount: doN, doReference: doRef.trim() || null })
      let note = ''
      if (data.stepsInstalled) {
        let path: string | undefined
        if (doFile) path = await uploadDoCopy(c.id, doFile)
        const hasCopy = Boolean(path || doItem?.file_url)
        const r = await tickStepItem(c.id, 8, 'do_copy', hasCopy, JSON.stringify({ do_date: doDate || null, email_received_on: doEmail || null }), path)
        if (!r.ok) note = ` DO copy not saved: ${r.error}`
        else if (!hasCopy) note = ' Upload the DO copy to finish this step.'
      }
      setDoFile(null)
      say('do', { ok: !note.includes('not saved'), msg: `DO saved.${note}` })
      onSaved()
    } catch (e) {
      say('do', { ok: false, msg: e instanceof Error ? e.message : 'Could not save the DO.' })
    } finally {
      setBusy(null)
    }
  }

  const saveReasons = async () => {
    const rows = reasonsFilled.map((r) => ({ code: r.code as ShortReasonCode, amount: num(r.amount) ?? 0, note: r.note.trim() || undefined }))
    if (rows.some((r) => !r.code)) {
      say('short', { ok: false, msg: 'Choose a reason for every line.' })
      return
    }
    setBusy('short')
    say('short', null)
    try {
      const r = await saveShortPayment(c.id, rows)
      say('short', r.ok ? { ok: true, msg: 'Short-payment reasons saved.' } : { ok: false, msg: r.error ?? 'Could not save.' })
      if (r.ok) onSaved()
    } catch (e) {
      say('short', { ok: false, msg: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setBusy(null)
    }
  }

  const kind = s?.customer_settlement_kind ?? c.customer_settlement_kind
  const diff = s?.customer_diff_amount ?? c.customer_diff_amount
  const savedMatches = savedInvoice != null && dmsAmount != null ? Math.abs(savedInvoice - dmsAmount) < 1 : null

  return (
    <section id="money" className="rtc-card">
      <div className="rtc-card__head">
        <h2>Invoice{insurance ? ', DO & short payment' : ' & payment'}</h2>
        <span className="rtc-muted">
          {editable ? 'Accounts fills this at steps 7' + (insurance ? ' and 8.' : '.') : active ? 'Opens for Accounts at step 7.' : 'Repair closed.'}
          {' '}Payments received and refunds: <a href="#payments">below</a>.
        </span>
      </div>

      <div className="rtc-box">
        <div className="rtc-row rtc-row--between"><b className="rtc-boxtitle">Invoice · Step 7</b><span className="rtc-muted">Filled by Accounts (EDP)</span></div>
        <div className="rtc-formgrid">
          <label className="rtc-field">Invoice no.<input className="rtc-in" value={invNo} onChange={(e) => setInvNo(e.target.value)} disabled={!editable} /></label>
          <label className="rtc-field">Invoice date<input className="rtc-in" type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} disabled={!editable} /></label>
          <label className="rtc-field">Invoice amount ₹ (actual work done)<input className="rtc-in" inputMode="decimal" value={invAmt} onChange={(e) => setInvAmt(e.target.value)} disabled={!editable} /></label>
          <label className="rtc-field">Paint &amp; material ₹<input className="rtc-in" inputMode="decimal" value={paint} onChange={(e) => setPaint(e.target.value)} disabled={!editable} /></label>
          <label className="rtc-field">Consumables ₹<input className="rtc-in" inputMode="decimal" value={cons} onChange={(e) => setCons(e.target.value)} disabled={!editable} /></label>
          <label className="rtc-field">DMS invoice ₹ (read automatically)<input className="rtc-in rtc-in--ro" value={dmsAmount != null ? numText(dmsAmount) : 'Not in DMS yet'} readOnly /></label>
        </div>
        {editable && dms && dmsAmount != null && (invNo.trim() === '' || invN == null) && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-selfstart"
            onClick={() => { setInvNo(dms.invoice_number ?? ''); setInvDate(dms.invoice_date ?? ''); setInvAmt(numText(dmsAmount)) }}>
            Fill from DMS invoice {dms.invoice_number}
          </button>
        )}
        {editable && differsFromDms && (
          <label className="rtc-field">
            Why does the invoice differ from DMS ({inr(dmsAmount)})?
            <input className="rtc-in" value={variance} onChange={(e) => setVariance(e.target.value)} placeholder="Needed to save" />
          </label>
        )}
        <div className="rtc-row rtc-row--between">
          {savedMatches == null ? <span className="rtc-muted">{savedInvoice == null ? 'Invoice not saved yet.' : 'No DMS invoice to compare yet.'}</span>
            : savedMatches ? <span className="rtc-ok">✓ Invoice matches DMS invoice</span>
            : <span className="rtc-late">✗ Saved invoice differs from DMS by {inr(Math.abs((savedInvoice ?? 0) - (dmsAmount ?? 0)))}</span>}
          {editable && (
            <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy !== null} onClick={() => void saveInvoice()}>
              {busy === 'inv' ? 'Saving…' : 'Save invoice'}
            </button>
          )}
        </div>
        {flash.inv && <p className={flash.inv.ok ? 'rtc-ok' : 'rtc-late'} role={flash.inv.ok ? 'status' : 'alert'}>{flash.inv.msg}</p>}
        {data.stepsInstalled && (
          <div className="rtc-field" id="invoice-copy">
            Invoice copy (PDF or photo of the DMS invoice)
            <span className="rtc-row rtc-wrap" style={{ minHeight: 44 }}>
              {invoiceCopy ? (
                <>
                  <b className="rtc-break">{invoiceCopy.file_name || 'Invoice copy'}</b>
                  <span className="rtc-muted">{fmtDate(invoiceCopy.uploaded_at)}</span>
                  <button type="button" className="rtc-linklike" onClick={() => void fileViewUrl(invoiceCopy).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>
                </>
              ) : <span className={insurance ? 'rtc-late' : undefined}>Not uploaded{insurance ? ' · needed to finish step 7' : ''}</span>}
              {editable && (
                <>
                  <button type="button" className={`rtc-btn rtc-btn--small${invoiceCopy ? '' : ' rtc-btn--primary'}`} disabled={busy !== null}
                    onClick={() => invInput.current?.click()}>
                    {busy === 'invcopy' ? 'Uploading…' : invoiceCopy ? 'Replace copy' : 'Upload invoice copy (PDF or photo)'}
                  </button>
                  <input ref={invInput} type="file" accept="application/pdf,image/*" hidden aria-label={invoiceCopy ? 'Replace invoice copy' : 'Upload invoice copy'}
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      if (f) void saveInvoiceCopy(f)
                    }} />
                </>
              )}
            </span>
          </div>
        )}
        {flash.invcopy && <p className={flash.invcopy.ok ? 'rtc-ok' : 'rtc-late'} role={flash.invcopy.ok ? 'status' : 'alert'}>{flash.invcopy.msg}</p>}
      </div>

      {insurance && (
        <div className="rtc-box">
          <div className="rtc-row rtc-row--between">
            <b className="rtc-boxtitle">Delivery order (DO) · Step 8</b>
            <span className="rtc-muted">Accounts checks and saves. A DO email from the mailbox is offered here.</span>
          </div>
          {mail && (
            <div className="rtc-maildo" role="status">
              <span>
                <b>DO email{mail.insurer ? ` from ${mail.insurer}` : ''}</b>
                {mail.email_date ? ` · ${fmtDate(mail.email_date)}` : ''}{mail.claim_no ? ` · claim ${mail.claim_no}` : ''}
                {mail.do_amount != null ? <> · <b>{inr(mail.do_amount)}</b></> : ' · amount not in the email'}
              </span>
              {mailMatchesSaved && ledgerReleasedDiffersFromDo ? (
                <span className="rtc-late" title="Insurance ledger released amount differs from the DO on the card">
                  Mailbox matches saved DO · ledger released {inr(doReleased)} (check revised liability)
                </span>
              ) : mailMatchesSaved ? (
                <span className="rtc-ok">Matches the saved DO (mailbox authority)</span>
              ) : editable && readAmount && mail.do_amount != null ? (
                <button type="button" className="rtc-btn rtc-btn--small" onClick={() => {
                  setDoAmt(numText(mail.do_amount))
                  if (mail.email_date && !doEmail) setDoEmail(mail.email_date.slice(0, 10))
                  say('do', { ok: true, msg: 'Filled from the DO email. Check it, then press Save DO.' })
                }}>Use in the form</button>
              ) : null}
            </div>
          )}
          <div className="rtc-formgrid">
            <div className="rtc-field">
              DO copy
              <span className="rtc-row rtc-wrap" style={{ minHeight: 44 }}>
                {doItem?.file_url ? (
                  <>
                    <b>{doItem.file_url.split('/').pop()?.replace(/^\d+_[a-z0-9]{5}_/, '')}</b>
                    <button type="button" className="rtc-linklike" onClick={() => void fileViewUrl({ storage_bucket: AUTODOC_BUCKET, storage_path: doItem.file_url, drive_url: null }).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>
                  </>
                ) : <span>Not uploaded</span>}
                {editable && data.stepsInstalled && (
                  <>
                    <button type="button" className="rtc-btn rtc-btn--small" onClick={() => doInput.current?.click()}>
                      {doFile ? 'Choose another' : doItem?.file_url ? 'Replace DO copy' : 'Choose DO copy'}
                    </button>
                    {doFile && <span className="rtc-muted rtc-break">{doFile.name} · saved with Save DO</span>}
                    <input ref={doInput} type="file" accept="application/pdf,image/*" hidden aria-label={doItem?.file_url ? 'Replace DO copy' : 'Upload DO copy'}
                      onChange={(e) => { setDoFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
                  </>
                )}
              </span>
            </div>
            <label className="rtc-field">DO date<input className="rtc-in" type="date" value={doDate} onChange={(e) => setDoDate(e.target.value)} disabled={!editable || !data.stepsInstalled} /></label>
            <label className="rtc-field">DO amount ₹<input className="rtc-in" inputMode="decimal" value={doAmt} onChange={(e) => setDoAmt(e.target.value)} disabled={!editable} /></label>
            <label className="rtc-field">DO reference<input className="rtc-in" value={doRef} onChange={(e) => setDoRef(e.target.value)} disabled={!editable} /></label>
            <label className="rtc-field">DO received by email on<input className="rtc-in" type="date" value={doEmail} onChange={(e) => setDoEmail(e.target.value)} disabled={!editable || !data.stepsInstalled} /></label>
          </div>
          <div className="rtc-row rtc-row--between">
            <span className="rtc-muted">DO status: {titleCase(s?.do_status ?? c.do_status) || 'Pending'}</span>
            {editable && (
              <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy !== null} onClick={() => void saveDo()}>
                {busy === 'do' ? 'Saving…' : 'Save DO'}
              </button>
            )}
          </div>
          {flash.do && <p className={flash.do.ok ? 'rtc-ok' : 'rtc-late'} role={flash.do.ok ? 'status' : 'alert'}>{flash.do.msg}</p>}
        </div>
      )}

      {insurance && (
        <div className="rtc-box rtc-box--warn">
          <div className="rtc-row rtc-row--between">
            <b className="rtc-boxtitle">Short payment: why the insurer paid less</b>
            {short != null
              ? <span>Invoice {inr(savedInvoice)} − DO {inr(savedDo)} = <b>{inr(short)} short</b></span>
              : <span className="rtc-muted">Save the invoice and the DO first</span>}
          </div>
          {short != null && short > 0.5 && (
            <>
              <div className="rtc-reasons" role="group" aria-label="Short-payment reasons">
                <div className="rtc-reason rtc-reason--head" aria-hidden="true"><span>Reason</span><span>Amount ₹</span><span>Note</span><span /></div>
                {reasons.map((r, i) => (
                  <div className="rtc-reason" key={i}>
                    <select className="rtc-in" aria-label={`Reason ${i + 1}`} value={r.code} disabled={!editable}
                      onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, code: e.target.value as ShortReasonCode } : x)))}>
                      <option value="">Choose…</option>
                      {SHORT_REASONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                    </select>
                    <input className="rtc-in" aria-label={`Amount ${i + 1}`} inputMode="decimal" value={r.amount} disabled={!editable}
                      onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                    <input className="rtc-in" aria-label={`Note ${i + 1}`} value={r.note} disabled={!editable}
                      placeholder={r.code === 'other' ? 'Needed for Other' : 'Optional note'}
                      onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                    {editable ? (
                      <button type="button" className="rtc-btn rtc-btn--small" aria-label={`Remove reason ${i + 1}`} disabled={reasons.length === 1}
                        onClick={() => setReasons((rs) => rs.filter((_, j) => j !== i))}>✕</button>
                    ) : <span />}
                  </div>
                ))}
              </div>
              <div className="rtc-row rtc-row--between">
                {editable ? (
                  <button type="button" className="rtc-btn rtc-btn--warn rtc-btn--dashed" onClick={() => setReasons((rs) => [...rs, { code: '', amount: '', note: '' }])}>
                    + Add another reason
                  </button>
                ) : <span />}
                {addsUp
                  ? <span className="rtc-ok">✓ Reasons add up to {inr(short)}</span>
                  : <span className="rtc-late">Reasons add up to {inr(reasonsTotal)} · {inr(Math.abs(short - reasonsTotal))} {reasonsTotal < short ? 'still to explain' : 'too much'}</span>}
              </div>
            </>
          )}
          {short != null && short <= 0.5 && <p className="rtc-text">The insurer paid the full invoice: no reasons needed.</p>}
          <div className="rtc-row rtc-row--between rtc-box__foot">
            <span>
              {kind === 'refund' ? <>Refund to customer: <b>{inr(Math.abs(Number(diff ?? 0)))}</b></>
                : kind === 'none' ? 'Nothing to collect from the customer.'
                : diff != null ? <>Customer pays at delivery: <b>{inr(Math.abs(Number(diff)))}</b></>
                : 'Customer amount not worked out yet.'}
              {c.customer_told_share_amount != null && (
                <span className="rtc-muted"> (told ≈ {inr(c.customer_told_share_amount)} before repair{diff != null && Math.abs(Math.abs(Number(diff)) - Number(c.customer_told_share_amount)) < 1 ? ' ✓' : ''})</span>
              )}
            </span>
            {editable && data.stepsInstalled && short != null && short > 0.5 && (
              <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy !== null || !addsUp} onClick={() => void saveReasons()}>
                {busy === 'short' ? 'Saving…' : 'Save short payment'}
              </button>
            )}
          </div>
          {flash.short && <p className={flash.short.ok ? 'rtc-ok' : 'rtc-late'} role={flash.short.ok ? 'status' : 'alert'}>{flash.short.msg}</p>}
        </div>
      )}

      {!insurance && (
        <div className="rtc-row rtc-row--between">
          <span>
            {paymentType === 'foc' ? 'Free of cost: nothing to collect.'
              : kind === 'refund' ? <>Refund to customer: <b>{inr(Math.abs(Number(diff ?? 0)))}</b></>
              : savedInvoice != null ? <>Customer pays at delivery: <b>{inr(diff != null ? Math.abs(Number(diff)) : savedInvoice)}</b></>
              : 'Customer amount known once the invoice is saved.'}
          </span>
          <span className="rtc-muted">Payment: {titleCase(s?.customer_payment_status ?? c.customer_payment_status) || '—'}</span>
        </div>
      )}
    </section>
  )
}
