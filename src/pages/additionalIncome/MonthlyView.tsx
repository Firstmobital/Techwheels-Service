import { useEffect, useMemo, useState } from 'react'
import {
  BASIS_LABEL,
  CATEGORY_LABEL,
  computePayout,
  createInvoice,
  fetchGrnLines,
  rateLabel,
  type GrnLine,
  type IncomeInvoice,
  type MonthlyRow,
} from '../../lib/api/additionalIncome'
import { errText, formatDate, formatInr, formatQty, Modal, monthLabel, StatusPill, todayYmd } from './shared'

export function MonthlyView({ rows, loading, rollup, canModify, onRaise, onOpenInvoice, onDrill }: {
  rows: MonthlyRow[]
  loading: boolean
  rollup: boolean
  canModify: boolean
  onRaise: (r: MonthlyRow) => void
  onOpenInvoice: (invoiceId: number) => void
  onDrill: (r: MonthlyRow) => void
}) {
  const months = useMemo(() => {
    const map = new Map<string, MonthlyRow[]>()
    for (const r of rows) {
      const list = map.get(r.period_month) ?? []
      list.push(r)
      map.set(r.period_month, list)
    }
    return [...map.entries()]
  }, [rows])

  if (loading) return <div className="ai-empty">Loading…</div>
  if (rows.length === 0) {
    return (
      <div className="ai-empty">
        No matching purchases in this period. Upload the GRN report (Imports → GRN Report), add a manual purchase,
        or check the part patterns under <strong>Companies &amp; rates</strong>.
      </div>
    )
  }

  return (
    <div className="tbl-wrap">
      <table className="tbl ai-tbl">
        <thead>
          <tr>
            <th>Company</th>
            {rollup ? null : <th>Branch</th>}
            <th className="text-right">GRN qty</th>
            <th className="text-right">Manual qty</th>
            <th className="text-right">Total qty</th>
            <th className="text-right">Purchase ₹</th>
            <th className="text-right">Committed rate</th>
            <th className="text-right">Payout ₹</th>
            <th>Invoice</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {months.map(([month, list]) => {
            const tot = list.reduce((a, r) => ({ qty: a.qty + r.quantity, amt: a.amt + r.purchase_amount, pay: a.pay + r.payout }), { qty: 0, amt: 0, pay: 0 })
            return [
              <tr key={`h-${month}`} className="ai-month-row">
                <td colSpan={rollup ? 9 : 10}>
                  <strong>{monthLabel(month)}</strong>
                  <span className="ai-muted"> · {formatQty(tot.qty)} qty · purchase {formatInr(tot.amt)} · payout <strong>{formatInr(tot.pay)}</strong></span>
                </td>
              </tr>,
              ...list.map((r) => {
                const zeroRate = r.rate === 0
                return (
                  <tr key={`${month}-${r.program_id}-${r.branch}`}>
                    <td>
                      <span className="strong">{r.company_name}</span>
                      <span className="ai-sub">{CATEGORY_LABEL[r.category]}</span>
                    </td>
                    {rollup ? null : <td>{r.branch_label}</td>}
                    <td className="text-right num">
                      {r.grn_lines > 0 ? (
                        <button type="button" className="ai-link" onClick={() => onDrill(r)} title="See GRN lines">
                          {formatQty(r.grn_quantity)} <span className="ai-muted">({r.grn_lines})</span>
                        </button>
                      ) : '—'}
                    </td>
                    <td className="text-right num">{r.manual_quantity ? formatQty(r.manual_quantity) : '—'}</td>
                    <td className="text-right num strong">{formatQty(r.quantity)} <span className="ai-muted">{r.unit_label === 'Litre' ? 'L' : r.unit_label}</span></td>
                    <td className="text-right num">{r.purchase_amount ? formatInr(r.purchase_amount) : '—'}</td>
                    <td className="text-right num">{zeroRate ? <span className="pill w">Set rate</span> : rateLabel(r.basis, r.rate, r.unit_label)}</td>
                    <td className="text-right num strong">{formatInr(r.payout, 2)}</td>
                    <td>
                      {r.invoice_id ? (
                        <button type="button" className="ai-link" onClick={() => onOpenInvoice(r.invoice_id!)}>
                          {r.invoice_no}
                        </button>
                      ) : null}{' '}
                      <StatusPill status={r.invoice_status} />
                    </td>
                    <td className="text-right">
                      {!r.invoice_id && canModify ? (
                        <button type="button" className="btn btn--sm btn--primary" disabled={zeroRate || r.payout <= 0} onClick={() => onRaise(r)}
                          title={zeroRate ? 'Set the committed rate under Companies & rates first' : undefined}>
                          Raise invoice
                        </button>
                      ) : null}
                    </td>
                  </tr>
                )
              }),
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}

export function GrnLinesModal({ row, onClose }: { row: MonthlyRow; onClose: () => void }) {
  const [lines, setLines] = useState<GrnLine[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchGrnLines(row.program_id, row.period_month, row.branch)
      .then((l) => { if (live) setLines(l) })
      .catch((e) => { if (live) setErr(errText(e, 'Could not load GRN lines')) })
    return () => { live = false }
  }, [row])
  return (
    <Modal title={`${row.company_name} · ${monthLabel(row.period_month)}`} sub={`GRN lines · ${row.branch_label}`} onClose={onClose} wide>
      <div className="modal__body">
        {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
        {!lines && !err ? <div className="ai-empty">Loading…</div> : null}
        {lines ? (
          <div className="tbl-wrap">
            <table className="tbl ai-tbl">
              <thead>
                <tr>
                  <th>Invoice date</th><th>Branch</th><th>Part</th><th>SAP invoice</th>
                  <th className="text-right">GRN qty</th><th className="text-right">{row.unit_label}</th><th className="text-right">Net ₹</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.grn_id}>
                    <td>{formatDate(l.invoice_date)}</td>
                    <td>{l.branch_label}</td>
                    <td><span className="mono">{l.part_no}</span><span className="ai-sub">{l.part_description ?? ''}</span></td>
                    <td className="mono">{l.sap_invoice_no ?? '—'}</td>
                    <td className="text-right num">{formatQty(l.recd_qty)}</td>
                    <td className="text-right num strong">{formatQty(l.quantity)}</td>
                    <td className="text-right num">{l.amount ? formatInr(l.amount, 2) : '—'}</td>
                  </tr>
                ))}
                <tr className="ai-total">
                  <td colSpan={5}>Total</td>
                  <td className="text-right num">{formatQty(lines.reduce((a, l) => a + l.quantity, 0))}</td>
                  <td className="text-right num">{formatInr(lines.reduce((a, l) => a + l.amount, 0), 2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

export function RaiseInvoiceModal({ row, onClose, onDone }: {
  row: MonthlyRow
  onClose: () => void
  onDone: (inv: IncomeInvoice) => void
}) {
  const [qty, setQty] = useState(String(Number(row.quantity.toFixed(3))))
  const [amt, setAmt] = useState(String(Number(row.purchase_amount.toFixed(2))))
  const [rate, setRate] = useState(String(row.rate))
  const [date, setDate] = useState(todayYmd())
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const q = Number(qty) || 0
  const a = Number(amt) || 0
  const rt = Number(rate) || 0
  const taxable = computePayout(row.basis, rt, q, a)
  const gst = Math.round(taxable * row.gst_rate) / 100
  const qtyChanged = Math.abs(q - row.quantity) > 0.0005
  const amtChanged = Math.abs(a - row.purchase_amount) > 0.005
  const rateChanged = Math.abs(rt - row.rate) > 0.00005

  const submit = async () => {
    setBusy(true)
    setErr(null)
    try {
      const inv = await createInvoice({
        programId: row.program_id,
        month: row.period_month,
        branch: row.branch,
        invoiceDate: date,
        quantity: qtyChanged ? q : null,
        amount: amtChanged ? a : null,
        rate: rateChanged ? rt : null,
        notes: notes.trim() || null,
      })
      onDone(inv)
    } catch (e) {
      setErr(errText(e, 'Could not raise the invoice'))
      setBusy(false)
    }
  }

  return (
    <Modal title={`Raise invoice · ${row.company_name}`} sub={`${monthLabel(row.period_month)} · ${row.branch_label} · ${BASIS_LABEL[row.basis]}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit() }} noValidate>
        <div className="modal__body">
          <div className="ai-note">
            From data: GRN {formatQty(row.grn_quantity)} + manual {formatQty(row.manual_quantity)} = <strong>{formatQty(row.quantity)} {row.unit_label}</strong>,
            purchase {formatInr(row.purchase_amount, 2)}. Change a figure below only if the company's statement differs.
          </div>
          <div className="ai-grid-2">
            <label className="field"><span className="label">Quantity ({row.unit_label})</span>
              <input className="inp" type="number" step="0.001" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
            <label className="field"><span className="label">Purchase value (₹)</span>
              <input className="inp" type="number" step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
            <label className="field"><span className="label">Rate ({row.basis === 'percent' ? '%' : `₹ per ${row.basis === 'per_litre' ? 'litre' : row.unit_label}`})</span>
              <input className="inp" type="number" step="0.0001" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
            <label className="field"><span className="label">Invoice date</span>
              <input className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          </div>
          <label className="field"><span className="label">Notes on invoice (optional)</span>
            <textarea className="inp ai-textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Scheme ref / PO no." /></label>
          <div className="ai-preview">
            <div><span>Taxable value</span><strong>{formatInr(taxable, 2)}</strong></div>
            <div><span>GST @ {row.gst_rate}%</span><strong>{formatInr(gst, 2)}</strong></div>
            <div className="ai-preview__total"><span>Invoice total</span><strong>{formatInr(taxable + gst, 2)}</strong></div>
          </div>
          {err ? <div className="brx-settle-banner is-error ai-mt" role="alert">{err}</div> : null}
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={busy || taxable <= 0}>{busy ? 'Raising…' : 'Raise invoice'}</button>
        </div>
      </form>
    </Modal>
  )
}
