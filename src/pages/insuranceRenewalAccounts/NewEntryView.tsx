import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  REFUND_TYPE_LABEL, duplicateUtrs, extractDocument, fetchEmployees, fetchInsurers, importPolicyReport, lookupCustomer, normUtr, readPaymentProofs,
  sha256Hex, submitRenewal, uploadDocument, type ImportSummary, type ReceiptDraft, type LedgerRow, type RefundType,
} from '../../lib/api/insuranceRenewalAccounts'
import { autoPospMap, parsePolicyReport, readGrid, type PolicyParse } from '../../lib/ira/parsers'
import { Empty, Field, errText, fmtDate, inr, type ViewProps } from './shared'

type Mode = 'single' | 'bulk'

export function NewEntryView(props: ViewProps) {
  const [mode, setMode] = useState<Mode>('single')
  return (
    <div>
      <div className="ira-bar">
        <div className="tabs" role="tablist">
          <button type="button" className={`tab ${mode === 'single' ? 'is-active' : ''}`} onClick={() => setMode('single')}>Single entry</button>
          <button type="button" className={`tab ${mode === 'bulk' ? 'is-active' : ''}`} onClick={() => setMode('bulk')}>Bulk upload (policy report)</button>
        </div>
      </div>
      {mode === 'single' ? <SingleEntry {...props} /> : <BulkEntry {...props} />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ single
const POLICY_FIELDS: Array<{ key: string; label: string; type?: 'date' | 'number'; wide?: boolean }> = [
  { key: 'insurer_name', label: 'Insurance company *' },
  { key: 'policy_no', label: 'Policy number *' },
  { key: 'previous_policy_no', label: 'Previous policy no.' },
  { key: 'policy_type', label: 'Policy type (comprehensive / TP / SAOD)' },
  { key: 'issue_date', label: 'Issue date', type: 'date' },
  { key: 'start_date', label: 'Start date *', type: 'date' },
  { key: 'expiry_date', label: 'Expiry date', type: 'date' },
  { key: 'customer_name', label: 'Customer name *' },
  { key: 'mobile', label: 'Mobile' },
  { key: 'email', label: 'Email' },
  { key: 'reg_no', label: 'Registration no.' },
  { key: 'chassis_no', label: 'Chassis no.' },
  { key: 'engine_no', label: 'Engine no.' },
  { key: 'model', label: 'Model' },
  { key: 'idv', label: 'IDV', type: 'number' },
  { key: 'od_premium', label: 'OD premium', type: 'number' },
  { key: 'tp_premium', label: 'TP premium', type: 'number' },
  { key: 'addon_premium', label: 'Add-on premium', type: 'number' },
  { key: 'ncb_percent', label: 'NCB %', type: 'number' },
  { key: 'net_premium', label: 'Net premium', type: 'number' },
  { key: 'total_gst', label: 'GST', type: 'number' },
  { key: 'gross_premium', label: 'Gross premium (policy total) *', type: 'number' },
]

interface ClaimDraft extends ReceiptDraft { key: string; reading?: boolean; autoAmt?: boolean; autoDate?: boolean }
const newClaim = (): ClaimDraft => ({ key: crypto.randomUUID(), amount: '', paid_on: '', mode: 'UPI', utr: '', payer_name: '', payer_vpa: '', document_id: null })
const isBlank = (c: ClaimDraft) => !c.amount && !c.document_id && !c.utr && !c.reading
// Paid straight to the insurance company: there is no customer receipt to attach, and the dealer did not
// collect the money, so any discount promised to the customer has to be recorded as a refund (section 4).
const DIRECT = 'DIRECT_TO_INSURER'

interface RefundDraft { on: boolean; amount: string; refund_type: RefundType; reason: string; approving_manager: string; beneficiary_name: string; account_no: string; ifsc: string; bank_name: string; upi_id: string; holder_is_customer: boolean }
const noRefund: RefundDraft = { on: false, amount: '', refund_type: 'insurer_discount', reason: '', approving_manager: '', beneficiary_name: '', account_no: '', ifsc: '', bank_name: '', upi_id: '', holder_is_customer: true }

function SingleEntry({ notify, refresh, openCase }: ViewProps) {
  const [f, setF] = useState<Record<string, string>>({})
  const [ai, setAi] = useState<Record<string, number>>({})
  const [policyDoc, setPolicyDoc] = useState<{ id: number; name: string } | null>(null)
  const [reading, setReading] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])
  const [claims, setClaims] = useState<ClaimDraft[]>([newClaim()])
  const [refund, setRefund] = useState<RefundDraft>(noRefund)
  const [insurers, setInsurers] = useState<string[]>([])
  const [lookup, setLookup] = useState('')
  const [found, setFound] = useState<{ vehicles: Array<{ reg_number: string; vin: string | null; model: string | null; owner_name: string | null; owner_phone: string | null }>; renewals: LedgerRow[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ id: number; no: string; same: number } | null>(null)
  const anyDirect = claims.some((c) => c.mode === DIRECT)
  const allDirect = claims.length > 0 && claims.every((c) => c.mode === DIRECT)
  // Paid to the insurer: the amount is the policy total (less any other payment rows) and the date is the
  // policy's issue date (else start date), filled in from the policy until the salesperson edits them.
  const fillDirect = useCallback((cs: ClaimDraft[], gross: string, date: string) => cs.map((x) => {
    if (x.mode !== DIRECT) return x
    const others = cs.filter((o) => o.key !== x.key).reduce((a, o) => a + (Number(o.amount) || 0), 0)
    const due = Math.max(0, (Number(gross) || 0) - others)
    const amt = (x.autoAmt || !x.amount) && due > 0 ? { amount: String(Math.round(due * 100) / 100), autoAmt: true } : {}
    const day = (x.autoDate || !x.paid_on) && date ? { paid_on: date, autoDate: true } : {}
    return { ...x, ...amt, ...day }
  }), [])
  const policyDate = f.issue_date || f.start_date || ''
  const setMode = (key: string, mode: string) => {
    setClaims((cs) => {
      const next = cs.map((x) => x.key !== key ? x : mode === DIRECT
        ? { ...x, mode, document_id: null, file: undefined, warning: undefined }
        : { ...x, mode, ...(x.autoAmt ? { amount: '', autoAmt: false } : {}), ...(x.autoDate ? { paid_on: '', autoDate: false } : {}) })
      return mode === DIRECT ? fillDirect(next, f.gross_premium ?? '', policyDate) : next
    })
    if (mode === DIRECT) setRefund((r) => (r.on ? r : { ...r, on: true }))
  }
  // Policy read or typed after "Direct to insurer" was chosen: keep the auto-filled amount and date in step.
  useEffect(() => {
    setClaims((cs) => (cs.some((c) => c.mode === DIRECT) ? fillDirect(cs, f.gross_premium ?? '', policyDate) : cs))
  }, [f.gross_premium, policyDate, fillDirect])

  useEffect(() => { void fetchInsurers().then(setInsurers).catch(() => setInsurers([])) }, [])
  useEffect(() => {
    if (lookup.trim().length < 4) { setFound(null); return }
    const t = setTimeout(() => { void lookupCustomer(lookup).then(setFound).catch(() => setFound(null)) }, 350)
    return () => clearTimeout(t)
  }, [lookup])

  const set = (k: string, v: string) => { setF((p) => ({ ...p, [k]: v })); setAi((p) => { const n = { ...p }; delete n[k]; return n }) }

  const onPolicyFile = async (file: File | undefined) => {
    if (!file) return
    setReading(true); setWarnings([])
    try {
      const up = await uploadDocument(file, 'policy')
      if (up.duplicate) {
        notify(`This exact policy file is already uploaded${up.renewal_no ? ` on ${up.renewal_no}` : ''}.`, false)
        if (up.renewal_id) openCase(up.renewal_id)
        return
      }
      setPolicyDoc({ id: up.document_id, name: file.name })
      try {
        const ex = await extractDocument(up.document_id)
        const next: Record<string, string> = {}
        const conf: Record<string, number> = {}
        for (const [k, v] of Object.entries(ex.fields)) {
          if (v === null || v === undefined || v === '') continue
          next[k] = String(v); conf[k] = ex.confidence[k] ?? 0.5
        }
        setF((p) => ({ ...next, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) }))
        setAi(conf)
        setWarnings(ex.warnings ?? [])
        notify(`Read ${Object.keys(next).length} fields from the policy. Check the highlighted fields before submitting.`)
      } catch (e) {
        notify(`${errText(e, 'Could not read the policy')} — enter the fields by hand.`, false)
      }
    } catch (e) {
      notify(errText(e, 'Upload failed'), false)
    } finally { setReading(false) }
  }

  // One or more screenshots for one row: the first payment read fills the row, any further payments
  // (several screenshots, or one screenshot listing several transactions) are added as new rows below it.
  const onClaimFiles = async (key: string | null, list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    const slot = key ?? crypto.randomUUID()
    setClaims((cs) => {
      if (key) return cs.map((c) => c.key === key ? { ...c, reading: true, file: files.map((f) => f.name).join(', ') } : c)
      const kept = cs.filter((c) => !isBlank(c))
      return [...kept, { ...newClaim(), key: slot, reading: true, file: `${files.length} file(s)` }]
    })
    try {
      const read = await readPaymentProofs(files)
      setClaims((cs) => {
        const at = cs.findIndex((c) => c.key === slot)
        const current = cs[at]
        const rows: ClaimDraft[] = read.map((r, i) => i === 0 && current
          ? { ...current, ...Object.fromEntries(Object.entries(r).filter(([k, v]) => (v !== '' && v !== undefined) || k === 'document_id')), reading: false }
          : { ...r, key: crypto.randomUUID() })
        const next = [...cs]
        next.splice(at < 0 ? next.length : at, at < 0 ? 0 : 1, ...rows)
        return next.length ? next : [newClaim()]
      })
      const n = read.length
      const unread = read.filter((r) => r.warning).length
      notify(`${files.length} screenshot(s) attached · ${n} payment(s) found${unread ? ` · ${unread} need a check` : ''}. Check each amount and UTR.`, unread === 0)
    } catch (e) {
      notify(errText(e, 'Upload failed'), false)
      setClaims((cs) => {
        const next = cs.map((c) => c.key === slot ? { ...c, reading: false, file: undefined } : c).filter((c) => key || c.key !== slot || !isBlank(c))
        return next.length ? next : [newClaim()]
      })
    }
  }

  const expected = Number(f.gross_premium || 0)
  const reported = claims.reduce((a, c) => a + (Number(c.amount) || 0), 0)
  const receiptCount = claims.filter((c) => Number(c.amount) > 0).length
  const dupUtrs = useMemo(() => duplicateUtrs(claims.filter((c) => Number(c.amount) > 0)), [claims])
  const balance = Math.max(0, expected - reported)
  const excess = Math.max(0, reported - expected)

  const refundErrors = useMemo(() => {
    if (!refund.on) return []
    const e: string[] = []
    if (!(Number(refund.amount) > 0)) e.push('Refund amount')
    if (!refund.reason.trim()) e.push('Refund reason')
    const acc = refund.account_no.replace(/\s/g, '')
    if (acc || refund.ifsc) {
      if (!/^\d{6,20}$/.test(acc)) e.push('Account number must be 6–20 digits')
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(refund.ifsc.toUpperCase())) e.push('IFSC looks wrong (e.g. HDFC0001204)')
    }
    return e
  }, [refund])

  const missing = ['insurer_name', 'policy_no', 'start_date', 'customer_name', 'gross_premium'].filter((k) => !String(f[k] ?? '').trim())

  const submit = async () => {
    if (missing.length) { notify(`Fill: ${missing.map((k) => POLICY_FIELDS.find((x) => x.key === k)?.label.replace(' *', '')).join(', ')}`, false); return }
    if (refundErrors.length) { notify(refundErrors.join(' · '), false); return }
    if (dupUtrs.size) { notify('The same UTR is entered on two payment receipts — remove the duplicate.', false); return }
    if (claims.some((c) => c.reading)) { notify('Wait for the screenshots to finish reading.', false); return }
    setBusy(true)
    try {
      const p: Record<string, unknown> = { ...f, source: policyDoc ? 'upload' : 'manual', policy_document_id: policyDoc?.id ?? null,
        extraction_status: policyDoc ? (Object.keys(ai).length ? 'review_required' : 'failed') : 'not_needed',
        expected_collection: f.gross_premium,
        claims: claims.filter((c) => Number(c.amount) > 0).map((c) => ({ amount: c.amount, paid_on: c.paid_on || null, mode: c.mode || null, utr: c.utr || null, payer_name: c.payer_name || null, payer_vpa: c.payer_vpa || null, document_id: c.mode === DIRECT ? null : c.document_id, source: c.document_id && c.mode !== DIRECT ? 'screenshot' : 'manual' })) }
      if (refund.on) {
        p.refund = { amount: refund.amount, refund_type: refund.refund_type, reason: refund.reason, approving_manager: refund.approving_manager,
          beneficiary_name: refund.beneficiary_name || f.customer_name, account_no: refund.account_no, ifsc: refund.ifsc.toUpperCase(), bank_name: refund.bank_name,
          upi_id: refund.upi_id, beneficiary_is_customer: refund.holder_is_customer }
      }
      const res = await submitRenewal(p)
      if (res.duplicate) { notify(`This policy is already entered as ${res.renewal_no}. Opening it.`, false); openCase(res.renewal_id); return }
      setDone({ id: res.renewal_id, no: res.renewal_no, same: res.same_chassis_policies?.length ?? 0 })
      setF({}); setAi({}); setPolicyDoc(null); setClaims([newClaim()]); setRefund(noRefund); setLookup(''); setWarnings([])
      refresh(`Submitted to accounts as ${res.renewal_no}`)
    } catch (e) { notify(errText(e, 'Could not submit'), false) } finally { setBusy(false) }
  }

  const fieldClass = (k: string) => `inp ${ai[k] !== undefined ? (ai[k] < 0.7 ? 'is-ai is-low' : 'is-ai') : ''}`

  return (
    <div>
      {done ? (
        <div className="ira-ok">
          Submitted as <strong>{done.no}</strong>. Accounts will verify the payment against the bank.{' '}
          {done.same ? <strong>Note: this chassis has {done.same} other active polic{done.same > 1 ? 'ies' : 'y'}. </strong> : null}
          <button type="button" className="ira-link" onClick={() => openCase(done.id)}>Open case</button>
        </div>
      ) : null}

      <div className="ira-section">
        <h4>1. Policy document</h4>
        <div className="ira-drop">
          Upload the policy PDF or a photo. Fields are read automatically and highlighted for you to check.
          <div className="ira-actions" style={{ justifyContent: 'center', marginTop: 8 }}>
            <label className="btn btn--sm btn--soft">Choose PDF / image<input hidden type="file" accept="application/pdf,image/*" onChange={(e) => { void onPolicyFile(e.target.files?.[0]); e.target.value = '' }} /></label>
            <label className="btn btn--sm btn--soft">Take photo<input hidden type="file" accept="image/*" capture="environment" onChange={(e) => { void onPolicyFile(e.target.files?.[0]); e.target.value = '' }} /></label>
          </div>
          {reading ? <div>Uploading and reading…</div> : null}
          {policyDoc ? <div>Attached: <strong>{policyDoc.name}</strong></div> : null}
        </div>
        {warnings.length ? <div className="ira-warn" style={{ marginTop: 8 }}>{warnings.join(' · ')}</div> : null}
      </div>

      <div className="ira-section">
        <h4>2. Customer and vehicle</h4>
        <Field label="Find existing customer (reg. no., chassis, mobile or policy no.)">
          <input className="inp" value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="e.g. RJ14AB1234" />
        </Field>
        {found ? (
          <div className="ira-note">
            {found.renewals.length ? <div className="ira-warn">Earlier renewal entries: {found.renewals.map((r) => (
              <button key={r.id} type="button" className="ira-link" style={{ marginRight: 8 }} onClick={() => openCase(r.id)}>{r.renewal_no} · {r.policy_no} · exp {fmtDate(r.expiry_date)}</button>
            ))}</div> : null}
            {found.vehicles.map((v) => (
              <button key={v.reg_number} type="button" className="btn btn--sm btn--ghost" style={{ marginRight: 6, marginBottom: 6 }}
                onClick={() => setF((p) => ({ ...p, reg_no: v.reg_number, chassis_no: v.vin ?? p.chassis_no ?? '', model: v.model ?? p.model ?? '', customer_name: p.customer_name || v.owner_name || '', mobile: p.mobile || v.owner_phone || '' }))}>
                Use {v.reg_number} · {v.model ?? ''} · {v.owner_name ?? ''}
              </button>
            ))}
            {!found.vehicles.length && !found.renewals.length ? 'No existing vehicle found — a new customer will be recorded on this entry only.' : null}
          </div>
        ) : null}
        <div className="ira-grid-4">
          {POLICY_FIELDS.map((x) => (
            <Field key={x.key} label={x.label}>
              <input className={fieldClass(x.key)} type={x.type === 'date' ? 'date' : 'text'} inputMode={x.type === 'number' ? 'decimal' : undefined}
                list={x.key === 'insurer_name' ? 'ira-insurers' : undefined} value={f[x.key] ?? ''} onChange={(e) => set(x.key, e.target.value)} />
            </Field>
          ))}
        </div>
        <datalist id="ira-insurers">{insurers.map((i) => <option key={i} value={i} />)}</datalist>
        <p className="ira-note">Blue = read from the document; amber = low confidence, check it. Nothing is invented: blank means it was not readable.</p>
      </div>

      <div className="ira-section">
        <h4>3. Payment received from customer</h4>
        <p className="ira-note">Customer paid in parts? Attach every screenshot together — each payment becomes its own receipt, and a screenshot that lists several transactions gives one receipt per transaction. Receipts are evidence only — the balance reduces when accounts match each one to the bank.</p>
        {allDirect ? (
          <p className="ira-note">Paid directly to the insurance company: no receipt to attach. Amount and date are filled from the policy (gross premium, issue date); change them if the customer paid differently, and add the insurer's receipt / reference number if you have it.</p>
        ) : (
          <div className="ira-actions" style={{ marginBottom: 8 }}>
            <label className="btn btn--sm btn--soft">Attach payment screenshots (select several)<input hidden type="file" multiple accept="image/*,application/pdf" onChange={(e) => { void onClaimFiles(null, e.target.files); e.target.value = '' }} /></label>
          </div>
        )}
        {claims.map((c, i) => (
          <div key={c.key} className="ira-grid-4" style={{ alignItems: 'end', borderTop: i ? '1px solid var(--border)' : 0, paddingTop: i ? 8 : 0 }}>
            <Field label={`Receipt ${i + 1}`}>
              {c.mode === DIRECT ? <span className="ira-muted" style={{ display: 'block' }}>Paid to insurer · no receipt</span> : (
                <label className="btn btn--sm btn--soft" title={c.file}>{c.reading ? 'Reading…' : c.file ? c.file.slice(0, 22) : 'Attach'}<input hidden type="file" multiple accept="image/*,application/pdf" onChange={(e) => { void onClaimFiles(c.key, e.target.files); e.target.value = '' }} /></label>
              )}
              {c.warning && c.mode !== DIRECT ? <small className="ira-low">{c.warning}</small> : null}
            </Field>
            <Field label="Amount ₹"><input className="inp" inputMode="decimal" value={c.amount} onChange={(e) => setClaims((cs) => cs.map((x) => x.key === c.key ? { ...x, amount: e.target.value, autoAmt: false } : x))} /></Field>
            <Field label="Paid on"><input className="inp" type="date" value={c.paid_on} onChange={(e) => setClaims((cs) => cs.map((x) => x.key === c.key ? { ...x, paid_on: e.target.value, autoDate: false } : x))} /></Field>
            <Field label="Mode">
              <select className="inp" value={c.mode} disabled={c.reading} onChange={(e) => setMode(c.key, e.target.value)}>
                {['UPI', 'NEFT', 'IMPS', 'RTGS', 'CARD', 'CHEQUE', 'CASH', 'DIRECT_TO_INSURER', 'OTHER'].map((m) => <option key={m} value={m}>{m.replace(/_/g, ' ')}</option>)}
              </select>
            </Field>
            <Field label={c.mode === DIRECT ? 'Insurer receipt / reference' : 'UTR / reference'}><input className={`inp ${dupUtrs.has(normUtr(c.utr)) ? 'is-low' : ''}`} value={c.utr} onChange={(e) => setClaims((cs) => cs.map((x) => x.key === c.key ? { ...x, utr: e.target.value } : x))} />
              {dupUtrs.has(normUtr(c.utr)) ? <small className="ira-low">Same UTR on another receipt</small> : null}</Field>
            <Field label="Paid by (name)"><input className="inp" value={c.payer_name} onChange={(e) => setClaims((cs) => cs.map((x) => x.key === c.key ? { ...x, payer_name: e.target.value } : x))} /></Field>
            <div className="ira-field">{claims.length > 1 ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => setClaims((cs) => cs.filter((x) => x.key !== c.key))}>Remove</button> : null}</div>
          </div>
        ))}
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setClaims((cs) => [...cs, newClaim()])}>+ Add another payment</button>
        {expected > 0 ? (
          <div className={balance > 0 ? 'ira-warn' : 'ira-ok'} style={{ marginTop: 10 }}>
            Policy {inr(expected)} · {receiptCount} receipt{receiptCount === 1 ? '' : 's'} · Received so far {inr(reported)} (not verified yet) · {balance > 0 ? <strong>Balance {inr(balance)}</strong> : excess > 0 ? <strong>Received {inr(excess)} more than the policy</strong> : <strong>Full amount received</strong>}
            {balance > 0 ? ' — if the customer will not pay this, mark it as a discount on the case after submitting: up to 10% of the premium is approved at once, more needs a manager.' : ' The balance stays open until accounts match the payment with the bank.'}
          </div>
        ) : null}
      </div>

      <div className="ira-section">
        <h4>4. Discount / refund promised to customer</h4>
        {anyDirect ? <div className="ira-warn" style={{ marginBottom: 8 }}>Customer paid the insurance company directly, so any discount promised to the customer is paid back as a refund. Enter it here with the customer's bank details. Untick only if nothing was promised.</div> : null}
        <label className="ira-muted"><input type="checkbox" checked={refund.on} onChange={(e) => setRefund((r) => ({ ...r, on: e.target.checked }))} /> A refund was committed to this customer (customer pays full, we refund later)</label>
        {refund.on ? (
          <>
            <div className="ira-grid-3" style={{ marginTop: 10 }}>
              <Field label="Refund amount ₹ *"><input className="inp" inputMode="decimal" value={refund.amount} onChange={(e) => setRefund((r) => ({ ...r, amount: e.target.value }))} /></Field>
              <Field label="Type *">
                <select className="inp" value={refund.refund_type} onChange={(e) => setRefund((r) => ({ ...r, refund_type: e.target.value as RefundType }))}>
                  {Object.entries(REFUND_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
              <Field label="Approved verbally by"><input className="inp" value={refund.approving_manager} onChange={(e) => setRefund((r) => ({ ...r, approving_manager: e.target.value }))} /></Field>
            </div>
            <Field label="Reason *"><input className="inp" value={refund.reason} onChange={(e) => setRefund((r) => ({ ...r, reason: e.target.value }))} placeholder="e.g. Insurer-approved OD discount passed to customer" /></Field>
            <p className="ira-note">Only insurer-approved discounts, excess payments or other permitted refunds. Commission or premium rebates are not allowed. Refund is paid only after manager approval and verified customer payment.</p>
            <h4 style={{ marginTop: 6 }}>Customer bank details for the refund</h4>
            <div className="ira-grid-3">
              <Field label="Account holder name"><input className="inp" value={refund.beneficiary_name} placeholder={f.customer_name ?? ''} onChange={(e) => setRefund((r) => ({ ...r, beneficiary_name: e.target.value }))} /></Field>
              <Field label="Account number"><input className="inp" inputMode="numeric" autoComplete="off" value={refund.account_no} onChange={(e) => setRefund((r) => ({ ...r, account_no: e.target.value }))} /></Field>
              <Field label="IFSC"><input className="inp inp--uc" value={refund.ifsc} onChange={(e) => setRefund((r) => ({ ...r, ifsc: e.target.value.toUpperCase() }))} /></Field>
              <Field label="Bank name"><input className="inp" value={refund.bank_name} onChange={(e) => setRefund((r) => ({ ...r, bank_name: e.target.value }))} /></Field>
              <Field label="or UPI ID"><input className="inp" value={refund.upi_id} onChange={(e) => setRefund((r) => ({ ...r, upi_id: e.target.value }))} /></Field>
            </div>
            <label className="ira-muted"><input type="checkbox" checked={refund.holder_is_customer} onChange={(e) => setRefund((r) => ({ ...r, holder_is_customer: e.target.checked }))} /> Account holder is the customer</label>
            {refundErrors.length ? <div className="ira-warn" style={{ marginTop: 8 }}>{refundErrors.join(' · ')}</div> : null}
          </>
        ) : null}
      </div>

      <div className="ira-actions" style={{ justifyContent: 'flex-start' }}>
        <button type="button" className="btn btn--primary" disabled={busy || reading} onClick={() => void submit()}>{busy ? 'Submitting…' : 'Submit to Accounts'}</button>
        {missing.length ? <span className="ira-muted">Still needed: {missing.length} field{missing.length > 1 ? 's' : ''}</span> : null}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ bulk
type Preview = ImportSummary<{ row_no: number; status: string; note: string | null; renewal_id: number | null; renewal_no: string | null }>

const STATUS_PILL: Record<string, string> = { new: 'g', skipped: '', duplicate_in_file: '', needs_look: 'w', invalid: 'r' }
const STATUS_TEXT: Record<string, string> = { new: 'New', skipped: 'Already in CRM', duplicate_in_file: 'Repeated in file', needs_look: 'Check: same chassis', invalid: 'Missing data' }

function BulkEntry({ notify, refresh }: ViewProps) {
  const [file, setFile] = useState<File | null>(null)
  const [sha, setSha] = useState('')
  const [parsed, setParsed] = useState<PolicyParse | null>(null)
  const [employees, setEmployees] = useState<Array<{ employee_code: string; employee_name: string; location: string | null }>>([])
  const [posp, setPosp] = useState<Record<string, string>>({})
  const [keepSame, setKeepSame] = useState(true)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [result, setResult] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState<string>('all')

  useEffect(() => { void fetchEmployees().then(setEmployees) }, [])

  const onFile = async (fl: File | undefined) => {
    if (!fl) return
    setBusy(true); setPreview(null); setResult(null); setParsed(null)
    try {
      const grid = await readGrid(fl)
      const p = parsePolicyReport(grid)
      setFile(fl); setSha(await sha256Hex(fl)); setParsed(p)
      setPosp(autoPospMap(p.rows, employees))
      const pv = await importPolicyReport(fl.name, await sha256Hex(fl), p.rows, autoPospMap(p.rows, employees), false, keepSame)
      setPreview(pv)
    } catch (e) { notify(errText(e, 'Could not read the file'), false) } finally { setBusy(false) }
  }

  const pospNames = useMemo(() => [...new Set((parsed?.rows ?? []).map((r) => String(r.posp_name ?? '').trim().toUpperCase()).filter(Boolean))], [parsed])

  const rePreview = async () => {
    if (!parsed || !file) return
    setBusy(true)
    try { setPreview(await importPolicyReport(file.name, sha, parsed.rows, posp, false, keepSame)) } catch (e) { notify(errText(e, 'Preview failed'), false) } finally { setBusy(false) }
  }

  const commit = async () => {
    if (!parsed || !file || !preview) return
    const n = preview.new + (keepSame ? (preview.needs_look ?? 0) : 0)
    if (!window.confirm(`Import ${n} new renewal entr${n === 1 ? 'y' : 'ies'}? Duplicates are skipped.`)) return
    setBusy(true)
    try {
      const r = await importPolicyReport(file.name, sha, parsed.rows, posp, true, keepSame)
      setResult(r); setPreview(null)
      refresh(`Imported ${r.new + (keepSame ? (r.needs_look ?? 0) : 0)} renewals · ${r.skipped ?? 0} skipped`)
    } catch (e) { notify(errText(e, 'Import failed'), false) } finally { setBusy(false) }
  }

  const shown = result ?? preview
  const rowsByNo = useMemo(() => new Map((parsed?.rows ?? []).map((r) => [r.row_no, r])), [parsed])
  const list = (shown?.results ?? []).filter((r) => show === 'all' || r.status === show)

  return (
    <div>
      <div className="ira-section">
        <h4>Upload dealer-portal Policy Summary Report (CSV / Excel)</h4>
        <div className="ira-drop">
          Duplicates are never imported: a policy already in the CRM (same insurer + policy no.) or repeated in the file is skipped.
          <div><input type="file" accept=".csv,.xls,.xlsx" disabled={busy} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = '' }} /></div>
          {busy ? <div>Working…</div> : null}
        </div>
        {parsed ? (
          <div className="ira-note">
            <div><strong>{file?.name}</strong> · {parsed.rows.length} rows · imported fields: {parsed.mapped.length}</div>
            <div>Not imported (sensitive / not needed): {parsed.dropped.join(', ') || '—'}{parsed.ignored.length ? `; also ignored ${parsed.ignored.length} other columns` : ''}</div>
          </div>
        ) : null}
      </div>

      {parsed && pospNames.length ? (
        <div className="ira-section">
          <h4>Salesperson for each POSP name in the file</h4>
          <div className="ira-grid-3">
            {pospNames.map((n) => (
              <Field key={n} label={`${n} (${parsed.rows.filter((r) => String(r.posp_name ?? '').trim().toUpperCase() === n).length} rows)`}>
                <select className="inp" value={posp[n] ?? ''} onChange={(e) => setPosp((p) => ({ ...p, [n]: e.target.value }))}>
                  <option value="">Not assigned</option>
                  {employees.map((e) => <option key={e.employee_code} value={e.employee_code}>{e.employee_name} · {e.location ?? ''}</option>)}
                </select>
              </Field>
            ))}
          </div>
          <label className="ira-muted"><input type="checkbox" checked={keepSame} onChange={(e) => setKeepSame(e.target.checked)} /> Also import rows whose chassis already has another active policy (flagged for review)</label>
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void rePreview()}>Refresh preview</button></div>
        </div>
      ) : null}

      {shown ? (
        <>
          <div className="ira-cards">
            <div className="ira-card ira-card--ok"><span>New</span><strong>{shown.new}</strong><em>{inr(shown.new_total)}</em></div>
            <div className="ira-card"><span>Skipped (duplicates)</span><strong>{shown.skipped ?? 0}</strong></div>
            <div className="ira-card ira-card--warn"><span>Same chassis — check</span><strong>{shown.needs_look ?? 0}</strong></div>
            <div className="ira-card ira-card--bad"><span>Missing data</span><strong>{shown.invalid}</strong></div>
            <div className="ira-card"><span>File total</span><strong>{shown.rows}</strong><em>{inr(shown.gross_total)}</em></div>
          </div>
          {result ? <div className="ira-ok">Import done (batch #{result.batch_id}). Running the same file again will skip every row.</div> : (
            <div className="ira-actions" style={{ justifyContent: 'flex-start', marginBottom: 10 }}>
              <button type="button" className="btn btn--primary" disabled={busy || (shown.new === 0 && !(keepSame && (shown.needs_look ?? 0) > 0))} onClick={() => void commit()}>Import new entries</button>
            </div>
          )}
          <div className="ira-bar">
            <select className="inp inp--compact" value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show">
              <option value="all">All rows</option>
              {Object.entries(STATUS_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="tbl-wrap">
            <table className="tbl ira-tbl">
              <thead><tr><th>Row</th><th>Status</th><th>Insurer</th><th>Policy no.</th><th>Customer</th><th>Reg. no.</th><th>Start</th><th className="num">Gross</th><th>POSP</th><th>Note</th></tr></thead>
              <tbody>
                {list.slice(0, 500).map((r) => {
                  const src = rowsByNo.get(Number(r.row_no))
                  return (
                    <tr key={r.row_no}>
                      <td>{r.row_no}</td>
                      <td><span className={`pill ${STATUS_PILL[r.status] ?? ''}`}>{STATUS_TEXT[r.status] ?? r.status}</span></td>
                      <td>{src?.insurer_name}</td><td>{src?.policy_no}</td><td>{src?.customer_name}</td><td>{src?.reg_no}</td>
                      <td>{fmtDate(src?.start_date)}</td><td className="num">{inr(src?.gross_premium)}</td><td>{src?.posp_name}</td>
                      <td className="ira-muted">{r.note}{r.renewal_no && r.status !== 'skipped' ? ` → ${r.renewal_no}` : ''}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {list.length > 500 ? <p className="ira-note">Showing first 500 of {list.length} rows.</p> : null}
        </>
      ) : !parsed ? <Empty>Choose the report exported from the dealer portal. You will see a preview before anything is saved.</Empty> : null}
    </div>
  )
}
