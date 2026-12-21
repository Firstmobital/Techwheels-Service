import { useCallback, useEffect, useState } from 'react'
import DateRangeFilter, { type DateRange } from '../DateRangeFilter'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import { preparePendingBusyPaymentExport, recordAndDownloadPendingBusyExport } from '../../lib/api/busyPendingPaymentExport'
import {
  getConsolidatedBusyReconciliationSummary,
  listBusyLedgerImports,
  listBusyPaymentExportBatches,
  type BusyLedgerImportHistoryRow,
  type BusyPaymentMode,
  type BusyPaymentWorkflowStatus,
  type BusyReconciliationSummaryTotals,
} from '../../lib/api/accountsBusyPaymentExport'
import type { BodyshopFilter, MechanicalFilter } from '../../lib/api/accountsDesk'
import type { AccountsPermissions } from '../../lib/api/accountsProcess'
import BusyLedgerImportModal from './BusyLedgerImportModal'
import BusyExportHistoryModal from './BusyExportHistoryModal'

const MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']

type Props = {
  perms: AccountsPermissions
  flash: (msg: string, ok?: boolean) => void
  workflow: BusyPaymentWorkflowStatus | null
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
  branch: string
  onRefresh: () => void
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount)
}

export default function BusyReconWorkflowPanel(props: Props) {
  const { perms, flash, workflow, mechFilter, bsFilter, branch, onRefresh } = props
  const [historyOpen, setHistoryOpen] = useState(false)
  const [mode, setMode] = useState<BusyPaymentMode>('cash')
  const [range, setRange] = useState<DateRange>(() => ({
    from: new Date().toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  }))
  const [exporting, setExporting] = useState(false)
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [orgSummary, setOrgSummary] = useState<BusyReconciliationSummaryTotals | null>(null)
  const [ledgerHistory, setLedgerHistory] = useState<BusyLedgerImportHistoryRow[]>([])
  const [recentExports, setRecentExports] = useState<Array<{ batch_code: string; created_at: string; voucher_count: number }>>([])

  const bounds = {
    from: range.from || ACCOUNTS_VOUCHER_CUTOFF_DATE,
    to: range.to || range.from || new Date().toISOString().slice(0, 10),
  }

  const loadMeta = useCallback(async () => {
    try {
      const [org, ledgers, batches] = await Promise.all([
        getConsolidatedBusyReconciliationSummary({
          from: ACCOUNTS_VOUCHER_CUTOFF_DATE,
          to: new Date().toISOString().slice(0, 10),
          branch: branch || null,
        }),
        listBusyLedgerImports(8),
        listBusyPaymentExportBatches({ mode, from: bounds.from, to: bounds.to, branch: branch || null, limit: 5 }),
      ])
      setOrgSummary(org)
      setLedgerHistory(ledgers)
      setRecentExports(
        batches.map((b) => ({
          batch_code: b.batch_code,
          created_at: b.created_at,
          voucher_count: b.voucher_count,
        })),
      )
    } catch {
      /* non-blocking */
    }
  }, [mode, bounds.from, bounds.to, branch])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  async function exportPending() {
    if (!perms.modify) return
    setExporting(true)
    try {
      const prep = await preparePendingBusyPaymentExport({
        mode,
        from: bounds.from,
        to: bounds.to,
        branch: branch || null,
        mechFilter,
        bsFilter,
      })
      if (prep.lines.length === 0) {
        flash('No pending vouchers for this mode and date range (excludes already confirmed and unreviewed rows previously exported).', false)
        return
      }
      await recordAndDownloadPendingBusyExport({
        mode,
        from: bounds.from,
        to: bounds.to,
        branch: branch || null,
        lines: prep.lines,
      })
      flash(
        `Exported ${prep.lines.length} pending voucher(s) (mechanical ${prep.mechanicalCount}, bodyshop ${prep.bodyshopCount}). Import into BUSY, then upload the account ledger here.`,
        true,
      )
      onRefresh()
      await loadMeta()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Export failed', false)
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="busy-recon-workflow" aria-label="BUSY ledger workflow">
      <h2 className="busy-recon__title">BUSY payment reconciliation</h2>
      <p className="cft__label busy-recon__lead">
        Export pending vouchers → import into BUSY → upload the account ledger Excel to authenticate matches. Historical confirmations are preserved. Unreviewed vouchers already sent to BUSY are not re-exported.
      </p>

      {orgSummary && (
        <div className="busy-recon__kpi-grid" aria-label="Consolidated reconciliation">
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">All modes · total</span>
            <span className="busy-recon__kpi-value">{orgSummary.total_count.toLocaleString('en-IN')}</span>
            <span className="busy-recon__kpi-sub">{formatInr(orgSummary.total_amount)}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Not reviewed</span>
            <span className="busy-recon__kpi-value">{orgSummary.unreviewed_count.toLocaleString('en-IN')}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Verified imported</span>
            <span className="busy-recon__kpi-value">{orgSummary.verified_imported_count.toLocaleString('en-IN')}</span>
          </div>
          <div className="busy-recon__kpi">
            <span className="busy-recon__kpi-label">Verified missing</span>
            <span className="busy-recon__kpi-value">{orgSummary.verified_missing_count.toLocaleString('en-IN')}</span>
          </div>
        </div>
      )}

      {workflow && (
        <div className="brx-settle-banner busy-recon__banner">
          Regular pending-export recovery: {workflow.regular_export_allowed ? 'Active' : 'Inactive'}
          {' · '}Historical reconciliation complete: {workflow.historical_reconciliation_completed_at ? 'Yes' : 'No'}
        </div>
      )}

      <div className="busy-recon-workflow__controls">
        <div className="busy-recon-workflow__modes">
          {MODES.map((m) => (
            <button key={m} type="button" className={`btn ${mode === m ? 'btn--primary' : ''}`} onClick={() => setMode(m)}>
              {m.toUpperCase()}
            </button>
          ))}
        </div>
        <DateRangeFilter range={range} onChange={setRange} label="Export / ledger date:" />
        <div className="busy-recon-workflow__cta">
          <button
            type="button"
            className="btn btn--primary busy-recon-workflow__cta-main"
            disabled={!perms.modify || exporting}
            onClick={() => void exportPending()}
          >
            {exporting ? 'Preparing…' : 'Export pending vouchers'}
          </button>
          <button
            type="button"
            className="btn btn--primary busy-recon-workflow__cta-main"
            disabled={!perms.modify}
            onClick={() => setLedgerOpen(true)}
          >
            Import BUSY ledger
          </button>
          <button type="button" className="btn" onClick={() => setHistoryOpen(true)}>
            Export history
          </button>
        </div>
      </div>

      <div className="busy-recon-workflow__history">
        <div>
          <h3 className="busy-recon-workflow__history-title">Recent ledger uploads</h3>
          {ledgerHistory.length === 0 ? (
            <p className="cft__label">No ledger imports yet.</p>
          ) : (
            <ul className="busy-recon-workflow__history-list">
              {ledgerHistory.map((row) => (
                <li key={row.id}>
                  #{row.id} · {row.payment_mode.toUpperCase()} · {row.file_name ?? 'ledger'}
                  {' · '}exact {String(row.exact_count ?? '—')}
                  {row.applied_at ? ' · applied' : ' · preview only'}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="busy-recon-workflow__history-title">Recent exports (this filter)</h3>
          {recentExports.length === 0 ? (
            <p className="cft__label">No export batches in this period.</p>
          ) : (
            <ul className="busy-recon-workflow__history-list">
              {recentExports.map((row) => (
                <li key={row.batch_code}>
                  {row.batch_code} · {row.voucher_count} voucher(s)
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <BusyExportHistoryModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        mode={mode}
        canModify={perms.modify}
        canAdmin={perms.admin}
        flash={flash}
      />
      <BusyLedgerImportModal
        open={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        mode={mode}
        flash={flash}
        onApplied={() => {
          onRefresh()
          void loadMeta()
        }}
      />
    </section>
  )
}