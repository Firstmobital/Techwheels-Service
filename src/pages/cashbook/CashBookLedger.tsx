import { useCallback, useEffect, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  fetchCashBookDaily,
  fetchCashBookLedger,
  entryTypeLabel,
  type CashBookContext,
  type CashBookDay,
  type CashBookEntry,
  type LedgerFilters,
  type VoucherType,
} from '../../lib/api/cashBook'
import { formatDate, formatInr, formatMonth } from '../../lib/cashBook/core'

const PAGE = 50

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

export type LedgerPreset = Partial<Pick<LedgerFilters, 'vehicle' | 'employeeCode' | 'headId' | 'search' | 'from' | 'to'>> & { label?: string }

function kindTag(e: CashBookEntry) {
  if (e.reverses_entry_id) return <span className="cb-src cb-src--rev">Reversal</span>
  if (e.entry_kind === 'auto') return <span className="cb-src cb-src--auto">{e.source_table === 'cash_book_dms_captures' ? 'Auto · DMS sheet' : 'Auto · Accounts'}</span>
  if (e.entry_kind === 'import') return <span className="cb-src cb-src--imp">Tally import</span>
  return <span className="cb-src cb-src--man">Entered here</span>
}

function detail(e: CashBookEntry): string {
  const bits: string[] = []
  if (e.party_name && e.party_name !== e.account_name) bits.push(e.party_name)
  if (e.employee_name && e.employee_name !== e.party_name) bits.push(e.employee_name)
  if (e.staff_payment_type === 'salary' && e.salary_month) bits.push(`Salary ${formatMonth(e.salary_month)}`)
  if (e.staff_payment_type === 'advance') bits.push('Advance')
  if (e.staff_payment_type === 'advance_return') bits.push('Advance returned')
  if (e.staff_payment_type === 'allowance') bits.push('Allowance')
  if (e.advance_recovered > 0) bits.push(`${formatInr(e.advance_recovered)} recovered from advance`)
  if (e.invoice_number) bits.push(`Inv ${e.invoice_number}`)
  if (e.jc_number) bits.push(e.jc_number)
  if (e.narration) bits.push(e.narration)
  if (e.reference) bits.push(`Ref ${e.reference}`)
  if (e.bank_account && e.voucher_type === 'CNTR') bits.push(e.bank_account)
  if (e.reversal_reason) bits.push(`Reason: ${e.reversal_reason}`)
  return bits.join(' · ')
}

function exportRows(rows: CashBookEntry[]) {
  return rows.map((e) => ({
    Date: e.entry_date,
    Type: entryTypeLabel(e),
    Voucher: e.voucher_no ?? '',
    Source: e.reverses_entry_id ? 'reversal' : e.entry_kind,
    Account: e.account_name,
    Party: e.party_name ?? '',
    Mobile: e.party_mobile ?? '',
    Vehicle: e.vehicle_reg_no ?? '',
    'Staff code': e.employee_code ?? '',
    Staff: e.employee_name ?? '',
    'Staff payment': e.staff_payment_type ?? '',
    'Salary month': e.salary_month ?? '',
    'Advance recovered': e.advance_recovered || '',
    'JC no.': e.jc_number ?? '',
    'Invoice no.': e.invoice_number ?? '',
    Narration: e.narration ?? '',
    Reference: e.reference ?? '',
    'Cash in': e.cash_in || '',
    'Cash out': e.cash_out || '',
    Balance: e.balance ?? '',
    Status: e.status,
    'Reversal reason': e.reversal_reason ?? '',
    'Entered by': e.created_by ?? '',
  }))
}

export function LedgerView({
  ctx, branch, refreshKey, preset, onClearPreset, onReverse,
}: {
  ctx: CashBookContext
  branch: string
  refreshKey: number
  preset: LedgerPreset | null
  onClearPreset: () => void
  onReverse: (e: CashBookEntry) => void
}) {
  const [type, setType] = useState<VoucherType | 'auto' | ''>('')
  const [from, setFrom] = useState(ctx.today)
  const [to, setTo] = useState(ctx.today)
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<{ total: number; total_in: number; total_out: number; rows: CashBookEntry[] } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => { setPage(0) }, [type, from, to, debounced, preset, branch])

  const filters = useCallback((): LedgerFilters => ({
    from: preset?.from || from || null,
    to: preset?.to || to || null,
    voucherType: type && type !== 'auto' ? type : null,
    autoOnly: type === 'auto',
    search: [debounced, preset?.search].filter(Boolean).join(' ') || null,
    vehicle: preset?.vehicle ?? null,
    employeeCode: preset?.employeeCode ?? null,
    headId: preset?.headId ?? null,
  }), [from, to, type, debounced, preset])

  useEffect(() => {
    let live = true
    setLoading(true)
    // Ledger is newest-first on screen: fetch the matching page from the end.
    void (async () => {
      try {
        const f = filters()
        const head = await fetchCashBookLedger(branch, { ...f, limit: 1, offset: 0 })
        const total = head.total
        const end = Math.max(0, total - page * PAGE)
        const start = Math.max(0, end - PAGE)
        const r = end > 0 ? await fetchCashBookLedger(branch, { ...f, limit: end - start, offset: start }) : head
        if (!live) return
        setData({ total, total_in: head.total_in, total_out: head.total_out, rows: end > 0 ? [...r.rows].reverse() : [] })
        setErr(null)
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : 'Could not load the ledger')
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => { live = false }
  }, [branch, filters, page, refreshKey])

  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE))

  const doExport = async (fmt: 'xlsx' | 'csv') => {
    setExporting(true)
    try {
      const r = await fetchCashBookLedger(branch, { ...filters(), limit: 20000, offset: 0 })
      const sheet = XLSX.utils.json_to_sheet(exportRows(r.rows))
      const name = `cash-book-${branch.toLowerCase().replace(/\s+/g, '-')}-${from || 'start'}-to-${to || ctx.today}`
      if (fmt === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(sheet)
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `${name}.csv`
        a.click()
        URL.revokeObjectURL(a.href)
      } else {
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, sheet, 'Cash book')
        XLSX.writeFile(wb, `${name}.xlsx`)
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div>
      {preset ? (
        <div className="cb-chip-row">
          <span className="cb-chip">Showing: {preset.label ?? 'filtered'} <button type="button" aria-label="Clear" onClick={onClearPreset}>×</button></span>
        </div>
      ) : null}
      <div className="toolbar cb-toolbar">
        <div className="cb-seg" role="group" aria-label="Voucher type">
          {([['', 'All'], ['RCPT', 'Receipts'], ['auto', 'Auto'], ['PYMT', 'Payments'], ['CNTR', 'Bank / head office']] as const).map(([v, l]) => (
            <button key={v || 'all'} type="button" className={`cb-seg__btn ${type === v ? 'is-on' : ''}`} aria-pressed={type === v} onClick={() => setType(v)}>{l}</button>
          ))}
        </div>
        <div className="cb-seg" role="group" aria-label="Dates">
          <button type="button" className={`cb-seg__btn ${from === ctx.today && to === ctx.today ? 'is-on' : ''}`} aria-pressed={from === ctx.today && to === ctx.today} onClick={() => { setFrom(ctx.today); setTo(ctx.today) }}>Today</button>
          <button type="button" className={`cb-seg__btn ${!from && !to ? 'is-on' : ''}`} aria-pressed={!from && !to} onClick={() => { setFrom(''); setTo('') }}>All dates</button>
        </div>
        <label className="cb-inline">From <input className="inp inp--compact" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="cb-inline">To <input className="inp inp--compact" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <input className="inp inp--compact grow" placeholder="Search account, voucher, vehicle, staff, JC, narration" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn btn--sm btn--ghost" disabled={exporting || !data?.total} onClick={() => void doExport('xlsx')}>Excel</button>
        <button type="button" className="btn btn--sm btn--ghost" disabled={exporting || !data?.total} onClick={() => void doExport('csv')}>CSV</button>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr>
              <th>Date</th><th>Voucher</th><th>Account / details</th><th>Vehicle</th>
              <th className="text-right">Cash in</th><th className="text-right">Cash out</th><th className="text-right">Balance</th><th />
            </tr>
          </thead>
          <tbody>
            {(data?.rows ?? []).map((e) => (
              <tr key={e.id} className={e.status === 'reversed' ? 'cb-row-reversed' : ''}>
                <td className="num">{formatDate(e.entry_date)}{e.created_at ? <span className="cb-sub">{formatTime(e.created_at)}</span> : null}</td>
                <td className="mono"><span className={`cb-tag cb-tag--${e.voucher_type}`}>{entryTypeLabel(e)}</span><span className="cb-vno">{e.voucher_no ?? <span className="cb-muted">pending no.</span>}</span>{kindTag(e)}</td>
                <td className="cb-wrap">
                  <span className="strong">{e.account_name}</span>
                  {e.status === 'reversed' ? <span className="badge badge--inactive cb-badge">Reversed</span> : null}
                  <span className="cb-sub">{detail(e)}</span>
                </td>
                <td>{e.vehicle_reg_no ? <span className="cb-veh">{e.vehicle_reg_no}</span> : null}</td>
                <td className="text-right num cb-in">{e.cash_in ? formatInr(e.cash_in) : ''}</td>
                <td className="text-right num cb-out">{e.cash_out ? formatInr(e.cash_out) : ''}</td>
                <td className="text-right num">{formatInr(e.balance)}</td>
                <td>
                  {ctx.is_admin && e.entry_kind !== 'auto' && e.status === 'posted' && !e.reverses_entry_id ? (
                    <button type="button" className="btn btn--sm btn--quiet" onClick={() => onReverse(e)}>Reverse</button>
                  ) : null}
                </td>
              </tr>
            ))}
            {!loading && data && data.rows.length === 0 ? (
              <tr><td colSpan={8} className="cb-empty">No vouchers match these filters.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="cb-pager">
        <span>
          {loading ? 'Loading… ' : ''}
          {data ? `${data.total} vouchers · in ${formatInr(data.total_in)} · out ${formatInr(data.total_out)} · page ${page + 1} of ${pages} (newest first)` : ''}
        </span>
        <span className="cb-pager__btns">
          <button type="button" className="btn btn--sm btn--ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button>
          <button type="button" className="btn btn--sm btn--ghost" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Older</button>
        </span>
      </div>
    </div>
  )
}

export function DayBookView({ branch, from, to, refreshKey, onOpenDay }: {
  branch: string; from: string | null; to: string | null; refreshKey: number; onOpenDay: (day: string) => void
}) {
  const [rows, setRows] = useState<CashBookDay[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [activeOnly, setActiveOnly] = useState(true)
  useEffect(() => {
    let live = true
    fetchCashBookDaily(branch, from, to)
      .then((r) => { if (live) { setRows(r); setErr(null) } })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'Could not load the day book') })
    return () => { live = false }
  }, [branch, from, to, refreshKey])
  const shown = [...rows].reverse().filter((d) => !activeOnly || d.vouchers > 0)
  return (
    <div>
      <div className="toolbar">
        <label className="switch">
          <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
          <span className="track" /> Only days with vouchers
        </label>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead>
            <tr>
              <th>Date</th><th className="text-right">Opening</th><th className="text-right">Receipts</th><th className="text-right">Payments</th>
              <th className="text-right">Bank / HO</th><th className="text-right">Closing</th><th className="text-right">Vouchers</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.day} className="cb-click" onClick={() => onOpenDay(d.day)}>
                <td className="num">{formatDate(d.day)}</td>
                <td className="text-right num">{formatInr(d.opening)}</td>
                <td className="text-right num cb-in">{d.receipts ? formatInr(d.receipts) : ''}</td>
                <td className="text-right num cb-out">{d.payments ? formatInr(d.payments) : ''}</td>
                <td className="text-right num">{d.deposits ? formatInr(d.deposits) : ''}</td>
                <td className="text-right num strong">{formatInr(d.closing)}</td>
                <td className="text-right num">{d.vouchers}</td>
              </tr>
            ))}
            {shown.length === 0 ? <tr><td colSpan={7} className="cb-empty">No days in this period.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}
