/* eslint-disable react-refresh/only-export-components -- small helpers shared by the Insurance Renewal Accounts views */
import { useEffect, type ReactNode } from 'react'
import { utils, writeFile } from 'xlsx'
import type { IraRoles, LedgerRow, ReconStatus } from '../../lib/api/insuranceRenewalAccounts'
import { RECON_LABEL, balanceDue } from '../../lib/api/insuranceRenewalAccounts'

export function inr(n: number | null | undefined, digits = 0): string {
  const v = Number(n ?? 0)
  return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

export function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return ymd
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })
}

export function fmtDateTime(ts: string | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function todayYmd(): string {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function errText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback
}

export interface ViewProps {
  roles: IraRoles
  notify: (msg: string, ok?: boolean) => void
  refreshKey: number
  refresh: (msg?: string) => void
  openCase: (id: number) => void
}

const RECON_PILL: Record<ReconStatus, string> = {
  payment_pending: 'r', reported_unverified: 'w', partial: 'w', reconciled: 'g', closed: 'b', cancelled: '', replaced: '',
}

export function ReconPill({ status }: { status: ReconStatus }) {
  return <span className={`pill ${RECON_PILL[status] ?? ''}`}>{RECON_LABEL[status] ?? status}</span>
}

export function Modal({ title, sub, onClose, children, wide, foot }: {
  title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; foot?: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${wide ? 'modal--xl' : 'modal--md'}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__head">
          <div>
            <h3>{title}</h3>
            {sub ? <div className="ira-sub">{sub}</div> : null}
          </div>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="modal__body ira-modal-body">{children}</div>
        {foot ? <div className="modal__foot ira-modal-foot">{foot}</div> : null}
      </div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field ira-field">
      <span>{label}</span>
      {children}
      {hint ? <small className="ira-muted">{hint}</small> : null}
    </label>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="ira-empty">{children}</div>
}

/** Excel export of plain objects (header = keys). */
export function exportXlsx(fileName: string, sheets: Array<{ name: string; rows: Array<Record<string, unknown>> }>) {
  const wb = utils.book_new()
  for (const s of sheets) {
    const ws = utils.json_to_sheet(s.rows.length ? s.rows : [{ Note: 'No rows' }])
    utils.book_append_sheet(wb, ws, s.name.slice(0, 31))
  }
  writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`)
}

export const BRANCHES = ['Sitapura', 'Ajmer Road', 'Shahpura', 'Hawa Sadak', 'Tonk']

export function askReason(prompt: string): string | null {
  const r = window.prompt(prompt)
  if (r === null) return null
  const t = r.trim()
  if (!t) { window.alert('A reason is required.'); return null }
  return t
}

export const NON_INSURANCE_KINDS = ['Vehicle sale / booking', 'Service / workshop bill', 'Accessories', 'Extended warranty', 'Bank interest / charges', 'Internal transfer', 'Other']

export function ledgerExportRow(r: LedgerRow) {
  return {
    'Renewal no.': r.renewal_no, Status: RECON_LABEL[r.recon_status] ?? r.recon_status, Insurer: r.insurer_name, 'Policy no.': r.policy_no,
    'Policy type': r.policy_type, 'Issue date': r.issue_date, 'Start date': r.start_date, 'Expiry date': r.expiry_date,
    Customer: r.customer_name, Mobile: r.mobile, 'Reg. no.': r.reg_no, Chassis: r.chassis_no, Model: r.model,
    Salesperson: r.owner_employee_name, POSP: r.posp_name, Branch: r.branch, 'Gross premium': r.gross_premium, Expected: r.expected,
    Received: r.reported, 'Bank verified': r.bank_verified, 'Direct to insurer': r.direct_verified, Cash: r.cash_verified,
    'Verified total': r.verified_total, 'Discount approved': r.discount_approved, 'Discount pending': r.discount_pending,
    Balance: balanceDue(r), 'Balance (bank-verified)': r.outstanding, Excess: r.excess, 'Refund committed': r.refund_committed, 'Refund approved': r.refund_approved,
    'Refund paid': r.refund_paid, 'Refund verified': r.refund_verified, 'Refund outstanding': r.refund_outstanding,
    'Paid to insurer': r.premium_paid_to_insurer, 'Days pending': r.pending_days, 'Last reconciled': r.last_reconciled_at, Source: r.source,
  }
}

