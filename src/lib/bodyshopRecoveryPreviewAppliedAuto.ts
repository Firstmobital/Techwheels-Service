import type { InvoiceRecoveryPreviewRow, RecoveryPreviewPeriod } from './bodyshopRecoveryPreview'
import { invoiceInPeriod } from './bodyshopRecoveryPreview'
import type { RecoveryPreviewListFilters } from './bodyshopRecoveryPreviewAr'
import { matchesListFilters } from './bodyshopRecoveryPreviewAr'
import type { InsuranceReconGapRow } from './insuranceReconAudit'
import {
  fmtMailboxReceivedLabel,
  resolveMailboxEmailTouch,
  type EmailReceivedPrecision,
} from './insuranceReconEmailReceived'
import {
  claimNormFromMatchKey,
  displayClaimNo,
  fmtAppliedAutoMailOrUnverified,
  gapByMatchKey,
  linkedGapForAutoApply,
  mailboxTouchFromLinkedGap,
  resolveAutoApplyMatchKey,
} from './bodyshopRecoveryPreviewAppliedAutoProvenance'

export type AutoApplyCategory = 'do' | 'invoice' | 'advice'

export type BodyshopAutoApplyEvent = {
  repair_card_id: number
  apply_category: AutoApplyCategory
  amount_inr: number | null
  applied_at: string
  first_applied_at: string | null
  last_activity_at: string | null
  source_system: string
  detail: string | null
  evidence: Record<string, unknown>
}

export type AppliedAutoDrillFocus = 'all' | 'unique' | 'do' | 'invoice' | 'advice'

export type AppliedAutoKpi = {
  unique_cards: number
  do_cards: number
  invoice_cards: number
  advice_cards: number
}

export type AppliedAutoFirstApply = {
  amount_inr: number | null
  /** Engine application timestamp (log applied_at; first KPI uses first_applied_at when set). */
  applied_at: string
  first_applied_at: string | null
  match_key: string | null
  claim_no: string | null
  /** Linked operational insurer email received only. */
  mailbox_touch_at: string | null
  mailbox_touch_precision: EmailReceivedPrecision | string | null
  mailbox_touch_date_ist: string | null
}

export function appliedAutoMailboxTouchFromGap(
  received_at: string | null | undefined,
  received_precision: string | null | undefined,
  received_date_ist: string | null | undefined,
  _operational_ingest_at?: string | null | undefined,
): Pick<
  AppliedAutoFirstApply,
  'mailbox_touch_at' | 'mailbox_touch_precision' | 'mailbox_touch_date_ist'
> {
  const touch = resolveMailboxEmailTouch({
    received_at,
    precision: received_precision,
    received_date_ist,
    operational_ingest_at: null,
  })
  if (touch.received_at || touch.received_date_ist) {
    return {
      mailbox_touch_at: touch.received_at,
      mailbox_touch_precision: touch.precision,
      mailbox_touch_date_ist: touch.received_date_ist,
    }
  }
  return {
    mailbox_touch_at: null,
    mailbox_touch_precision: null,
    mailbox_touch_date_ist: null,
  }
}

export function fmtAppliedAutoMailboxReceived(
  row: Pick<
    AppliedAutoFirstApply,
    'mailbox_touch_at' | 'mailbox_touch_precision' | 'mailbox_touch_date_ist'
  >,
): string {
  return fmtMailboxReceivedLabel({
    received_at: row.mailbox_touch_at,
    precision: (row.mailbox_touch_precision ?? 'unknown') as EmailReceivedPrecision,
    received_date_ist: row.mailbox_touch_date_ist,
  })
}

/** Logged auto-apply total per card (MAIN+GST+TDS ledger shape); not necessarily the first insurer mail. */
export const APPLIED_AUTO_ADVICE_AMOUNT_LABEL = 'Advice total (auto)'

export const APPLIED_AUTO_TRACKING_SINCE_LABEL = '7 December 2026'

export const APPLIED_AUTO_KPI_TOOLTIP =
  'Repair cards where the system automatically applied DO, invoice, or insurer ledger (MAIN/GST/TDS) from mail/DMS — including ledger align to mailbox advice (replaces manual Fix when safe). Tracking from 7 December 2026. Manual edits afterward do not remove the card from this KPI.'

export const APPLIED_AUTO_PROVENANCE_NOTE =
  'Mail columns use operational insurer email received on the claim linked via auto-apply evidence (match_key). Advice / DO apply columns use the auto-apply log applied_at for the displayed amount. Where linkage or mail time is missing, shows Unverified — not ingest time.'

export type AppliedAutoDrillRow = {
  repair_card_id: number
  job_card_no: string
  job_card_short: string
  reg_number: string | null
  invoice_number: string | null
  insurance_company: string | null
  claim_no: string | null
  advice_match_key: string | null
  auto_applied_labels: string[]
  amount_inr: number | null
  applied_at: string | null
  do_first: AppliedAutoFirstApply | null
  invoice_first: AppliedAutoFirstApply | null
  advice_first: AppliedAutoFirstApply | null
  do_applied: boolean
  advice_applied: boolean
  invoice_applied: boolean
  invoice_date: string | null
}

export type AppliedAutoDashboard = {
  kpi: AppliedAutoKpi
  rows: AppliedAutoDrillRow[]
}

export function shortJobCardNo(jc: string): string {
  const parts = jc.split('-').filter(Boolean)
  if (parts.length >= 2) return `${parts[parts.length - 2]}-${parts[parts.length - 1]}`
  return jc
}

function cardPopulationMap(rows: InvoiceRecoveryPreviewRow[], period: RecoveryPreviewPeriod) {
  const map = new Map<number, InvoiceRecoveryPreviewRow>()
  for (const r of rows) {
    if (!r.in_period || !invoiceInPeriod(r.invoice_date, period)) continue
    if (!r.settlement_primary || r.repair_card_id == null) continue
    if (!map.has(r.repair_card_id)) map.set(r.repair_card_id, r)
  }
  return map
}

function toFirstApply(
  e: BodyshopAutoApplyEvent | undefined,
  matchKey: string | null,
  gap: ReturnType<typeof linkedGapForAutoApply>,
  lane: 'do' | 'advice' | 'invoice',
  cardClaim: string | null | undefined,
): AppliedAutoFirstApply | null {
  if (!e) return null
  const touch =
    lane === 'invoice'
      ? { mailbox_touch_at: null, mailbox_touch_precision: null, mailbox_touch_date_ist: null }
      : mailboxTouchFromLinkedGap(gap, lane)
  return {
    amount_inr: e.amount_inr != null ? Number(e.amount_inr) : null,
    applied_at: e.applied_at,
    first_applied_at: e.first_applied_at,
    match_key: matchKey,
    claim_no: displayClaimNo(matchKey, gap, cardClaim),
    ...touch,
  }
}

export function buildAppliedAutoDashboard(input: {
  events: BodyshopAutoApplyEvent[]
  rows: InvoiceRecoveryPreviewRow[]
  period: RecoveryPreviewPeriod
  filters: RecoveryPreviewListFilters
  drill: AppliedAutoDrillFocus
  mailboxRows: InsuranceReconGapRow[]
  claimIntimationByCardId?: Record<number, string | null>
}): AppliedAutoDashboard {
  const pop = cardPopulationMap(input.rows, input.period)
  const gapByKey = gapByMatchKey(input.mailboxRows)
  const byCard = new Map<number, Partial<Record<AutoApplyCategory, BodyshopAutoApplyEvent>>>()

  for (const e of input.events) {
    const row = pop.get(e.repair_card_id)
    if (!row || !matchesListFilters(row, input.filters)) continue
    const cur = byCard.get(e.repair_card_id) ?? {}
    cur[e.apply_category] = e
    byCard.set(e.repair_card_id, cur)
  }

  const doCards = new Set<number>()
  const invoiceCards = new Set<number>()
  const adviceCards = new Set<number>()
  const uniqueCards = new Set<number>()

  for (const [cardId, cats] of byCard) {
    if (cats.do) {
      doCards.add(cardId)
      uniqueCards.add(cardId)
    }
    if (cats.invoice) {
      invoiceCards.add(cardId)
      uniqueCards.add(cardId)
    }
    if (cats.advice) {
      adviceCards.add(cardId)
      uniqueCards.add(cardId)
    }
  }

  const drillRows: AppliedAutoDrillRow[] = []
  for (const [cardId, cats] of byCard) {
    const meta = pop.get(cardId)!
    const cardClaim = input.claimIntimationByCardId?.[cardId] ?? null

    const doKey = cats.do
      ? resolveAutoApplyMatchKey({
          event: cats.do,
          repair_card_id: cardId,
          mailboxRows: input.mailboxRows,
        })
      : null
    const adviceKey = cats.advice
      ? resolveAutoApplyMatchKey({
          event: cats.advice,
          repair_card_id: cardId,
          mailboxRows: input.mailboxRows,
        })
      : null

    const doGap = linkedGapForAutoApply({ matchKey: doKey, gapByKey })
    const adviceGap = linkedGapForAutoApply({ matchKey: adviceKey, gapByKey })

    const doA = Boolean(cats.do)
    const invA = Boolean(cats.invoice)
    const advA = Boolean(cats.advice)
    const labels: string[] = []
    if (doA) labels.push('DO Applied')
    if (invA) labels.push('Invoice Applied')
    if (advA) labels.push('Advice Applied')

    const doFirst = toFirstApply(cats.do, doKey, doGap, 'do', cardClaim)
    const invFirst = toFirstApply(cats.invoice, null, undefined, 'invoice', cardClaim)
    const advFirst = toFirstApply(cats.advice, adviceKey, adviceGap, 'advice', cardClaim)

  const primaryClaim =
      advFirst?.claim_no && advFirst.claim_no !== '—'
        ? advFirst.claim_no
        : doFirst?.claim_no && doFirst.claim_no !== '—'
          ? doFirst.claim_no
          : claimNormFromMatchKey(adviceKey ?? doKey) ?? '—'

    let amount: number | null = null
    let appliedAt: string | null = null
    if (input.drill === 'do' && doFirst) {
      amount = doFirst.amount_inr
      appliedAt = doFirst.applied_at
    } else if (input.drill === 'invoice' && invFirst) {
      amount = invFirst.amount_inr
      appliedAt = invFirst.applied_at
    } else if (input.drill === 'advice' && advFirst) {
      amount = advFirst.amount_inr
      appliedAt = advFirst.applied_at
    } else if (input.drill === 'unique') {
      const dated = [doFirst, invFirst, advFirst].filter(Boolean) as AppliedAutoFirstApply[]
      appliedAt = dated.length ? dated.map((d) => d.applied_at).sort()[0]! : null
      amount = null
    }

    const matchesDrill =
      input.drill === 'all' ||
      input.drill === 'unique' ||
      (input.drill === 'do' && doA) ||
      (input.drill === 'invoice' && invA) ||
      (input.drill === 'advice' && advA)

    if (!matchesDrill) continue

    drillRows.push({
      repair_card_id: cardId,
      job_card_no: meta.job_card_no,
      job_card_short: shortJobCardNo(meta.job_card_no),
      reg_number: meta.reg_number,
      invoice_number: meta.invoice_number,
      insurance_company: meta.insurance_company,
      claim_no: primaryClaim,
      advice_match_key: adviceKey,
      auto_applied_labels: labels,
      amount_inr: amount,
      applied_at: appliedAt,
      do_first: doFirst,
      invoice_first: invFirst,
      advice_first: advFirst,
      do_applied: doA,
      advice_applied: advA,
      invoice_applied: invA,
      invoice_date: meta.invoice_date?.slice(0, 10) ?? null,
    })
  }

  drillRows.sort((a, b) => {
    const da = a.applied_at ?? ''
    const db = b.applied_at ?? ''
    return db.localeCompare(da)
  })

  return {
    kpi: {
      unique_cards: uniqueCards.size,
      do_cards: doCards.size,
      invoice_cards: invoiceCards.size,
      advice_cards: adviceCards.size,
    },
    rows: drillRows,
  }
}

export { fmtAppliedAutoMailOrUnverified }