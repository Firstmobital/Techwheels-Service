import { supabase } from './supabase'
import { normalizeMobile } from './cashBook/core'
import { bodyshopAccountsArPositionForCase } from './api/accounts'
import type { AccountsBodyshopPaymentLine } from './api/accounts'
import type { DoRecoveryRow } from './api/bodyshopRecovery'
import { settlementRpcError } from './api/bodyshopSettlement'
import { postedDoComponentAmounts } from './api/bodyshopSettlement'
import type { BodyshopInsurerIdentityRow } from './bodyshopInsurerIdentity'
import {
  BODYSHOP_INSURER_FILTER_UNRESOLVED,
  businessInsurerFilterToken,
  identityReportingLabel,
  parseBusinessInsurerFilter,
} from './bodyshopInsurerIdentity'

/** Ageing buckets for Outstanding & Ageing (invoice date vs as-on date). */
export type RecoveryAgeingBucket =
  | 'd0_30'
  | 'd31_60'
  | 'd61_90'
  | 'd91_120'
  | 'd121_180'
  | 'd180_plus'
  | 'no_date'

export type RecoveryAgeingParty = 'customer' | 'insurance'

export const RECOVERY_AGEING_BUCKET_DEFS: { key: RecoveryAgeingBucket; label: string; warn?: 'orange' | 'red' }[] = [
  { key: 'd0_30', label: '0–30 days' },
  { key: 'd31_60', label: '31–60 days' },
  { key: 'd61_90', label: '61–90 days', warn: 'orange' },
  { key: 'd91_120', label: '91–120 days', warn: 'orange' },
  { key: 'd121_180', label: '121–180 days', warn: 'red' },
  { key: 'd180_plus', label: 'Above 180 days', warn: 'red' },
  { key: 'no_date', label: 'No Invoice Date' },
]

export type RecoveryAgeingBucketAmounts = Record<RecoveryAgeingBucket, number> & { total: number }

export function emptyBucketAmounts(): RecoveryAgeingBucketAmounts {
  return {
    d0_30: 0,
    d31_60: 0,
    d61_90: 0,
    d91_120: 0,
    d121_180: 0,
    d180_plus: 0,
    no_date: 0,
    total: 0,
  }
}

export function todayIstYmd(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function isTodayIst(ymd: string): boolean {
  return String(ymd).slice(0, 10) === todayIstYmd()
}

export function ageingDaysFromInvoice(invoiceDate: string | null | undefined, asOnYmd: string): number | null {
  if (!invoiceDate) return null
  const inv = new Date(`${String(invoiceDate).slice(0, 10)}T00:00:00+05:30`)
  const asOn = new Date(`${asOnYmd.slice(0, 10)}T00:00:00+05:30`)
  if (Number.isNaN(inv.getTime()) || Number.isNaN(asOn.getTime())) return null
  return Math.max(0, Math.floor((asOn.getTime() - inv.getTime()) / 86400000))
}

export function bucketForAgeingDays(days: number | null): RecoveryAgeingBucket {
  if (days == null) return 'no_date'
  if (days <= 30) return 'd0_30'
  if (days <= 60) return 'd31_60'
  if (days <= 90) return 'd61_90'
  if (days <= 120) return 'd91_120'
  if (days <= 180) return 'd121_180'
  return 'd180_plus'
}

export function bucketLabel(key: RecoveryAgeingBucket): string {
  return RECOVERY_AGEING_BUCKET_DEFS.find((b) => b.key === key)?.label ?? key
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function normReg(reg: string | null | undefined): string {
  return String(reg ?? '')
    .replace(/\s+/g, '')
    .toUpperCase()
}

/** Stable customer identity — reception link, then mobile, then VRN, then name. */
export function bodyshopCustomerGroupKey(input: {
  reception_entry_id?: number | null
  customer_phone?: string | null
  reg_number?: string | null
  customer_name?: string | null
}): string {
  const reception = Number(input.reception_entry_id)
  if (Number.isFinite(reception) && reception > 0) return `reception:${reception}`
  const mobile = normalizeMobile(input.customer_phone ?? '')
  if (mobile) return `mobile:${mobile}`
  const reg = normReg(input.reg_number)
  if (reg) return `reg:${reg}`
  const name = String(input.customer_name ?? '')
    .trim()
    .toLowerCase()
  return `name:${name || 'unknown'}`
}

export function insurerCompanyGroupKey(
  row: Pick<DoRecoveryRow, 'repair_card_id' | 'insurance_company' | 'invoice_account'>,
  identity?: BodyshopInsurerIdentityRow,
): string {
  if (identity?.business_company_id != null && identity.business_company_id > 0) {
    return `business:${identity.business_company_id}`
  }
  if (identity?.resolution_status === 'non_insurance') return 'non_insurance'
  const policy = String(row.insurance_company ?? '').trim().toLowerCase()
  if (policy) return `policy:${policy}`
  const bill = String(row.invoice_account ?? '').trim().toLowerCase()
  return bill ? `bill:${bill}` : 'unresolved'
}

export function insurerCompanyDisplayLabel(
  row: Pick<DoRecoveryRow, 'insurance_company' | 'invoice_account'>,
  identity?: BodyshopInsurerIdentityRow,
): string {
  const fromId = identityReportingLabel(identity)
  if (fromId && fromId !== '—' && fromId !== 'Unresolved / review' && fromId !== 'Non-insurance') return fromId
  const policy = String(row.insurance_company ?? '').trim()
  if (policy) return policy
  const bill = String(row.invoice_account ?? '').trim()
  return bill || 'Unresolved / review'
}

export type RecoveryAgeingSettlementMeta = {
  repair_card_id: number
  do_status: string | null
  customer_settlement_kind: string | null
  customer_diff_amount: number | null
  customer_payment_status: string | null
  customer_discount_amount: number
  customer_remaining_amount: number | null
  insurance_due_amount: number
  invoice_amount: number | null
  billed_amount: number | null
  do_amount: number | null
  outstanding_amount: number | null
}

export type RecoveryAgeingCardMeta = {
  repair_card_id: number
  customer_phone: string | null
  reception_entry_id: number | null
  insurance_policy_no: string | null
  claim_intimation_no: string | null
}

export type RecoveryAgeingLine = AccountsBodyshopPaymentLine

export type RecoveryAgeingEnrichment = {
  settlements: Map<number, RecoveryAgeingSettlementMeta>
  cards: Map<number, RecoveryAgeingCardMeta>
  linesByCard: Map<number, RecoveryAgeingLine[]>
  historicalLimited: boolean
}

export type RecoveryAgeingCaseRow = {
  repair_card_id: number
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  branch: string | null
  insurance_company: string | null
  insurance_policy_no: string | null
  claim_intimation_no: string | null
  invoice_account: string | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  do_amount: number | null
  /** Party-specific outstanding used in reports. */
  outstanding_amount: number
  amount_received: number
  discount_or_writeoff: number
  ageing_days: number | null
  bucket: RecoveryAgeingBucket
  customer_group_key: string
  insurer_group_key: string
  insurer_label: string
  customer_outstanding: number
  insurance_outstanding: number
}

export type RecoveryAgeingSummaryRow = {
  key: string
  label: string
  mobile?: string | null
  jc_count: number
  buckets: RecoveryAgeingBucketAmounts
}

export type RecoveryAgeingFilters = {
  branch: string
  asOnDate: string
  insurer: string
  search: string
  bucket: RecoveryAgeingBucket | 'all'
}

function lineTxnYmd(line: RecoveryAgeingLine): string {
  return String(line.txn_date ?? '').slice(0, 10)
}

function linesEffectiveOnOrBefore(lines: RecoveryAgeingLine[], asOnYmd: string): RecoveryAgeingLine[] {
  return lines.filter((l) => !l.is_reversed && lineTxnYmd(l) <= asOnYmd)
}

function partyOutstandingAtDate(
  meta: RecoveryAgeingSettlementMeta,
  lines: RecoveryAgeingLine[],
  asOnYmd: string,
  party: RecoveryAgeingParty,
): { outstanding: number; received: number; adjustment: number; historicalLimited: boolean } {
  if (isTodayIst(asOnYmd)) {
    if (party === 'customer') {
      return {
        outstanding: Math.max(0, Number(meta.customer_remaining_amount) || 0),
        received: 0,
        adjustment: Math.max(0, Number(meta.customer_discount_amount) || 0),
        historicalLimited: false,
      }
    }
    return {
      outstanding: Math.max(0, Number(meta.insurance_due_amount) || 0),
      received: 0,
      adjustment: 0,
      historicalLimited: false,
    }
  }

  const eff = linesEffectiveOnOrBefore(lines, asOnYmd)
  const posted = postedDoComponentAmounts(
    eff.filter((l) => l.party === 'insurance' && l.line_type === 'do_component') as Parameters<
      typeof postedDoComponentAmounts
    >[0],
  )
  let waiver = 0
  let custReceipt = 0
  let custRefund = 0
  for (const l of eff) {
    const amt = Number(l.amount) || 0
    if (l.party === 'insurance' && l.line_type === 'waiver') waiver += amt
    if (l.party === 'customer' && l.line_type === 'receipt' && l.component === 'CUSTOMER') custReceipt += amt
    if (l.party === 'customer' && l.line_type === 'refund' && l.component === 'CUSTOMER_REFUND') custRefund += amt
  }

  const ar = bodyshopAccountsArPositionForCase(
    {
      repair_card_id: meta.repair_card_id,
      invoice_amount: meta.invoice_amount,
      billed_amount: meta.billed_amount,
      do_amount: meta.do_amount,
      do_status: meta.do_status,
      customer_settlement_kind: meta.customer_settlement_kind as 'due' | 'refund' | 'none' | null,
      customer_diff_amount: meta.customer_diff_amount,
      customer_payment_status: meta.customer_payment_status,
      outstanding_amount: meta.outstanding_amount,
    },
    eff,
  )

  if (party === 'customer') {
    return {
      outstanding: round2(ar.customer_due),
      received: round2(custReceipt - custRefund),
      adjustment: round2(Number(meta.customer_discount_amount) || 0),
      historicalLimited: true,
    }
  }
  return {
    outstanding: round2(ar.insurance_due),
    received: round2((posted.basicAmount ?? 0) + (posted.gstAmount ?? 0) + (posted.tdsAmount ?? 0)),
    adjustment: round2(waiver),
    historicalLimited: true,
  }
}

function doRowToBase(row: DoRecoveryRow): DoRecoveryRow {
  return row
}

export function buildRecoveryAgeingCaseRows(
  recoveryRows: DoRecoveryRow[],
  enrichment: RecoveryAgeingEnrichment,
  identityByCard: Map<number, BodyshopInsurerIdentityRow>,
  asOnYmd: string,
): { cases: RecoveryAgeingCaseRow[]; historicalLimited: boolean } {
  let historicalLimited = false
  const cases: RecoveryAgeingCaseRow[] = []
  const seen = new Set<number>()

  for (const raw of recoveryRows) {
    const row = doRowToBase(raw)
    if (seen.has(row.repair_card_id)) continue
    seen.add(row.repair_card_id)
    const meta = enrichment.settlements.get(row.repair_card_id)
    const card = enrichment.cards.get(row.repair_card_id)
    const lines = enrichment.linesByCard.get(row.repair_card_id) ?? []
    const ident = identityByCard.get(row.repair_card_id)

    const custAt = partyOutstandingAtDate(
      meta ?? {
        repair_card_id: row.repair_card_id,
        do_status: null,
        customer_settlement_kind: null,
        customer_diff_amount: null,
        customer_payment_status: null,
        customer_discount_amount: 0,
        customer_remaining_amount: row.customer_remaining_amount ?? null,
        insurance_due_amount: row.insurance_due_amount,
        invoice_amount: row.invoice_amount,
        billed_amount: null,
        do_amount: row.do_amount,
        outstanding_amount: null,
      },
      lines,
      asOnYmd,
      'customer',
    )
    const insAt = partyOutstandingAtDate(
      meta ?? {
        repair_card_id: row.repair_card_id,
        do_status: null,
        customer_settlement_kind: null,
        customer_diff_amount: null,
        customer_payment_status: null,
        customer_discount_amount: 0,
        customer_remaining_amount: row.customer_remaining_amount ?? null,
        insurance_due_amount: row.insurance_due_amount,
        invoice_amount: row.invoice_amount,
        billed_amount: null,
        do_amount: row.do_amount,
        outstanding_amount: null,
      },
      lines,
      asOnYmd,
      'insurance',
    )
    if (custAt.historicalLimited || insAt.historicalLimited) historicalLimited = true

    const age = ageingDaysFromInvoice(row.invoice_date, asOnYmd)
    const bucket = bucketForAgeingDays(age)
    const customerPhone = card?.customer_phone ?? null
    const policyNo =
      String(row.insurance_policy_no ?? card?.insurance_policy_no ?? '')
        .trim() || null
    const claimNo = String(card?.claim_intimation_no ?? '').trim() || null

    cases.push({
      repair_card_id: row.repair_card_id,
      job_card_no: row.job_card_no,
      reg_number: row.reg_number,
      customer_name: row.customer_name,
      customer_phone: customerPhone,
      branch: row.branch,
      insurance_company: row.insurance_company,
      insurance_policy_no: policyNo,
      claim_intimation_no: claimNo,
      invoice_account: row.invoice_account,
      invoice_number: row.invoice_number,
      invoice_date: row.invoice_date,
      invoice_amount: row.invoice_amount,
      do_amount: row.do_amount,
      outstanding_amount: 0,
      amount_received: 0,
      discount_or_writeoff: 0,
      ageing_days: age,
      bucket,
      customer_group_key: bodyshopCustomerGroupKey({
        reception_entry_id: card?.reception_entry_id,
        customer_phone: customerPhone,
        reg_number: row.reg_number,
        customer_name: row.customer_name,
      }),
      insurer_group_key: insurerCompanyGroupKey(row, ident),
      insurer_label: insurerCompanyDisplayLabel(row, ident),
      customer_outstanding: custAt.outstanding,
      insurance_outstanding: insAt.outstanding,
    })
  }

  return { cases, historicalLimited: historicalLimited || enrichment.historicalLimited }
}

export function filterRecoveryAgeingCases(
  cases: RecoveryAgeingCaseRow[],
  party: RecoveryAgeingParty,
  filters: RecoveryAgeingFilters,
  identityByCard: Map<number, BodyshopInsurerIdentityRow>,
): RecoveryAgeingCaseRow[] {
  const q = filters.search.trim().toLowerCase()
  const insurerFilter = parseBusinessInsurerFilter(filters.insurer)

  return cases.filter((c) => {
    const out = party === 'customer' ? c.customer_outstanding : c.insurance_outstanding
    if (!(out > 0.005)) return false

    if (filters.branch !== 'all') {
      const b = String(c.branch ?? '').trim()
      if (b !== filters.branch) return false
    }

    if (insurerFilter !== 'all') {
      const ident = identityByCard.get(c.repair_card_id)
      const token = businessInsurerFilterToken(ident?.business_company_id)
      if (insurerFilter === 'unresolved') {
        if (ident?.business_company_id != null) return false
        if (ident?.resolution_status === 'non_insurance') return false
      } else if (token !== filters.insurer) return false
    }

    if (filters.bucket !== 'all' && c.bucket !== filters.bucket) return false

    if (q) {
      const blob = [
        c.job_card_no,
        c.reg_number,
        c.customer_name,
        c.customer_phone,
        c.insurance_company,
        c.invoice_number,
        c.insurer_label,
      ]
        .map((v) => String(v ?? '').toLowerCase())
        .join(' ')
      if (!blob.includes(q)) return false
    }

    return true
  })
}

export function aggregateRecoveryAgeingByCustomer(cases: RecoveryAgeingCaseRow[]): RecoveryAgeingSummaryRow[] {
  const map = new Map<string, RecoveryAgeingSummaryRow & { mobiles: Set<string> }>()
  for (const c of cases) {
    if (!(c.customer_outstanding > 0.005)) continue
    const cur =
      map.get(c.customer_group_key) ??
      ({
        key: c.customer_group_key,
        label: c.customer_name?.trim() || '—',
        mobile: null,
        jc_count: 0,
        buckets: emptyBucketAmounts(),
        mobiles: new Set<string>(),
      } as RecoveryAgeingSummaryRow & { mobiles: Set<string> })
    if (c.customer_phone) cur.mobiles.add(c.customer_phone)
    cur.jc_count += 1
    cur.buckets[c.bucket] = round2(cur.buckets[c.bucket] + c.customer_outstanding)
    cur.buckets.total = round2(cur.buckets.total + c.customer_outstanding)
    if (!cur.label || cur.label === '—') cur.label = c.customer_name?.trim() || '—'
    map.set(c.customer_group_key, cur)
  }
  return [...map.values()]
    .map((r) => {
      const mobiles = [...r.mobiles]
      return {
        key: r.key,
        label: r.label,
        mobile: mobiles[0] ?? null,
        jc_count: r.jc_count,
        buckets: r.buckets,
      }
    })
    .sort((a, b) => b.buckets.total - a.buckets.total)
}

export function aggregateRecoveryAgeingByInsurer(cases: RecoveryAgeingCaseRow[]): RecoveryAgeingSummaryRow[] {
  const map = new Map<string, RecoveryAgeingSummaryRow>()
  for (const c of cases) {
    if (!(c.insurance_outstanding > 0.005)) continue
    const cur =
      map.get(c.insurer_group_key) ??
      ({
        key: c.insurer_group_key,
        label: c.insurer_label,
        jc_count: 0,
        buckets: emptyBucketAmounts(),
      } as RecoveryAgeingSummaryRow)
    cur.jc_count += 1
    cur.buckets[c.bucket] = round2(cur.buckets[c.bucket] + c.insurance_outstanding)
    cur.buckets.total = round2(cur.buckets.total + c.insurance_outstanding)
    map.set(c.insurer_group_key, cur)
  }
  return [...map.values()].sort((a, b) => b.buckets.total - a.buckets.total)
}

export function sumBucketAmounts(rows: RecoveryAgeingSummaryRow[]): RecoveryAgeingBucketAmounts {
  const t = emptyBucketAmounts()
  for (const r of rows) {
    for (const def of RECOVERY_AGEING_BUCKET_DEFS) {
      t[def.key] = round2(t[def.key] + r.buckets[def.key])
    }
    t.total = round2(t.total + r.buckets.total)
  }
  return t
}

export function recoveryAgeingCasesForDrill(
  cases: RecoveryAgeingCaseRow[],
  party: RecoveryAgeingParty,
  summaryKey: string,
  bucket: RecoveryAgeingBucket | 'total',
): RecoveryAgeingCaseRow[] {
  return cases.filter((c) => {
    const group = party === 'customer' ? c.customer_group_key : c.insurer_group_key
    if (group !== summaryKey) return false
    const out = party === 'customer' ? c.customer_outstanding : c.insurance_outstanding
    if (!(out > 0.005)) return false
    if (bucket === 'total') return true
    return c.bucket === bucket
  })
}

export type RecoveryAgeingSortKey = RecoveryAgeingBucket | 'label' | 'jc_count' | 'total'

export function sortRecoveryAgeingSummary(
  rows: RecoveryAgeingSummaryRow[],
  sortKey: RecoveryAgeingSortKey,
  dir: 'asc' | 'desc',
): RecoveryAgeingSummaryRow[] {
  const mul = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (sortKey === 'label') return mul * a.label.localeCompare(b.label, 'en')
    if (sortKey === 'jc_count') return mul * (a.jc_count - b.jc_count)
    if (sortKey === 'total') return mul * (a.buckets.total - b.buckets.total)
    return mul * (a.buckets[sortKey] - b.buckets[sortKey])
  })
}

const PAGE = 1000

async function fetchLinesForCards(cardIds: number[]): Promise<Map<number, RecoveryAgeingLine[]>> {
  const out = new Map<number, RecoveryAgeingLine[]>()
  if (cardIds.length === 0) return out
  const cols =
    'id, repair_card_id, party, line_type, component, amount, payment_mode, txn_date, reference, voucher_no, is_reversed'
  const chunk = 250
  for (let i = 0; i < cardIds.length; i += chunk) {
    const slice = cardIds.slice(i, i + chunk)
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('bodyshop_settlement_lines')
        .select(cols)
        .in('repair_card_id', slice)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) throw new Error(settlementRpcError(error))
      const batch = (data ?? []) as RecoveryAgeingLine[]
      for (const line of batch) {
        const cur = out.get(line.repair_card_id) ?? []
        cur.push(line)
        out.set(line.repair_card_id, cur)
      }
      if (batch.length < PAGE) break
    }
  }
  return out
}

/** Customer-only billed cases missing from DO recovery list (do_amount IS NULL). */
export async function fetchSupplementaryCustomerRecoveryRows(): Promise<DoRecoveryRow[]> {
  const settleRows: Record<string, unknown>[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_settlements')
      .select(
        'repair_card_id, job_card_no, invoice_number, invoice_date, invoice_amount, invoice_account, do_amount, do_released_amount, insurance_due_amount, customer_remaining_amount, customer_posted_amount, do_payment_status, needs_accounts_review, do_recovery_remark',
      )
      .is('do_amount', null)
      .gt('customer_remaining_amount', 0)
      .not('invoice_number', 'is', null)
      .order('repair_card_id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) {
      if (/do_amount|customer_remaining|invoice_number/i.test(error.message)) return []
      throw new Error(settlementRpcError(error))
    }
    const batch = data ?? []
    settleRows.push(...(batch as Record<string, unknown>[]))
    if (batch.length < PAGE) break
  }
  if (settleRows.length === 0) return []

  const cardById = new Map<number, Record<string, unknown>>()
  const ids = settleRows.map((s) => Number(s.repair_card_id))
  for (let i = 0; i < ids.length; i += 400) {
    const slice = ids.slice(i, i + 400)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select(
        'id, reg_number, customer_name, branch, sa_name, insurance_company, insurance_policy_no, claim_intimation_no, overall_status, current_stage',
      )
      .in('id', slice)
    if (error) throw new Error(settlementRpcError(error))
    for (const c of data ?? []) {
      cardById.set(Number((c as { id: number }).id), c as Record<string, unknown>)
    }
  }

  const rows: DoRecoveryRow[] = []
  for (const rec of settleRows) {
    const card = cardById.get(Number(rec.repair_card_id))
    if (!card || String(card.overall_status ?? 'active') === 'cancelled') continue
    rows.push({
      repair_card_id: Number(rec.repair_card_id),
      job_card_no: String(rec.job_card_no ?? ''),
      reg_number: card.reg_number == null ? null : String(card.reg_number),
      customer_name: card.customer_name == null ? null : String(card.customer_name),
      branch: card.branch == null ? null : String(card.branch),
      sa_name: card.sa_name == null ? null : String(card.sa_name),
      insurance_company: card.insurance_company == null ? null : String(card.insurance_company),
      insurance_policy_no:
        card.insurance_policy_no == null ? null : String(card.insurance_policy_no).trim() || null,
      overall_status: card.overall_status == null ? null : String(card.overall_status),
      current_stage: card.current_stage == null ? null : Number(card.current_stage),
      invoice_number: rec.invoice_number == null ? null : String(rec.invoice_number),
      invoice_date: rec.invoice_date == null ? null : String(rec.invoice_date),
      invoice_amount: rec.invoice_amount == null ? null : Number(rec.invoice_amount),
      invoice_account: rec.invoice_account == null ? null : String(rec.invoice_account),
      do_amount: null,
      do_released_amount: rec.do_released_amount == null ? null : Number(rec.do_released_amount),
      insurance_due_amount: Number(rec.insurance_due_amount ?? 0),
      customer_remaining_amount:
        rec.customer_remaining_amount == null ? null : Number(rec.customer_remaining_amount),
      customer_posted_amount: rec.customer_posted_amount == null ? null : Number(rec.customer_posted_amount),
      do_payment_status: rec.do_payment_status == null ? null : String(rec.do_payment_status),
      needs_accounts_review: Boolean(rec.needs_accounts_review),
      do_recovery_remark: rec.do_recovery_remark == null ? null : String(rec.do_recovery_remark),
    })
  }
  return rows
}

export async function loadRecoveryAgeingEnrichment(cardIds: number[]): Promise<RecoveryAgeingEnrichment> {
  const settlements = new Map<number, RecoveryAgeingSettlementMeta>()
  const cards = new Map<number, RecoveryAgeingCardMeta>()
  const ids = [...new Set(cardIds.filter((id) => id > 0))]
  const chunk = 400
  for (let i = 0; i < ids.length; i += chunk) {
    const slice = ids.slice(i, i + chunk)
    const [settleRes, cardRes] = await Promise.all([
      supabase
        .from('bodyshop_settlements')
        .select(
          'repair_card_id, do_status, customer_settlement_kind, customer_diff_amount, customer_payment_status, customer_discount_amount, customer_remaining_amount, insurance_due_amount, invoice_amount, do_amount, outstanding_amount',
        )
        .in('repair_card_id', slice),
      supabase
        .from('bodyshop_repair_cards')
        .select('id, customer_phone, reception_entry_id, billed_amount, insurance_policy_no, claim_intimation_no')
        .in('id', slice),
    ])
    if (settleRes.error) throw new Error(settlementRpcError(settleRes.error))
    if (cardRes.error) throw new Error(settlementRpcError(cardRes.error))
    for (const raw of settleRes.data ?? []) {
      const s = raw as Record<string, unknown>
      const id = Number(s.repair_card_id)
      settlements.set(id, {
        repair_card_id: id,
        do_status: s.do_status == null ? null : String(s.do_status),
        customer_settlement_kind: s.customer_settlement_kind == null ? null : String(s.customer_settlement_kind),
        customer_diff_amount: s.customer_diff_amount == null ? null : Number(s.customer_diff_amount),
        customer_payment_status: s.customer_payment_status == null ? null : String(s.customer_payment_status),
        customer_discount_amount: Number(s.customer_discount_amount ?? 0),
        customer_remaining_amount:
          s.customer_remaining_amount == null ? null : Number(s.customer_remaining_amount),
        insurance_due_amount: Number(s.insurance_due_amount ?? 0),
        invoice_amount: s.invoice_amount == null ? null : Number(s.invoice_amount),
        billed_amount: null,
        do_amount: s.do_amount == null ? null : Number(s.do_amount),
        outstanding_amount: s.outstanding_amount == null ? null : Number(s.outstanding_amount),
      })
    }
    for (const raw of cardRes.data ?? []) {
      const c = raw as Record<string, unknown>
      const id = Number(c.id)
      const meta = settlements.get(id)
      if (meta && c.billed_amount != null) meta.billed_amount = Number(c.billed_amount)
      cards.set(id, {
        repair_card_id: id,
        customer_phone: c.customer_phone == null ? null : String(c.customer_phone),
        reception_entry_id: c.reception_entry_id == null ? null : Number(c.reception_entry_id),
        insurance_policy_no:
          c.insurance_policy_no == null ? null : String(c.insurance_policy_no).trim() || null,
        claim_intimation_no:
          c.claim_intimation_no == null ? null : String(c.claim_intimation_no).trim() || null,
      })
    }
  }
  const linesByCard = await fetchLinesForCards(ids)
  return { settlements, cards, linesByCard, historicalLimited: false }
}

export function reconcileInsuranceDueWithRecovery(
  filteredCases: RecoveryAgeingCaseRow[],
  recoveryRows: DoRecoveryRow[],
): { ageingTotal: number; recoveryTotal: number; delta: number } {
  const ageingTotal = round2(
    filteredCases.reduce((s, c) => s + (c.insurance_outstanding > 0 ? c.insurance_outstanding : 0), 0),
  )
  const recoveryTotal = round2(
    recoveryRows.reduce((s, r) => s + (Number(r.insurance_due_amount) > 0 ? Number(r.insurance_due_amount) : 0), 0),
  )
  return { ageingTotal, recoveryTotal, delta: round2(ageingTotal - recoveryTotal) }
}

export function uniqueBranches(cases: RecoveryAgeingCaseRow[]): string[] {
  const set = new Set<string>()
  for (const c of cases) {
    const b = String(c.branch ?? '').trim()
    if (b) set.add(b)
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'en'))
}

export { BODYSHOP_INSURER_FILTER_UNRESOLVED }