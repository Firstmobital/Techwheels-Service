/**
 * 18-stage overview stepper — matches web BodyshopRepairPage overview logic.
 */
import type { RepairCard } from '../../../src/lib/api/bodyshopRepair'
import {
  isBillingQueueActive,
  isBillingStage15DoneForQueues,
  isBillingStage16Done,
  isPreBillingStagesWaived,
  isStage17PaymentActive,
  isStage17PaymentDone,
} from '../../../src/lib/bodyshopBillingStage'
import { promisedDeliveryOk } from '../../../src/lib/bodyshopOperationalStage'
import type { OperationalStageContext } from '../../../src/lib/bodyshopOperationalStage'
import { getPipelineGroupForStage } from './bodyshopPipelineGroups'

export const BODYSHOP_STAGE_LABELS: Record<number, string> = {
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

type CustomerType = 'individual' | 'firm' | 'foc' | 'cash'

function isValidCustomerType(ct: unknown): ct is CustomerType {
  const v = String(ct ?? '').trim().toLowerCase()
  return v === 'individual' || v === 'firm' || v === 'cash' || v === 'foc'
}

function isQcPassed(card: Pick<RepairCard, 'qc_status'>): boolean {
  return String(card.qc_status ?? '').trim().toLowerCase() === 'pass'
}

function isRiCompleted(card: Pick<RepairCard, 'reinspection_status'>): boolean {
  return String(card.reinspection_status ?? '').trim().toLowerCase() === 'completed'
}

function clampStageUntilRiComplete(
  card: Pick<RepairCard, 'qc_status' | 'reinspection_status' | 'pre_billing_stages_waived_at'>,
  stage: number,
): number {
  if (!Number.isFinite(stage) || stage < 1) return 1
  if (isPreBillingStagesWaived(card)) return stage
  if (isQcPassed(card) && !isRiCompleted(card)) return 14
  if (!isQcPassed(card) && stage > 13) return 13
  return stage
}

function getIntakeMilestones(
  card: RepairCard,
  intakePhotoCount: number,
  hasKmReading: boolean,
) {
  const stage1Done = isValidCustomerType(card.customer_type) && hasKmReading && promisedDeliveryOk(card)
  const stage2Done = intakePhotoCount > 0
  const jc = String(card.job_card_no ?? '').trim().toUpperCase()
  const reg = String(card.reg_number ?? '').trim().toUpperCase()
  const stage3Done = Boolean(jc) && (!reg || jc !== reg)
  const stage4Done =
    Boolean(card.customer_group_wa_sent_at)
    || Number(card.current_stage ?? 0) > 4
    || (stage1Done && stage2Done && stage3Done)
  return { stage1Done, stage2Done, stage3Done, stage4Done }
}

function parseAdditionalApprovalBrief(raw: string | null | undefined): {
  requested: boolean
  pendingCount: number
  status: 'none' | 'pending' | 'approved' | 'rejected' | 'mixed'
} {
  const t = String(raw ?? '').trim()
  if (!t) return { requested: false, pendingCount: 0, status: 'none' }
  try {
    const j = JSON.parse(t) as Record<string, unknown>
    const parts = (j.request as { parts?: unknown[] })?.parts
    const reqCount = Array.isArray(parts) ? parts.length : 0
    const st = String((j.decision as Record<string, string>)?.status ?? '').toLowerCase()
    if (reqCount === 0) {
      if (st === 'approved') return { requested: true, pendingCount: 0, status: 'approved' }
      if (st === 'rejected') return { requested: true, pendingCount: 0, status: 'rejected' }
      if (st === 'pending') return { requested: true, pendingCount: 1, status: 'pending' }
      return { requested: false, pendingCount: 0, status: 'none' }
    }
    const decisions = (j.decision as { parts?: { status?: string }[] })?.parts ?? []
    let pending = 0
    for (let i = 0; i < reqCount; i++) {
      const s = String(decisions[i]?.status ?? (j.decision as Record<string, string>)?.status ?? '').toLowerCase()
      if (s === 'pending' || !s) pending++
    }
    if (pending > 0) return { requested: true, pendingCount: pending, status: 'pending' }
    return { requested: true, pendingCount: 0, status: 'mixed' }
  } catch {
    return { requested: true, pendingCount: 1, status: 'pending' }
  }
}

function isStageConcurrentActive(stage: number, effectiveCurrentStage: number, floorWorkStarted: boolean) {
  if (stage === effectiveCurrentStage) return true
  return effectiveCurrentStage === 10 && floorWorkStarted && stage === 11
}

export type StageStepperRow = {
  stage: number
  label: string
  color: string
  isDone: boolean
  isCurrent: boolean
}

export function buildBodyshopStageStepper(input: {
  card: RepairCard
  workflowStage: number
  detailStage: number
  ctx: OperationalStageContext
  floorWorkStarted: boolean
  floorStageCompleted: boolean
}): StageStepperRow[] {
  const { card, workflowStage, detailStage, ctx, floorWorkStarted, floorStageCompleted } = input
  const intakePhotoCount = ctx.intakePhotoCount ?? 0
  const hasKmReading = ctx.hasKmReading ?? false
  const milestones = getIntakeMilestones(card, intakePhotoCount, hasKmReading)
  const surveyStatusNormalized = String(card.survey_status ?? '').trim().toLowerCase()
  const surveyHoldReason = String(card.survey_hold_reason ?? '').trim()
  const floorAssigned = ['floor 2', 'floor 3'].includes(String(card.bodyshop_floor ?? '').trim().toLowerCase())
  const stage10Done = floorAssigned || workflowStage > 10
  const aa = parseAdditionalApprovalBrief(card.additional_approval)
  const additionalApprovalRequested = aa.requested
  const additionalApprovalPending = aa.status === 'pending'
  const stage9Done =
    (Boolean(String(card.survey_date ?? '').trim())
      && (surveyStatusNormalized === 'hold' || surveyStatusNormalized === 'approved')
      && (surveyStatusNormalized !== 'hold' || Boolean(surveyHoldReason)))
    || workflowStage > 9
  const stage12Done =
  (
    (!additionalApprovalRequested)
      || aa.pendingCount === 0
      || aa.status === 'approved'
      || aa.status === 'rejected'
  )
    || workflowStage > 12
  const stage11Done = floorStageCompleted && (!additionalApprovalRequested || stage12Done)
  const stage1Done = milestones.stage1Done || workflowStage > 1
  const stage2Done = milestones.stage2Done || workflowStage > 2
  const stage3Done = milestones.stage3Done || workflowStage > 3
  const stage4Done = milestones.stage4Done || workflowStage > 4
  const stage10Ready = stage9Done
  const stage11Ready = stage10Done
  const preBillingWaived = isPreBillingStagesWaived(card)
  const stage17PaymentDone = isStage17PaymentDone(card)
  const stage18DeliveryDone = String(card.delivery_status ?? '').trim().toLowerCase() === 'done'
  const stage17PaymentActive = isStage17PaymentActive(card)
  const stage18DeliveryActive = stage17PaymentDone && !stage18DeliveryDone
  const clampedWorkflow = clampStageUntilRiComplete(card, workflowStage)

  const rows: StageStepperRow[] = []

  for (let num = 1; num <= 18; num += 1) {
    const label = BODYSHOP_STAGE_LABELS[num] ?? `Stage ${num}`
    const isDone = preBillingWaived && num <= 14
      ? true
      : num <= 4
        ? num === 1
          ? stage1Done
          : num === 2
            ? stage2Done
            : num === 3
              ? stage3Done
              : stage4Done
        : num === 10
          ? stage10Done
          : num === 11
            ? stage11Done
            : num === 12
              ? stage12Done
            : num === 13
              ? isQcPassed(card)
            : num === 14
              ? isRiCompleted(card)
            : num === 15
              ? isBillingStage15DoneForQueues(card)
            : num === 16
              ? isBillingStage16Done(card)
            : num === 17
              ? stage17PaymentDone
            : num === 18
              ? stage18DeliveryDone
              : workflowStage > num

    const stage10Active = preBillingWaived ? false : stage10Ready && !stage10Done
    const stage11Active = preBillingWaived ? false : !stage11Done
    const stage12Active = preBillingWaived ? false : stage11Ready && additionalApprovalRequested && !stage12Done
    const stage13Active = preBillingWaived ? false : floorStageCompleted && !isQcPassed(card)
    const stage14Active = preBillingWaived ? false : floorStageCompleted && isQcPassed(card) && !isRiCompleted(card)

    const isCurrent = preBillingWaived
      ? num === detailStage
      : num === 10
        ? stage10Active
        : num === 11
          ? stage11Active
          : num === 12
            ? stage12Active
            : num === 13
              ? stage13Active
              : num === 14
                ? stage14Active
                : num === 15
                  ? isBillingQueueActive(card, clampedWorkflow)
                  : num === 16
                    ? isBillingStage15DoneForQueues(card) && !isBillingStage16Done(card)
                    : num === 17
                      ? stage17PaymentActive
                      : num === 18
                        ? stage18DeliveryActive
                        : isStageConcurrentActive(num, clampedWorkflow, floorWorkStarted && !floorStageCompleted)

    rows.push({
      stage: num,
      label,
      color: getPipelineGroupForStage(num).color,
      isDone,
      isCurrent,
    })
  }

  return rows
}

export function currentStageHeadline(
  detailStage: number,
  floorWorkStarted: boolean,
  additionalApprovalPending: boolean,
): string {
  if (detailStage === 10 && floorWorkStarted && additionalApprovalPending) {
    return 'Stage 10+11+12 — Assign Floor + Floor + Additional Approval'
  }
  if (detailStage === 10 && floorWorkStarted) {
    return 'Stage 10+11 — Assign Floor + Floor Assignment'
  }
  return `Stage ${detailStage} — ${BODYSHOP_STAGE_LABELS[detailStage] ?? ''}`
}