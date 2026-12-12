/**
 * Accounts desk v2 data access: server-side filters, paging, tile totals and exports.
 * Replaces loading every case and every payment line into the browser.
 */
import { supabase } from '../supabase'
import type {
  AccountsBodyshopCase,
  AccountsBodyshopPaymentLine,
  AccountsMechanicalCase,
  AccountsMechanicalPayment,
  BodyshopAccountsStatusFilter,
  MechanicalPaymentModeFilter,
  MechanicalStatusFilter,
} from './accounts'
import type { DeskStatus } from './accountsProcess'

export const ACCOUNTS_PAGE_SIZE = 50

export type AccountsSaOption = { key: string; label: string }

/** Inclusive IST dates (YYYY-MM-DD) → half-open timestamptz bounds. Empty range → no bounds. */
export function accountsRangeBounds(range: { from: string; to: string }): { p_from: string | null; p_to: string | null } {
  const from = String(range.from ?? '').trim()
  const to = String(range.to ?? '').trim()
  if (!from || !to) return { p_from: null, p_to: null }
  const next = new Date(`${to}T00:00:00+05:30`)
  next.setUTCDate(next.getUTCDate() + 1)
  const nextYmd = next.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return { p_from: `${from}T00:00:00+05:30`, p_to: `${nextYmd}T00:00:00+05:30` }
}

function rpcError(error: { message?: string } | null, fallback: string): Error {
  return new Error(error?.message || fallback)
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

function num(v: unknown): number {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

function nullable(v: string | null | undefined): string | null {
  const t = String(v ?? '').trim()
  return t ? t : null
}

// ── Mechanical ──────────────────────────────────────────────────────────────

export type MechanicalFilter = {
  range: { from: string; to: string }
  status: MechanicalStatusFilter
  paymentMode: MechanicalPaymentModeFilter
  sa: string | null
  search: string
  /** Desk status filter (v2). 'settled' also matches settled with round-off. */
  deskStatus?: DeskStatus | 'all'
}

function deskStatusParam(s: DeskStatus | 'all' | undefined): DeskStatus[] | null {
  if (!s || s === 'all') return null
  return s === 'settled' ? ['settled', 'settled_round_off'] : [s]
}

/** Same table rules as before: Received = receipt dated in the period; All / Pending = Mark Done in the period. */
function mechanicalParams(f: MechanicalFilter) {
  const { p_from, p_to } = accountsRangeBounds(f.range)
  return {
    p_from,
    p_to,
    p_status: f.status === 'all' ? null : [f.status],
    p_sa: nullable(f.sa),
    p_search: nullable(f.search),
    p_date_basis: f.status === 'received' ? 'receipt' : 'mark_done',
    p_payment_mode: f.paymentMode === 'all' ? null : f.paymentMode,
    p_desk_status: deskStatusParam(f.deskStatus),
  }
}

export type MechanicalCasesPage = {
  rows: AccountsMechanicalCase[]
  lines: AccountsMechanicalPayment[]
  total: number
}

export async function listMechanicalCasesPage(
  f: MechanicalFilter,
  page: number,
  pageSize = ACCOUNTS_PAGE_SIZE,
): Promise<MechanicalCasesPage> {
  const { data, error } = await supabase.rpc('list_accounts_mechanical_cases_v2', {
    ...mechanicalParams(f),
    p_limit: pageSize,
    p_offset: Math.max(0, page) * pageSize,
  })
  if (error) throw rpcError(error, 'Failed to load mechanical cases')
  const d = (data ?? {}) as Record<string, unknown>
  return {
    rows: arr<AccountsMechanicalCase>(d.rows),
    lines: arr<AccountsMechanicalPayment>(d.lines),
    total: num(d.total),
  }
}

export type MechanicalSummary = {
  count: number
  pending: number
  partial: number
  received: number
  billed: number
  receivedAmount: number
  remaining: number
  roundOff: number
  onCreditCount: number
  onCreditAmount: number
  cash: number
  upi: number
  card: number
  /** job cards per desk status for the period / SA / search (ignores the status filter) */
  desk: Record<DeskStatus, number>
}

export async function getMechanicalSummary(f: MechanicalFilter): Promise<MechanicalSummary> {
  const p = mechanicalParams(f)
  const { data, error } = await supabase.rpc('accounts_mechanical_summary', {
    p_from: p.p_from,
    p_to: p.p_to,
    p_sa: p.p_sa,
    p_search: p.p_search,
    // narrows only the Cash / UPI / Card tiles, as before
    p_status: p.p_status,
    p_desk_status: p.p_desk_status,
  })
  if (error) throw rpcError(error, 'Failed to load mechanical totals')
  const d = (data ?? {}) as Record<string, unknown>
  const s = (d.by_status ?? {}) as Record<string, unknown>
  const m = (d.modes ?? {}) as Record<string, unknown>
  const k = (d.desk ?? {}) as Record<string, unknown>
  return {
    desk: {
      awaiting_payment: num(k.awaiting_payment),
      part_paid: num(k.part_paid),
      settled: num(k.settled),
      settled_round_off: num(k.settled_round_off),
      no_charge: num(k.no_charge),
      credit_requested: num(k.credit_requested),
      on_credit: num(k.on_credit),
      credit_rejected: num(k.credit_rejected),
    },
    count: num(d.count),
    pending: num(s.pending),
    partial: num(s.partial),
    received: num(s.received),
    billed: num(d.billed),
    receivedAmount: num(d.received),
    remaining: num(d.remaining),
    roundOff: num(d.round_off),
    onCreditCount: num(d.on_credit_count),
    onCreditAmount: num(d.on_credit_amount),
    cash: num(m.cash),
    upi: num(m.upi),
    card: num(m.card),
  }
}

/** Every case and payment line for the current filter (Excel / BUSY export). */
export async function exportMechanicalCases(
  f: MechanicalFilter,
): Promise<{ cases: AccountsMechanicalCase[]; lines: AccountsMechanicalPayment[] }> {
  const { data, error } = await supabase.rpc('export_accounts_mechanical_cases', mechanicalParams(f))
  if (error) throw rpcError(error, 'Export failed')
  const d = (data ?? {}) as Record<string, unknown>
  return { cases: arr<AccountsMechanicalCase>(d.cases), lines: arr<AccountsMechanicalPayment>(d.lines) }
}

// ── Bodyshop ────────────────────────────────────────────────────────────────

export type BodyshopFilter = {
  range: { from: string; to: string }
  status: BodyshopAccountsStatusFilter
  paymentMode: MechanicalPaymentModeFilter
  sa: string | null
  search: string
}

type BodyshopCaseWithLines = AccountsBodyshopCase & { receipt_lines?: AccountsBodyshopPaymentLine[] }

function splitBodyshopRows(raw: unknown): { rows: AccountsBodyshopCase[]; lines: AccountsBodyshopPaymentLine[] } {
  const rows: AccountsBodyshopCase[] = []
  const lines: AccountsBodyshopPaymentLine[] = []
  for (const r of arr<BodyshopCaseWithLines>(raw)) {
    const { receipt_lines, ...row } = r
    rows.push(row as AccountsBodyshopCase)
    lines.push(...(receipt_lines ?? []))
  }
  return { rows, lines }
}

function bodyshopParams(f: BodyshopFilter) {
  const { p_from, p_to } = accountsRangeBounds(f.range)
  return {
    p_from,
    p_to,
    p_status: f.status === 'all' ? null : f.status,
    p_sa: nullable(f.sa),
    p_search: nullable(f.search),
    p_payment_mode: f.paymentMode === 'all' ? null : f.paymentMode,
  }
}

export type BodyshopCasesPage = {
  rows: AccountsBodyshopCase[]
  lines: AccountsBodyshopPaymentLine[]
  total: number
}

export async function listBodyshopCasesPage(
  f: BodyshopFilter,
  page: number,
  pageSize = ACCOUNTS_PAGE_SIZE,
): Promise<BodyshopCasesPage> {
  const { data, error } = await supabase.rpc('list_accounts_bodyshop_cases_v2', {
    ...bodyshopParams(f),
    p_limit: pageSize,
    p_offset: Math.max(0, page) * pageSize,
  })
  if (error) throw rpcError(error, 'Failed to load bodyshop cases')
  const d = (data ?? {}) as Record<string, unknown>
  return { ...splitBodyshopRows(d.rows), total: num(d.total) }
}

export type BodyshopSummary = {
  count: number
  pending: number
  received: number
  billed: number
  cash: number
  upi: number
  card: number
  /** open cases in the period, with their receipt lines, for the gross AR tile */
  remainingCases: AccountsBodyshopCase[]
  remainingLines: AccountsBodyshopPaymentLine[]
}

export async function getBodyshopSummary(f: BodyshopFilter): Promise<BodyshopSummary> {
  const p = bodyshopParams(f)
  const { data, error } = await supabase.rpc('accounts_bodyshop_summary', {
    p_from: p.p_from,
    p_to: p.p_to,
    p_sa: p.p_sa,
    p_search: p.p_search,
    p_status: p.p_status,
  })
  if (error) throw rpcError(error, 'Failed to load bodyshop totals')
  const d = (data ?? {}) as Record<string, unknown>
  const m = (d.modes ?? {}) as Record<string, unknown>
  const remaining = splitBodyshopRows(d.remaining_cases)
  return {
    count: num(d.count),
    pending: num(d.pending),
    received: num(d.received),
    billed: num(d.billed),
    cash: num(m.cash),
    upi: num(m.upi),
    card: num(m.card),
    remainingCases: remaining.rows,
    remainingLines: remaining.lines,
  }
}

/**
 * Every bodyshop case (with receipt lines) for the current filter.
 * requireInvoicePeriod false = BUSY payment export (receipt-date period), as before.
 */
export async function exportBodyshopCases(
  f: BodyshopFilter,
  requireInvoicePeriod?: boolean,
): Promise<{ cases: AccountsBodyshopCase[]; lines: AccountsBodyshopPaymentLine[] }> {
  const { data, error } = await supabase.rpc('export_accounts_bodyshop_cases', {
    ...bodyshopParams(f),
    p_require_invoice_period: requireInvoicePeriod ?? null,
  })
  if (error) throw rpcError(error, 'Export failed')
  const d = (data ?? {}) as Record<string, unknown>
  const { rows, lines } = splitBodyshopRows(d.cases)
  return { cases: rows, lines }
}

// ── SA dropdown ─────────────────────────────────────────────────────────────

export async function getAccountsSaOptions(): Promise<{ mechanical: AccountsSaOption[]; bodyshop: AccountsSaOption[] }> {
  const { data, error } = await supabase.rpc('accounts_sa_options')
  if (error) throw rpcError(error, 'Failed to load SA list')
  const d = (data ?? {}) as Record<string, unknown>
  return { mechanical: arr<AccountsSaOption>(d.mechanical), bodyshop: arr<AccountsSaOption>(d.bodyshop) }
}
