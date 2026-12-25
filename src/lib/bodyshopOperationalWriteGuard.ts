/**
 * BODYSHOP-QUEUE-RULES-v2 — block mutations for stages after current operational stage.
 * Financial facts already on the card remain editable (corrections); new future-stage work is rejected.
 */
import type { RepairCard } from './api/bodyshopRepair'
import { hasBillingAmountOnCard, isBillingRecordedForWaiver, isPreBillingStagesWaived } from './bodyshopBillingStage'
import { resolveOperationalStage, type OperationalStageContext } from './bodyshopOperationalStage'

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase()

export type OperationalWriteGuardResult =
  | { ok: true }
  | { ok: false; message: string; blockedField?: string }

const STAGE_FIELDS: Record<number, readonly (keyof RepairCard | string)[]> = {
  // 9-step tracker (DBL-0215): intake, documents, estimate, claim and survey can be saved in any order.
  1: [
    'customer_type', 'customer_group_wa_sent_at',
    'doc_claim_form', 'doc_rc', 'doc_insurance', 'doc_dl', 'doc_aadhaar', 'doc_pan',
    'doc_kyc', 'doc_gst', 'doc_company_pan', 'doc_bank_detail', 'doc_survey_approval',
    'estimated_amount', 'estimation_by', 'estimation_at', 'estimation_approved_by',
    'claim_intimation_no', 'surveyor_name', 'surveyor_contact', 'surveyor_email',
    'survey_date', 'survey_status', 'survey_hold_reason',
    'survay_info_by', 'survay_info_at', 'survay_info_updated_by', 'survay_info_updated_at',
    'customer_survey_approval_status', 'customer_survey_rejection_reason', 'customer_survey_decided_at',
    'bodyshop_survey_manager_verify_status', 'bodyshop_survey_manager_verified_by',
    'bodyshop_survey_manager_verified_at', 'bodyshop_survey_manager_verify_remark',
    'approved_parts', 'customer_approved',
  ],
  10: ['bodyshop_floor', 'bodyshop_floor_since_at'],
  11: [
    'additional_approval', 'floor_status', 'floor_hold_reason',
    'denter_name', 'denter_code', 'painter_name', 'painter_code',
    'technician_name', 'technician_code',
  ],
  13: ['qc_status', 'qc_checked_by', 'qc_checked_at', 'qc_passed_by', 'qc_passed_at', 'qc_fail_reason'],
  14: ['reinspection_status', 'reinspection_type', 'reinspection_by', 'reinspection_at'],
  15: ['parts_entry_status', 'billed_amount', 'payment_slip_url'],
  16: ['do_status', 'do_amount'],
  17: ['payment_status', 'payment_slip_url', 'do_payment_status', 'customer_payment_status', 'customer_settlement_kind', 'customer_diff_amount'],
  18: ['delivery_status', 'delivery_marked_by', 'delivery_marked_at'],
}

const ALWAYS_ALLOWED = new Set([
  'updated_at', 'sa_name', 'sa_employee_code', 'branch', 'customer_name', 'customer_phone',
  'insurance_policy_no', 'insurance_company', 'insurance_type', 'insurance_valid_date',
  'reg_number', 'job_card_no', 'reception_entry_id', 'received_at', 'created_at', 'created_by',
  'overall_status', 'delivered_at', 'operational_stage', 'current_stage', 'current_stage_name',
  'pre_billing_stages_waived_at',
])

function minStageForField(key: string): number {
  if (key.startsWith('doc_')) return 1 // DBL-0215: same as public.bodyshop_v2_min_stage_for_column
  for (const [stage, keys] of Object.entries(STAGE_FIELDS)) {
    if ((keys as string[]).includes(key)) return Number(stage)
  }
  return 0
}

function operationalStageForCard(card: RepairCard, ctx: OperationalStageContext = {}): number {
  const resolved = resolveOperationalStage(card, ctx)
  const op = Number(card.operational_stage)
  if (Number.isFinite(op) && op >= 1 && op <= 18) {
    // When projection lags behind intake evidence, allow SA/docs/estimate saves aligned with resolved stage.
    return Math.max(op, resolved)
  }
  return resolved
}

function billingDomainActive(card: RepairCard): boolean {
  return isPreBillingStagesWaived(card)
    || hasBillingAmountOnCard(card)
    || isBillingRecordedForWaiver(card)
}

function qcReworkWindow(card: RepairCard, patch: Partial<RepairCard>): boolean {
  const qc = norm(patch.qc_status ?? card.qc_status)
  return qc === 'fail' || norm(card.qc_status) === 'fail'
}

export function validateRepairCardPatchForOperationalStage(
  card: RepairCard,
  patch: Partial<RepairCard>,
  ctx: OperationalStageContext = {},
): OperationalWriteGuardResult {
  const op = operationalStageForCard(card, ctx)
  const billingOpen = billingDomainActive(card)

  for (const key of Object.keys(patch) as (keyof RepairCard)[]) {
    if (ALWAYS_ALLOWED.has(key)) continue
    if ((patch[key] as unknown) === undefined) continue

    const min = minStageForField(key)
    if (min === 0) continue

    let required = min
    if (min === 13 && qcReworkWindow(card, patch)) required = 11
    if (min >= 15 && billingOpen) required = Math.min(required, op)

    if (op < required) {
      const label = `Stage ${required}`
      return {
        ok: false,
        blockedField: key,
        message: `Cannot update ${String(key)} while operational stage is ${op}. Complete ${label} work first.`,
      }
    }
  }
  return { ok: true }
}

export function filterRepairCardPatchToOperationalStage(
  card: RepairCard,
  patch: Partial<RepairCard>,
  ctx: OperationalStageContext = {},
): Partial<RepairCard> {
  const guard = validateRepairCardPatchForOperationalStage(card, patch, ctx)
  if (!guard.ok) throw new Error(guard.message)
  return patch
}