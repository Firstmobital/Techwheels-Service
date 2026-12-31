// src/lib/api/bodyshopRepair.ts

import { trySyncBodyshopInvoiceFromDms } from '../bodyshopDmsInvoiceSync'
import { supabase } from '../supabase'
import {
  cardFieldsForOperationalStage,
  operationalStageLabel,
  resolveOperationalStage,
  type OperationalStageContext,
} from '../bodyshopOperationalStage'
import { validateRepairCardPatchForOperationalStage } from '../bodyshopOperationalWriteGuard'
import {
  listReceptionEntriesByJobCardNumbers,
} from './reception'
import { cardInReceivedDateRangeIst } from '../bodyshopInflowDate'
import { normalizeRegNumber } from './types'

export const REPAIR_LOOKUP_MIN_CHARS = 3
export const REPAIR_LOOKUP_LIMIT = 50
export const REPAIR_LOOKUP_DEBOUNCE_MS = 300

export type CustomerType = 'individual' | 'firm' | 'foc' | 'cash'
export type OverallStatus = 'active' | 'delivered' | 'cancelled'

export const STAGE_LABELS: Record<number, string> = {
  1:  'Vehicle Receiving',
  2:  'Receiving Photos',
  3:  'Job Card',
  4:  'Customer Group',
  5:  'Documentation',
  6:  'Estimation',
  7:  'Estimation Approval',
  8:  'Claim Intimation',
  9:  'Survey',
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

export const STAGE_GROUPS = [
  { label: 'SA Intake',    stages: [1,2,3,4,5,6,8],          color: '#3b82f6' },
  { label: 'EDP',          stages: [7],                      color: '#6366f1' },
  { label: 'Survey',       stages: [9],                        color: '#a855f7' },
  { label: 'Floor Work',   stages: [10, 11, 12],               color: '#8b5cf6' },
  { label: 'QC',           stages: [13],                     color: '#f59e0b' },
  { label: 'RI',           stages: [14],                     color: '#0f766e' },
  { label: 'Billing',      stages: [15,16],                  color: '#10b981' },
  { label: 'Delivery',     stages: [17,18],                  color: '#6b7280' },
]

export function getGroupForStage(stage: number) {
  return STAGE_GROUPS.find((g) => g.stages.includes(stage)) ?? STAGE_GROUPS[0]
}

export interface RepairCard {
  id: number
  reception_entry_id: number | null
  job_card_no: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  customer_type: CustomerType | null
  branch: string | null
  sa_employee_code: string | null
  sa_name: string | null
  current_stage: number
  current_stage_name: string
  /** Canonical operational stage (BODYSHOP-QUEUE-RULES-v2); synced from backend when column present. */
  operational_stage?: number | null
  customer_group_wa_sent_at: string | null
  customer_group_wa_sent_by: string | null
  overall_status: OverallStatus
  // insurance details
  insurance_policy_no: string | null
  insurance_company: string | null
  insurance_type: 'TMI' | 'Non-TMI' | null
  insurance_valid_date: string | null
  // docs
  doc_claim_form: boolean
  doc_rc: boolean
  doc_insurance: boolean
  doc_dl: boolean
  doc_aadhaar: boolean
  doc_pan: boolean
  doc_kyc: boolean
  doc_gst: boolean
  doc_company_pan: boolean
  doc_bank_detail: boolean
  doc_rc_back?: boolean
  doc_dl_back?: boolean
  doc_aadhaar_back?: boolean
  doc_rejected_keys?: string[] | null
  doc_tp_affidavit?: boolean
  doc_towing_bill?: boolean
  doc_survey_approval: boolean | null
  doc_job_card?: boolean
  // survey
  survey_date: string | null
  survey_status: string | null
  survey_hold_reason: string | null
  customer_survey_approval_status: 'pending' | 'approved' | 'rejected' | null
  customer_survey_rejection_reason: string | null
  customer_survey_decided_at: string | null
  /** DBL-0235: an admin marked the approval done on the customer's behalf (customer app approval bypassed). */
  customer_survey_bypassed_at?: string | null
  customer_survey_bypassed_by_name?: string | null
  customer_survey_bypass_reason?: string | null
  bodyshop_survey_manager_verify_status: 'pending' | 'verified' | 'rejected' | null
  bodyshop_survey_manager_verified_by: string | null
  bodyshop_survey_manager_verified_at: string | null
  bodyshop_survey_manager_verify_remark: string | null
  survay_info_by: string | null
  survay_info_at: string | null
  survay_info_updated_by: string | null
  survay_info_updated_at: string | null
  bodyshop_floor: string | null
  /** Set when advisor first sends vehicle to Floor 2/3 (not reset on floor change). */
  bodyshop_floor_since_at: string | null
  claim_intimation_no: string | null
  surveyor_name: string | null
  surveyor_contact: string | null
  /** DBL-0300: surveyor's email for this car (from the surveyor list or typed on the Survey & approval form) */
  surveyor_email: string | null
  approved_parts: string | null
  customer_approved: boolean
  estimated_amount: number | null
  estimation_by: string | null
  estimation_at: string | null
  estimation_approved_by: string | null
  // floor
  denter_name: string | null
  denter_code: string | null
  painter_name: string | null
  painter_code: string | null
  technician_name: string | null
  technician_code: string | null
  floor_status: string | null
  floor_hold_reason: string | null
  additional_approval: string | null
  // qc
  qc_status: string | null
  qc_checked_by: string | null
  qc_checked_at: string | null
  qc_passed_by: string | null
  qc_passed_at: string | null
  qc_fail_reason: string | null
  reinspection_status: string | null
  reinspection_type: string | null
  reinspection_by: string | null
  reinspection_at: string | null
  /** Step 6 auto items (DBL-0269), saved with bodyshop_save_reinspection_extras. */
  reinspection_parts_entry_done?: boolean
  /** Total of the two amounts below (DBL-0373). */
  reinspection_final_labour_amount?: number | null
  final_labour_customer_amount?: number | null
  final_labour_insurance_amount?: number | null
  // billing
  parts_entry_status: string | null
  billed_amount: number | null
  do_status: string | null
  do_amount: number | null
  customer_diff_amount: number | null
  payment_slip_url: string | null
  payment_status: string | null
  do_payment_status: string | null
  customer_payment_status: string | null
  customer_settlement_kind: 'due' | 'refund' | 'none' | null
  // delivery
  delivery_status: string | null
  delivery_marked_by: string | null
  delivery_marked_at: string | null
  // timestamps
  received_at: string | null
  delivered_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  pre_billing_stages_waived_at?: string | null
  pre_billing_stages_waived_by?: string | null
  // 360° dashboard inputs (migration 20261205140000)
  promised_delivery_at?: string | null
  claim_intimated_at?: string | null
  insurance_approved_amount?: number | null
  insurance_approved_at?: string | null
  damage_severity?: 'minor' | 'medium' | 'major' | 'total_loss' | null
  panel_count?: number | null
  standard_hours?: number | null
  hold_reason_code?: string | null
  hold_started_at?: string | null
  qc_defect_type?: string | null
  short_settlement_reason?: string | null
  paint_material_amount?: number | null
  consumables_amount?: number | null
  // Repair Tracker 9 steps (migration 20261217100000; absent until applied)
  step?: number | null
  payment_type?: 'insurance' | 'cash' | 'foc' | null
  customer_group?: 'individual' | 'firm' | null
  step_started_at?: string | null
  step_due_at?: string | null
  step_status?: 'on_time' | 'due_soon' | 'overdue' | null
  hold_note?: string | null
  customer_told_share_amount?: number | null
  customer_told_share_at?: string | null
  customer_told_share_by?: string | null
  closed_by_migration_at?: string | null
  /** DBL-0257: closed as Delivered automatically because it was fully paid at step 9. */
  auto_delivered_paid_at?: string | null
  /** DBL-0259: 'fully_paid' or 'do_received_customer_paid' (insurer DO money may still be due). */
  auto_delivered_reason?: string | null
}

export type AdminWaivePreBillingResult = {
  ok: boolean
  error?: string
  already_waived?: boolean
  repair_card_id?: number
  waived_by?: string
  reconcile?: Record<string, unknown>
}

export type AdminRestoreCancelledRepairResult = {
  ok: boolean
  error?: string
  repair_card_id?: number
  job_card_no?: string
  overall_status?: OverallStatus
  restored_by?: string
  operational_sync?: Record<string, unknown>
}

export async function adminWaivePreBillingStages(repairCardId: number): Promise<AdminWaivePreBillingResult> {
  const { data, error } = await supabase.rpc('bodyshop_admin_waive_pre_billing_stages', {
    p_repair_card_id: repairCardId,
  })
  if (error) throw error
  const row = (Array.isArray(data) ? data[0] : data) as AdminWaivePreBillingResult | null
  if (!row) throw new Error('No response from waive pre-billing stages')
  if (!row.ok && row.error) throw new Error(String(row.error))
  return row
}

export async function adminRestoreCancelledRepair(repairCardId: number): Promise<RepairCard> {
  const { data, error } = await supabase.rpc('bodyshop_admin_restore_cancelled_repair', {
    p_repair_card_id: repairCardId,
  })
  if (error) throw error
  const row = (Array.isArray(data) ? data[0] : data) as AdminRestoreCancelledRepairResult | null
  if (!row) throw new Error('No response from restore cancelled repair')
  if (!row.ok && row.error) throw new Error(String(row.error))
  return getRepairCard(repairCardId)
}

function escapePostgrestIlike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

export function repairLookupNeedles(query: string): string[] {
  const trimmed = query.trim()
  if (trimmed.length < REPAIR_LOOKUP_MIN_CHARS) return []
  const compact = normalizeRegNumber(trimmed)
  return Array.from(new Set(
    [trimmed, compact].filter((needle) => needle.length >= REPAIR_LOOKUP_MIN_CHARS),
  ))
}

export function cardMatchesRepairLookup(
  card: Pick<RepairCard, 'job_card_no' | 'reg_number' | 'customer_name'>,
  query: string,
): boolean {
  const needles = repairLookupNeedles(query).map((needle) => needle.toLowerCase())
  if (needles.length === 0) return true

  const jc = String(card.job_card_no ?? '').toLowerCase()
  const reg = String(card.reg_number ?? '').toLowerCase()
  const name = String(card.customer_name ?? '').toLowerCase()
  const compactReg = normalizeRegNumber(String(card.reg_number ?? '')).toLowerCase()
  const compactJc = normalizeRegNumber(String(card.job_card_no ?? '')).toLowerCase()

  return needles.some((needle) => {
    const compactNeedle = normalizeRegNumber(needle).toLowerCase()
    return jc.includes(needle)
      || reg.includes(needle)
      || name.includes(needle)
      || (
        compactNeedle.length >= REPAIR_LOOKUP_MIN_CHARS
        && (compactReg.includes(compactNeedle) || compactJc.includes(compactNeedle))
      )
  })
}

/** Advisor dropdown value — matches Bodyshop Repair tracker (`advisorFilter`). */
export function getAdvisorFilterKey(card: Pick<RepairCard, 'sa_name' | 'sa_employee_code'>): string {
  const name = String(card.sa_name ?? '').trim()
  if (name) return `name:${name.toLowerCase()}`

  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  if (code) return `code:${code}`

  return 'unknown'
}

export function getAdvisorFilterLabel(card: Pick<RepairCard, 'sa_name' | 'sa_employee_code'>): string {
  const code = String(card.sa_employee_code ?? '').trim().toUpperCase()
  const name = String(card.sa_name ?? '').trim()

  if (name && code) return `${name} (${code})`
  if (name) return name
  if (code) return code
  return 'Unknown advisor'
}

export function cardInReceivedDateRange(
  card: Pick<RepairCard, 'received_at' | 'created_at'>,
  from?: string,
  to?: string,
): boolean {
  return cardInReceivedDateRangeIst(card, from, to)
}

function buildLookupOrFilter(query: string): string | null {
  const needles = repairLookupNeedles(query)
  if (needles.length === 0) return null

  const parts: string[] = []
  for (const needle of needles) {
    const pattern = `%${escapePostgrestIlike(needle)}%`
    const quoted = `"${pattern.replace(/"/g, '\\"')}"`
    parts.push(`job_card_no.ilike.${quoted}`)
    parts.push(`reg_number.ilike.${quoted}`)
    parts.push(`customer_name.ilike.${quoted}`)
  }
  return parts.join(',')
}

/** Columns the Repair Tracker board, its filters and its Excel/status exports read (about a quarter of the row). */
export const REPAIR_BOARD_COLUMN_LIST = [
  'id',
  'reg_number',
  'job_card_no',
  'customer_name',
  'customer_phone',
  'branch',
  'sa_name',
  'sa_employee_code',
  'overall_status',
  'step',
  'operational_stage',
  'current_stage',
  'payment_type',
  'customer_group',
  'customer_type',
  'hold_reason_code',
  'hold_note',
  'damage_severity',
  'floor_status',
  'bodyshop_floor',
  'bodyshop_floor_since_at',
  'survay_info_updated_at',
  'customer_settlement_kind',
  'customer_diff_amount',
  'received_at',
  'created_at',
  'promised_delivery_at',
  'insurance_company',
  'insurance_type',
  'claim_intimation_no',
  'estimated_amount',
  'billed_amount',
  'do_amount',
  'qc_status',
  'survey_status',
] as const satisfies readonly (keyof RepairCard)[]
export const REPAIR_BOARD_COLUMNS = REPAIR_BOARD_COLUMN_LIST.join(',')
export type RepairBoardCardRow = Pick<RepairCard, (typeof REPAIR_BOARD_COLUMN_LIST)[number]>

export async function listRepairCards(opts: {
  branch?: string
  status?: string
  from?: string
  to?: string
  saCodes?: string[]
  saNames?: string[]
  branches?: string[]
  /** Columns to read (default all). The board passes REPAIR_BOARD_COLUMNS; type its rows as RepairBoardCardRow. */
  columns?: string
} = {}): Promise<RepairCard[]> {
  const scopedSaCodes = Array.isArray(opts.saCodes)
    ? opts.saCodes.map((code) => String(code ?? '').trim().toUpperCase()).filter(Boolean)
    : null
  const scopedSaNames = Array.isArray(opts.saNames)
    ? opts.saNames.map((name) => String(name ?? '').trim()).filter(Boolean)
    : null
  const scopedBranches = Array.isArray(opts.branches)
    ? opts.branches.map((b) => String(b ?? '').trim()).filter(Boolean)
    : null

  if (
    (Array.isArray(opts.saCodes) || Array.isArray(opts.saNames) || Array.isArray(opts.branches))
    && (scopedSaCodes?.length ?? 0) === 0
    && (scopedSaNames?.length ?? 0) === 0
    && (scopedBranches?.length ?? 0) === 0
  ) {
    return []
  }

  const LIST_PAGE = 1000
  const all: RepairCard[] = []

  for (let from = 0; ; from += LIST_PAGE) {
    let q = supabase
      .from('bodyshop_repair_cards')
      .select(opts.columns ?? '*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })

    if (opts.status && opts.status !== 'all') q = q.eq('overall_status', opts.status)
    if (opts.branch && opts.branch !== 'all') q = q.eq('branch', opts.branch)
    if (opts.from) q = q.gte('received_at', `${opts.from}T00:00:00+05:30`)
    if (opts.to) q = q.lte('received_at', `${opts.to}T23:59:59.999+05:30`)

    if (scopedSaCodes && scopedSaCodes.length > 0 && scopedSaNames && scopedSaNames.length > 0) {
      const codeCsv = scopedSaCodes.map((v) => `"${v.replace(/"/g, '')}"`).join(',')
      const nameCsv = scopedSaNames.map((v) => `"${v.replace(/"/g, '')}"`).join(',')
      q = q.or(`sa_employee_code.in.(${codeCsv}),sa_name.in.(${nameCsv})`)
    } else if (scopedSaCodes && scopedSaCodes.length > 0) {
      q = q.in('sa_employee_code', scopedSaCodes)
    } else if (scopedSaNames && scopedSaNames.length > 0) {
      q = q.in('sa_name', scopedSaNames)
    }
    if (scopedBranches && scopedBranches.length > 0) {
      q = q.in('branch', scopedBranches)
    }

    const { data, error } = await q.range(from, from + LIST_PAGE - 1)
    if (error) throw error
    const batch = (data ?? []) as unknown as RepairCard[]
    all.push(...batch)
    if (batch.length < LIST_PAGE) break
  }

  return all
}

/** Chunked fetch for settlement / recovery scope (cards outside tracker period). */
export async function listRepairCardsByReceptionEntryIds(receptionEntryIds: number[]): Promise<RepairCard[]> {
  const unique = Array.from(new Set(receptionEntryIds.filter((id) => Number.isFinite(id) && id > 0)))
  if (unique.length === 0) return []

  const out: RepairCard[] = []
  const chunkSize = 400
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize)
    const { data, error } = await supabase.from('bodyshop_repair_cards').select('*').in('reception_entry_id', chunk)
    if (error) throw error
    out.push(...((data ?? []) as RepairCard[]))
  }
  return out
}

export async function listRepairCardsByIds(ids: number[]): Promise<RepairCard[]> {
  const unique = Array.from(new Set(ids.filter((id) => Number.isFinite(id) && id > 0)))
  if (unique.length === 0) return []

  const out: RepairCard[] = []
  const chunkSize = 400
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize)
    const { data, error } = await supabase.from('bodyshop_repair_cards').select('*').in('id', chunk)
    if (error) throw error
    out.push(...((data ?? []) as RepairCard[]))
  }
  return out
}

export async function searchRepairCards(opts: {
  query: string
  saCodes?: string[]
  saNames?: string[]
  branches?: string[]
  limit?: number
  /** Columns to read (default all). */
  columns?: string
}): Promise<RepairCard[]> {
  const orFilter = buildLookupOrFilter(opts.query)
  if (!orFilter) return []

  const scopedSaCodes = Array.isArray(opts.saCodes)
    ? opts.saCodes.map((code) => String(code ?? '').trim().toUpperCase()).filter(Boolean)
    : null
  const scopedSaNames = Array.isArray(opts.saNames)
    ? opts.saNames.map((name) => String(name ?? '').trim()).filter(Boolean)
    : null
  const scopedBranches = Array.isArray(opts.branches)
    ? opts.branches.map((b) => String(b ?? '').trim()).filter(Boolean)
    : null

  if (
    (Array.isArray(opts.saCodes) || Array.isArray(opts.saNames) || Array.isArray(opts.branches))
    && (scopedSaCodes?.length ?? 0) === 0
    && (scopedSaNames?.length ?? 0) === 0
    && (scopedBranches?.length ?? 0) === 0
  ) {
    return []
  }

  const pageSize = Math.max(1, Math.min(5000, opts.limit ?? REPAIR_LOOKUP_LIMIT))
  const all: RepairCard[] = []

  for (let from = 0; ; from += pageSize) {
    let q = supabase
      .from('bodyshop_repair_cards')
      .select(opts.columns ?? '*')
      .or(orFilter)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })

    if (scopedSaCodes && scopedSaCodes.length > 0 && scopedSaNames && scopedSaNames.length > 0) {
      const codeCsv = scopedSaCodes.map((v) => `"${v.replace(/"/g, '')}"`).join(',')
      const nameCsv = scopedSaNames.map((v) => `"${v.replace(/"/g, '')}"`).join(',')
      q = q.or(`sa_employee_code.in.(${codeCsv}),sa_name.in.(${nameCsv})`)
    } else if (scopedSaCodes && scopedSaCodes.length > 0) {
      q = q.in('sa_employee_code', scopedSaCodes)
    } else if (scopedSaNames && scopedSaNames.length > 0) {
      q = q.in('sa_name', scopedSaNames)
    }
    if (scopedBranches && scopedBranches.length > 0) {
      q = q.in('branch', scopedBranches)
    }

    const { data, error } = await q.range(from, from + pageSize - 1)
    if (error) throw error
    const batch = (data ?? []) as unknown as RepairCard[]
    all.push(...batch)
    if (batch.length < pageSize) break
    if (opts.limit != null && all.length >= opts.limit) {
      return all.slice(0, opts.limit)
    }
  }

  return all
}

export async function getRepairCard(id: number): Promise<RepairCard> {
  const { data, error } = await supabase
    .from('bodyshop_repair_cards')
    .select('*')
    .eq('id', id)
    .single()
  if (error) throw error
  return data as RepairCard
}

export async function createRepairCard(input: Partial<RepairCard> & { job_card_no: string }): Promise<RepairCard> {
  const jcNo = String(input.job_card_no ?? '').trim()
  const regNo = String(input.reg_number ?? '').trim()

  let resolvedReceptionEntryId: number | null = Number.isFinite(Number(input.reception_entry_id))
    ? Number(input.reception_entry_id)
    : null

  if (!resolvedReceptionEntryId) {
    if (jcNo) {
      const jcResult = await listReceptionEntriesByJobCardNumbers([jcNo])
      if (jcResult.error) throw jcResult.error
      const match = (jcResult.data ?? []).find((row) => String(row.service_type ?? '').trim() === 'Accident')
      resolvedReceptionEntryId = match?.id ?? null
    } else if (regNo) {
      const regResult = await supabase.rpc('get_reception_entry_latest_by_reg', { p_reg_number: regNo })
      if (regResult.error) throw regResult.error
      const row = (Array.isArray(regResult.data) ? regResult.data[0] : regResult.data) as { id?: number; service_type?: string | null } | undefined
      if (row && String(row.service_type ?? '').trim() === 'Accident') {
        resolvedReceptionEntryId = Number(row.id)
      }
    }
  }

  if (!resolvedReceptionEntryId) {
    throw new Error('Cannot create Bodyshop Repair card without matching Accident reception entry. Create/update from Reception or Service Advisor.')
  }

  let existingId: number | null = null

  const byReceptionRes = await supabase
    .from('bodyshop_repair_cards')
    .select('id')
    .eq('reception_entry_id', resolvedReceptionEntryId)
    .order('updated_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1)

  if (byReceptionRes.error) throw byReceptionRes.error
  existingId = ((byReceptionRes.data ?? []) as Array<{ id: number }>)[0]?.id ?? null

  if (!existingId && jcNo) {
    const byJcRes = await supabase
      .from('bodyshop_repair_cards')
      .select('id')
      .eq('job_card_no', jcNo)
      .order('updated_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)

    if (byJcRes.error) throw byJcRes.error
    existingId = ((byJcRes.data ?? []) as Array<{ id: number }>)[0]?.id ?? null
  }

  if (!existingId && regNo) {
    const byRegRes = await supabase
      .from('bodyshop_repair_cards')
      .select('id')
      .eq('reg_number', regNo)
      .order('updated_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)

    if (byRegRes.error) throw byRegRes.error
    existingId = ((byRegRes.data ?? []) as Array<{ id: number }>)[0]?.id ?? null
  }

  if (existingId) {
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .update({
        ...input,
        reception_entry_id: resolvedReceptionEntryId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existingId)
      .select()
      .single()
    if (error) throw error
    let saved = data as RepairCard
    try {
      const synced = await trySyncBodyshopInvoiceFromDms(saved)
      saved = synced.card
    } catch {
      /* DMS sync is best-effort */
    }
    return saved
  }

  const { data, error } = await supabase
    .from('bodyshop_repair_cards')
    .insert({
      ...input,
      reception_entry_id: resolvedReceptionEntryId,
      current_stage: 1,
      current_stage_name: 'vehicle_receiving',
      overall_status: 'active',
    })
    .select()
    .single()
  if (error) throw error
  let created = data as RepairCard
  try {
    const synced = await trySyncBodyshopInvoiceFromDms(created)
    created = synced.card
  } catch {
    /* DMS sync is best-effort */
  }
  return created
}

const SETTLEMENT_DERIVED_KEYS = [
  'payment_status',
  'customer_diff_amount',
  'do_payment_status',
  'customer_payment_status',
  'customer_settlement_kind',
] as const

export async function applyOperationalStageV2(
  repairCardId: number,
  operationalStage?: number | null,
  source = 'web_operational_v2',
): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await supabase.rpc('bodyshop_apply_operational_stage', {
    p_repair_card_id: repairCardId,
    p_operational_stage: operationalStage ?? null,
    p_source: source,
  })
  if (error) return { ok: false, error: error.message }
  const row = (data ?? {}) as Record<string, unknown>
  if (row.error) return { ok: false, error: String(row.error) }
  return { ok: Boolean(row.ok) }
}

/** Re-resolve earliest incomplete stage and persist when RPC available (post-migration). */
export async function syncRepairCardOperationalStage(
  card: RepairCard,
  ctx: OperationalStageContext = {},
): Promise<RepairCard> {
  const op = resolveOperationalStage(card, ctx)
  const fields = cardFieldsForOperationalStage(card, op)
  if (
    card.operational_stage === fields.operational_stage
    && card.current_stage === fields.current_stage
  ) {
    return card
  }
  const rpc = await applyOperationalStageV2(card.id, null)
  if (rpc.ok) {
    return getRepairCard(card.id)
  }
  // Pre-migration: client queues use resolver; avoid patching unknown operational_stage column.
  return { ...card, ...fields, current_stage_name: operationalStageLabel(op) } as RepairCard
}

export async function updateRepairCard(
  id: number,
  patch: Partial<RepairCard>,
  opts?: { card?: RepairCard; operationalCtx?: OperationalStageContext },
): Promise<RepairCard> {
  const next: Partial<RepairCard> = { ...patch }
  for (const key of SETTLEMENT_DERIVED_KEYS) delete next[key]
  const base = opts?.card ?? (await getRepairCard(id))
  const guard = validateRepairCardPatchForOperationalStage(base, next, opts?.operationalCtx ?? {})
  if (!guard.ok) throw new Error(guard.message)
  const { data, error } = await supabase
    .from('bodyshop_repair_cards')
    .update({ ...next, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single()
  if (error) throw error
  let saved = data as RepairCard
  if (patch.job_card_no != null) {
    try {
      const synced = await trySyncBodyshopInvoiceFromDms(saved)
      saved = synced.card
    } catch {
      /* DMS sync is best-effort */
    }
  }
  return saved
}

export async function advanceStage(id: number, card: RepairCard): Promise<RepairCard> {
  const next = card.current_stage + 1
  const isLast = next > 18
  return updateRepairCard(id, {
    current_stage: isLast ? 18 : next,
    current_stage_name: STAGE_LABELS[isLast ? 18 : next] ?? '',
    overall_status: isLast ? 'delivered' : 'active',
    delivered_at: isLast ? new Date().toISOString() : undefined,
  })
}

export async function cancelRepairCard(id: number): Promise<RepairCard> {
  return updateRepairCard(id, { overall_status: 'cancelled' })
}
