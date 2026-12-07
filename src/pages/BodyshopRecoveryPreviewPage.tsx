import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import {
  loadBodyshopRecoveryPreviewDataset,
  type AgeingBucket,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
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

function invoiceParts(iso: string | null | undefined) {
  if (!iso) return { year: 0, month: 0 }
  const raw = String(iso).slice(0, 10)
  const [y, m] = raw.split('-').map(Number)
  return { year: y || 0, month: m || 0 }
}

const AGE_LABELS: Record<AgeingBucket, string> = {
  current: '0–30d',
  '31-60': '31–60d',
  '61-90': '61–90d',
  '90+': '90+d',
  no_date: 'No date',
}

export default function BodyshopRecoveryPreviewPage() {
  const [adminChecked, setAdminChecked] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dataset, setDataset] = useState<BodyshopRecoveryPreviewDataset | null>(null)
  const [search, setSearch] = useState('')
  const [year, setYear] = useState<number | 'all'>('all')
  const [ageFilter, setAgeFilter] = useState<AgeingBucket | 'all'>('all')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [onlyDmsMismatch, setOnlyDmsMismatch] = useState(false)
  const [onlyLegacyDelta, setOnlyLegacyDelta] = useState(false)
  const [onlyUnallocated, setOnlyUnallocated] = useState(false)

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

  const rows = dataset?.rows ?? []

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (year !== 'all') {
        const p = invoiceParts(r.invoice_date)
        if (p.year !== year) return false
      }
      if (ageFilter !== 'all' && r.ageing_bucket !== ageFilter) return false
      if (onlyOpen) {
        const out = r.settlement_primary ? Number(r.outstanding_amount) || 0 : 0
        const unalloc = Number(r.unallocated_liability) || 0
        if (out <= 0 && unalloc <= 0) return false
      }
      if (onlyUnallocated && (Number(r.unallocated_liability) || 0) <= 0) return false
      if (onlyDmsMismatch && r.dms_match !== 'differs') return false
      if (onlyLegacyDelta) {
        const d = r.insurance_due_delta_vs_legacy
        if (d == null || Math.abs(d) < 0.01) return false
      }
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
  }, [rows, search, year, ageFilter, onlyOpen, onlyDmsMismatch, onlyLegacyDelta, onlyUnallocated])

  const years = useMemo(() => {
    const set = new Set<number>()
    for (const r of rows) {
      const { year: y } = invoiceParts(r.invoice_date)
      if (y) set.add(y)
    }
    return [...set].sort((a, b) => b - a)
  }, [rows])

  const recon = dataset?.reconciliation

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
            Read-only union of every bodyshop DMS invoice row (JC-MBTPLT-JP1/JP2), settlement ledger, and legacy Recovery — including DMS-only, settlement-only, missing DO, and multiple invoices per JC. Payments attach once per repair card (no double-count).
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

      {recon && (
        <>
          <div className="brx-recov-kpis brx-recov-kpis--preview">
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Invoice rows</span>
              <span className="brx-recov-kpi__v">{recon.invoice_row_count}</span>
              <span className="brx-recov-kpi__s">
                {recon.dms_invoice_rows} DMS · {recon.settlement_linked_rows} settlements · matched {recon.matched_rows}
              </span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">DMS billed (unique rows)</span>
              <span className="brx-recov-kpi__v">{inr(recon.total_dms_billed)}</span>
              <span className="brx-recov-kpi__s">{recon.dms_only_rows} DMS-only unmatched</span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Settlement billed</span>
              <span className="brx-recov-kpi__v">{inr(recon.total_settlement_billed)}</span>
              <span className="brx-recov-kpi__s">{recon.settlement_only_rows} settlement-only rows</span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Insurance due</span>
              <span className="brx-recov-kpi__v">{inr(recon.insurance_due_on_settlements)}</span>
              <span className="brx-recov-kpi__s">{recon.preview_open_count} cards open · legacy {inr(recon.legacy_open_insurance_due)}</span>
            </div>
            <div
              className={`brx-recov-kpi is-static ${Math.abs(recon.insurance_due_total_delta) > 0.01 ? 'brx-recov-kpi--warn' : ''}`}
            >
              <span className="brx-recov-kpi__l">Δ vs legacy Recovery</span>
              <span className="brx-recov-kpi__v">{inr(recon.insurance_due_total_delta)}</span>
              <span className="brx-recov-kpi__s">{recon.invoiced_not_on_legacy_recovery} open not on legacy list</span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Customer due</span>
              <span className="brx-recov-kpi__v">{inr(recon.customer_outstanding_on_settlements)}</span>
              <span className="brx-recov-kpi__s">Per settlement (once)</span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Total outstanding</span>
              <span className="brx-recov-kpi__v">{inr(recon.combined_outstanding_on_settlements)}</span>
              <span className="brx-recov-kpi__s">Insurance + customer on cards</span>
            </div>
            <div className="brx-recov-kpi is-static brx-recov-kpi--warn">
              <span className="brx-recov-kpi__l">Unallocated liability</span>
              <span className="brx-recov-kpi__v">{inr(recon.unallocated_liability_total)}</span>
              <span className="brx-recov-kpi__s">DMS-only + settlement-only + amount gaps</span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Ledger integrity</span>
              <span className="brx-recov-kpi__v">{recon.ledger_rollups_match_lines ? 'OK' : 'Check'}</span>
              <span className="brx-recov-kpi__s">
                {recon.payment_lines_unique} lines · ins {inr(recon.payment_insurance_posted_unique)} · cust{' '}
                {inr(recon.payment_customer_posted_unique)}
              </span>
            </div>
            <div className="brx-recov-kpi is-static">
              <span className="brx-recov-kpi__l">Discrepancies</span>
              <span className="brx-recov-kpi__v">{recon.dms_mismatch_count + recon.missing_do_count}</span>
              <span className="brx-recov-kpi__s">
                DMS mismatch {recon.dms_mismatch_count} · missing DO {recon.missing_do_count} · payer {recon.insurer_mismatch_count}
              </span>
            </div>
          </div>
          <p className="recov-preview-meta">
            Loaded {dataset?.sources.dms_invoices} DMS invoice rows · {dataset?.sources.settlements} settlements ·{' '}
            {dataset?.sources.payment_lines} ledger lines · {dataset?.sources.legacy_recovery} legacy recovery rows ·{' '}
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
        <select className="sel" value={year === 'all' ? 'all' : String(year)} onChange={(e) => {
          setYear(e.target.value === 'all' ? 'all' : Number(e.target.value))
        }}
        >
          <option value="all">All years</option>
          {years.map((y) => (
            <option key={y} value={y}>{y}</option>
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
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
          Outstanding &gt; 0
        </label>
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={onlyDmsMismatch} onChange={(e) => setOnlyDmsMismatch(e.target.checked)} />
          DMS mismatch
        </label>
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={onlyLegacyDelta} onChange={(e) => setOnlyLegacyDelta(e.target.checked)} />
          Insurance Δ vs legacy
        </label>
        <label className="brx-recov-preview-chk">
          <input type="checkbox" checked={onlyUnallocated} onChange={(e) => setOnlyUnallocated(e.target.checked)} />
          Unallocated liability
        </label>
        <span className="recov-preview-count">{filtered.length} row{filtered.length === 1 ? '' : 's'}</span>
      </div>

      <div className="brx-recov-preview-table-wrap">
        <table className="brx-recov-table brx-recov-preview-table">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Invoice date</th>
              <th>JC / Reg</th>
              <th>Invoice</th>
              <th>Settlement ₹</th>
              <th>DMS ₹</th>
              <th>Unallocated</th>
              <th>DO / Ins due</th>
              <th>Customer</th>
              <th>Outstanding</th>
              <th>Posted (Main/GST/TDS)</th>
              <th>Waiver</th>
              <th>Age</th>
              <th>Legacy</th>
              <th>RC</th>
            </tr>
          </thead>
          <tbody>
            {loading && filtered.length === 0 && (
              <tr><td colSpan={16}>Loading…</td></tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr><td colSpan={16}>No rows match filters.</td></tr>
            )}
            {filtered.map((r) => (
              <PreviewRow key={r.row_key} row={r} />
            ))}
          </tbody>
        </table>
      </div>

      <p className="recov-preview-foot">
        Mailbox recon and insurance payment advice remain on{' '}
        <Link to="/bodyshop-recovery">Bodyshop Recovery → Mailbox</Link>. BUSY export remains on Accounts. This preview
        does not write to the settlement ledger.
      </p>
    </div>
  )
}

function PreviewRow({ row: r }: { row: InvoiceRecoveryPreviewRow }) {
  const dmsClass =
    r.dms_match === 'differs' ? 'is-warn' : r.dms_match === 'match' ? 'is-ok' : ''
  const deltaClass =
    r.insurance_due_delta_vs_legacy != null && Math.abs(r.insurance_due_delta_vs_legacy) > 0.01 ? 'is-warn' : ''

  return (
    <tr>
      <td>
        <div className="brx-recov-preview-jc">{r.row_kind}</div>
        {r.settlement_primary && <div className="brx-recov-preview-sub">ledger row</div>}
        {r.missing_do && <div className="brx-recov-preview-sub is-warn-text">missing DO</div>}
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
        {r.dms_id != null && <div className="brx-recov-preview-sub">dms #{r.dms_id}</div>}
        {r.dms_match === 'differs' && r.dms_diff != null && (
          <div className="brx-recov-preview-sub">Δ {inr(r.dms_diff)}</div>
        )}
      </td>
      <td>{inr(r.unallocated_liability)}</td>
      <td>
        <div>DO {inr(r.do_amount)}</div>
        <div className="brx-recov-preview-sub">
          Due {inr(r.insurance_due_amount)} · {String(r.do_payment_status ?? 'pending')}
        </div>
      </td>
      <td>
        <div>{inr(r.customer_remaining_amount)}</div>
        <div className="brx-recov-preview-sub">
          {String(r.customer_settlement_kind ?? '—')} · {String(r.customer_payment_status ?? 'pending')}
        </div>
      </td>
      <td>{inr(r.outstanding_amount)}</td>
      <td>
        {inr(r.main_posted)} / {inr(r.gst_posted)} / {inr(r.tds_posted)}
        <div className="brx-recov-preview-sub">{r.ledger_line_count} lines · {r.busy_voucher_count} BUSY vchn</div>
      </td>
      <td>{inr(r.waiver_posted)}</td>
      <td>
        {r.ageing_days == null ? '—' : `${r.ageing_days}d`}
        <div className="brx-recov-preview-sub">{AGE_LABELS[r.ageing_bucket]}</div>
      </td>
      <td className={deltaClass}>
        {r.in_legacy_recovery_list ? 'Yes' : 'No'}
        {r.insurance_due_delta_vs_legacy != null && Math.abs(r.insurance_due_delta_vs_legacy) > 0.01 && (
          <div className="brx-recov-preview-sub">Δ {inr(r.insurance_due_delta_vs_legacy)}</div>
        )}
      </td>
      <td>
        <Link to="/bodyshop-repair">Tracker</Link>
      </td>
    </tr>
  )
}
