/**
 * Additional Income (Accounts): oil / paint company payouts on our monthly purchases.
 * Schema + RPCs: supabase/migrations/20261225100000_additional_income_module.sql
 *
 * Monthly purchase = Tata GRN lines whose part number matches a program's patterns
 * (quantity in ml ÷ qty_divisor = litres) + manual purchase entries.
 * Invoices are written only by SECURITY DEFINER RPCs and freeze their figures.
 */
import { supabase } from '../supabase'

export type IncomeCategory = 'lubricant' | 'paint' | 'other'
export type PayoutBasis = 'per_litre' | 'percent' | 'per_unit'
export type InvoiceStatus = 'raised' | 'received' | 'cancelled'

export const BRANCH_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'ALL', label: 'All branches' },
  { code: '3000840', label: 'PV Sitapura' },
  { code: '3001440', label: 'PV Ajmer Road' },
  { code: '500A840', label: 'EV Sitapura' },
]

export function branchLabel(code: string | null | undefined): string {
  return BRANCH_OPTIONS.find((b) => b.code === code)?.label ?? (code || '—')
}

export const CATEGORY_LABEL: Record<IncomeCategory, string> = {
  lubricant: 'Lubricant',
  paint: 'Paint',
  other: 'Other',
}

export const BASIS_LABEL: Record<PayoutBasis, string> = {
  per_litre: '₹ per litre',
  percent: '% of purchase',
  per_unit: '₹ per unit',
}

export interface IncomeProgram {
  id: number
  company_name: string
  category: IncomeCategory
  part_patterns: string[]
  basis: PayoutBasis
  rate: number
  qty_divisor: number
  unit_label: string
  gst_rate: number
  bill_to_name: string | null
  bill_to_gstin: string | null
  bill_to_address: string | null
  bill_to_state: string | null
  effective_from: string | null
  effective_to: string | null
  is_active: boolean
  notes: string | null
}

export type IncomeProgramInput = Omit<IncomeProgram, 'id'>

export interface IncomeSettings {
  id: 1
  legal_name: string
  gstin: string | null
  pan: string | null
  address: string
  state: string
  sac_code: string | null
  bank_details: string | null
  invoice_prefix: string
  next_no: number
  pad_width: number
}

export interface MonthlyRow {
  program_id: number
  company_name: string
  category: IncomeCategory
  period_month: string
  branch: string
  branch_label: string
  basis: PayoutBasis
  rate: number
  unit_label: string
  gst_rate: number
  grn_lines: number
  grn_quantity: number
  grn_amount: number
  manual_quantity: number
  manual_amount: number
  quantity: number
  purchase_amount: number
  payout: number
  invoice_id: number | null
  invoice_no: string | null
  invoice_status: InvoiceStatus | null
  invoice_taxable: number | null
  invoice_total: number | null
}

export interface GrnLine {
  grn_id: number
  branch: string
  branch_label: string
  part_no: string
  part_description: string | null
  invoice_date: string | null
  sap_invoice_no: string | null
  recd_qty: number
  quantity: number
  amount: number
}

export interface ManualPurchase {
  id: number
  program_id: number
  period_month: string
  branch: string
  quantity: number
  amount: number
  reference: string | null
  notes: string | null
  created_by: string | null
  created_at: string
}

export interface IncomeInvoice {
  id: number
  invoice_no: string
  invoice_date: string
  program_id: number
  period_month: string
  branch_scope: string
  company_name: string
  category: IncomeCategory
  grn_quantity: number
  manual_quantity: number
  quantity: number
  unit_label: string
  purchase_amount: number
  basis: PayoutBasis
  rate: number
  taxable_amount: number
  gst_rate: number
  cgst_amount: number
  sgst_amount: number
  igst_amount: number
  total_amount: number
  seller: {
    legal_name: string
    gstin: string | null
    pan: string | null
    address: string | null
    state: string | null
    sac_code: string | null
    bank_details: string | null
  }
  bill_to: { name: string; gstin: string | null; address: string | null; state: string | null }
  description: string | null
  notes: string | null
  status: InvoiceStatus
  received_amount: number | null
  received_date: string | null
  received_ref: string | null
  cancel_reason: string | null
  created_by: string | null
  created_at: string
}

export interface UnmappedBrand {
  brand_code: string
  parts: number
  grn_lines: number
  sample: string | null
}

function fail(error: { message: string } | null, fallback: string): never {
  throw new Error(error?.message || fallback)
}

const num = (v: unknown): number => (v == null || v === '' ? 0 : Number(v))

function normalizeMonthly(r: Record<string, unknown>): MonthlyRow {
  return {
    ...(r as unknown as MonthlyRow),
    rate: num(r.rate),
    gst_rate: num(r.gst_rate),
    grn_lines: num(r.grn_lines),
    grn_quantity: num(r.grn_quantity),
    grn_amount: num(r.grn_amount),
    manual_quantity: num(r.manual_quantity),
    manual_amount: num(r.manual_amount),
    quantity: num(r.quantity),
    purchase_amount: num(r.purchase_amount),
    payout: num(r.payout),
    invoice_taxable: r.invoice_taxable == null ? null : num(r.invoice_taxable),
    invoice_total: r.invoice_total == null ? null : num(r.invoice_total),
  }
}

function normalizeInvoice(r: Record<string, unknown>): IncomeInvoice {
  return {
    ...(r as unknown as IncomeInvoice),
    grn_quantity: num(r.grn_quantity),
    manual_quantity: num(r.manual_quantity),
    quantity: num(r.quantity),
    purchase_amount: num(r.purchase_amount),
    rate: num(r.rate),
    taxable_amount: num(r.taxable_amount),
    gst_rate: num(r.gst_rate),
    cgst_amount: num(r.cgst_amount),
    sgst_amount: num(r.sgst_amount),
    igst_amount: num(r.igst_amount),
    total_amount: num(r.total_amount),
    received_amount: r.received_amount == null ? null : num(r.received_amount),
  }
}

function normalizeProgram(r: Record<string, unknown>): IncomeProgram {
  return {
    ...(r as unknown as IncomeProgram),
    part_patterns: Array.isArray(r.part_patterns) ? (r.part_patterns as string[]) : [],
    rate: num(r.rate),
    qty_divisor: num(r.qty_divisor) || 1000,
    gst_rate: num(r.gst_rate),
  }
}

export async function fetchCanModify(): Promise<boolean> {
  const { data, error } = await supabase.rpc('has_module_modify', { p_module: 'additional_income' })
  if (error) return false
  return Boolean(data)
}

export async function fetchMonthly(from: string, to: string, rollup: boolean): Promise<MonthlyRow[]> {
  const { data, error } = await supabase.rpc('additional_income_monthly', { p_from: from, p_to: to, p_rollup: rollup })
  if (error) fail(error, 'Could not load monthly purchases')
  return ((data ?? []) as Record<string, unknown>[]).map(normalizeMonthly)
}

export async function fetchGrnLines(programId: number, month: string, branch: string): Promise<GrnLine[]> {
  const { data, error } = await supabase.rpc('additional_income_grn_lines', {
    p_program_id: programId, p_month: month, p_branch: branch,
  })
  if (error) fail(error, 'Could not load GRN lines')
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as GrnLine),
    recd_qty: num(r.recd_qty),
    quantity: num(r.quantity),
    amount: num(r.amount),
  }))
}

export async function fetchUnmappedBrands(): Promise<UnmappedBrand[]> {
  const { data, error } = await supabase.rpc('additional_income_unmapped_brands')
  if (error) fail(error, 'Could not load unmapped brands')
  return (data ?? []) as UnmappedBrand[]
}

// ─── Programs ──────────────────────────────────────────────────────────────────
export async function fetchPrograms(): Promise<IncomeProgram[]> {
  const { data, error } = await supabase
    .from('additional_income_programs')
    .select('*')
    .order('category')
    .order('company_name')
  if (error) fail(error, 'Could not load companies')
  return ((data ?? []) as Record<string, unknown>[]).map(normalizeProgram)
}

export async function saveProgram(id: number | null, input: IncomeProgramInput): Promise<void> {
  const row = { ...input, updated_at: new Date().toISOString() }
  const { error } = id
    ? await supabase.from('additional_income_programs').update(row).eq('id', id)
    : await supabase.from('additional_income_programs').insert(row)
  if (error) fail(error, 'Could not save the company')
}

export async function deleteProgram(id: number): Promise<void> {
  const { error } = await supabase.from('additional_income_programs').delete().eq('id', id)
  if (error) {
    if (error.code === '23503') throw new Error('This company already has invoices. Mark it inactive instead of deleting.')
    fail(error, 'Could not delete the company')
  }
}

// ─── Manual purchases ─────────────────────────────────────────────────────────
export async function fetchManualPurchases(from: string, to: string): Promise<ManualPurchase[]> {
  const { data, error } = await supabase
    .from('additional_income_manual_purchases')
    .select('*')
    .gte('period_month', from)
    .lte('period_month', to)
    .order('period_month', { ascending: false })
    .order('id', { ascending: false })
  if (error) fail(error, 'Could not load manual purchases')
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as ManualPurchase),
    quantity: num(r.quantity),
    amount: num(r.amount),
  }))
}

export async function addManualPurchase(input: {
  program_id: number
  period_month: string
  branch: string
  quantity: number
  amount: number
  reference: string | null
  notes: string | null
}): Promise<void> {
  const { data: u } = await supabase.auth.getUser()
  const { error } = await supabase
    .from('additional_income_manual_purchases')
    .insert({ ...input, created_by: u.user?.email ?? null })
  if (error) fail(error, 'Could not save the purchase')
}

export async function deleteManualPurchase(id: number): Promise<void> {
  const { error } = await supabase.from('additional_income_manual_purchases').delete().eq('id', id)
  if (error) fail(error, 'Could not delete the purchase')
}

// ─── Invoices ─────────────────────────────────────────────────────────────────
export async function fetchInvoices(from: string, to: string): Promise<IncomeInvoice[]> {
  const { data, error } = await supabase
    .from('additional_income_invoices')
    .select('*')
    .gte('period_month', from)
    .lte('period_month', to)
    .order('invoice_date', { ascending: false })
    .order('id', { ascending: false })
  if (error) fail(error, 'Could not load invoices')
  return ((data ?? []) as Record<string, unknown>[]).map(normalizeInvoice)
}

export async function createInvoice(input: {
  programId: number
  month: string
  branch: string
  invoiceDate: string
  quantity: number | null
  amount: number | null
  rate: number | null
  notes: string | null
}): Promise<IncomeInvoice> {
  const { data, error } = await supabase.rpc('additional_income_create_invoice', {
    p_program_id: input.programId,
    p_month: input.month,
    p_branch: input.branch,
    p_invoice_date: input.invoiceDate,
    p_quantity: input.quantity,
    p_amount: input.amount,
    p_rate: input.rate,
    p_notes: input.notes,
  })
  if (error) fail(error, 'Could not raise the invoice')
  return normalizeInvoice(data as Record<string, unknown>)
}

export async function markInvoiceReceived(id: number, amount: number, date: string, ref: string | null): Promise<void> {
  const { error } = await supabase.rpc('additional_income_mark_received', {
    p_invoice_id: id, p_amount: amount, p_date: date, p_ref: ref,
  })
  if (error) fail(error, 'Could not mark the invoice received')
}

export async function cancelInvoice(id: number, reason: string): Promise<void> {
  const { error } = await supabase.rpc('additional_income_cancel_invoice', { p_invoice_id: id, p_reason: reason })
  if (error) fail(error, 'Could not cancel the invoice')
}

// ─── Settings ─────────────────────────────────────────────────────────────────
export async function fetchSettings(): Promise<IncomeSettings | null> {
  const { data, error } = await supabase.from('additional_income_settings').select('*').eq('id', 1).maybeSingle()
  if (error) fail(error, 'Could not load settings')
  return data ? { ...(data as IncomeSettings), next_no: num(data.next_no), pad_width: num(data.pad_width) } : null
}

export async function saveSettings(input: Omit<IncomeSettings, 'id'>): Promise<void> {
  const { data: u } = await supabase.auth.getUser()
  const { error } = await supabase
    .from('additional_income_settings')
    .update({ ...input, updated_at: new Date().toISOString(), updated_by: u.user?.email ?? null })
    .eq('id', 1)
  if (error) fail(error, 'Could not save settings')
}

// ─── Pure helpers (mirrors additional_income_payout in SQL) ──────────────────
export function computePayout(basis: PayoutBasis, rate: number, quantity: number, amount: number): number {
  const raw = basis === 'percent' ? (amount * rate) / 100 : quantity * rate
  return Math.round(raw * 100) / 100
}

export function rateLabel(basis: PayoutBasis, rate: number, unit = 'Litre'): string {
  if (basis === 'percent') return `${rate}%`
  return `₹${rate}/${basis === 'per_litre' ? 'L' : unit}`
}
