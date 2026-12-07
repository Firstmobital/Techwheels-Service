import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import DateRangeFilter, {
  type DateRange,
  indianFinancialYearRange,
} from '../components/DateRangeFilter'
import {
  applyRecoveryPreviewPeriod,
  BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM,
  defaultRecoveryPreviewPeriod,
  loadBodyshopRecoveryPreviewDataset,
  type AgeingBucket,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
  type RecoveryPreviewStatus,
} from '../lib/bodyshopRecoveryPreview'
import {
  buildRecoveryPreviewArDashboard,
  periodFromDateRange,
  rowMatchesArKpiFocus,
  type ArKpiFocus,
  type RecoveryPreviewListFilters,
} from '../lib/bodyshopRecoveryPreviewAr'
import { fetchIsAdmin } from '../lib/api/bodyshopSettlement'

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
}

function inrDetail(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

const AGE_LABELS: Record<AgeingBucket, string> = {
  current: '0–30d',
  '31-60': '31–60d',
  '61-90': '61–90d',
  '90+': '90+d',
  no_date: '—',
}

const STATUS_LABELS: Record<RecoveryPreviewStatus, string> = {
  open: 'Open',
  received: 'Received',
  partial: 'Partial',
  not_received: 'Not received',
  recon_exception: 'Exception',
  historical: 'Historical',
  no_settlement: 'No settlement',
}

const ALL = 'all'

function KpiBlock({
  label,
  value,
  sub,
  active,
  onClick,
}: {
  label: string
  value: string
  sub: string
  active?: boolean
  onClick?: () => void
}) {
  const className = `brx-recov-kpi brx-recov-kpi--ar${active ? ' is-active' : ''}`
  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick} aria-pressed={Boolean(active)}>
        <span className="brx-recov-kpi__l">{label}</span>
        <span className="brx-recov-kpi__v">{value}</span>
        <span className="brx-recov-kpi__s">{sub}</span>
      </button>
    )
  }
  return (
    <div className={className}>
      <span className="brx-recov-kpi__l">{label}</span>
      <span className="brx-recov-kpi__v">{value}</span>
      <span className="brx-recov-kpi__s">{sub}</span>
    </div>
  )
}

export default function BodyshopRecoveryPreviewPage() {
  const [adminChecked, setAdminChecked] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dataset, setDataset] = useState<BodyshopRecoveryPreviewDataset | null>(null)

  const [dateRange, setDateRange] = useState<DateRange>(() => {
    const p = defaultRecoveryPreviewPeriod()
    return { from: p.invoice_date_from, to: p.invoice_date_to }
  })
  const [fyShortcut, setFyShortcut] = useState<'none' | 'current' | 'previous'>('none')
  const [branch, setBranch] = useState(ALL)
  const [insurer, setInsurer] = useState(ALL)
  const [sa, setSa] = useState(ALL)
  const [search, setSearch] = useState('')
  const [ageFilter, setAgeFilter] = useState<AgeingBucket | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<RecoveryPreviewStatus | 'all'>('all')
  const [kpiFocus, setKpiFocus] = useState<ArKpiFocus>('all')
  const [showHistorical, setShowHistorical] = useState(false)

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const next = await loadBodyshopRecoveryPreviewDataset()
      setDataset(next)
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

  const period = useMemo(() => periodFromDateRange(dateRange), [dateRange])

  const periodView = useMemo(() => {
    if (!dataset) return null
    return applyRecoveryPreviewPeriod(
      dataset.rows,
      period,
      dataset.legacy_recovery,
      dataset.payment_lines,
    )
  }, [dataset, period])

  const listFilters: RecoveryPreviewListFilters = useMemo(
    () => ({ branch, insurer, sa, search, showHistorical }),
    [branch, insurer, sa, search, showHistorical],
  )

  const ar = useMemo(() => {
    if (!periodView || !dataset) return null
    return buildRecoveryPreviewArDashboard({
      rows: periodView.rows,
      period,
      filters: listFilters,
      mailboxRows: dataset.mailbox_recon,
    })
  }, [periodView, period, listFilters, dataset])

  const filterOptions = useMemo(() => {
    const rows = periodView?.rows.filter((r) => r.in_period) ?? []
    const branches = new Set<string>()
    const insurers = new Set<string>()
    const sas = new Set<string>()
    for (const r of rows) {
      if (r.branch) branches.add(r.branch)
      if (r.insurance_company) insurers.add(r.insurance_company)
      if (r.sa_name) sas.add(r.sa_name)
    }
    return {
      branches: [...branches].sort(),
      insurers: [...insurers].sort(),
      sas: [...sas].sort(),
    }
  }, [periodView])

  const filtered = useMemo(() => {
    return (periodView?.rows ?? []).filter((r) => {
      if (!r.in_period) return false
      const f = listFilters
      if (!f.showHistorical && r.scope === 'historical_dms') return false
      if (f.branch !== ALL && (r.branch ?? '') !== f.branch) return false
      if (f.insurer !== ALL && (r.insurance_company ?? '') !== f.insurer) return false
      if (f.sa !== ALL && (r.sa_name ?? '') !== f.sa) return false
      if (ageFilter !== 'all' && r.ageing_bucket !== ageFilter) return false
      if (statusFilter !== 'all' && r.recovery_status !== statusFilter) return false
      if (kpiFocus !== 'all' && !rowMatchesArKpiFocus(r, kpiFocus)) return false
      if (f.search.trim()) {
        const q = f.search.trim().toLowerCase()
        const blob = [
          r.job_card_no,
          r.reg_number,
          r.invoice_number,
          r.customer_name,
          r.insurance_company,
        ]
          .map((v) => String(v ?? '').toLowerCase())
          .join(' ')
        if (!blob.includes(q)) return false
      }
      return true
    })
  }, [periodView, listFilters, ageFilter, statusFilter, kpiFocus])

  function toggleKpi(focus: ArKpiFocus) {
    setKpiFocus((prev) => (prev === focus ? 'all' : focus))
  }

  function handleFyChange(v: string) {
    const key = v as 'none' | 'current' | 'previous'
    setFyShortcut(key)
    if (key === 'none') return
    setDateRange(indianFinancialYearRange(key))
  }

  if (!adminChecked) {
    return <div className="page acct-page recov-ar-page"><p className="recov-pagehead-hint">Checking access…</p></div>
  }
  if (!isAdmin) {
    return <Navigate to="/bodyshop-recovery" replace />
  }

  const ins = ar?.insurance_recovery
  const compGap = ins?.component_gap

  return (
    <div className="page acct-page recov-ar-page">
      <div className="pagehead recov-ar-pagehead">
        <h1>New Recovery (Preview)</h1>
        <div className="acct-pagehead-actions">
          <Link to="/bodyshop-recovery" className="btn">
            Legacy Recovery
          </Link>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? '…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <div className="brx-settle-banner recov-ar-banner">{error}</div>}

      <div className="acct-filter-strip recov-ar-filter-strip">
        <DateRangeFilter range={dateRange} onChange={setDateRange} label="Period" />
        <span className="cft__label">FY</span>
        <select className="cft__sel" value={fyShortcut} onChange={(e) => handleFyChange(e.target.value)}>
          <option value="none">—</option>
          <option value="current">FY current</option>
          <option value="previous">FY previous</option>
        </select>
        <span className="cft__label">Branch</span>
        <select className="cft__sel" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.branches.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="cft__label">Insurer</span>
        <select className="cft__sel" value={insurer} onChange={(e) => setInsurer(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.insurers.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="cft__label">SA</span>
        <select className="cft__sel acct-sa-filter__sel" value={sa} onChange={(e) => setSa(e.target.value)}>
          <option value={ALL}>All</option>
          {filterOptions.sas.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <input
          className="inp recov-ar-search"
          placeholder="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="recov-ar-filter-row">
        <select
          className="cft__sel"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as RecoveryPreviewStatus | 'all')}
        >
          <option value="all">Status</option>
          {(Object.keys(STATUS_LABELS) as RecoveryPreviewStatus[]).map((k) => (
            <option key={k} value={k}>{STATUS_LABELS[k]}</option>
          ))}
        </select>
        <select
          className="cft__sel"
          value={ageFilter}
          onChange={(e) => setAgeFilter(e.target.value as AgeingBucket | 'all')}
        >
          <option value="all">Ageing</option>
          {(Object.keys(AGE_LABELS) as AgeingBucket[]).map((k) => (
            <option key={k} value={k}>{AGE_LABELS[k]}</option>
          ))}
        </select>
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={showHistorical} onChange={(e) => setShowHistorical(e.target.checked)} />
          Pre-{BODYSHOP_RECOVERY_PREVIEW_SETTLEMENT_COVERAGE_FROM.slice(0, 7)} DMS
        </label>
        <span className="recov-preview-count">{filtered.length} rows</span>
      </div>

      {ar && (
        <div className="brx-recov-kpis acct-kpis recov-ar-kpis">
          <KpiBlock
            label="Total invoiced"
            value={inr(ar.invoiced.dms_total)}
            sub={`RC ${inr(ar.invoiced.repair_card_total)} · Δ ${inr(ar.invoiced.difference)} · ${ar.invoiced.dms_invoice_count} DMS inv`}
            active={kpiFocus === 'invoiced'}
            onClick={() => toggleKpi('invoiced')}
          />
          <KpiBlock
            label="Insurance recovery"
            value={inr(ins?.ledger_posted.total)}
            sub={
              ins
                ? `Led M/G/T ${inrDetail(ins.ledger_posted.main)}/${inrDetail(ins.ledger_posted.gst)}/${inrDetail(ins.ledger_posted.tds)} · Mail ${inr(ins.mailbox_validated_advice.total)} · Δ ${inr(compGap?.total)}`
                : '—'
            }
            active={kpiFocus === 'insurance_recovery'}
            onClick={() => toggleKpi('insurance_recovery')}
          />
          <KpiBlock
            label="Total recovery"
            value={inr(ar.total_recovery.total)}
            sub={`Ins ${inr(ar.total_recovery.insurance_settlement)} · Cust ${inr(ar.total_recovery.customer_receipts - ar.total_recovery.customer_refunds)}`}
            active={kpiFocus === 'total_recovery'}
            onClick={() => toggleKpi('total_recovery')}
          />
          <KpiBlock
            label="Total outstanding"
            value={inr(ar.outstanding.total_outstanding)}
            sub={`Ins ${inr(ar.outstanding.insurance_due)} · Cust ${inr(ar.outstanding.customer_due)}`}
            active={kpiFocus === 'outstanding'}
            onClick={() => toggleKpi('outstanding')}
          />
          <KpiBlock
            label="Unverified"
            value={inr(ar.unverified_balance)}
            sub="Validated mail advice not yet posted"
            active={kpiFocus === 'unverified'}
            onClick={() => toggleKpi('unverified')}
          />
          <KpiBlock
            label="Adjustments"
            value={inr(ar.approved_adjustments)}
            sub="Waivers · component true-up"
            active={kpiFocus === 'adjustments'}
            onClick={() => toggleKpi('adjustments')}
          />
        </div>
      )}

      <div className="brx-recov-preview-table-wrap recov-ar-table-wrap">
        <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>JC / VRN</th>
              <th>Invoice</th>
              <th>DMS</th>
              <th>RC billed</th>
              <th>Ins posted</th>
              <th>Cust rcpt</th>
              <th>Ins due</th>
              <th>Cust due</th>
              <th>Outst</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {loading && filtered.length === 0 && (
              <tr><td colSpan={11}>Loading…</td></tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr><td colSpan={11}>No rows</td></tr>
            )}
            {filtered.map((r) => (
              <ArRow key={r.row_key} row={r} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function ArRow({ row: r }: { row: InvoiceRecoveryPreviewRow }) {
  const insPosted =
    (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0)
  const showLedger = r.settlement_primary

  return (
    <tr>
      <td>{fmtDate(r.invoice_date)}</td>
      <td>
        <JcCell row={r} />
      </td>
      <td>{r.invoice_number ?? '—'}</td>
      <td className={r.dms_match === 'differs' ? 'is-warn' : ''}>{inr(r.dms_invoice_amount)}</td>
      <td>{showLedger ? inr(r.invoice_amount) : '—'}</td>
      <td>{showLedger ? inr(insPosted) : '—'}</td>
      <td>{showLedger ? inr(r.customer_receipt_total) : '—'}</td>
      <td>{showLedger ? inr(r.insurance_due_amount) : '—'}</td>
      <td>{showLedger ? inr(r.customer_remaining_amount) : '—'}</td>
      <td>{showLedger ? inr(r.outstanding_amount) : '—'}</td>
      <td>{STATUS_LABELS[r.recovery_status]}</td>
    </tr>
  )
}

function JcCell({ row }: { row: InvoiceRecoveryPreviewRow }) {
  if (row.repair_card_id != null) {
    return (
      <>
        <Link to={`/bodyshop-repair?card=${row.repair_card_id}`} className="brx-recov-preview-jc">
          {row.job_card_no}
        </Link>
        <div className="brx-recov-preview-sub">{row.reg_number ?? '—'}</div>
      </>
    )
  }
  return (
    <>
      <div className="brx-recov-preview-jc">{row.job_card_no}</div>
      <div className="brx-recov-preview-sub">{row.reg_number ?? '—'}</div>
    </>
  )
}