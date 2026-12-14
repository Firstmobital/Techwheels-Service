import {
  authoritativeInvoiceAmountOnRow,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
  type RecoveryPreviewMailboxLoadState,
} from './bodyshopRecoveryPreview'
import { aggregateMailboxByCard, matchesListFilters, type RecoveryPreviewListFilters } from './bodyshopRecoveryPreviewAr'
import { repairCardIsCashOrFoc } from './bodyshopRecoveryPreviewAdvisory'
import type { RecoveryPreviewIssueCase, RecoveryPreviewIssueKind } from './bodyshopRecoveryPreviewIssues'
import { parseBodyshopBillTo } from './bodyshopInsurerIdentity'
import { gapByRepairCard } from './bodyshopRecoveryPreviewAdvisory'

export const RECOVERY_FOLLOW_UP_SHORT_PAYMENT_STORAGE_KEY =
  'bodyshop-recovery-preview-short-payment-threshold-pct'

export const RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT = 10

export type FollowUpBuildResult = {
  cases: RecoveryPreviewIssueCase[]
  mailbox_state: RecoveryPreviewMailboxLoadState
  skipped_mailbox_unavailable: boolean
}

export function clampFollowUpShortPaymentPct(raw: number): number {
  if (!Number.isFinite(raw)) return RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT
  return Math.min(50, Math.max(0, Math.round(raw * 10) / 10))
}

export function loadFollowUpShortPaymentPct(): number {
  if (typeof localStorage === 'undefined') return RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT
  try {
    const v = localStorage.getItem(RECOVERY_FOLLOW_UP_SHORT_PAYMENT_STORAGE_KEY)
    if (v == null || v === '') return RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT
    return clampFollowUpShortPaymentPct(Number(v))
  } catch {
    return RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT
  }
}

export function saveFollowUpShortPaymentPct(pct: number): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(RECOVERY_FOLLOW_UP_SHORT_PAYMENT_STORAGE_KEY, String(clampFollowUpShortPaymentPct(pct)))
  } catch {
    /* ignore quota / private mode */
  }
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

export function followUpMailboxReady(mailbox: RecoveryPreviewMailboxLoadState): boolean {
  return mailbox.status === 'ok' || mailbox.status === 'empty'
}

/** Insurer name present on DMS bill-to (parsed or resolved business identity). */
export function dmsInvoiceRowHasInsurerOnBillTo(row: InvoiceRecoveryPreviewRow): boolean {
  if (String(row.invoice_business_display_name ?? '').trim()) return true
  const parsed = parseBodyshopBillTo(row.invoice_account)
  if (String(parsed.extracted_insurer ?? '').trim()) return true
  return false
}

export function followUpInsurerLabel(row: InvoiceRecoveryPreviewRow): string | null {
  return (
    row.invoice_business_display_name ??
    row.business_display_name ??
    parseBodyshopBillTo(row.invoice_account).extracted_insurer ??
    row.insurance_company ??
    null
  )
}

export function followUpEligibleRow(row: InvoiceRecoveryPreviewRow): boolean {
  if (!row.in_period) return false
  if (row.dms_id == null || (Number(row.dms_invoice_amount) || 0) <= 0.01) return false
  if (String(row.overall_status ?? '').toLowerCase() === 'cancelled') return false
  if (repairCardIsCashOrFoc(row.customer_type)) return false
  if (!dmsInvoiceRowHasInsurerOnBillTo(row)) return false
  return true
}

export function followUpInvoiceIdentityKey(row: InvoiceRecoveryPreviewRow): string {
  if (row.dms_id != null) return `dms:${row.dms_id}`
  return `row:${row.row_key}`
}

/** Every eligible DMS invoice row (deduped by dms_id / row_key), with page list filters applied. */
export function listFollowUpEligibleInvoices(
  invoiceRows: InvoiceRecoveryPreviewRow[],
  listFilters?: RecoveryPreviewListFilters,
): InvoiceRecoveryPreviewRow[] {
  const seen = new Set<string>()
  const out: InvoiceRecoveryPreviewRow[] = []
  for (const row of invoiceRows) {
    if (listFilters && !matchesListFilters(row, listFilters)) continue
    if (!followUpEligibleRow(row)) continue
    const key = followUpInvoiceIdentityKey(row)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

export function eligibleInvoiceCountByRepairCard(
  population: InvoiceRecoveryPreviewRow[],
): Map<number, number> {
  const m = new Map<number, number>()
  for (const r of population) {
    if (r.repair_card_id == null) continue
    m.set(r.repair_card_id, (m.get(r.repair_card_id) ?? 0) + 1)
  }
  return m
}

export type FollowUpAdvisoryAttribution =
  | 'card_aggregate'
  | 'no_validated_advice'
  | 'shared_advice_unresolved'

export function resolveFollowUpAdvisoryAttribution(input: {
  repairCardId: number | null
  eligibleInvoicesOnCard: number
  hasValidatedPaymentAdvice: boolean
}): FollowUpAdvisoryAttribution {
  if (!input.hasValidatedPaymentAdvice) return 'no_validated_advice'
  if (input.repairCardId == null || input.eligibleInvoicesOnCard <= 1) return 'card_aggregate'
  return 'shared_advice_unresolved'
}

export function advisoryReceivedTotal(parts: {
  main: number | null | undefined
  gst: number | null | undefined
  tds: number | null | undefined
}): number {
  return round2(
    (Number(parts.main) || 0) + (Number(parts.gst) || 0) + (Number(parts.tds) || 0),
  )
}

export function shortPaymentThreshold(invoiceAmount: number, pct: number): number {
  const p = clampFollowUpShortPaymentPct(pct)
  return round2(invoiceAmount * (1 - p / 100))
}

export function classifyFollowUpKind(input: {
  hasValidatedPaymentAdvice: boolean
  invoiceAmount: number
  advisoryReceived: number
  shortPaymentPct: number
}): 'follow_up_no_advisory' | 'follow_up_short_payment' | null {
  const inv = input.invoiceAmount
  if (inv <= 0.01) return null
  if (!input.hasValidatedPaymentAdvice) return 'follow_up_no_advisory'
  const floor = shortPaymentThreshold(inv, input.shortPaymentPct)
  if (input.advisoryReceived + 0.01 < floor) return 'follow_up_short_payment'
  return null
}

function caseFromFollowUpRow(
  row: InvoiceRecoveryPreviewRow,
  kind: RecoveryPreviewIssueKind,
  extra: {
    invoiceAmount: number
    advisoryReceived: number | null
    shortPaymentPct: number
    matchKey: string | null
    advisedMain: number | null
    advisedGst: number | null
    advisedTds: number | null
    claimIntimationNo: string | null
    blockingReason?: string
    nature?: RecoveryPreviewIssueCase['nature']
  },
): RecoveryPreviewIssueCase {
  const primary =
    kind === 'follow_up_no_advisory'
      ? 'no_advisory'
      : kind === 'follow_up_short_payment'
        ? 'short_payment'
        : 'no_advisory'
  const blocking =
    extra.blockingReason ??
    (kind === 'follow_up_no_advisory'
      ? `DMS invoice ${extra.invoiceAmount.toLocaleString('en-IN')} — insurer on bill-to, no validated payment advisory in Email Recon`
      : `Advisory received ₹${(extra.advisoryReceived ?? 0).toLocaleString('en-IN')} < threshold ₹${shortPaymentThreshold(extra.invoiceAmount, extra.shortPaymentPct).toLocaleString('en-IN')} (${extra.shortPaymentPct}% below invoice ₹${extra.invoiceAmount.toLocaleString('en-IN')})`)

  return {
    issue_row_key: `follow-up:${kind}:${followUpInvoiceIdentityKey(row)}`,
    match_key: extra.matchKey,
    kinds: [kind],
    primary_kpi: kind === 'follow_up_shared_advisory' ? 'no_advisory' : primary,
    nature: extra.nature ?? 'missing_evidence',
    automation_status: 'open',
    blocking_reason: blocking,
    action_code: null,
    exception_codes: [],
    insurer: followUpInsurerLabel(row),
    claim_raw: extra.claimIntimationNo,
    claim_norm: null,
    vehicle: row.reg_number,
    job_card_no: row.job_card_no,
    repair_card_id: row.repair_card_id,
    invoice_number: row.dms_invoice_number ?? row.invoice_number,
    advised_main: extra.advisedMain,
    advised_gst: extra.advisedGst,
    advised_tds: extra.advisedTds,
    posted_main: row.main_posted,
    posted_gst: row.gst_posted,
    posted_tds: row.tds_posted,
    gap_main: null,
    gap_gst: null,
    gap_tds: null,
    suggested_reference: null,
    advised_utr: null,
    evidence_label: null,
    evidence_excluded: false,
    source_event_id: null,
    gmail_references: null,
    email_subject: null,
    mail_received_label: null,
    managed_codes: [],
    integrity_flags: null,
    last_event_at: row.invoice_date,
    invoice_amount: extra.invoiceAmount,
    invoice_date: row.invoice_date,
    customer_name: row.customer_name,
    branch: row.branch,
    do_amount: row.do_amount,
    insurance_due_amount:
      row.insurance_due_amount ?? row.card_fin?.insurance_due ?? null,
  }
}

export function buildRecoveryPreviewFollowUpIssueCases(
  dataset: BodyshopRecoveryPreviewDataset,
  invoiceRows: InvoiceRecoveryPreviewRow[],
  shortPaymentPct: number,
  listFilters?: RecoveryPreviewListFilters,
): FollowUpBuildResult {
  const mailbox_state = dataset.mailbox_load ?? {
    status: 'failed' as const,
    error_message: 'Mailbox load state missing on dataset',
    row_count: 0,
  }
  if (!followUpMailboxReady(mailbox_state)) {
    return { cases: [], mailbox_state, skipped_mailbox_unavailable: true }
  }

  const population = listFollowUpEligibleInvoices(invoiceRows, listFilters)
  if (population.length === 0) {
    return { cases: [], mailbox_state, skipped_mailbox_unavailable: false }
  }

  const invoicesPerCard = eligibleInvoiceCountByRepairCard(population)

  const postedByCard = new Map<number, { main: number; gst: number; tds: number }>()
  for (const r of population) {
    if (r.repair_card_id == null) continue
    if (!postedByCard.has(r.repair_card_id)) {
      postedByCard.set(r.repair_card_id, {
        main: Number(r.main_posted) || 0,
        gst: Number(r.gst_posted) || 0,
        tds: Number(r.tds_posted) || 0,
      })
    }
  }
  const mailboxForCards = dataset.mailbox_recon.filter(
    (m) => m.repair_card_id != null && postedByCard.has(m.repair_card_id),
  )
  const mailByCard = aggregateMailboxByCard(mailboxForCards, postedByCard)
  const gaps = gapByRepairCard(dataset.mailbox_recon)

  const out: RecoveryPreviewIssueCase[] = []
  for (const row of population) {
    const id = row.repair_card_id
    const email = id != null ? mailByCard.get(id) : undefined
    const hasAdvice = Boolean(email?.has_validated_payment_advice)
    const advisedMain = email?.main_advised ?? null
    const advisedGst = email?.gst_advised ?? null
    const advisedTds = email?.tds_advised ?? null
    const advisoryReceived = advisoryReceivedTotal({
      main: advisedMain,
      gst: advisedGst,
      tds: advisedTds,
    })
    const invoiceAmount = authoritativeInvoiceAmountOnRow(row)
    const eligibleOnCard = id != null ? (invoicesPerCard.get(id) ?? 1) : 1
    const attribution = resolveFollowUpAdvisoryAttribution({
      repairCardId: id,
      eligibleInvoicesOnCard: eligibleOnCard,
      hasValidatedPaymentAdvice: hasAdvice,
    })
    const gap = id != null ? gaps.get(id) : undefined
    const claimIntimationNo =
      id != null ? (dataset.claim_intimation_by_card_id[id] ?? null) : null

    if (attribution === 'shared_advice_unresolved') {
      out.push(
        caseFromFollowUpRow(row, 'follow_up_shared_advisory', {
          invoiceAmount,
          advisoryReceived,
          shortPaymentPct,
          matchKey: gap?.match_key ?? null,
          advisedMain,
          advisedGst,
          advisedTds,
          claimIntimationNo,
          nature: 'ineligible',
          blockingReason: `Shared validated advisory on repair card #${id} (₹${advisoryReceived.toLocaleString('en-IN')} M+G+T) — ${eligibleOnCard} eligible DMS invoices; invoice-level Short Payment not attributed (no invented split)`,
        }),
      )
      continue
    }

    const kind = classifyFollowUpKind({
      hasValidatedPaymentAdvice: hasAdvice,
      invoiceAmount,
      advisoryReceived,
      shortPaymentPct,
    })
    if (!kind) continue
    out.push(
      caseFromFollowUpRow(row, kind, {
        invoiceAmount,
        advisoryReceived,
        shortPaymentPct,
        matchKey: gap?.match_key ?? null,
        advisedMain,
        advisedGst,
        advisedTds,
        claimIntimationNo,
      }),
    )
  }
  return { cases: out, mailbox_state, skipped_mailbox_unavailable: false }
}