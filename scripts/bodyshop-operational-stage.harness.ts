/**
 * BODYSHOP-QUEUE-RULES-v2 harness (no DB).
 * Run: npx tsx scripts/bodyshop-operational-stage.harness.ts
 */
import assert from 'node:assert/strict'
import type { RepairCard } from '../src/lib/api/bodyshopRepair.ts'
import { resolveOperationalStage } from '../src/lib/bodyshopOperationalStage.ts'

const base = (): RepairCard => ({
  id: 1,
  reception_entry_id: 10,
  job_card_no: 'JC-MBTPLT-JP2-2627-000001',
  reg_number: 'RJ00XX0000',
  customer_name: 'Test',
  customer_phone: null,
  customer_type: 'individual',
  branch: 'Sitapura',
  sa_employee_code: null,
  sa_name: null,
  current_stage: 18,
  current_stage_name: 'Payment',
  customer_group_wa_sent_at: null,
  overall_status: 'active',
  insurance_policy_no: null,
  insurance_company: null,
  insurance_type: null,
  insurance_valid_date: null,
  doc_claim_form: false,
  doc_rc: false,
  doc_insurance: false,
  doc_dl: false,
  doc_aadhaar: false,
  doc_pan: false,
  doc_kyc: false,
  doc_gst: false,
  doc_company_pan: false,
  doc_bank_detail: false,
  doc_survey_approval: null,
  survey_date: null,
  survey_status: null,
  survey_hold_reason: null,
  customer_survey_approval_status: null,
  customer_survey_rejection_reason: null,
  customer_survey_decided_at: null,
  bodyshop_survey_manager_verify_status: null,
  bodyshop_survey_manager_verified_by: null,
  bodyshop_survey_manager_verified_at: null,
  bodyshop_survey_manager_verify_remark: null,
  survay_info_by: null,
  survay_info_at: null,
  survay_info_updated_by: null,
  survay_info_updated_at: null,
  bodyshop_floor: null,
  bodyshop_floor_since_at: null,
  claim_intimation_no: null,
  surveyor_name: null,
  surveyor_contact: null,
  surveyor_email: null,
  approved_parts: null,
  customer_approved: false,
  estimated_amount: null,
  estimation_by: null,
  estimation_at: null,
  estimation_approved_by: null,
  denter_name: null,
  denter_code: null,
  painter_name: null,
  painter_code: null,
  technician_name: null,
  technician_code: null,
  floor_status: null,
  floor_hold_reason: null,
  additional_approval: null,
  qc_status: null,
  qc_checked_by: null,
  qc_checked_at: null,
  qc_passed_by: null,
  qc_passed_at: null,
  qc_fail_reason: null,
  reinspection_status: null,
  reinspection_type: null,
  reinspection_by: null,
  reinspection_at: null,
  parts_entry_status: 'billed',
  billed_amount: 50000,
  do_status: 'received',
  do_amount: 45000,
  customer_diff_amount: null,
  payment_slip_url: null,
  payment_status: null,
  do_payment_status: 'partial',
  customer_payment_status: 'pending',
  customer_settlement_kind: null,
  delivery_status: 'pending',
  delivery_marked_by: null,
  delivery_marked_at: null,
  received_at: null,
  delivered_at: null,
  created_by: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
})

// Stage 9 survey without floor → op 10 (assign floor)
const surveyBase = {
  ...base(),
  customer_group_wa_sent_at: new Date().toISOString(),
  doc_claim_form: true,
  doc_rc: true,
  doc_insurance: true,
  doc_dl: true,
  doc_aadhaar: true,
  doc_pan: true,
  estimated_amount: 100,
  estimation_approved_by: 'SA',
  claim_intimation_no: 'CLM1',
  survey_date: '2026-12-03',
  survey_status: 'approved',
  billed_amount: null,
  parts_entry_status: 'pending',
  current_stage: 9,
  operational_stage: 9,
}
const surveyNoFloor = { ...surveyBase, bodyshop_floor: null }
assert.equal(
  resolveOperationalStage(surveyNoFloor, { hasKmReading: true, intakePhotoCount: 2 }),
  10,
)

const surveyFloorDone = { ...surveyBase, bodyshop_floor: 'Floor 2' }
assert.equal(resolveOperationalStage(surveyFloorDone, { hasKmReading: true, intakePhotoCount: 2 }), 11)

// Customer Group deferred: intake 1–3 done, no WA → operational stage 5 (docs)
const intakeNoWa = base()
intakeNoWa.current_stage = 4
intakeNoWa.billed_amount = null
intakeNoWa.parts_entry_status = 'pending'
intakeNoWa.customer_group_wa_sent_at = null
assert.equal(
  resolveOperationalStage(intakeNoWa, {
    hasKmReading: true,
    intakePhotoCount: 2,
    mandatoryDocKeys: ['doc_claim_form', 'doc_rc', 'doc_insurance', 'doc_dl', 'doc_aadhaar', 'doc_pan'],
  }),
  5,
)

// Incomplete receiving: no KM → operational stage 1
const freshIntake = base()
freshIntake.billed_amount = null
freshIntake.parts_entry_status = 'pending'
freshIntake.current_stage = 18
assert.equal(resolveOperationalStage(freshIntake, { hasKmReading: false, intakePhotoCount: 0 }), 1)

// Pointer 18 but earliest gap: stage 7 (no estimation approval) — operational moves back; billing columns preserved on card
const ptr18Gap = base()
const intakeCtx = {
  hasKmReading: true,
  intakePhotoCount: 2,
  mandatoryDocKeys: ['doc_claim_form', 'doc_rc', 'doc_insurance', 'doc_dl', 'doc_aadhaar', 'doc_pan'],
}
const upstream = {
  ...ptr18Gap,
  customer_group_wa_sent_at: new Date().toISOString(),
  doc_claim_form: true,
  doc_rc: true,
  doc_insurance: true,
  doc_dl: true,
  doc_aadhaar: true,
  doc_pan: true,
  estimated_amount: 100,
  claim_intimation_no: 'X1',
  estimation_approved_by: '',
}
assert.equal(resolveOperationalStage(upstream, intakeCtx), 7)

// Admin waiver clears 1–14; operational jumps to billing phase (15+)
const waived = { ...ptr18Gap, pre_billing_stages_waived_at: new Date().toISOString() }
assert.ok(resolveOperationalStage(waived, { hasKmReading: true }) >= 15)
const waivedStalePointer = {
  ...waived,
  current_stage: 11,
  operational_stage: 11,
  customer_type: null,
}
assert.ok(
  resolveOperationalStage(waivedStalePointer, { hasKmReading: false }) >= 15,
  'waived+billing never resolves to floor stage',
)

// New vehicle: stage 1
const fresh = base()
fresh.current_stage = 1
fresh.billed_amount = null
fresh.parts_entry_status = 'pending'
assert.equal(resolveOperationalStage(fresh, { hasKmReading: false }), 1)

// QC fail → floor operational 11
const qf = { ...base(), qc_status: 'fail', billed_amount: null, parts_entry_status: null }
qf.current_stage = 13
assert.equal(resolveOperationalStage(qf, { floorCompleted: true }), 11)

console.log('bodyshop-operational-stage harness: OK')