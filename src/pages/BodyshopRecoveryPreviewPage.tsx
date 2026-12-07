import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import {
  applyRecoveryPreviewPeriod,
  BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM,
  defaultRecoveryPreviewPeriod,
  loadBodyshopRecoveryPreviewDataset,
  rowMatchesPreviewKpiFocus,
  type AgeingBucket,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
  type PreviewKpiFocus,
  type RecoveryPreviewPeriod,
  type RecoveryPreviewStatus,
} from '../lib/bodyshopRecoveryPreview'
import { fetchIsAdmin } from '../lib/api/bodyshopSettlement'

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

const AGE_LABELS: Record<AgeingBucket, string> = {
  current: '0–30d',
  '31-60': '31–60d',
  '61-90': '61–90d',
  '90+': '90+d',
  no_date: 'No date',
}

const STATUS_LABELS: Record<RecoveryPreviewStatus, string> = {
  open: 'Open',
  received: 'Received',
  partial: 'Partial',
  not_received: 'Not received',
  recon_exception: 'Recon exception',
  historical: 'Historical DMS',
  no_settlement: 'No settlement',
}

export default function BodyshopRecoveryPreviewPage() {
  const [adminChecked, setAdminChecked] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dataset, setDataset] = useState<BodyshopRecoveryPreviewDataset | null>(null)
  const [period, setPeriod] = useState<RecoveryPreviewPeriod>(() => defaultRecoveryPreviewPeriod())
  const [search, setSearch] = useState('')
  const [ageFilter, setAgeFilter] = useState<AgeingBucket | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<RecoveryPreviewStatus | 'all'>('all')
  const [kpiFocus, setKpiFocus] = useState<PreviewKpiFocus>('all')
  const [showHistorical, setShowHistorical] = useState(false)

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const next = await loadBodyshopRecoveryPreviewDataset()
      setDataset(next)
      setPeriod(next.reconciliation.period)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load preview')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const ok = await fetchIsAdmin()
        if (!cancelled) {
          setIsAdmin(ok)
          setAdminChecked(true)
        }
      } catch {
        if (!cancelled) {
          setIsAdmin(false)
          setAdminChecked(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    void load()
  }, [isAdmin])

  const periodView = useMemo(() => {
    if (!dataset) return null
    return applyRecoveryPreviewPeriod(
      dataset.rows,
      period,
      dataset.legacy_recovery,
      dataset.payment_lines,
    )
  }, [dataset, period])

  const rows = periodView?.rows ?? []
  const recon = periodView?.reconciliation

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (!r.in_period && !showHistorical) return false
      if (!showHistorical && r.scope === 'historical_dms') return false
      if (ageFilter !== 'all' && r.ageing_bucket !== ageFilter) return false
      if (statusFilter !== 'all' && r.recovery_status !== statusFilter) return false
      if (kpiFocus !== 'all' && !rowMatchesPreviewKpiFocus(r, kpiFocus)) return false
      if (!q) return true
      const blob = [
        r.job_card_no,
        r.reg_number,
        r.customer_name,
        r.invoice_number,
        r.branch,
        r.insurance_company,
      ]
        .map((v) => String(v ?? '').toLowerCase())
        .join(' ')
      return blob.includes(q)
    })
  }, [rows, search, ageFilter, statusFilter, kpiFocus, showHistorical])

  function toggleKpi(focus: PreviewKpiFocus) {
    setKpiFocus((prev) => (prev === focus ? 'all' : focus))
  }

  if (!adminChecked) {
    return <div className="page recov-page"><p className="recov-pagehead-hint">Checking access…</p></div>
  }

  if (!isAdmin) {
    return <Navigate to="/bodyshop-recovery" replace />
  }

  return (
    <div className="page recov-page recov-page--preview">
      <div className="pagehead">
        <div>
          <h1>New Recovery (Preview)</h1>
          <p className="recov-pagehead-hint">
            Read-only recovery dashboard by invoice date. Default period starts {BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM} (settlement ledger coverage). Historical DMS-only rows are excluded from due and unallocated KPIs.
          </p>
        </div>
        <div className="acct-pagehead-actions">
          <Link to="/bodyshop-recovery" className="btn">
            ← Bodyshop Recovery
          </Link>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div className="brx-settle-banner" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      <div className="brx-recov-preview-toolbar brx-recov-preview-toolbar--period">
        <label className="brx-recov-preview-period">
          Invoice from
          <input
            className="inp"
            type="date"
            value={period.invoice_date_from}
            onChange={(e) => setPeriod((p) => ({ ...p, invoice_date_from: e.target.value }))}
          />
        </label>
        <label className="brx-recov-preview-period">
          Invoice to
          <input
            className="inp"
            type="date"
            value={period.invoice_date_to}
            onChange={(e) => setPeriod((p) => ({ ...p, invoice_date_to: e.target.value }))}
          />
        </label>
        <button
          type="button"
          className="btn"
          onClick={() => setPeriod(defaultRecoveryPreviewPeriod())}
        >
          Reset period
        </button>
        <label className="brx-recov-preview-chk">
          <input
            type="checkbox"
            checked={showHistorical}
            onChange={(e) => setShowHistorical(e.target.checked)}
          />
          Show pre-ledger DMS rows
        </label>
      </div>

      {recon && (
        <>
          <div className="brx-recov-kpis brx-recov-kpis--preview">
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'invoiced' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('invoiced')}
            >
              <span className="brx-recov-kpi__l">Total invoiced</span>
              <span className="brx-recov-kpi__v">{inr(recon.total_invoiced)}</span>
              <span className="brx-recov-kpi__s">
                {recon.primary_card_count} settlement cards · {recon.dms_only_in_coverage_rows} unmatched DMS in period
              </span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'recovered' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('recovered')}
            >
              <span className="brx-recov-kpi__l">Total recovered</span>
              <span className="brx-recov-kpi__v">{inr(recon.total_recovered)}</span>
              <span className="brx-recov-kpi__s">Ins Main/GST/TDS + customer receipts (per card, once)</span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'outstanding' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('outstanding')}
            >
              <span className="brx-recov-kpi__l">Total outstanding</span>
              <span className="brx-recov-kpi__v">{inr(recon.total_outstanding)}</span>
              <span className="brx-recov-kpi__s">{recon.open_card_count} open cards · settlement outstanding_amount</span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'insurance_due' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('insurance_due')}
            >
              <span className="brx-recov-kpi__l">Insurance due</span>
              <span className="brx-recov-kpi__v">{inr(recon.insurance_due)}</span>
              <span className="brx-recov-kpi__s">{recon.preview_open_count} open · legacy {inr(recon.legacy_open_insurance_due)}</span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'customer_due' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('customer_due')}
            >
              <span className="brx-recov-kpi__l">Customer due</span>
              <span className="brx-recov-kpi__v">{inr(recon.customer_due)}</span>
              <span className="brx-recov-kpi__s">Customer remaining on settlement</span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'adjustments' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('adjustments')}
            >
              <span className="brx-recov-kpi__l">Adjustments</span>
              <span className="brx-recov-kpi__v">{inr(recon.adjustments)}</span>
              <span className="brx-recov-kpi__s">
                Waivers + component gap {inr(recon.component_vs_outstanding_delta)}
              </span>
            </button>
            <button
              type="button"
              className={`brx-recov-kpi ${kpiFocus === 'exceptions' ? 'is-active' : ''}`}
              onClick={() => toggleKpi('exceptions')}
            >
              <span className="brx-recov-kpi__l">Recon exceptions</span>
              <span className="brx-recov-kpi__v">{recon.exception_row_count}</span>
              <span className="brx-recov-kpi__s">
                Unallocated in period {inr(recon.unallocated_in_coverage)} · DMS Δ {recon.dms_mismatch_count}
              </span>
            </button>
          </div>
          <p className="recov-preview-meta">
            Period {period.invoice_date_from} → {period.invoice_date_to} · {recon.invoice_row_count} rows in period ·{' '}
            {recon.historical_dms_row_count} historical DMS (hidden unless toggled) · ledger{' '}
            {recon.ledger_rollups_match_lines ? 'OK' : 'check'} · loaded{' '}
            {dataset?.loaded_at ? new Date(dataset.loaded_at).toLocaleString('en-IN') : '—'}
          </p>
        </>
      )}

      <div className="brx-recov-preview-toolbar">
        <input
          className="inp"
          placeholder="Search JC, reg, invoice, insurer…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="sel"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as RecoveryPreviewStatus | 'all')}
        >
          <option value="all">All recovery status</option>
          {(Object.keys(STATUS_LABELS) as RecoveryPreviewStatus[]).map((k) => (
            <option key={k} value={k}>{STATUS_LABELS[k]}</option>
          ))}
        </select>
        <select
          className="sel"
          value={ageFilter}
          onChange={(e) => setAgeFilter(e.target.value as AgeingBucket | 'all')}
        >
          <option value="all">All ageing</option>
          {(Object.keys(AGE_LABELS) as AgeingBucket[]).map((k) => (
            <option key={k} value={k}>{AGE_LABELS[k]}</option>
          ))}
        </select>
        <span className="recov-preview-count">{filtered.length} row{filtered.length === 1 ? '' : 's'}</span>
      </div>

      <div className="brx-recov-preview-table-wrap">
        <table className="brx-recov-table brx-recov-preview-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Invoice date</th>
              <th>JC / Reg</th>
              <th>Invoice</th>
              <th>Settlement ₹</th>
              <th>DMS ₹</th>
              <th>Unallocated</th>
              <th>DO / Ins due</th>
              <th>Customer</th>
              <th>Outstanding</th>
              <th>Recovered</th>
              <th>Adjust</th>
              <th>Age</th>
              <th>RC</th>
            </tr>
          </thead>
          <tbody>
            {loading && filtered.length === 0 && (
              <tr><td colSpan={14}>Loading…</td></tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr><td colSpan={14}>No rows match filters.</td></tr>
            )}
            {filtered.map((r) => (
              <PreviewRow key={r.row_key} row={r} />
            ))}
          </tbody>
        </table>
      </div>

      <p className="recov-preview-foot">
        Mailbox recon and insurance payment advice remain on{' '}
        <Link to="/bodyshop-recovery">Bodyshop Recovery → Mailbox</Link>. This preview does not write to the settlement ledger.
      </p>
    </div>
  )
}

function PreviewRow({ row: r }: { row: InvoiceRecoveryPreviewRow }) {
  const dmsClass =
    r.dms_match === 'differs' ? 'is-warn' : r.dms_match === 'match' ? 'is-ok' : ''
  const recovered =
    (Number(r.main_posted) || 0) +
    (Number(r.gst_posted) || 0) +
    (Number(r.tds_posted) || 0) +
    (Number(r.customer_receipt_total) || 0) -
    (Number(r.customer_refund_total) || 0)

  return (
    <tr>
      <td>
        <div className="brx-recov-preview-jc">{STATUS_LABELS[r.recovery_status]}</div>
        <div className="brx-recov-preview-sub">{r.row_kind}{r.settlement_primary ? ' · ledger' : ''}</div>
        {r.scope === 'historical_dms' && <div className="brx-recov-preview-sub">pre-ledger</div>}
      </td>
      <td>{fmtDate(r.invoice_date)}</td>
      <td>
        <div className="brx-recov-preview-jc">{r.job_card_no}</div>
        <div className="brx-recov-preview-sub">{r.reg_number ?? '—'}</div>
      </td>
      <td>{r.invoice_number ?? '—'}</td>
      <td>{inr(r.invoice_amount)}</td>
      <td className={dmsClass}>
        {inr(r.dms_invoice_amount)}
        {r.dms_match === 'differs' && r.dms_diff != null && (
          <div className="brx-recov-preview-sub">Δ {inr(r.dms_diff)}</div>
        )}
      </td>
      <td>{inr(r.unallocated_liability)}</td>
      <td>
        <div>DO {inr(r.do_amount)}</div>
        <div className="brx-recov-preview-sub">Due {inr(r.insurance_due_amount)}</div>
      </td>
      <td>{inr(r.customer_remaining_amount)}</td>
      <td>{inr(r.outstanding_amount)}</td>
      <td>{r.settlement_primary ? inr(recovered) : '—'}</td>
      <td>
        {r.settlement_primary
          ? inr((Number(r.adjustment_amount) || 0) + (Number(r.component_gap_amount) || 0))
          : '—'}
      </td>
      <td>
        {r.ageing_days == null ? '—' : `${r.ageing_days}d`}
        <div className="brx-recov-preview-sub">{AGE_LABELS[r.ageing_bucket]}</div>
      </td>
      <td>
        {r.repair_card_id != null ? (
          <Link to={`/bodyshop-repair?card=${r.repair_card_id}`}>Tracker</Link>
        ) : (
          '—'
        )}
      </td>
    </tr>
  )
}