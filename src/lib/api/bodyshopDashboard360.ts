/**
 * Bodyshop 360° dashboard — inputs captured outside the repair card
 * (migration 20261205140000_bodyshop_dashboard_360_inputs.sql) plus the
 * read-only extras the dashboard needs (settlement split, complaints, feedback, attendance).
 */
import { supabase } from '../supabase'

export const HOLD_REASON_OPTIONS = [
  { value: 'parts', label: 'Waiting for parts' },
  { value: 'insurance_approval', label: 'Insurance approval' },
  { value: 'customer_approval', label: 'Customer approval' },
  { value: 'surveyor', label: 'Surveyor visit' },
  { value: 'payment', label: 'Payment' },
  { value: 'other', label: 'Other' },
] as const

export const DAMAGE_SEVERITY_OPTIONS = [
  { value: 'minor', label: 'Minor (1–2 panels)' },
  { value: 'medium', label: 'Medium (3–5 panels)' },
  { value: 'major', label: 'Major (6+ panels)' },
  { value: 'total_loss', label: 'Total loss' },
] as const

export const QC_DEFECT_OPTIONS = [
  { value: 'colour_mismatch', label: 'Colour mismatch' },
  { value: 'dust', label: 'Dust / dirt in paint' },
  { value: 'orange_peel', label: 'Orange peel' },
  { value: 'runs_sags', label: 'Runs / sags' },
  { value: 'denting_finish', label: 'Denting finish' },
  { value: 'fitting_gap', label: 'Fitting gap' },
  { value: 'other', label: 'Other' },
] as const

export const ATTENDANCE_STATUS_OPTIONS = [
  { value: 'present', label: 'Present' },
  { value: 'half_day', label: 'Half day' },
  { value: 'absent', label: 'Absent' },
  { value: 'leave', label: 'Leave' },
] as const

export function optionLabel(opts: readonly { value: string; label: string }[], v: string | null | undefined): string {
  if (!v) return '—'
  return opts.find((o) => o.value === v)?.label ?? v
}

export type HoldEvent = {
  id: number
  repair_card_id: number
  reason_code: string
  started_at: string
  ended_at: string | null
}

export type PartsRequest = {
  id: number
  repair_card_id: number
  part_number: string | null
  part_description: string
  quantity: number
  source: 'stock' | 'order'
  ordered_at: string
  eta_date: string | null
  received_at: string | null
  status: 'ordered' | 'received' | 'cancelled'
  remarks: string | null
}

export type AttendanceRow = {
  id?: number
  attendance_date: string
  branch: string
  employee_code: string
  employee_name: string | null
  floor_role: string | null
  status: 'present' | 'absent' | 'half_day' | 'leave'
}

export type BillingTarget = { id?: number; branch: string; target_month: string; target_amount: number }
export type FloorCapacity = { id?: number; branch: string; floor: string; bays: number }
export type StageTatTarget = { stage_key: string; label: string; target_hours: number; sort_order: number }

export type SettlementSplitRow = {
  repair_card_id: number
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_labour_amount: number | null
  invoice_spares_amount: number | null
}

/** CRM / DMS invoice register (psf_revenue_dms) — has labour and parts split per invoice. */
export type CrmInvoiceRow = {
  invoice_number: string
  invoice_date: string | null
  final_labour_amount: number | null
  final_spares_amount: number | null
  total_invoice_amount: number | null
}

export type AssignmentWorkRow = Record<string, unknown> & {
  repair_card_id: number | null
  job_card_number: string | null
  bs_floor_completed_at: string | null
  bs_floor_reopen_count: number | null
}

export type ComplaintRow = {
  id: number
  reception_entry_id: number | null
  jc_number: string | null
  reg_number: string | null
  status: string | null
  created_at: string
  resolved_at: string | null
  csat_rating: number | null
}

export type FeedbackRow = {
  id: number
  created_at: string
  vehicle_registration_number: string | null
  rating: number | null
}

export type BodyshopEmployee = {
  employee_code: string
  employee_name: string | null
  role: string | null
  department: string | null
}

export type Dashboard360Extras = {
  /** False when the 360 migration is not applied yet (tables missing). */
  inputsAvailable: boolean
  holdEvents: HoldEvent[]
  partsRequests: PartsRequest[]
  attendance: AttendanceRow[]
  billingTargets: BillingTarget[]
  floorCapacity: FloorCapacity[]
  tatTargets: StageTatTarget[]
  settlementSplit: SettlementSplitRow[]
  crmInvoices: CrmInvoiceRow[]
  assignmentWork: AssignmentWorkRow[]
  complaints: ComplaintRow[]
  feedback: FeedbackRow[]
  employees: BodyshopEmployee[]
  errors: string[]
}

export function emptyExtras(): Dashboard360Extras {
  return {
    inputsAvailable: false,
    holdEvents: [],
    partsRequests: [],
    attendance: [],
    billingTargets: [],
    floorCapacity: [],
    tatTargets: [],
    settlementSplit: [],
    crmInvoices: [],
    assignmentWork: [],
    complaints: [],
    feedback: [],
    employees: [],
    errors: [],
  }
}

export const DEFAULT_TAT_TARGETS: StageTatTarget[] = [
  { stage_key: 'estimate', label: 'Estimate', target_hours: 2, sort_order: 1 },
  { stage_key: 'intimation', label: 'Intimation', target_hours: 2, sort_order: 2 },
  { stage_key: 'survey', label: 'Survey', target_hours: 24, sort_order: 3 },
  { stage_key: 'approval', label: 'Insurance approval', target_hours: 48, sort_order: 4 },
  { stage_key: 'floor', label: 'Floor work', target_hours: 96, sort_order: 5 },
  { stage_key: 'qc_ri', label: 'QC + RI', target_hours: 4, sort_order: 6 },
  { stage_key: 'billing', label: 'Billing', target_hours: 4, sort_order: 7 },
  { stage_key: 'do_delivery', label: 'Billing → Delivery', target_hours: 48, sort_order: 8 },
  { stage_key: 'gate_to_gate', label: 'Gate-in to gate-out', target_hours: 168, sort_order: 9 },
]

const ROLE_PREFIXES = ['dentor', 'painter', 'technician', 'rubbing', 'electrician', 'det', 'dentor_helper', 'painter_helper', 'fitting_helper'] as const
export type FloorRolePrefix = (typeof ROLE_PREFIXES)[number]
export const FLOOR_ROLE_PREFIXES: readonly FloorRolePrefix[] = ROLE_PREFIXES

const PAGE = 1000

async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return out
}

function isMissingRelation(msg: string): boolean {
  return /relation .* does not exist|could not find the table|schema cache/i.test(msg)
}

function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Loads every extra source. Each source fails independently so one missing table
 * (e.g. migration not yet applied) never blanks the whole dashboard.
 */
export async function loadDashboard360Extras(opts: {
  from: string
  to: string
  reportingDate: string
  /** When set, skips the heavy paginated floor-work assignment query (already loaded with repair cards). */
  prefetchedAssignmentWork?: AssignmentWorkRow[]
}): Promise<Dashboard360Extras> {
  const ex = emptyExtras()
  const { from, to, reportingDate } = opts
  const toEnd = `${to}T23:59:59.999+05:30`
  const fromStart = `${from}T00:00:00+05:30`
  const month = `${reportingDate.slice(0, 7)}-01`
  const lookbackStart = `${addDays(from, -45)}T00:00:00+05:30`
  let inputsOk = true

  const run = async (label: string, fn: () => Promise<void>, isInput = false) => {
    try {
      await fn()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (isInput && isMissingRelation(msg)) inputsOk = false
      else ex.errors.push(`${label}: ${msg}`)
    }
  }

  const assignmentCols = [
    'repair_card_id', 'job_card_number', 'bs_floor_completed_at', 'bs_floor_reopen_count', 'is_active',
    'supervisor_employee_code', 'supervisor_employee_name',
    ...ROLE_PREFIXES.flatMap((r) => [`${r}_employee_code`, `${r}_employee_name`, `${r}_in_ts`, `${r}_out_ts`, `${r}_work_status`]),
  ].join(',')

  await Promise.all([
    run('Hold events', async () => {
      ex.holdEvents = await pageAll<HoldEvent>((a, b) =>
        supabase.from('bodyshop_hold_events').select('id,repair_card_id,reason_code,started_at,ended_at')
          .or(`ended_at.is.null,ended_at.gte.${fromStart}`).order('id').range(a, b))
    }, true),
    run('Parts requests', async () => {
      ex.partsRequests = await pageAll<PartsRequest>((a, b) =>
        supabase.from('bodyshop_parts_requests').select('*')
          .or(`status.eq.ordered,ordered_at.gte.${fromStart}`).order('id').range(a, b))
    }, true),
    run('Attendance', async () => {
      ex.attendance = await pageAll<AttendanceRow>((a, b) =>
        supabase.from('bodyshop_daily_attendance').select('*')
          .gte('attendance_date', from < reportingDate ? from : reportingDate).lte('attendance_date', reportingDate).order('id').range(a, b))
    }, true),
    run('Billing targets', async () => {
      const { data, error } = await supabase.from('bodyshop_billing_targets').select('*').eq('target_month', month)
      if (error) throw new Error(error.message)
      ex.billingTargets = (data ?? []) as BillingTarget[]
    }, true),
    run('Floor capacity', async () => {
      const { data, error } = await supabase.from('bodyshop_floor_capacity').select('*')
      if (error) throw new Error(error.message)
      ex.floorCapacity = (data ?? []) as FloorCapacity[]
    }, true),
    run('TAT targets', async () => {
      const { data, error } = await supabase.from('bodyshop_stage_tat_targets').select('stage_key,label,target_hours,sort_order').order('sort_order')
      if (error) throw new Error(error.message)
      ex.tatTargets = (data ?? []) as StageTatTarget[]
    }, true),
    run('Invoice split', async () => {
      ex.settlementSplit = await pageAll<SettlementSplitRow>((a, b) =>
        supabase.from('bodyshop_settlements')
          .select('repair_card_id,invoice_number,invoice_date,invoice_amount,invoice_labour_amount,invoice_spares_amount')
          .gte('invoice_date', from).lte('invoice_date', to).order('repair_card_id').range(a, b))
    }),
    run('CRM invoices', async () => {
      ex.crmInvoices = await pageAll<CrmInvoiceRow>((a, b) =>
        supabase.from('psf_revenue_dms')
          .select('invoice_number,invoice_date,final_labour_amount,final_spares_amount,total_invoice_amount')
          .gte('invoice_date', from).lte('invoice_date', to)
          .is('invoice_cancellation_date', null)
          .order('id').range(a, b))
    }),
    run('Floor work', async () => {
      if (opts.prefetchedAssignmentWork) {
        ex.assignmentWork = opts.prefetchedAssignmentWork
        return
      }
      ex.assignmentWork = await pageAll<AssignmentWorkRow>((a, b) =>
        supabase.from('bodyshop_assignments').select(assignmentCols)
          .or(`is_active.eq.true,updated_at.gte.${lookbackStart}`).order('id').range(a, b))
    }),
    run('Complaints', async () => {
      ex.complaints = await pageAll<ComplaintRow>((a, b) =>
        supabase.from('complaint_tickets')
          .select('id,reception_entry_id,jc_number,reg_number,status,created_at,resolved_at,csat_rating')
          .gte('created_at', lookbackStart).order('id').range(a, b))
    }),
    run('Feedback', async () => {
      ex.feedback = await pageAll<FeedbackRow>((a, b) =>
        supabase.from('post_feedback_bot_data').select('id,created_at,vehicle_registration_number,rating')
          .gte('created_at', fromStart).lte('created_at', toEnd).order('id').range(a, b))
    }),
    run('Employees', async () => {
      const { data, error } = await supabase.from('employee_master')
        .select('employee_code,employee_name,role,department')
        .eq('is_active', true)
        .or('department.ilike.%body%,role.ilike.%dentor%,role.ilike.%denter%,role.ilike.%painter%,role.ilike.%rubbing%,role.ilike.%technician%')
      if (error) throw new Error(error.message)
      ex.employees = (data ?? []) as BodyshopEmployee[]
    }),
  ])

  ex.inputsAvailable = inputsOk
  if (ex.tatTargets.length === 0) ex.tatTargets = DEFAULT_TAT_TARGETS
  return ex
}

/* ---------------------------- writes ---------------------------- */

export async function listPartsRequestsForCard(repairCardId: number): Promise<PartsRequest[]> {
  const { data, error } = await supabase.from('bodyshop_parts_requests').select('*')
    .eq('repair_card_id', repairCardId).order('ordered_at', { ascending: false })
  if (error) throw new Error(error.message)
  return (data ?? []) as PartsRequest[]
}

export async function addPartsRequest(input: Omit<PartsRequest, 'id' | 'received_at' | 'status' | 'ordered_at'> & { ordered_at?: string }): Promise<void> {
  const { error } = await supabase.from('bodyshop_parts_requests').insert({
    ...input,
    status: input.source === 'stock' ? 'received' : 'ordered',
    received_at: input.source === 'stock' ? new Date().toISOString() : null,
  })
  if (error) throw new Error(error.message)
}

export async function updatePartsRequest(id: number, patch: Partial<PartsRequest>): Promise<void> {
  const { error } = await supabase.from('bodyshop_parts_requests').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw new Error(error.message)
}

export async function deletePartsRequest(id: number): Promise<void> {
  const { error } = await supabase.from('bodyshop_parts_requests').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

export async function listAttendanceForDate(date: string): Promise<AttendanceRow[]> {
  const { data, error } = await supabase.from('bodyshop_daily_attendance').select('*').eq('attendance_date', date)
  if (error) throw new Error(error.message)
  return (data ?? []) as AttendanceRow[]
}

export async function upsertAttendance(rows: AttendanceRow[]): Promise<void> {
  if (rows.length === 0) return
  const payload = rows.map(({ id: _id, ...r }) => ({ ...r, updated_at: new Date().toISOString() }))
  const { error } = await supabase.from('bodyshop_daily_attendance').upsert(payload, { onConflict: 'attendance_date,employee_code' })
  if (error) throw new Error(error.message)
}

export async function upsertBillingTarget(t: BillingTarget): Promise<void> {
  const { error } = await supabase.from('bodyshop_billing_targets')
    .upsert({ branch: t.branch, target_month: t.target_month, target_amount: t.target_amount, updated_at: new Date().toISOString() }, { onConflict: 'branch,target_month' })
  if (error) throw new Error(error.message)
}

export async function upsertFloorCapacity(rows: FloorCapacity[]): Promise<void> {
  const payload = rows.map((r) => ({ branch: r.branch, floor: r.floor, bays: r.bays, updated_at: new Date().toISOString() }))
  const { error } = await supabase.from('bodyshop_floor_capacity').upsert(payload, { onConflict: 'branch,floor' })
  if (error) throw new Error(error.message)
}

export async function upsertTatTargets(rows: StageTatTarget[]): Promise<void> {
  const payload = rows.map((r) => ({ ...r, updated_at: new Date().toISOString() }))
  const { error } = await supabase.from('bodyshop_stage_tat_targets').upsert(payload, { onConflict: 'stage_key' })
  if (error) throw new Error(error.message)
}

/* ------------------------------ Action desk ------------------------------ */

export type ActionTaskStatus = {
  task_key: string
  status: 'done' | 'snoozed'
  done_by_name: string | null
  done_at: string
}

export async function listActionTaskStatus(taskDate: string, branch: string): Promise<ActionTaskStatus[]> {
  const { data, error } = await supabase.from('bodyshop_action_task_status')
    .select('task_key,status,done_by_name,done_at').eq('task_date', taskDate).eq('branch', branch)
  if (error) throw new Error(error.message)
  return (data ?? []) as ActionTaskStatus[]
}

export async function setActionTaskStatus(input: { task_date: string; branch: string; task_key: string; status: 'done' | 'snoozed'; done_by_name: string | null }): Promise<void> {
  const { error } = await supabase.from('bodyshop_action_task_status')
    .upsert({ ...input, done_at: new Date().toISOString() }, { onConflict: 'task_date,branch,task_key' })
  if (error) throw new Error(error.message)
}

export async function clearActionTaskStatus(taskDate: string, branch: string, taskKey: string): Promise<void> {
  const { error } = await supabase.from('bodyshop_action_task_status')
    .delete().eq('task_date', taskDate).eq('branch', branch).eq('task_key', taskKey)
  if (error) throw new Error(error.message)
}

export type AiCoachResult = {
  summary?: string
  focus?: { area: string; why: string; target?: string }[]
  actions?: { title: string; owner: string; priority: 'now' | 'today' | 'week'; why: string; impact?: string }[]
  floor_manager_notes?: { floor: string; manager: string | null; note: string }[]
  answer?: string
}

export type AiBrief = {
  id: number
  created_at: string
  created_by_name: string | null
  question: string | null
  result: AiCoachResult
}

export async function latestAiBrief(branch: string): Promise<AiBrief | null> {
  const { data, error } = await supabase.from('bodyshop_ai_briefs')
    .select('id,created_at,created_by_name,question,result')
    .eq('branch', branch).is('question', null)
    .order('created_at', { ascending: false }).limit(1)
  if (error) throw new Error(error.message)
  return ((data ?? [])[0] as AiBrief) ?? null
}

export async function askAiCoach(input: { snapshot: unknown; question?: string; branch: string; period_from?: string; period_to?: string }): Promise<{ result: AiCoachResult; brief: { id: number; created_at: string; created_by_name: string | null } | null }> {
  const { data, error } = await supabase.functions.invoke('bodyshop-ai-coach', { body: input })
  if (error) {
    let msg = error.message
    try {
      const ctx = (error as { context?: Response }).context
      if (ctx && typeof ctx.json === 'function') msg = (await ctx.json())?.error ?? msg
    } catch { /* keep message */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(String(data.error))
  return data as { result: AiCoachResult; brief: { id: number; created_at: string; created_by_name: string | null } | null }
}
