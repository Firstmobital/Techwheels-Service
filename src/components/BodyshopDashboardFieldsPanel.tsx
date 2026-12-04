import { useEffect, useState, type ReactNode } from 'react'
import { updateRepairCard, type RepairCard } from '../lib/api/bodyshopRepair'
import {
  DAMAGE_SEVERITY_OPTIONS,
  HOLD_REASON_OPTIONS,
  QC_DEFECT_OPTIONS,
  addPartsRequest,
  deletePartsRequest,
  listPartsRequestsForCard,
  updatePartsRequest,
  type PartsRequest,
} from '../lib/api/bodyshopDashboard360'

type Props = {
  card: RepairCard
  onSaved: (card: RepairCard) => void
  notify: (msg: string, ok?: boolean) => void
}

type FieldKey =
  | 'promised_delivery_at' | 'claim_intimated_at' | 'insurance_approved_amount' | 'insurance_approved_at'
  | 'damage_severity' | 'panel_count' | 'standard_hours' | 'hold_reason_code' | 'qc_defect_type'
  | 'short_settlement_reason' | 'paint_material_amount' | 'consumables_amount'

const DATETIME_KEYS: FieldKey[] = ['promised_delivery_at', 'claim_intimated_at', 'insurance_approved_at']
const NUMBER_KEYS: FieldKey[] = ['insurance_approved_amount', 'panel_count', 'standard_hours', 'paint_material_amount', 'consumables_amount']

/** ISO → value for <input type="datetime-local"> in the browser's local time. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromLocalInput(v: string): string | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function draftFromCard(card: RepairCard): Record<FieldKey, string> {
  const out = {} as Record<FieldKey, string>
  const keys: FieldKey[] = [...DATETIME_KEYS, ...NUMBER_KEYS, 'damage_severity', 'hold_reason_code', 'qc_defect_type', 'short_settlement_reason']
  for (const k of keys) {
    const v = card[k]
    out[k] = DATETIME_KEYS.includes(k) ? toLocalInput(v as string | null) : v == null ? '' : String(v)
  }
  return out
}

const isCash = (c: RepairCard) => c.customer_type === 'cash' || c.customer_type === 'foc'

/**
 * Inputs the Bodyshop 360° dashboard needs that no existing tab captures:
 * promised date, approval, damage size, hold reason, defects, invoice split and parts per vehicle.
 */
export default function BodyshopDashboardFieldsPanel({ card, onSaved, notify }: Props) {
  const [draft, setDraft] = useState<Record<FieldKey, string>>(() => draftFromCard(card))
  const [saving, setSaving] = useState(false)
  const [parts, setParts] = useState<PartsRequest[]>([])
  const [partsError, setPartsError] = useState<string | null>(null)
  const [newPart, setNewPart] = useState({ part_description: '', part_number: '', quantity: '1', source: 'order' as 'order' | 'stock', eta_date: '' })

  useEffect(() => { setDraft(draftFromCard(card)) }, [card.id, card.updated_at])

  const loadParts = () => {
    listPartsRequestsForCard(card.id)
      .then((rows) => { setParts(rows); setPartsError(null) })
      .catch((e) => setPartsError(e instanceof Error ? e.message : 'Could not load parts'))
  }
  useEffect(loadParts, [card.id])

  const original = draftFromCard(card)
  const dirtyKeys = (Object.keys(draft) as FieldKey[]).filter((k) => draft[k] !== original[k])
  const set = (k: FieldKey, v: string) => setDraft((d) => ({ ...d, [k]: v }))

  async function save() {
    if (!dirtyKeys.length) return
    const patch: Partial<RepairCard> = {}
    for (const k of dirtyKeys) {
      const v = draft[k]
      if (DATETIME_KEYS.includes(k)) (patch as Record<string, unknown>)[k] = fromLocalInput(v)
      else if (NUMBER_KEYS.includes(k)) (patch as Record<string, unknown>)[k] = v === '' ? null : Number(v)
      else (patch as Record<string, unknown>)[k] = v.trim() === '' ? null : v
    }
    if ('hold_reason_code' in patch) patch.hold_started_at = patch.hold_reason_code ? new Date().toISOString() : null
    setSaving(true)
    try {
      const updated = await updateRepairCard(card.id, patch, { card })
      onSaved(updated)
      notify('Dashboard details saved')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not save dashboard details', false)
    } finally {
      setSaving(false)
    }
  }

  async function addPart() {
    if (!newPart.part_description.trim()) return
    try {
      await addPartsRequest({
        repair_card_id: card.id,
        part_description: newPart.part_description.trim(),
        part_number: newPart.part_number.trim() || null,
        quantity: Number(newPart.quantity) || 1,
        source: newPart.source,
        eta_date: newPart.source === 'order' && newPart.eta_date ? newPart.eta_date : null,
        remarks: null,
      })
      setNewPart({ part_description: '', part_number: '', quantity: '1', source: 'order', eta_date: '' })
      loadParts()
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not add part', false)
    }
  }

  async function partAction(fn: () => Promise<void>) {
    try { await fn(); loadParts() } catch (e) { notify(e instanceof Error ? e.message : 'Could not update part', false) }
  }

  const field = (label: string, input: ReactNode, wide = false) => (
    <label className={`bsdf-field${wide ? ' bsdf-field--wide' : ''}`}>
      <span>{label}</span>
      {input}
    </label>
  )
  const text = (k: FieldKey, type: 'datetime-local' | 'number' | 'text', extra: Record<string, unknown> = {}) => (
    <input type={type} value={draft[k]} onChange={(e) => set(k, e.target.value)} {...extra} />
  )
  const select = (k: FieldKey, opts: readonly { value: string; label: string }[]) => (
    <select value={draft[k]} onChange={(e) => set(k, e.target.value)}>
      <option value="">—</option>
      {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )

  const today = new Date().toISOString().slice(0, 10)
  const openParts = parts.filter((p) => p.status === 'ordered')

  return (
    <section className="bsdf" aria-label="Dashboard details">
      <style>{CSS}</style>
      <div className="bsdf-head">
        <h4>Dashboard details</h4>
        <span>Feeds the Bodyshop 360° dashboard</span>
      </div>

      <div className="bsdf-grid">
        {field('Promised delivery (told to customer)', text('promised_delivery_at', 'datetime-local'))}
        {field('Damage size', select('damage_severity', DAMAGE_SEVERITY_OPTIONS))}
        {field('Panels to repair', text('panel_count', 'number', { min: 0, max: 60, step: 1 }))}
        {field('Standard hours (job)', text('standard_hours', 'number', { min: 0, step: 0.5 }))}
        {field('Hold reason (if on hold)', select('hold_reason_code', HOLD_REASON_OPTIONS))}
        {field('QC defect type (if QC failed)', select('qc_defect_type', QC_DEFECT_OPTIONS))}
        {!isCash(card) ? (
          <>
            {field('Claim intimated at', text('claim_intimated_at', 'datetime-local'))}
            {field('Insurance approved at', text('insurance_approved_at', 'datetime-local'))}
            {field('Insurance approved amount (₹)', text('insurance_approved_amount', 'number', { min: 0, step: 1 }))}
            {field('Short-settlement reason', text('short_settlement_reason', 'text', { placeholder: 'e.g. depreciation, part rejected' }))}
          </>
        ) : null}
        {field('Paint & material on invoice (₹)', text('paint_material_amount', 'number', { min: 0, step: 1 }))}
        {field('Consumables on invoice (₹)', text('consumables_amount', 'number', { min: 0, step: 1 }))}
      </div>
      <div className="bsdf-actions">
        <button type="button" className="btn btn--primary btn--sm" disabled={saving || !dirtyKeys.length} onClick={save}>
          {saving ? 'Saving…' : dirtyKeys.length ? `Save ${dirtyKeys.length} change${dirtyKeys.length === 1 ? '' : 's'}` : 'Saved'}
        </button>
        {dirtyKeys.length ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDraft(original)}>Discard</button> : null}
      </div>

      <div className="bsdf-head bsdf-head--sub">
        <h4>Parts for this vehicle</h4>
        <span>{openParts.length} pending{openParts.some((p) => p.eta_date && p.eta_date < today) ? ' · some past ETA' : ''}</span>
      </div>
      {partsError ? <p className="bsdf-note">{partsError}</p> : null}
      {parts.length ? (
        <div className="bsdf-scroll">
          <table className="bsdf-tbl">
            <thead><tr><th>Part</th><th>Qty</th><th>Source</th><th>Ordered</th><th>ETA</th><th>Status</th><th /></tr></thead>
            <tbody>
              {parts.map((p) => {
                const late = p.status === 'ordered' && p.eta_date && p.eta_date < today
                return (
                  <tr key={p.id}>
                    <td>{p.part_description}{p.part_number ? <div className="bsdf-muted">{p.part_number}</div> : null}</td>
                    <td>{p.quantity}</td>
                    <td>{p.source === 'stock' ? 'Stock' : 'Order'}</td>
                    <td>{new Date(p.ordered_at).toLocaleDateString('en-IN')}</td>
                    <td style={late ? { color: '#B91C1C', fontWeight: 600 } : undefined}>{p.eta_date ?? '—'}</td>
                    <td>{p.status === 'received' ? 'Received' : p.status === 'cancelled' ? 'Cancelled' : 'Pending'}</td>
                    <td className="bsdf-row-actions">
                      {p.status === 'ordered' ? (
                        <button type="button" className="btn btn--soft btn--sm" onClick={() => partAction(() => updatePartsRequest(p.id, { status: 'received', received_at: new Date().toISOString() }))}>Mark received</button>
                      ) : null}
                      <button type="button" className="btn btn--ghost btn--sm" aria-label={`Remove ${p.part_description}`} onClick={() => partAction(() => deletePartsRequest(p.id))}>Remove</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : <p className="bsdf-note">No parts added yet.</p>}
      <div className="bsdf-grid bsdf-grid--parts">
        <label className="bsdf-field bsdf-field--wide"><span>Part description</span>
          <input value={newPart.part_description} onChange={(e) => setNewPart((p) => ({ ...p, part_description: e.target.value }))} placeholder="e.g. Front bumper" />
        </label>
        <label className="bsdf-field"><span>Part number</span>
          <input value={newPart.part_number} onChange={(e) => setNewPart((p) => ({ ...p, part_number: e.target.value }))} />
        </label>
        <label className="bsdf-field"><span>Qty</span>
          <input type="number" min={1} step={1} value={newPart.quantity} onChange={(e) => setNewPart((p) => ({ ...p, quantity: e.target.value }))} />
        </label>
        <label className="bsdf-field"><span>Source</span>
          <select value={newPart.source} onChange={(e) => setNewPart((p) => ({ ...p, source: e.target.value as 'order' | 'stock' }))}>
            <option value="order">Ordered</option>
            <option value="stock">From stock</option>
          </select>
        </label>
        {newPart.source === 'order' ? (
          <label className="bsdf-field"><span>ETA</span>
            <input type="date" value={newPart.eta_date} onChange={(e) => setNewPart((p) => ({ ...p, eta_date: e.target.value }))} />
          </label>
        ) : null}
      </div>
      <div className="bsdf-actions">
        <button type="button" className="btn btn--soft btn--sm" disabled={!newPart.part_description.trim()} onClick={addPart}>Add part</button>
      </div>
    </section>
  )
}

const CSS = `
.bsdf { border: 1px solid var(--border, #E2E8F0); border-radius: 10px; padding: 14px; margin: 12px 0; background: #fff; display: flex; flex-direction: column; gap: 10px; }
.bsdf-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.bsdf-head h4 { margin: 0; font-size: 14px; }
.bsdf-head span, .bsdf-note, .bsdf-muted { font-size: 12px; color: #475569; margin: 0; }
.bsdf-head--sub { margin-top: 8px; padding-top: 10px; border-top: 1px solid var(--border, #E2E8F0); }
.bsdf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
.bsdf-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #475569; }
.bsdf-field--wide { grid-column: span 2; }
.bsdf-field input, .bsdf-field select { font: inherit; font-size: 13px; color: #0F172A; border: 1px solid #CBD5E1; border-radius: 8px; padding: 7px 9px; min-height: 36px; background: #fff; width: 100%; box-sizing: border-box; }
.bsdf-actions { display: flex; gap: 8px; }
.bsdf-scroll { overflow-x: auto; }
.bsdf-tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.bsdf-tbl th { text-align: left; font-weight: 500; color: #475569; padding: 6px; border-bottom: 1px solid #E2E8F0; }
.bsdf-tbl td { padding: 6px; border-bottom: 1px solid #F1F5F9; vertical-align: top; }
.bsdf-row-actions { display: flex; gap: 6px; justify-content: flex-end; }
@media (max-width: 560px) { .bsdf-field--wide { grid-column: auto; } }
`
