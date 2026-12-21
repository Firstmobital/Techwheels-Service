import { useCallback, useEffect, useMemo, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../DateRangeFilter'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import {
  adminCompleteBusyHistoricalReconciliation,
  adminSetBusyRegularExport,
  applyBusyReconciliation,
  getBusyPaymentDashboard,
  getBusyPaymentWorkflowStatus,
  getBusyReconciliationSummary,
  listBusyReconciliation,
  type BusyPaymentModule,
  type BusyPaymentMode,
  type BusyPaymentWorkflowStatus,
  type BusyReconciliationRow,
  type BusyReconciliationStatus,
} from '../../lib/api/accountsBusyPaymentExport'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'

const MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']
const STATUSES: { value: BusyReconciliationStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All review states' },
  { value: 'unreviewed', label: 'Not yet reviewed' },
  { value: 'verified_imported', label: 'Verified imported in BUSY' },
  { value: 'verified_missing', label: 'Verified missing from BUSY' },
]

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
}

export default function BusyReconciliationTab({ perms, flash }: Props) {
  const [module, setModule] = useState<BusyPaymentModule>('mechanical')
  const [mode, setMode] = useState<BusyPaymentMode>('cash')
  const [range, setRange] = useState<DateRange>(() => ({ from: ACCOUNTS_VOUCHER_CUTOFF_DATE, to: new Date().toISOString().slice(0, 10) }))
  const [branch, setBranch] = useState('')
  const [status, setStatus] = useState<BusyReconciliationStatus | 'all'>('unreviewed')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<BusyReconciliationRow[]>([])
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [workflow, setWorkflow] = useState<BusyPaymentWorkflowStatus | null>(null)
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null)
  const [phrase, setPhrase] = useState('')
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(0)
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null)
  const pageSize = 500

  const bounds = useMemo(() => {
    const from = range.from || ACCOUNTS_VOUCHER_CUTOFF_DATE
    const to = range.to || new Date().toISOString().slice(0, 10)
    return { from, to }
  }, [range])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [wf, dash, list, sum] = await Promise.all([
        getBusyPaymentWorkflowStatus(),
        getBusyPaymentDashboard(module, branch || null),
        listBusyReconciliation({
          module,
          mode,
          from: bounds.from,
          to: bounds.to,
          branch: branch || null,
          status: status === 'all' ? null : status,
          voucherSearch: search || undefined,
          limit: pageSize,
          offset: page * pageSize,
        }),
        getBusyReconciliationSummary({
          module,
          mode,
          from: bounds.from,
          to: bounds.to,
          branch: branch || null,
        }),
      ])
      setWorkflow(wf)
      setDashboard(dash)
      setSummary(sum)
      setRows(list.rows)
      setTotal(list.total)
      setSelected(new Set())
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load reconciliation', false)
    } finally {
      setLoading(false)
    }
    // `flash` from AccountsPage is not referentially stable; omit to avoid reload loops.
  }, [module, mode, bounds, branch, status, search, page])

  useEffect(() => {
    setPage(0)
  }, [module, mode, bounds.from, bounds.to, branch, status, search])

  useEffect(() => {
    void load()
  }, [load])

  const key = (r: BusyReconciliationRow) => `${r.source_module}:${r.source_line_id}`

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function applyStatus(newStatus: BusyReconciliationStatus) {
    const items = rows.filter((r) => selected.has(key(r))).map((r) => ({
      source_module: r.source_module,
      source_line_id: r.source_line_id,
    }))
    if (items.length === 0) {
      flash('Select at least one voucher', false)
      return
    }
    const amt = rows.filter((r) => selected.has(key(r))).reduce((s, r) => s + Number(r.amount), 0)
    if (items.length >= 50) {
      if (phrase.trim().toUpperCase() !== 'CONFIRM HISTORICAL') {
        flash(`Bulk apply of ${items.length} vouchers (₹${amt.toFixed(2)}) requires typing CONFIRM HISTORICAL`, false)
        return
      }
    }
    try {
      await applyBusyReconciliation(items, newStatus, phrase || undefined)
      flash(`Updated ${items.length} voucher(s).`, true)
      await load()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Update failed', false)
    }
  }

  async function adminCompleteHistorical() {
    if (!perms.admin) return
    if (!window.confirm('Mark historical reconciliation complete? Regular export still requires a separate activation.')) return
    try {
      setWorkflow(await adminCompleteBusyHistoricalReconciliation())
      flash('Historical reconciliation marked complete.', true)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

  async function adminEnableRegular() {
    if (!perms.admin) return
    if (!window.confirm('Enable regular pending-export workflow (backlog recovery on export)?')) return
    try {
      setWorkflow(await adminSetBusyRegularExport(true))
      flash('Regular BUSY export workflow enabled.', true)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed', false)
    }
  }

  return (
    <div style={{ padding: '12px 4px' }}>
      <h2 style={{ marginTop: 0 }}>BUSY historical reconciliation</h2>
      <p className="cft__label">
        From {ACCOUNTS_VOUCHER_CUTOFF_DATE}. No voucher is assumed imported until you verify it here or confirm an export batch.
      </p>
      {workflow && (
        <div className="brx-settle-banner" style={{ marginBottom: 12 }}>
          Historical complete: {workflow.historical_reconciliation_completed_at ? 'Yes' : 'No'}
          {' · '}
          Regular pending-export: {workflow.regular_export_allowed ? 'Active' : 'Inactive'}
          {' · '}
          Unreviewed eligible (org-wide): {workflow.unreviewed_eligible_count ?? '—'}
        </div>
      )}
      {summary && (
        <div className="brx-settle-banner" style={{ marginBottom: 12, fontSize: 13 }}>
          Population in filter: {String(summary.total_count)} vouchers · ₹{Number(summary.total_amount ?? 0).toFixed(2)}
          {' · '}Not reviewed: {String(summary.unreviewed_count)}
          {' · '}Verified imported: {String(summary.verified_imported_count)}
          {' · '}Verified missing: {String(summary.verified_missing_count)}
        </div>
      )}
      {dashboard && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12, fontSize: 13 }}>
          <span>Never exported: {String(dashboard.never_exported_count)}</span>
          <span>Exported, unconfirmed: {String(dashboard.exported_unconfirmed_count)}</span>
          <span>Correction pending: {String(dashboard.correction_pending_count)}</span>
        </div>
      )}
      <div className="acct-filter-strip" style={{ marginBottom: 12 }}>
        <select className="cft__sel" value={module} onChange={(e) => setModule(e.target.value as BusyPaymentModule)}>
          <option value="mechanical">Mechanical</option>
          <option value="bodyshop">Bodyshop</option>
        </select>
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            className={`btn ${mode === m ? 'btn--primary' : ''}`}
            onClick={() => setMode(m)}
          >
            {m.toUpperCase()}
          </button>
        ))}
        <DateRangeFilter range={range} onChange={setRange} label="Dates:" includeAll />
        <input className="inp" placeholder="Branch (optional)" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <select className="cft__sel" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          {STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
        <input className="inp" placeholder="Voucher search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
      </div>
      {perms.admin && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => void adminCompleteHistorical()}>
            Mark historical reconciliation complete
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void adminEnableRegular()}>
            Activate regular pending-export workflow
          </button>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={!perms.modify} onClick={() => void applyStatus('verified_imported')}>
          Mark selected · verified imported
        </button>
        <button type="button" className="btn" disabled={!perms.modify} onClick={() => void applyStatus('verified_missing')}>
          Mark selected · verified missing from BUSY
        </button>
        <button type="button" className="btn" disabled={!perms.modify} onClick={() => void applyStatus('unreviewed')}>
          Reset selected · not reviewed
        </button>
        <input
          className="inp"
          placeholder="Bulk phrase (≥50 rows)"
          value={phrase}
          onChange={(e) => setPhrase(e.target.value)}
          style={{ maxWidth: 200 }}
        />
        <span className="cft__label">{selected.size} selected on this page · showing {rows.length} of {total}</span>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
        <button type="button" className="btn" disabled={page === 0 || loading} onClick={() => setPage((p) => Math.max(0, p - 1))}>‹ Prev</button>
        <span className="cft__label">Page {page + 1} / {Math.max(1, Math.ceil(total / pageSize))}</span>
        <button type="button" className="btn" disabled={(page + 1) * pageSize >= total || loading} onClick={() => setPage((p) => p + 1)}>Next ›</button>
      </div>
      {loading && <p>Loading…</p>}
      <div style={{ overflow: 'auto', maxHeight: 480 }}>
        <table className="acct-table" style={{ fontSize: 12 }}>
          <thead>
            <tr>
              <th />
              <th>Date</th>
              <th>Voucher</th>
              <th>Amount</th>
              <th>Invoice</th>
              <th>Status</th>
              <th>Correction</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={key(r)} className={r.needs_busy_correction ? 'is-error' : undefined}>
                <td>
                  <input type="checkbox" checked={selected.has(key(r))} onChange={() => toggle(key(r))} />
                </td>
                <td>{r.export_date}</td>
                <td>{r.voucher_no}</td>
                <td>{r.amount}</td>
                <td>{r.invoice_number ?? ''}</td>
                <td>{r.reconciliation_status.replace(/_/g, ' ')}</td>
                <td>{r.needs_busy_correction ? 'BUSY correction pending' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}