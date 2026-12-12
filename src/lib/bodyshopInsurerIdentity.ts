/**
 * BODYSHOP-INSURER-001 — Bill To parsing + business insurer identity (server-backed).
 */
import { supabase } from './supabase'
import { extractInsurerPortion } from './busy/insuranceMaster'

export const BODYSHOP_INSURER_FILTER_UNRESOLVED = '__business_unresolved__'
export const BODYSHOP_INSURER_FILTER_ALL = 'all'

export type BodyshopSettlementInsurerIdentityRow = {
  settlement_id: number
  repair_card_id: number
  invoice_account_raw: string | null
  dms_insurer_extracted: string | null
  dms_customer_extracted: string | null
  business_company_id: number | null
  business_display_name: string | null
  resolution_status: string
}

export type BodyshopInsurerIdentityRow = {
  repair_card_id: number
  settlement_id: number | null
  sa_insurer_raw: string | null
  invoice_account_raw: string | null
  dms_insurer_extracted: string | null
  dms_customer_extracted: string | null
  business_company_id: number | null
  business_display_name: string | null
  resolution_status: string
  reporting_source: string | null
}

export type BodyshopBillToParts = {
  original_bill_to: string
  extracted_insurer: string | null
  extracted_customer: string | null
}

export type InsuranceCompanyOption = {
  id: number
  display_name: string
  sort_order: number
}

/** Deterministic split of DMS settlement / invoice account text (no fuzzy matching). */
export function parseBodyshopBillTo(account: string | null | undefined): BodyshopBillToParts {
  const original = String(account ?? '').replace(/\s+/g, ' ').trim()
  if (!original) {
    return { original_bill_to: '', extracted_insurer: null, extracted_customer: null }
  }
  const match = original.match(/^(.*?)\s+C\/O\s+(.*)$/i)
  if (!match) {
    const insurer = extractInsurerPortion(original)
    return {
      original_bill_to: original,
      extracted_insurer: insurer || null,
      extracted_customer: null,
    }
  }
  const insurer = extractInsurerPortion(match[1] ?? '').trim()
  const customer = String(match[2] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    original_bill_to: original,
    extracted_insurer: insurer || null,
    extracted_customer: customer || null,
  }
}

export function businessInsurerFilterToken(companyId: number | null | undefined): string {
  if (companyId == null || companyId <= 0) return BODYSHOP_INSURER_FILTER_UNRESOLVED
  return `business:${companyId}`
}

export function parseBusinessInsurerFilter(token: string): number | null | 'unresolved' | 'all' {
  if (token === BODYSHOP_INSURER_FILTER_ALL || token === 'all') return 'all'
  if (token === BODYSHOP_INSURER_FILTER_UNRESOLVED) return 'unresolved'
  const m = token.match(/^business:(\d+)$/)
  if (m) return Number(m[1])
  return 'unresolved'
}

export async function loadBodyshopInsurerIdentityMap(): Promise<Map<number, BodyshopInsurerIdentityRow>> {
  const { data, error } = await supabase.rpc('list_bodyshop_insurer_identity_snapshot')
  if (error) throw new Error(error.message)
  const rows = (Array.isArray(data) ? data : []) as BodyshopInsurerIdentityRow[]
  const map = new Map<number, BodyshopInsurerIdentityRow>()
  for (const row of rows) {
    if (row?.repair_card_id != null) map.set(Number(row.repair_card_id), row)
  }
  return map
}

function normInvoiceAccountKey(account: string | null | undefined): string {
  return String(account ?? '')
    .trim()
    .toLowerCase()
}

export async function loadBodyshopSettlementInsurerIdentityMaps(): Promise<{
  bySettlementId: Map<number, BodyshopSettlementInsurerIdentityRow>
  byRepairCardAccount: Map<string, BodyshopSettlementInsurerIdentityRow>
}> {
  const { data, error } = await supabase.rpc('list_bodyshop_settlement_insurer_identity_snapshot')
  if (error) throw new Error(error.message)
  const rows = (Array.isArray(data) ? data : []) as BodyshopSettlementInsurerIdentityRow[]
  const bySettlementId = new Map<number, BodyshopSettlementInsurerIdentityRow>()
  const byRepairCardAccount = new Map<string, BodyshopSettlementInsurerIdentityRow>()
  for (const row of rows) {
    if (row?.settlement_id != null) bySettlementId.set(Number(row.settlement_id), row)
    if (row?.repair_card_id != null) {
      const key = `${Number(row.repair_card_id)}:${normInvoiceAccountKey(row.invoice_account_raw)}`
      byRepairCardAccount.set(key, row)
    }
  }
  return { bySettlementId, byRepairCardAccount }
}

export function settlementInsurerIdentityForInvoice(
  repairCardId: number | null | undefined,
  invoiceAccount: string | null | undefined,
  byRepairCardAccount: Map<string, BodyshopSettlementInsurerIdentityRow>,
): BodyshopSettlementInsurerIdentityRow | undefined {
  if (repairCardId == null) return undefined
  return byRepairCardAccount.get(`${Number(repairCardId)}:${normInvoiceAccountKey(invoiceAccount)}`)
}

export async function listActiveInsuranceCompanies(): Promise<InsuranceCompanyOption[]> {
  const { data, error } = await supabase.rpc('list_active_insurance_company_names')
  if (error) throw new Error(error.message)
  return (data ?? []) as InsuranceCompanyOption[]
}

export async function resolveInsuranceDisplayName(raw: string | null | undefined): Promise<string | null> {
  const text = String(raw ?? '').trim()
  if (!text) return null
  const { data, error } = await supabase.rpc('resolve_insurance_company_display_name', { p_raw: text })
  if (error) return null
  return data == null ? null : String(data)
}

export function identityReportingLabel(row: BodyshopInsurerIdentityRow | undefined): string {
  if (!row) return '—'
  if (row.resolution_status === 'non_insurance') return 'Non-insurance'
  return row.business_display_name ?? 'Unresolved / review'
}