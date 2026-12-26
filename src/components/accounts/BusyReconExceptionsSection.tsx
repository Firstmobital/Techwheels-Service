import { istYmd } from '../../lib/ist'
import { useCallback, useEffect, useState } from 'react'
import { ACCOUNTS_VOUCHER_CUTOFF_DATE } from '../../lib/api/accounts'
import {
  countBusyVoucherExceptions,
  fetchRecentLedgerExceptionItems,
  listBusyVoucherExceptionRows,
  type BusyLedgerExceptionItem,
  type BusyReconciliationRow,
} from '../../lib/api/accountsBusyPaymentExport'

type Props = {
  branch: string
  refreshKey: number
  flash: (msg: string, ok?: boolean) => void
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

function formatDisplayDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  if (!y || !m || !d) return iso
  return `${d}/${m}/${y}`
}

function ledgerKindLabel(kind: BusyLedgerExceptionItem['kind']): string {
  if (kind === 'unmatched_ledger') return 'Unmatched ledger'
  if (kind === 'duplicate_voucher') return 'Duplicate voucher'
  return 'Ledger mismatch'
}

function voucherExceptionLabel(row: BusyReconciliationRow): string {
  if (row.needs_busy_correction) return 'BUSY correction required'
  if (row.reconciliation_status === 'verified_missing') return 'Verified missing in BUSY'
  return row.reconciliation_status.replace(/_/g, ' ')
}

export default function BusyReconExceptionsSection({ branch, refreshKey, flash }: Props) {
  const [panelOpen, setPanelOpen] = useState(false)
  const [ledgerItems, setLedgerItems] = useState<BusyLedgerExceptionItem[]>([])
  const [voucherRows, setVoucherRows] = useState<BusyReconciliationRow[]>([])
  const [loading, setLoading] = useState(false)
  const [countHint, setCountHint] = useState<number | null>(null)

  const to = istYmd()

  const exceptionCount = panelOpen
    ? ledgerItems.length + voucherRows.length
    : countHint

  const loadCountHint = useCallback(async () => {
    try {
      const [voucherTotal, ledger] = await Promise.all([
        countBusyVoucherExceptions({ from: ACCOUNTS_VOUCHER_CUTOFF_DATE, to, branch: branch || null }),
        fetchRecentLedgerExceptionItems(15),
      ])
      setCountHint(voucherTotal + ledger.length)
    } catch {
      setCountHint(null)
    }
  }, [branch, to])

  const loadDetails = useCallback(async () => {
    setLoading(true)
    try {
      const period = { from: ACCOUNTS_VOUCHER_CUTOFF_DATE, to, branch: branch || null }
      const [ledger, vouchers] = await Promise.all([
        fetchRecentLedgerExceptionItems(30),
        listBusyVoucherExceptionRows(period),
      ])
      setLedgerItems(ledger)
      setVoucherRows(vouchers)
      setCountHint(vouchers.length + ledger.length)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to load exceptions', false)
    } finally {
      setLoading(false)
    }
  }, [branch, to, flash])

  useEffect(() => {
    void loadCountHint()
  }, [loadCountHint, refreshKey])

  useEffect(() => {
    if (panelOpen) void loadDetails()
  }, [panelOpen, loadDetails, refreshKey])

  return (
    <details
      className="busy-recon-exceptions"
      onToggle={(e) => setPanelOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        Exceptions{' '}
        <span className="busy-recon-exceptions__count">
          ({exceptionCount == null ? '…' : exceptionCount.toLocaleString('en-IN')})
        </span>
      </summary>
      <p className="cft__label busy-recon-exceptions__lead">
        Amount or date mismatches, unmatched ledger lines, duplicate vouchers in a ledger file, verified-missing vouchers,
        and vouchers flagged for BUSY correction. Ordinary pending or not-yet-reviewed receipts are not listed here.
      </p>
      {loading && <p className="busy-recon__loading">Loading exceptions…</p>}

      {panelOpen && !loading && (ledgerItems.length + voucherRows.length) === 0 && (
        <p className="cft__label">No open reconciliation exceptions.</p>
      )}

      {panelOpen && ledgerItems.length > 0 && (
        <section className="busy-recon-exceptions__block" aria-label="Ledger import exceptions">
          <h3 className="busy-recon-exceptions__subtitle">
            Ledger import issues <span className="busy-recon-exceptions__count">({ledgerItems.length})</span>
          </h3>
          <div className="busy-recon__table-wrap busy-recon-exceptions__table-wrap">
            <table className="busy-recon-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Mode</th>
                  <th>Issue</th>
                  <th>Voucher</th>
                  <th>Ledger date</th>
                  <th className="busy-recon-table__num">Ledger amt</th>
                  <th className="busy-recon-table__num">TW amt</th>
                  <th>TW export date</th>
                  <th>Import file</th>
                </tr>
              </thead>
              <tbody>
                {ledgerItems.map((item, i) => (
                  <tr key={`${item.import_id}-${item.voucher_no}-${i}`}>
                    <td>{formatDisplayDate(item.created_at)}</td>
                    <td>{item.payment_mode.toUpperCase()}</td>
                    <td>{ledgerKindLabel(item.kind)} · {item.detail}</td>
                    <td className="busy-recon-table__voucher">{item.voucher_no || '—'}</td>
                    <td>{formatDisplayDate(item.ledger_date)}</td>
                    <td className="busy-recon-table__num">
                      {item.ledger_amount != null ? formatInr(item.ledger_amount) : '—'}
                    </td>
                    <td className="busy-recon-table__num">
                      {item.tw_amount != null ? formatInr(item.tw_amount) : '—'}
                    </td>
                    <td>{formatDisplayDate(item.tw_export_date)}</td>
                    <td title={item.file_name ?? undefined}>{item.file_name ?? `Import #${item.import_id}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {panelOpen && voucherRows.length > 0 && (
        <section className="busy-recon-exceptions__block" aria-label="Voucher exceptions">
          <h3 className="busy-recon-exceptions__subtitle">
            Voucher exceptions <span className="busy-recon-exceptions__count">({voucherRows.length})</span>
          </h3>
          <div className="busy-recon__table-wrap busy-recon-exceptions__table-wrap">
            <table className="busy-recon-table">
              <thead>
                <tr>
                  <th>Export date</th>
                  <th>Voucher</th>
                  <th className="busy-recon-table__num">Amount</th>
                  <th>Mode</th>
                  <th>Module</th>
                  <th>Job card</th>
                  <th>Issue</th>
                </tr>
              </thead>
              <tbody>
                {voucherRows.map((r) => (
                  <tr
                    key={`${r.source_module}:${r.source_line_id}`}
                    className={r.needs_busy_correction ? 'busy-recon-table__row--warn' : undefined}
                  >
                    <td>{formatDisplayDate(r.export_date)}</td>
                    <td className="busy-recon-table__voucher">{r.voucher_no}</td>
                    <td className="busy-recon-table__num">{formatInr(Number(r.amount))}</td>
                    <td>{r.payment_mode?.toUpperCase() ?? '—'}</td>
                    <td>{r.source_module}</td>
                    <td>{r.job_card ?? '—'}</td>
                    <td>{voucherExceptionLabel(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </details>
  )
}