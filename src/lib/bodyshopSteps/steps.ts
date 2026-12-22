/**
 * Repair Tracker: the 9 steps (web + TechWheels Service app use the same names).
 * Pure module, no imports, so the mobile app can copy it unchanged.
 * Mirrors bodyshop_step_settings seed + bodyshop_step_for_stage() in
 * supabase/migrations/20261219100000_bodyshop_steps_v1_schema.sql, as changed by
 * 20261231180000_bodyshop_reinspection_before_invoice_DBL_0269.sql (step 6 re-inspection, step 7 invoice).
 */

export type PaymentType = 'insurance' | 'cash' | 'foc'
export type CustomerGroup = 'individual' | 'firm'
export type StepNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
export type StepStatus = 'on_time' | 'due_soon' | 'overdue'
export type HoldReason = 'parts' | 'insurance_approval' | 'customer_approval' | 'surveyor' | 'payment' | 'other'

export type StepDef = {
  step: StepNo
  name: string
  owner: string
  /** Default limit in WORKING minutes (one working day = 600 min, 9 am – 7 pm). */
  limitMinutes: number
  appliesTo: readonly PaymentType[]
  waitingOnInsurer: boolean
}

const ALL: readonly PaymentType[] = ['insurance', 'cash', 'foc']
const INS: readonly PaymentType[] = ['insurance']

export const STEPS: readonly StepDef[] = [
  { step: 1, name: 'Receive the car', owner: 'Advisor', limitMinutes: 120, appliesTo: ALL, waitingOnInsurer: false },
  { step: 2, name: 'Make the estimate', owner: 'Advisor', limitMinutes: 240, appliesTo: ALL, waitingOnInsurer: false },
  { step: 3, name: 'Tell the insurance company', owner: 'Insurance coordinator', limitMinutes: 240, appliesTo: INS, waitingOnInsurer: true },
  { step: 4, name: 'Survey & approval', owner: 'Insurance coordinator', limitMinutes: 1200, appliesTo: INS, waitingOnInsurer: true },
  { step: 5, name: 'Repair on the floor', owner: 'Floor supervisor', limitMinutes: 1800, appliesTo: ALL, waitingOnInsurer: false },
  { step: 6, name: 'Re-inspection', owner: 'Insurance coordinator', limitMinutes: 600, appliesTo: INS, waitingOnInsurer: true },
  { step: 7, name: 'Make the invoice', owner: 'Accounts (EDP)', limitMinutes: 240, appliesTo: ALL, waitingOnInsurer: false },
  { step: 8, name: 'Delivery order (DO)', owner: 'Accounts', limitMinutes: 1800, appliesTo: INS, waitingOnInsurer: true },
  { step: 9, name: 'Collect payment & deliver', owner: 'Accounts + Advisor', limitMinutes: 600, appliesTo: ALL, waitingOnInsurer: false },
]

export const HOLD_REASONS: readonly { value: HoldReason; label: string }[] = [
  { value: 'parts', label: 'Waiting for parts' },
  { value: 'insurance_approval', label: 'Waiting for insurance approval' },
  { value: 'customer_approval', label: 'Waiting for customer approval' },
  { value: 'surveyor', label: 'Waiting for surveyor' },
  { value: 'payment', label: 'Waiting for payment' },
  { value: 'other', label: 'Other' },
]

export const PAYMENT_TYPE_LABEL: Record<PaymentType, string> = { insurance: 'Insurance', cash: 'Cash', foc: 'FOC' }
export const CUSTOMER_GROUP_LABEL: Record<CustomerGroup, string> = { individual: 'Individual', firm: 'Firm' }
export const STEP_STATUS_LABEL: Record<StepStatus, string> = { on_time: 'On time', due_soon: 'Due soon', overdue: 'Overdue' }

export function stepDef(step: number): StepDef | undefined {
  return STEPS.find((s) => s.step === step)
}

/** NULL payment type is treated as insurance (all 9 steps), like the database. */
export function stepApplies(step: number, paymentType: PaymentType | null | undefined, defs: readonly StepDef[] = STEPS): boolean {
  const d = defs.find((s) => s.step === step)
  return Boolean(d && d.appliesTo.includes(paymentType ?? 'insurance'))
}

export function visibleSteps(paymentType: PaymentType | 'all' | null | undefined, defs: readonly StepDef[] = STEPS): StepDef[] {
  if (paymentType === 'all') return [...defs]
  return defs.filter((d) => d.appliesTo.includes(paymentType ?? 'insurance'))
}

/** Next (+1) or previous (-1) step that applies; null when there is none. */
export function neighbourStep(
  step: number,
  paymentType: PaymentType | null | undefined,
  direction: 1 | -1,
  defs: readonly StepDef[] = STEPS,
): StepNo | null {
  for (let s = step + direction; s >= 1 && s <= 9; s += direction) {
    if (stepApplies(s, paymentType, defs)) return s as StepNo
  }
  return null
}

/** Old stage (1–18) → step (1–9). Same table as bodyshop_step_for_stage(). */
export function stepForOldStage(stage: number | null | undefined, paymentType: PaymentType | null | undefined): StepNo {
  const st = Number(stage ?? 1)
  if (paymentType === 'cash' || paymentType === 'foc') {
    if (st <= 5) return 1
    if (st <= 7) return 2
    if (st <= 13) return 5
    if (st <= 15) return 7
    return 9
  }
  if (st <= 5) return 1
  if (st <= 7) return 2
  if (st === 8) return 3
  if (st === 9) return 4
  if (st <= 13) return 5
  if (st === 14) return 6 // re-inspection comes before the invoice (DBL-0269)
  if (st === 15) return 7
  if (st === 16) return 8
  return 9
}

/** Legacy customer_type (individual/firm/cash/foc) → split fields. */
export function splitLegacyCustomerType(customerType: string | null | undefined): {
  paymentType: PaymentType | null
  customerGroup: CustomerGroup | null
} {
  const ct = String(customerType ?? '').trim().toLowerCase()
  if (ct === 'individual' || ct === 'firm') return { paymentType: 'insurance', customerGroup: ct }
  if (ct === 'cash' || ct === 'foc') return { paymentType: ct, customerGroup: null }
  return { paymentType: null, customerGroup: null }
}

/** Split fields → legacy customer_type, written alongside so old screens keep working. */
export function legacyCustomerType(
  paymentType: PaymentType | null | undefined,
  customerGroup: CustomerGroup | null | undefined,
): 'individual' | 'firm' | 'cash' | 'foc' | null {
  if (paymentType === 'cash' || paymentType === 'foc') return paymentType
  if (paymentType === 'insurance') return customerGroup ?? null
  return null
}
