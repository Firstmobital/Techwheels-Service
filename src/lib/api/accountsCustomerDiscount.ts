import { supabase } from '../supabase'
import type { RowStatus } from './accountsProcess'
import type { SettlementPayload } from './bodyshopSettlement'

export type CustomerDiscountSource = 'mechanical' | 'bodyshop'

export interface CustomerDiscountRow {
  id: number
  source: CustomerDiscountSource
  source_id: number
  amount: number
  approved_by_name: string
  remark: string
  entered_by_id: string | null
  entered_by_name: string | null
  created_at: string
  idempotency_key: string | null
  reversed_at: string | null
  reversed_by_id: string | null
  reversed_by_name: string | null
  reversal_reason: string | null
}

function rpcError(e: { message?: string }, fallback: string): Error {
  return new Error(e?.message || fallback)
}

function arr<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : []
}

export async function listCustomerDiscounts(source: CustomerDiscountSource, sourceId: number): Promise<CustomerDiscountRow[]> {
  const { data, error } = await supabase.rpc('list_accounts_customer_discounts', {
    p_source: source,
    p_source_id: sourceId,
  })
  if (error) throw rpcError(error, 'Failed to load customer discounts')
  return arr<CustomerDiscountRow>(data)
}

export async function applyCustomerDiscount(input: {
  source: CustomerDiscountSource
  sourceId: number
  amount: number
  approvedByName: string
  remark: string
  idempotencyKey: string
}): Promise<{ discount: CustomerDiscountRow; duplicate: boolean; status?: RowStatus; settlement?: SettlementPayload }> {
  const { data, error } = await supabase.rpc('accounts_apply_customer_discount', {
    p_source: input.source,
    p_source_id: input.sourceId,
    p_amount: input.amount,
    p_approved_by_name: input.approvedByName,
    p_remark: input.remark,
    p_idempotency_key: input.idempotencyKey,
  })
  if (error) throw rpcError(error, 'Failed to save customer discount')
  const d = (data ?? {}) as Record<string, unknown>
  return {
    discount: d.discount as CustomerDiscountRow,
    duplicate: Boolean(d.duplicate),
    status: d.status as RowStatus | undefined,
    settlement: d.settlement as SettlementPayload | undefined,
  }
}

export async function reverseCustomerDiscount(
  discountId: number,
  reason: string,
): Promise<{ status?: RowStatus; settlement?: SettlementPayload }> {
  const { data, error } = await supabase.rpc('accounts_reverse_customer_discount', {
    p_discount_id: discountId,
    p_reason: reason,
  })
  if (error) throw rpcError(error, 'Failed to reverse customer discount')
  const d = (data ?? {}) as Record<string, unknown>
  return {
    status: d.status as RowStatus | undefined,
    settlement: d.settlement as SettlementPayload | undefined,
  }
}

export function activeCustomerDiscountTotal(rows: CustomerDiscountRow[]): number {
  return Math.round(rows.filter((r) => !r.reversed_at).reduce((s, r) => s + Number(r.amount), 0) * 100) / 100
}