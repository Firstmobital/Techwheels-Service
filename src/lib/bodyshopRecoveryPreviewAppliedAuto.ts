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

export type AutoApplyCategory = 'do' | 'invoice' | 'advice'

export type BodyshopAutoApplyEvent = {
  repair_card_id: number
  apply_category: AutoApplyCategory
  amount_inr: number | null
  applied_at: string
  source_system: string
  detail: string | null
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
  /** First auto-apply log timestamp (amount authority only). */
  applied_at: string
  /** Insurer email received only — never ingest or auto-apply. */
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

/** Event log authoritative from 2026-12-07 (DBL-0170); invoice rows not backfilled before that. */
export const APPLIED_AUTO_TRACKING_SINCE_LABEL = '7 December 2026'

export const APPLIED_AUTO_KPI_TOOLTIP =
  'Repair cards where the system automatically applied DO, invoice, or insurer ledger (MAIN/GST/TDS) from mail/DMS — including ledger align to mailbox advice (replaces manual Fix when safe). Tracking from 7 December 2026. Manual edits afterward do not remove the card from this KPI.'

export type AppliedAutoDrillRow = {
  repair_card_id: number
  job_card_no: string
  job_card_short: string
  reg_number: string | null
  invoice_number: string | null
  insurance_company: string | null
  auto_applied_labels: string[]
  /** Primary amount for the active drill (first successful apply in that category). */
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

function shortJobCardNo(jc: string): string {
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

function gapByRepairCard(mailboxRows: InsuranceReconGapRow[]): Map<number, InsuranceReconGapRow> {
  const map = new Map<number, InsuranceReconGapRow>()
  for (const m of mailboxRows) {
    if (m.repair_card_id == null) continue
    const id = m.repair_card_id
    const prev = map.get(id)
    if (!prev) {
      map.set(id, m)
      continue
    }
    const prevT = prev.last_event_at ? Date.parse(prev.last_event_at) : 0
    const nextT = m.last_event_at ? Date.parse(m.last_event_at) : 0
    if (nextT >= prevT) map.set(id, m)
  }
  return map
}

export function buildAppliedAutoDashboard(input: {
  events: BodyshopAutoApplyEvent[]
  rows: InvoiceRecoveryPreviewRow[]
  period: RecoveryPreviewPeriod
  filters: RecoveryPreviewListFilters
  drill: AppliedAutoDrillFocus
  mailboxRows: InsuranceReconGapRow[]
}): AppliedAutoDashboard {
  const pop = cardPopulationMap(input.rows, input.period)
  const gaps = gapByRepairCard(input.mailboxRows)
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
    const doA = Boolean(cats.do)
    const invA = Boolean(cats.invoice)
    const advA = Boolean(cats.advice)
    const labels: string[] = []
    if (doA) labels.push('DO Applied')
    if (invA) labels.push('Invoice Applied')
    if (advA) labels.push('Advice Applied')

    const gap = gaps.get(cardId)

    const toFirst = (
      e: BodyshopAutoApplyEvent | undefined,
      touch: Pick<
        AppliedAutoFirstApply,
        'mailbox_touch_at' | 'mailbox_touch_precision' | 'mailbox_touch_date_ist'
      >,
    ): AppliedAutoFirstApply | null =>
      e
        ? {
            amount_inr: e.amount_inr != null ? Number(e.amount_inr) : null,
            applied_at: e.applied_at,
            ...touch,
          }
        : null

    const doFirst = toFirst(
      cats.do,
      appliedAutoMailboxTouchFromGap(
        gap?.do_mail_received_at,
        gap?.do_mail_received_precision,
        gap?.do_mail_received_date_ist,
        gap?.do_mail_first_operational_ingest_at,
      ),
    )
    const invFirst = toFirst(cats.invoice, {
      mailbox_touch_at: null,
      mailbox_touch_precision: null,
      mailbox_touch_date_ist: null,
    })
    const advFirst = toFirst(
      cats.advice,
      appliedAutoMailboxTouchFromGap(
        gap?.advice_mail_received_at,
        gap?.advice_mail_received_precision,
        gap?.advice_mail_received_date_ist,
        gap?.advice_mail_first_operational_ingest_at,
      ),
    )

    let amount: number | null = null
    let appliedAt: string | null = null
    if (input.drill === 'do' && doFirst) {
      amount = doFirst.amount_inr
      appliedAt = doFirst.mailbox_touch_at
    } else if (input.drill === 'invoice' && invFirst) {
      amount = invFirst.amount_inr
      appliedAt = invFirst.applied_at
    } else if (input.drill === 'advice' && advFirst) {
      amount = advFirst.amount_inr
      appliedAt = advFirst.mailbox_touch_at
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