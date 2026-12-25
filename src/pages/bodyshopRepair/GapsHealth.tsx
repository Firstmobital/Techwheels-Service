// "Gaps & health" tab of the Repair Tracker: cars and invoices that DMS or Reception know about but the
// tracker does not (or has wrong). Was a pill on the classic page (removed with it in #54); same RPC.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { DateRange } from '../../components/DateRangeFilter'
import {
  bootstrapVisitFromDmsGap,
  buildAccidentIntakeReceptionUrl,
  countTrackerGapsByChip,
  getDmsCardPreview,
  isGapBeforeTracker,
  listTrackerGaps,
  TRACKER_GAP_CHIP_LABELS,
  TRACKER_GAP_LABELS,
  trackerGapMatchesChip,
  type DmsCardPreview,
  type TrackerGapChip,
  type TrackerGapRow,
} from '../../lib/api/bodyshopDmsMissing'
import { getBodyshopIntegritySummary, type IntegritySummaryRow } from '../../lib/api/bodyshopIntegrity'
import { listReceptionEmployees, lookupVehicleByRegNumber, type ReceptionEmployeeOption } from '../../lib/api/reception'
import { getModelNames } from '../../lib/api/settings'
import { filterAccidentBodyshopAdvisors, formatDmsAdvisorHint, matchModelFromDmsHint, portalToFuel } from '../../lib/bodyshopDmsPrefill'
import { CarDialog } from './CarDialog'
import { fmtDate, inr } from './carFormat'
import { downloadGapsExcel } from './trackerExports'
import { rangeForPeriod, type PeriodPreset } from './useRepairBoard'

const CHIPS = Object.keys(TRACKER_GAP_CHIP_LABELS) as TrackerGapChip[]
const SOURCES = ['Walk-in', 'Self', 'Driver Pickup', 'RSA']

function errText(e: unknown, fallback: string): string {
  const { code, message } = (e ?? {}) as { code?: string; message?: string }
  if (code === '57014') return 'This period is too long to check in one go. Pick a shorter period.'
  return message || fallback
}

const isNotOnTracker = (r: TrackerGapRow) => r.gap_type === 'jc_missing' || r.gap_type === 'jc_missing_extra_visit'

export default function GapsHealth({ periods, branches, isAdmin }: {
  periods: { value: PeriodPreset; label: string }[]
  branches: string[]
  isAdmin: boolean
}) {
  // This month, not all time: all time is close to the database's 8 s limit.
  const [period, setPeriod] = useState<PeriodPreset>('this-month')
  const [custom, setCustom] = useState<DateRange>({ from: '', to: '' })
  const [branch, setBranch] = useState('all')
  const [chip, setChip] = useState<TrackerGapChip>('all')
  const [rows, setRows] = useState<TrackerGapRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [createRow, setCreateRow] = useState<TrackerGapRow | null>(null)
  const closeCreate = useCallback(() => setCreateRow(null), [])
  const seq = useRef(0)

  useEffect(() => {
    const my = ++seq.current
    setRows(null)
    setError(null)
    const range = rangeForPeriod(period, custom)
    listTrackerGaps({ from: range?.from, to: range?.to, branch, includeInvoicePending: true })
      .then((r) => { if (my === seq.current) setRows(r) })
      .catch((e) => { if (my === seq.current) setError(errText(e, 'Could not load the gaps.')) })
  }, [period, custom, branch])

  const visible = useMemo(() => (rows ?? []).filter((r) => trackerGapMatchesChip(r.gap_type, chip)), [rows, chip])

  const download = () => {
    const range = rangeForPeriod(period, custom)
    downloadGapsExcel(visible, [
      { label: 'Period', value: period === 'all' ? 'All dates' : periods.find((p) => p.value === period)?.label ?? period },
      { label: 'Dates', value: range ? `${range.from || '…'} to ${range.to || '…'}` : 'All dates' },
      { label: 'Branch', value: branch === 'all' ? 'All branches' : branch },
      { label: 'Gap', value: TRACKER_GAP_CHIP_LABELS[chip] },
    ])
  }

  return (
    <>
      <section className="rt-filters" aria-label="Filters">
        <select className="rt-select" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodPreset)}>
          {periods.map((p) => <option key={p.value} value={p.value}>{p.value === 'all' ? 'All dates' : p.label}</option>)}
        </select>
        {period === 'custom' && (
          <span className="rt-dates">
            <input type="date" className="rt-input" aria-label="From date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            to
            <input type="date" className="rt-input" aria-label="To date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
          </span>
        )}
        <select className="rt-select" aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value="all">All branches</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
      </section>

      <section className="rt-types" aria-label="Kind of gap">
        {CHIPS.map((c) => (
          <button key={c} type="button" className="rt-pill" aria-pressed={chip === c} onClick={() => setChip(c)}>
            {TRACKER_GAP_CHIP_LABELS[c]} · {rows ? countTrackerGapsByChip(rows, c, true) : '…'}
          </button>
        ))}
      </section>

      {error && <div className="rt-banner rt-banner--err" role="alert">{error}</div>}

      <section className="rtc-card" aria-labelledby="rt-gaps" aria-busy={!rows && !error}>
        <div className="rtc-card__head">
          <h2 id="rt-gaps">Gaps &amp; health</h2>
          <button type="button" className="rtc-btn rtc-btn--small" disabled={!visible.length} onClick={download}>Download this list</button>
        </div>
        <p className="rtc-muted">Only cars with a problem are listed, from 1 April 2026. DMS rows go by invoice date, Reception rows by the day the car was received.</p>
        {!rows ? (
          !error && <p className="rtc-muted" role="status">Loading gaps…</p>
        ) : !visible.length ? (
          <p className="rtc-ok">No gaps here for this period.</p>
        ) : (
          <div className="rtc-tablewrap">
            <table className="rtc-table">
              <thead>
                <tr><th>Date</th><th>Gap</th><th>Car</th><th>Customer</th><th>Job card</th><th>Invoice</th><th>Amount</th><th>Note</th><th><span className="rt-sr">Action</span></th></tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.row_key}>
                    <td>
                      {fmtDate(r.event_date)}
                      <div className="rtc-muted">{r.period_basis === 'reception' ? 'Reception' : 'DMS invoice'}{r.dms_branch ? ` · ${r.dms_branch}` : ''}</div>
                    </td>
                    <td><b>{TRACKER_GAP_LABELS[r.gap_type]}</b></td>
                    <td>{r.reg_number || '—'}</td>
                    <td>{r.customer_name || '—'}</td>
                    <td>{r.job_card_number || '—'}</td>
                    <td>{r.invoice_number || '—'}</td>
                    <td>{inr(r.total_invoice_amount)}</td>
                    <td>{r.tracker_note || '—'}</td>
                    <td><GapActions row={r} onCreate={setCreateRow} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {isAdmin && <DataHealth />}
      {createRow && <CreateFromDmsDialog row={createRow} onClose={closeCreate} />}
    </>
  )
}

function GapActions({ row, onCreate }: { row: TrackerGapRow; onCreate: (r: TrackerGapRow) => void }) {
  // DMS invoice number and insurer are not in our data for these, so a card cannot be made from them.
  if (isGapBeforeTracker(row)) return <span className="rtc-muted">Before the tracker was used</span>
  if (isNotOnTracker(row)) {
    return (
      <div className="rt-gap-actions">
        <Link className="rtc-btn rtc-btn--small" to={buildAccidentIntakeReceptionUrl(row)}>Start intake</Link>
        {row.invoice_number
          ? <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" onClick={() => onCreate(row)}>Create from DMS</button>
          : <span className="rtc-muted">No DMS invoice</span>}
      </div>
    )
  }
  if (row.gap_type === 'reception_no_card') {
    return <Link className="rtc-btn rtc-btn--small" to="/reception">Reception #{row.reception_entry_id}</Link>
  }
  const cardId = row.tracker_card_ids[0]
  return cardId ? <Link className="rtc-btn rtc-btn--small" to={`/bodyshop-repair/board/car/${cardId}`}>Open car</Link> : null
}

/** Admin only: counts over all live cards, not limited by the period. */
function DataHealth() {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<IntegritySummaryRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toggle = () => {
    setOpen(!open)
    if (open || rows) return
    setError(null)
    getBodyshopIntegritySummary().then(setRows).catch((e) => setError(errText(e, 'Could not load the data health counts.')))
  }
  return (
    <section className="rtc-card" aria-labelledby="rt-health">
      <div className="rtc-card__head">
        <h2 id="rt-health">Data health (all live cards)</h2>
        <button type="button" className="rtc-btn rtc-btn--small" aria-expanded={open} onClick={toggle}>{open ? 'Hide' : 'Show'}</button>
      </div>
      {open && (error ? <p className="rtc-late" role="alert">{error}</p> : !rows ? <p className="rtc-muted" role="status">Loading…</p> : (
        <div className="rtc-tablewrap">
          <table className="rtc-table">
            <thead><tr><th>Check</th><th>Cards</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.issue_code}><td>{r.issue_label}</td><td className={r.issue_count > 0 ? 'rtc-tone rtc-tone--warn' : undefined}>{r.issue_count}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  )
}

type CreateForm = { pay: 'insurance' | 'cash' | 'foc' | ''; group: 'individual' | 'firm'; model: string; fuel: 'EV' | 'PV' | ''; sa: string; name: string; phone: string; source: string; remark: string }

const phone10 = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '').slice(-10)

const FIRM_NAME = /\b(PVT|PRIVATE|LTD|LIMITED|LLP|COMPANY|ENTERPRISES?|TRADERS|INDUSTRIES|CORPORATION|M\/S)\b/i

/** Reception entry + repair card in one step, prefilled from DMS. The card starts at DO or payment (DBL-0309). */
function CreateFromDmsDialog({ row, onClose }: { row: TrackerGapRow; onClose: () => void }) {
  const navigate = useNavigate()
  const [employees, setEmployees] = useState<ReceptionEmployeeOption[]>([])
  const [models, setModels] = useState<string[]>([])
  const [f, setF] = useState<CreateForm | null>(null)
  const [inv, setInv] = useState<DmsCardPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = (patch: Partial<CreateForm>) => setF((x) => (x ? { ...x, ...patch } : x))

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [emp, mod, veh, preview] = await Promise.all([
        listReceptionEmployees().catch(() => null),
        getModelNames().catch(() => null),
        row.reg_number ? lookupVehicleByRegNumber(row.reg_number).catch(() => null) : null,
        getDmsCardPreview(row.job_card_number ?? '').then((p) => ({ p, e: null }), (e: unknown) => ({ p: null, e })),
      ])
      if (cancelled) return
      setInv(preview.p)
      if (preview.e) setErr(errText(preview.e, 'Could not read the DMS invoice. Close this and try again.'))
      else if (!preview.p) setErr('DMS has no live invoice for this job card, so a card cannot be made from it. Use Start intake.')
      const name = row.customer_name?.trim() || (veh?.data?.found && veh.data.owner_name?.trim()) || ''
      const info = veh?.data?.found ? veh.data : null
      const modelNames = mod?.data ?? []
      const model = matchModelFromDmsHint(row.dms_model_hint, modelNames) || info?.model || ''
      // The DMS advisor is often a workshop advisor: keep a code only if it is a bodyshop one.
      const codes = new Set(filterAccidentBodyshopAdvisors(emp?.data ?? [], { location: row.dms_branch }).map((e) => e.employee_code.trim().toUpperCase()))
      const sa = [row.dms_sa_employee_code, info?.sa_employee_code].map((c) => String(c ?? '').trim().toUpperCase()).find((c) => codes.has(c)) ?? ''
      setEmployees(emp?.data ?? [])
      setModels(model && !modelNames.includes(model) ? [model, ...modelNames] : modelNames)
      setF({
        pay: preview.p?.payment_type ?? '',
        group: FIRM_NAME.test(name) ? 'firm' : 'individual',
        model,
        fuel: info?.vehicle_type || portalToFuel(row.dms_portal) || (model ? (model.toUpperCase().includes('EV') ? 'EV' : 'PV') : ''),
        sa,
        name,
        phone: phone10(row.dms_owner_phone) || phone10(info?.owner_phone),
        source: SOURCES[0],
        remark: '',
      })
    })()
    return () => { cancelled = true }
  }, [row])

  const advisors = useMemo(() => filterAccidentBodyshopAdvisors(employees, { location: row.dms_branch }), [employees, row.dms_branch])
  const dmsAdvisor = formatDmsAdvisorHint(row.dms_sa_employee_code, employees)
  const ready = !!(f && inv && f.pay && row.reg_number && row.job_card_number && f.model && f.sa && f.name.trim() && /^\d{10}$/.test(f.phone) && f.remark.trim().length >= 3)

  const submit = () => {
    if (!f) return
    setBusy(true)
    setErr(null)
    bootstrapVisitFromDmsGap({
      reg_number: row.reg_number ?? '',
      job_card_number: row.job_card_number ?? '',
      model: f.model,
      sa_employee_code: f.sa,
      owner_name: f.name,
      owner_phone: f.phone,
      source: f.source,
      branch: row.dms_branch,
      received_date: row.event_date,
      dms_invoice_number: row.invoice_number,
      remark: f.remark,
      portal: f.fuel || null,
      payment_type: f.pay || null,
      customer_group: f.group,
    })
      .then((r) => navigate(`/bodyshop-repair/board/car/${r.repair_card_id}`))
      .catch((e) => {
        setErr(errText(e, 'Could not create the car from DMS.'))
        setBusy(false)
      })
  }

  return (
    <CarDialog title="Create from DMS" submitLabel="Create reception + card" submitDisabled={!ready} busy={busy} onClose={onClose} onSubmit={submit}>
      <p>
        <b>{row.reg_number || 'No car number'}</b> · {row.job_card_number}
        {inv && <> · invoice {inv.invoice_number} of {fmtDate(inv.invoice_date)} · <b>{inr(inv.invoice_amount)}</b></>}
      </p>
      {inv && <p className="rtc-muted">Billed to: {inv.bill_to || 'not given in DMS'}</p>}
      <p className="rt-banner" role="note">
        {f?.pay === 'insurance' ? <>The card opens at <b>Delivery order (DO)</b>.</> : f?.pay ? <>The card opens at <b>Collect payment</b>.</> : <>The card opens at Delivery order (insurance) or Collect payment (cash).</>}
        {' '}Earlier steps are skipped, the invoice comes from DMS, and the customer gets no message now.
      </p>
      {!f ? <p className="rtc-muted" role="status">Loading details…</p> : (
        <>
          <label className="rtc-field">
            Who pays? (needed)
            <select className="rtc-in" value={f.pay} onChange={(e) => set({ pay: e.target.value as CreateForm['pay'] })}>
              <option value="">Choose…</option>
              <option value="insurance">Insurance company</option>
              <option value="cash">Customer (cash)</option>
              <option value="foc">Free of cost (FOC)</option>
            </select>
            {inv && !inv.payment_type && <span>DMS does not say who pays. Check the invoice.</span>}
          </label>
          {f.pay === 'insurance' && (
            <label className="rtc-field">
              Customer is
              <select className="rtc-in" value={f.group} onChange={(e) => set({ group: e.target.value as CreateForm['group'] })}>
                <option value="individual">Individual</option>
                <option value="firm">Firm</option>
              </select>
            </label>
          )}
          <label className="rtc-field">
            Model (needed)
            <select className="rtc-in" value={f.model} onChange={(e) => set({ model: e.target.value, fuel: e.target.value.toUpperCase().includes('EV') ? 'EV' : 'PV' })}>
              <option value="">Choose…</option>
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            EV or PV
            <select className="rtc-in" value={f.fuel} onChange={(e) => set({ fuel: e.target.value as CreateForm['fuel'] })}>
              <option value="">Not set</option>
              <option value="EV">EV</option>
              <option value="PV">PV</option>
            </select>
          </label>
          <label className="rtc-field">
            Bodyshop advisor (needed)
            <select className="rtc-in" value={f.sa} onChange={(e) => set({ sa: e.target.value })}>
              <option value="">Choose…</option>
              {advisors.map((e) => <option key={e.employee_code} value={e.employee_code.trim().toUpperCase()}>{e.employee_name} ({e.employee_code})</option>)}
            </select>
            {dmsAdvisor && <span>Advisor on the DMS invoice: {dmsAdvisor}</span>}
            {!advisors.length && <span className="rtc-late">No bodyshop advisors found for {row.dms_branch || 'this branch'} in Employee Master.</span>}
          </label>
          <label className="rtc-field">
            Owner name (needed)
            <input className="rtc-in" value={f.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="rtc-field">
            Owner phone, 10 digits (needed)
            <input className="rtc-in" inputMode="numeric" maxLength={10} value={f.phone} onChange={(e) => set({ phone: e.target.value.replace(/\D/g, '') })} />
          </label>
          <label className="rtc-field">
            Source
            <select className="rtc-in" value={f.source} onChange={(e) => set({ source: e.target.value })}>
              {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            Why is it made from DMS? (needed)
            <input className="rtc-in" placeholder="e.g. invoiced in DMS, card was missed" value={f.remark} onChange={(e) => set({ remark: e.target.value })} />
          </label>
        </>
      )}
      {err && <p className="rtc-late" role="alert">{err}</p>}
    </CarDialog>
  )
}
