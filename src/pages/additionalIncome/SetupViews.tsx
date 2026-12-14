import { useEffect, useState } from 'react'
import {
  addManualPurchase,
  BASIS_LABEL,
  BRANCH_OPTIONS,
  branchLabel,
  CATEGORY_LABEL,
  deleteManualPurchase,
  deleteProgram,
  fetchUnmappedBrands,
  rateLabel,
  saveProgram,
  saveSettings,
  type IncomeCategory,
  type IncomeProgram,
  type IncomeProgramInput,
  type IncomeSettings,
  type ManualPurchase,
  type PayoutBasis,
  type UnmappedBrand,
} from '../../lib/api/additionalIncome'
import { errText, formatInr, formatQty, Modal, monthLabel, monthStart } from './shared'

// ─── Companies & rates ────────────────────────────────────────────────────────
export function ProgramsView({ programs, canModify, onChanged, onError }: {
  programs: IncomeProgram[]
  canModify: boolean
  onChanged: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [edit, setEdit] = useState<IncomeProgram | 'new' | null>(null)
  const [unmapped, setUnmapped] = useState<UnmappedBrand[] | null>(null)

  useEffect(() => {
    let live = true
    fetchUnmappedBrands().then((u) => { if (live) setUnmapped(u) }).catch(() => { if (live) setUnmapped([]) })
    return () => { live = false }
  }, [programs])

  const remove = async (p: IncomeProgram) => {
    if (!window.confirm(`Delete ${p.company_name}? Its manual purchases are deleted too.`)) return
    try { await deleteProgram(p.id); onChanged(`${p.company_name} deleted`) } catch (e) { onError(errText(e, 'Could not delete')) }
  }

  return (
    <>
      <div className="ai-bar">
        <span className="ai-muted">Each company: which part numbers count as its purchase, and the payout it has committed.</span>
        {canModify ? <button type="button" className="btn btn--sm btn--primary" onClick={() => setEdit('new')}>Add company</button> : null}
      </div>
      <div className="tbl-wrap">
        <table className="tbl ai-tbl">
          <thead>
            <tr>
              <th>Company</th><th>Category</th><th>Part numbers</th><th>Payout basis</th>
              <th className="text-right">Committed rate</th><th className="text-right">GST</th><th>Bill to</th><th>Status</th><th />
            </tr>
          </thead>
          <tbody>
            {programs.map((p) => (
              <tr key={p.id} className={p.is_active ? '' : 'ai-row-cancelled'}>
                <td className="strong">{p.company_name}</td>
                <td>{CATEGORY_LABEL[p.category]}</td>
                <td className="mono">{p.part_patterns.join(', ') || '—'}</td>
                <td>{BASIS_LABEL[p.basis]}</td>
                <td className="text-right num">{p.rate === 0 ? <span className="pill w">Not set</span> : rateLabel(p.basis, p.rate, p.unit_label)}</td>
                <td className="text-right num">{p.gst_rate}%</td>
                <td>{p.bill_to_name || p.company_name}{p.bill_to_gstin ? <span className="ai-sub mono">{p.bill_to_gstin}</span> : <span className="ai-sub">GSTIN not set</span>}</td>
                <td>{p.is_active ? <span className="pill g">Active</span> : <span className="pill">Inactive</span>}</td>
                <td className="text-right ai-actions">
                  {canModify ? (
                    <>
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => setEdit(p)}>Edit</button>
                      <button type="button" className="btn btn--sm btn--quiet" onClick={() => void remove(p)}>Delete</button>
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {unmapped && unmapped.length > 0 ? (
        <div className="ai-unmapped">
          <h4>Brand codes in the GRN not linked to any company</h4>
          <p className="ai-muted">Tata accessory / consumable part numbers start with 8855 + a 4-letter brand code. Add a company with pattern <span className="mono">8855CODE%</span> if it pays a margin.</p>
          <div className="ai-chips">
            {unmapped.map((u) => (
              <span key={u.brand_code} className="ai-chip" title={u.sample ?? ''}>
                <span className="mono strong">{u.brand_code}</span> · {u.parts} part{u.parts === 1 ? '' : 's'} · {u.grn_lines} line{u.grn_lines === 1 ? '' : 's'}
                {u.sample ? <span className="ai-muted"> · {u.sample}</span> : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {edit ? (
        <ProgramModal program={edit === 'new' ? null : edit} onClose={() => setEdit(null)}
          onSaved={(name) => { setEdit(null); onChanged(`${name} saved`) }} />
      ) : null}
    </>
  )
}

const EMPTY_PROGRAM: IncomeProgramInput = {
  company_name: '', category: 'lubricant', part_patterns: [], basis: 'per_litre', rate: 0, qty_divisor: 1000,
  unit_label: 'Litre', gst_rate: 18, bill_to_name: null, bill_to_gstin: null, bill_to_address: null, bill_to_state: null,
  effective_from: null, effective_to: null, is_active: true, notes: null,
}

function ProgramModal({ program, onClose, onSaved }: { program: IncomeProgram | null; onClose: () => void; onSaved: (name: string) => void }) {
  const [f, setF] = useState<IncomeProgramInput>(() => {
    if (!program) return EMPTY_PROGRAM
    const { id: _id, ...rest } = program
    void _id
    return rest
  })
  const [patterns, setPatterns] = useState(f.part_patterns.join(', '))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof IncomeProgramInput>(k: K, v: IncomeProgramInput[K]) => setF((p) => ({ ...p, [k]: v }))
  const txt = (v: string) => (v.trim() ? v.trim() : null)

  const submit = async () => {
    if (!f.company_name.trim()) { setErr('Company name is required'); return }
    const pats = patterns.split(/[,\n]/).map((s) => s.trim().toUpperCase()).filter(Boolean)
      .map((s) => (s.includes('%') || s.includes('_') ? s : `${s}%`))
    setBusy(true); setErr(null)
    try {
      await saveProgram(program?.id ?? null, { ...f, company_name: f.company_name.trim(), part_patterns: pats })
      onSaved(f.company_name.trim())
    } catch (e) { setErr(errText(e, 'Could not save')); setBusy(false) }
  }

  return (
    <Modal title={program ? `Edit ${program.company_name}` : 'Add company'} sub="Payout scheme for one oil / paint company" onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit() }} noValidate>
        <div className="modal__body">
          <div className="ai-grid-3">
            <label className="field"><span className="label">Company name</span>
              <input className="inp" value={f.company_name} onChange={(e) => set('company_name', e.target.value)} placeholder="e.g. Castrol India Ltd" /></label>
            <label className="field"><span className="label">Category</span>
              <select className="sel" value={f.category} onChange={(e) => set('category', e.target.value as IncomeCategory)}>
                {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            <label className="field"><span className="label">Status</span>
              <select className="sel" value={f.is_active ? '1' : '0'} onChange={(e) => set('is_active', e.target.value === '1')}>
                <option value="1">Active</option><option value="0">Inactive</option>
              </select></label>
          </div>
          <label className="field"><span className="label">Part numbers that count (comma separated)</span>
            <input className="inp mono" value={patterns} onChange={(e) => setPatterns(e.target.value)} placeholder="8855CAST, 8855PETR0034" />
            <span className="ai-hint">A prefix matches every part starting with it (8855CAST → all Castrol). Use a full part number to pick one part. Leave blank if you only enter purchases manually.</span>
          </label>
          <div className="ai-grid-3">
            <label className="field"><span className="label">Payout basis</span>
              <select className="sel" value={f.basis} onChange={(e) => set('basis', e.target.value as PayoutBasis)}>
                {Object.entries(BASIS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
            <label className="field"><span className="label">Committed rate ({f.basis === 'percent' ? '%' : '₹'})</span>
              <input className="inp" type="number" step="0.0001" value={f.rate} onChange={(e) => set('rate', Number(e.target.value))} /></label>
            <label className="field"><span className="label">GST on invoice (%)</span>
              <input className="inp" type="number" step="0.01" value={f.gst_rate} onChange={(e) => set('gst_rate', Number(e.target.value))} /></label>
            <label className="field"><span className="label">Unit name</span>
              <input className="inp" value={f.unit_label} onChange={(e) => set('unit_label', e.target.value)} /></label>
            <label className="field"><span className="label">GRN qty ÷ (to get unit)</span>
              <input className="inp" type="number" step="1" value={f.qty_divisor} onChange={(e) => set('qty_divisor', Number(e.target.value) || 1)} />
              <span className="ai-hint">Oil / paint GRN qty is in ml → 1000 gives litres.</span></label>
          </div>
          <h4 className="ai-h4">Bill to (shown on the invoice)</h4>
          <div className="ai-grid-3">
            <label className="field"><span className="label">Legal name</span>
              <input className="inp" value={f.bill_to_name ?? ''} onChange={(e) => set('bill_to_name', txt(e.target.value))} placeholder={f.company_name || 'Same as company'} /></label>
            <label className="field"><span className="label">GSTIN</span>
              <input className="inp mono" value={f.bill_to_gstin ?? ''} onChange={(e) => set('bill_to_gstin', txt(e.target.value.toUpperCase()))} /></label>
            <label className="field"><span className="label">State</span>
              <input className="inp" value={f.bill_to_state ?? ''} onChange={(e) => set('bill_to_state', txt(e.target.value))} placeholder="Rajasthan" />
              <span className="ai-hint">Same state as ours → CGST + SGST; other state → IGST.</span></label>
          </div>
          <label className="field"><span className="label">Address</span>
            <textarea className="inp ai-textarea" value={f.bill_to_address ?? ''} onChange={(e) => set('bill_to_address', txt(e.target.value))} /></label>
          <label className="field"><span className="label">Notes (scheme details, contact)</span>
            <textarea className="inp ai-textarea" value={f.notes ?? ''} onChange={(e) => set('notes', txt(e.target.value))} /></label>
          {err ? <div className="brx-settle-banner is-error ai-mt">{err}</div> : null}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  )
}

// ─── Manual purchases ─────────────────────────────────────────────────────────
export function ManualView({ programs, entries, canModify, defaultMonth, onChanged, onError }: {
  programs: IncomeProgram[]
  entries: ManualPurchase[]
  canModify: boolean
  defaultMonth: string
  onChanged: (msg: string) => void
  onError: (msg: string) => void
}) {
  const active = programs.filter((p) => p.is_active)
  const [programId, setProgramId] = useState<number | ''>(active[0]?.id ?? '')
  const [month, setMonth] = useState(defaultMonth)
  const [branch, setBranch] = useState('ALL')
  const [qty, setQty] = useState('')
  const [amt, setAmt] = useState('')
  const [ref, setRef] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const byId = new Map(programs.map((p) => [p.id, p]))
  const unit = programId ? byId.get(programId)?.unit_label ?? 'Litre' : 'Litre'

  const add = async () => {
    if (!programId) { onError('Pick a company'); return }
    if (!Number(qty) && !Number(amt)) { onError('Enter quantity or amount'); return }
    setBusy(true)
    try {
      await addManualPurchase({
        program_id: programId, period_month: monthStart(month), branch,
        quantity: Number(qty) || 0, amount: Number(amt) || 0,
        reference: ref.trim() || null, notes: notes.trim() || null,
      })
      setQty(''); setAmt(''); setRef(''); setNotes('')
      onChanged('Purchase added')
    } catch (e) { onError(errText(e, 'Could not save')) } finally { setBusy(false) }
  }

  const remove = async (m: ManualPurchase) => {
    if (!window.confirm('Delete this purchase entry?')) return
    try { await deleteManualPurchase(m.id); onChanged('Purchase deleted') } catch (e) { onError(errText(e, 'Could not delete')) }
  }

  return (
    <>
      <p className="ai-muted ai-intro">
        Purchases that are not in the Tata GRN (bought from the local distributor, or the company's own statement).
        They add to the GRN figure for that month. Use a negative quantity to correct the GRN.
      </p>
      {canModify ? (
        <form className="ai-manual-form" onSubmit={(e) => { e.preventDefault(); if (!busy) void add() }}>
          <label className="field"><span className="label">Company</span>
            <select className="sel" value={programId} onChange={(e) => setProgramId(Number(e.target.value) || '')}>
              <option value="">Pick…</option>
              {active.map((p) => <option key={p.id} value={p.id}>{p.company_name}</option>)}
            </select></label>
          <label className="field"><span className="label">Month</span>
            <input className="inp" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
          <label className="field"><span className="label">Branch</span>
            <select className="sel" value={branch} onChange={(e) => setBranch(e.target.value)}>
              {BRANCH_OPTIONS.map((b) => <option key={b.code} value={b.code}>{b.label}</option>)}
            </select></label>
          <label className="field"><span className="label">Quantity ({unit})</span>
            <input className="inp" type="number" step="0.001" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
          <label className="field"><span className="label">Purchase value (₹)</span>
            <input className="inp" type="number" step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
          <label className="field"><span className="label">Bill / reference</span>
            <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
          <label className="field ai-span-2"><span className="label">Notes</span>
            <input className="inp" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="ai-manual-form__btn"><button type="submit" className="btn btn--primary" disabled={busy}>{busy ? 'Saving…' : 'Add purchase'}</button></div>
        </form>
      ) : null}
      {entries.length === 0 ? <div className="ai-empty">No manual purchases in this period.</div> : (
        <div className="tbl-wrap">
          <table className="tbl ai-tbl">
            <thead>
              <tr><th>Month</th><th>Company</th><th>Branch</th><th className="text-right">Quantity</th><th className="text-right">Value</th><th>Reference</th><th>Added by</th><th /></tr>
            </thead>
            <tbody>
              {entries.map((m) => {
                const p = byId.get(m.program_id)
                return (
                  <tr key={m.id}>
                    <td>{monthLabel(m.period_month)}</td>
                    <td className="strong">{p?.company_name ?? `#${m.program_id}`}</td>
                    <td>{branchLabel(m.branch)}</td>
                    <td className="text-right num">{formatQty(m.quantity)} {p?.unit_label === 'Litre' ? 'L' : p?.unit_label}</td>
                    <td className="text-right num">{m.amount ? formatInr(m.amount, 2) : '—'}</td>
                    <td>{m.reference ?? '—'}{m.notes ? <span className="ai-sub">{m.notes}</span> : null}</td>
                    <td className="ai-muted">{m.created_by ?? '—'}</td>
                    <td className="text-right">{canModify ? <button type="button" className="btn btn--sm btn--quiet" onClick={() => void remove(m)}>Delete</button> : null}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

// ─── Settings ─────────────────────────────────────────────────────────────────
export function SettingsView({ settings, canModify, onChanged, onError }: {
  settings: IncomeSettings | null
  canModify: boolean
  onChanged: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [f, setF] = useState<Omit<IncomeSettings, 'id'> | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!settings) return
    const { id: _id, ...rest } = settings
    void _id
    setF(rest)
  }, [settings])
  if (!f) return <div className="ai-empty">Loading…</div>
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => (p ? { ...p, [k]: v } : p))
  const txt = (v: string) => (v.trim() ? v : null)
  const nextNo = `${f.invoice_prefix}${String(f.next_no).padStart(f.pad_width, '0')}`

  const save = async () => {
    setBusy(true)
    try { await saveSettings(f); onChanged('Settings saved') } catch (e) { onError(errText(e, 'Could not save')) } finally { setBusy(false) }
  }

  return (
    <form className="ai-settings" onSubmit={(e) => { e.preventDefault(); if (!busy) void save() }}>
      <h4 className="ai-h4">Our details on the invoice</h4>
      <div className="ai-grid-3">
        <label className="field"><span className="label">Legal name</span>
          <input className="inp" value={f.legal_name} disabled={!canModify} onChange={(e) => set('legal_name', e.target.value)} /></label>
        <label className="field"><span className="label">GSTIN</span>
          <input className="inp mono" value={f.gstin ?? ''} disabled={!canModify} onChange={(e) => set('gstin', txt(e.target.value.toUpperCase()))} /></label>
        <label className="field"><span className="label">PAN</span>
          <input className="inp mono" value={f.pan ?? ''} disabled={!canModify} onChange={(e) => set('pan', txt(e.target.value.toUpperCase()))} /></label>
        <label className="field"><span className="label">State</span>
          <input className="inp" value={f.state} disabled={!canModify} onChange={(e) => set('state', e.target.value)} /></label>
        <label className="field"><span className="label">SAC code</span>
          <input className="inp mono" value={f.sac_code ?? ''} disabled={!canModify} onChange={(e) => set('sac_code', txt(e.target.value))} placeholder="as advised by your CA" /></label>
      </div>
      <label className="field"><span className="label">Address</span>
        <textarea className="inp ai-textarea" value={f.address} disabled={!canModify} onChange={(e) => set('address', e.target.value)} /></label>
      <label className="field"><span className="label">Bank details (printed on invoice)</span>
        <textarea className="inp ai-textarea" value={f.bank_details ?? ''} disabled={!canModify} onChange={(e) => set('bank_details', txt(e.target.value))} placeholder={'Bank: …\nA/c no: …\nIFSC: …'} /></label>
      <h4 className="ai-h4">Invoice numbering</h4>
      <div className="ai-grid-3">
        <label className="field"><span className="label">Prefix</span>
          <input className="inp mono" value={f.invoice_prefix} disabled={!canModify} onChange={(e) => set('invoice_prefix', e.target.value)} placeholder="AI/26-27/" /></label>
        <label className="field"><span className="label">Next number</span>
          <input className="inp" type="number" min={1} value={f.next_no} disabled={!canModify} onChange={(e) => set('next_no', Math.max(1, Number(e.target.value) || 1))} /></label>
        <label className="field"><span className="label">Digits</span>
          <input className="inp" type="number" min={0} max={8} value={f.pad_width} disabled={!canModify} onChange={(e) => set('pad_width', Math.min(8, Math.max(0, Number(e.target.value) || 0)))} /></label>
      </div>
      <p className="ai-muted">Next invoice: <span className="mono strong">{nextNo}</span></p>
      {canModify ? <div><button type="submit" className="btn btn--primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button></div> : null}
    </form>
  )
}
