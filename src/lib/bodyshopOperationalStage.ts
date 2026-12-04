/**
 * BODYSHOP-QUEUE-RULES-v2 — single operational stage (earliest incomplete applicable).
 * Evidence-based done predicates; preserves downstream facts (billing, QC, etc.).
 */
import type { CustomerType, RepairCard } from './api/bodyshopRepair'
import {
  isBillingRecordedForWaiver,
  isBillingStage15DoneForQueues,
  isBillingStage16Done,
  isPreBillingStagesWaived,
  isStage17PaymentDone,
} from './bodyshopBillingStage'

export const BODYSHOP_QUEUE_RULES_V2 = 'BODYSHOP-QUEUE-RULES-v2'

const STAGE_LABELS: Record<number, string> = {
  1: 'Vehicle Receiving',
  2: 'Receiving Photos',
  3: 'Job Card',
  4: 'Customer Group',
  5: 'Documentation',
  6: 'Estimation',
  7: 'Estimation Approval',
  8: 'Claim Intimation',
  9: 'Survey',
  10: 'Assign Floor',
  11: 'Floor Assignment',
  12: 'Additional Approval',
  13: 'Quality Check',
  14: 'Re-Inspection',
  15: 'Billing',
  16: 'DO Status',
  17: 'Payment',
  18: 'Delivery',
}

export type OperationalStageContext = {
  intakePhotoCount?: number
  hasKmReading?: boolean
  floorCompleted?: boolean
  mandatoryDocKeys?: string[]
}

/** Promised delivery date is mandatory at Receiving for cars received from this IST date. */
export const PROMISED_DELIVERY_REQUIRED_FROM_MS = Date.parse('2026-12-05T00:00:00+05:30')

export function promisedDeliveryRequired(card: Pick<RepairCard, 'received_at' | 'created_at'>): boolean {
  const t = Date.parse(String(card.received_at ?? card.created_at ?? ''))
  return Number.isFinite(t) && t >= PROMISED_DELIVERY_REQUIRED_FROM_MS
}

/** Same rule as public.bodyshop_promised_delivery_ok in the database. */
export function promisedDeliveryOk(card: Pick<RepairCard, 'received_at' | 'created_at' | 'promised_delivery_at'>): boolean {
  return Boolean(card.promised_delivery_at) || !promisedDeliveryRequired(card)
}

function norm(s: unknown): string {
  return String(s ?? '').trim().toLowerCase()
}

function parseAdditionalApprovalState(raw: string | null | undefined): {
  requested: boolean
  done: boolean
} {
  const t = String(raw ?? '').trim()
  if (!t) return { requested: false, done: true }
  try {
    const j = JSON.parse(t) as Record<string, unknown>
    const parts = (j.request as { parts?: unknown[] })?.parts
    const reqCount = Array.isArray(parts) ? parts.length : 0
    const fallback = Boolean(
      (j.request as Record<string, string>)?.part_no
      || (j.request as Record<string, string>)?.part_description,
    )
    const partCount = reqCount > 0 ? reqCount : (fallback ? 1 : 0)
    if (partCount === 0) {
      const st = norm((j.decision as Record<string, string>)?.status)
      if (st === 'approved' || st === 'rejected') return { requested: true, done: true }
      if (st === 'pending') return { requested: true, done: false }
      return { requested: false, done: true }
    }
    const decisions = (j.decision as { parts?: { status?: string }[] })?.parts ?? []
    let pending = 0
    for (let i = 0; i < partCount; i++) {
      const st = norm(decisions[i]?.status ?? (j.decision as Record<string, string>)?.status)
      if (st === 'pending' || !st) pending++
    }
    return { requested: true, done: pending === 0 }
  } catch {
    return { requested: true, done: false }
  }
}

function isQcPass(card: Pick<RepairCard, 'qc_status'>): boolean {
  return norm(card.qc_status) === 'pass'
}

function isRiDone(card: Pick<RepairCard, 'reinspection_status'>): boolean {
  return norm(card.reinspection_status) === 'completed'
}

function isValidCustomerType(ct: string): ct is CustomerType {
  return ct === 'individual' || ct === 'firm' || ct === 'cash' || ct === 'foc'
}

function stageDone(
  stage: number,
  card: RepairCard,
  ctx: OperationalStageContext,
): boolean {
  const ct = norm(card.customer_type)
  const noDocs = ct === 'cash' || ct === 'foc'

  if (isPreBillingStagesWaived(card) && stage >= 1 && stage <= 14) {
    return true
  }

  switch (stage) {
    case 1:
      return isValidCustomerType(ct) && Boolean(ctx.hasKmReading) && promisedDeliveryOk(card)
    case 2:
      return (ctx.intakePhotoCount ?? 0) > 0
    case 3: {
      const jc = String(card.job_card_no ?? '').trim().toUpperCase()
      const reg = String(card.reg_number ?? '').trim().toUpperCase()
      return Boolean(jc) && (!reg || jc !== reg)
    }
    case 4: {
      // Customer Group WA policy deferred: stage 4 completes when intake 1–3 are done.
      if (card.customer_group_wa_sent_at) return true
      return stageDone(1, card, ctx) && stageDone(2, card, ctx) && stageDone(3, card, ctx)
    }
    case 5:
      if (noDocs) return true
      if (!isValidCustomerType(ct)) return false
      return (ctx.mandatoryDocKeys ?? []).every((k) => Boolean((card as unknown as Record<string, unknown>)[k]))
    case 6:
      return Number(card.estimated_amount ?? 0) > 0
    case 7:
      return Boolean(String(card.estimation_approved_by ?? '').trim())
    case 8:
      if (ct === 'cash' || ct === 'foc') return true
      return Boolean(String(card.claim_intimation_no ?? '').trim())
    case 9: {
      const surveyDate = String(card.survey_date ?? '').trim()
      const status = norm(card.survey_status)
      const holdOk = status !== 'hold' || Boolean(String(card.survey_hold_reason ?? '').trim())
      return Boolean(surveyDate)
        && (status === 'hold' || status === 'approved')
        && holdOk
    }
    case 10:
      return ['floor 2', 'floor 3'].includes(norm(card.bodyshop_floor))
    case 11:
      return Boolean(ctx.floorCompleted) && parseAdditionalApprovalState(card.additional_approval).done
    case 12:
      return !parseAdditionalApprovalState(card.additional_approval).requested
        || parseAdditionalApprovalState(card.additional_approval).done
    case 13:
      return isQcPass(card)
    case 14:
      return isRiDone(card)
    case 15:
      return isBillingStage15DoneForQueues(card)
    case 16:
      return isBillingStage16Done(card)
    case 17:
      return isStage17PaymentDone(card)
    case 18:
      return norm(card.delivery_status) === 'done'
    default:
      return false
  }
}

function stageApplicable(stage: number, card: RepairCard): boolean {
  const aa = parseAdditionalApprovalState(card.additional_approval)
  if (stage === 12 && (!aa.requested || aa.done)) return false
  const ct = norm(card.customer_type)
  if (stage === 8 && (ct === 'cash' || ct === 'foc')) return false
  return stage >= 1 && stage <= 18
}

/** AA interrupt: when floor incomplete and AA pending, operational stage is 12. */
function applyAdditionalApprovalInterrupt(
  card: RepairCard,
  ctx: OperationalStageContext,
  candidate: number,
): number {
  const aa = parseAdditionalApprovalState(card.additional_approval)
  const floorDone = stageDone(11, card, ctx)
  if (aa.requested && !aa.done && !floorDone) {
    return 12
  }
  if (norm(card.qc_status) === 'fail' && !isQcPass(card)) {
    return 11
  }
  return candidate
}

/**
 * Earliest incomplete applicable stage (1–18). Skips completed evidence automatically.
 */
export function resolveOperationalStage(
  card: RepairCard,
  ctx: OperationalStageContext = {},
): number {
  if (norm(card.qc_status) === 'fail' && !isQcPass(card) && !isPreBillingStagesWaived(card)) {
    const aa = parseAdditionalApprovalState(card.additional_approval)
    if (aa.requested && !aa.done) return 12
    return 11
  }

  if (isPreBillingStagesWaived(card) && isBillingRecordedForWaiver(card)) {
    for (let s = 15; s <= 18; s++) {
      if (!stageApplicable(s, card)) continue
      if (!stageDone(s, card, ctx)) {
        return applyAdditionalApprovalInterrupt(card, ctx, s)
      }
    }
    return 18
  }

  for (let s = 1; s <= 18; s++) {
    if (!stageApplicable(s, card)) continue
    if (!stageDone(s, card, ctx)) {
      return applyAdditionalApprovalInterrupt(card, ctx, s)
    }
  }
  return 18
}

export function operationalStageLabel(stage: number): string {
  return STAGE_LABELS[stage] ?? `Stage ${stage}`
}

/** Sync pointer fields when operational stage changes (UI patch before DB column backfill). */
export function cardFieldsForOperationalStage(
  _card: RepairCard,
  operationalStage: number,
): Pick<RepairCard, 'current_stage' | 'current_stage_name'> & { operational_stage?: number } {
  const op = Math.max(1, Math.min(18, operationalStage))
  return {
    operational_stage: op,
    current_stage: op,
    current_stage_name: operationalStageLabel(op),
  }
}