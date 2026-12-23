// src/lib/api/bodyshopSteps.ts
// Repair Tracker 9 steps: thin wrappers over the RPCs in
// supabase/migrations/20261219100000_bodyshop_steps_v1_schema.sql.
// Card RPCs run as the signed-in user, so normal card visibility rules apply.

import { supabase } from '../supabase'
import type { CustomerGroup, HoldReason, PaymentType, StepNo, StepStatus } from '../bodyshopSteps'
import { legacyCustomerType } from '../bodyshopSteps'

export type StepMissingItem = { key: string; label: string; hint: string }

export type StepChecklistItem = StepMissingItem & {
  auto: boolean
  done: boolean
  value: string | null
  file_url: string | null
  done_by: string | null
  done_at: string | null
}

export type StepChecklist = { repair_card_id: number; step: StepNo; items: StepChecklistItem[] }

export type StepRpcResult = {
  ok: boolean
  error?: string
  missing?: StepMissingItem[]
  step?: number
  from_step?: number
  unchanged?: boolean
  already_clear?: boolean
}

export type StepTimingRow = {
  step: StepNo
  limit_minutes: number
  used_minutes: number
  held_minutes: number
  on_hold: boolean
  status: StepStatus | null
  due_at: string | null
  day_minutes: number
}

export type StepSettingsRow = {
  step: StepNo
  label: string
  owner_label: string
  owner_roles: string[]
  limit_minutes: number
  applies_to: PaymentType[]
  waiting_on_insurer: boolean
  required_items: { key: string; label: string; hint?: string; applies_to?: PaymentType[] }[]
  updated_by: string | null
  updated_at: string
}

export type StepConfigRow = {
  id: 1
  timezone: string
  open_minute: number
  close_minute: number
  work_days: number[]
  working_hours_only: boolean
  due_soon_pct: number
  pause_on_hold: boolean
  gates_enforced: boolean
  owner_check: boolean
  advisor_move_back: boolean
  promised_change_needs_reason: boolean
  alerts_app: boolean
  alerts_whatsapp: boolean
  alert_repeat_minutes: number
  alert_recipients: string
  min_receive_photos: number
  /** Phase 5 settings read by the phase 7 automation; absent until the update is applied. */
  customer_messages?: CustomerMessageSettings
  do_email?: DoEmailSettings
  morning_summary?: MorningSummarySettings
  updated_by: string | null
  updated_at: string
}

export type CustomerMessageSettings = {
  received: boolean
  estimate: boolean
  approved: boolean
  work_started: boolean
  promised_changed: boolean
  ready: boolean
  // DBL-0263: a message at every step (missing on an older database → treated as on)
  estimate_started?: boolean
  insurer_informed?: boolean
  survey?: boolean
  /** DBL-0269: step 6 re-inspection message (insurance) */
  reinspection?: boolean
  invoice_started?: boolean
  invoice_done?: boolean
  do_received?: boolean
  delivered?: boolean
}
export type DoEmailSettings = { mailbox: string | null; attach_by_claim: boolean; read_amount: boolean; unmatched_to_problems: boolean }
export type MorningSummarySettings = { enabled: boolean; send_at: string; send_to: string }

export type StepConfigPatch = Partial<
  Omit<StepConfigRow, 'id' | 'timezone' | 'updated_by' | 'updated_at' | 'customer_messages' | 'do_email' | 'morning_summary'>
> & {
  customer_messages?: Partial<CustomerMessageSettings>
  do_email?: Partial<DoEmailSettings>
  morning_summary?: Partial<MorningSummarySettings>
}

export type SettingsLogRow = {
  id: number
  table_name: string
  row_key: string
  old_value: Record<string, unknown> | null
  new_value: Record<string, unknown> | null
  changed_by: string | null
  changed_at: string
}

export type ManagerControl = {
  ok: boolean
  error?: string
  kpis: {
    delivered: number
    avg_days_in_out: number | null
    promised_known: number
    promised_missed: number
    steps_finished: number
    steps_on_time_pct: number | null
    qc_fail_cards: number
    qc_top_reason: string | null
    short_total: number
    short_top_reason: string | null
  }
  by_step: {
    step: number
    label: string
    owner: string
    limit_minutes: number
    cars_now: number
    overdue_now: number
    finished: number
    avg_minutes: number | null
    on_time_pct: number | null
  }[]
  advisors: {
    name: string
    active: number
    overdue: number
    in_to_estimate_minutes: number | null
    told_pct: number | null
    data_problems: number
  }[]
  floor: { name: string; code: string | null; role: string; jobs_now: number; done_in_period: number; qc_fails: number }[]
  holds: { reason: string; cars: number; longest_minutes: number | null }[]
  overdue: {
    repair_card_id: number
    reg_number: string | null
    job_card_no: string | null
    sa_name: string | null
    step: number
    hold_reason: string | null
    over_minutes: number
    alerts: number
  }[]
  surveyors: {
    name: string
    phone: string | null
    cars: number
    in_to_survey_days: number | null
    invoice_to_do_days: number | null
    short_pct: number | null
  }[]
}

export type StepMoveRow = {
  id: number
  repair_card_id: number
  from_step: number | null
  to_step: number
  direction: 'forward' | 'back' | 'initial'
  reason: string | null
  source: 'app' | 'web' | 'automation' | 'system' | 'migration'
  actor: string | null
  created_at: string
}

export type DataProblemRow = {
  category: string
  category_label: string
  fixed_by: string
  /** null for "DO email not matched" (no car to open) */
  repair_card_id: number | null
  job_card_no: string | null
  reg_number: string | null
  customer_name: string | null
  sa_name: string | null
  detail: string | null
}

function rpcError(e: { message?: string } | null): never {
  throw new Error(e?.message ?? 'Request failed')
}

export async function getStepChecklist(cardId: number, step?: number): Promise<StepChecklist> {
  const { data, error } = await supabase.rpc('bodyshop_step_checklist', { p_card_id: cardId, p_step: step ?? null })
  if (error) rpcError(error)
  return data as StepChecklist
}

export async function getStepMissing(cardId: number, step?: number): Promise<StepMissingItem[]> {
  const { data, error } = await supabase.rpc('bodyshop_step_missing', { p_card_id: cardId, p_step: step ?? null })
  if (error) rpcError(error)
  return (data ?? []) as StepMissingItem[]
}

export async function getStepTiming(cardId: number): Promise<StepTimingRow | null> {
  const { data, error } = await supabase.rpc('bodyshop_step_timing', { p_card_id: cardId })
  if (error) rpcError(error)
  const rows = (data ?? []) as StepTimingRow[]
  return rows[0] ?? null
}

export async function moveStep(cardId: number, direction: 'forward' | 'back', reason?: string, source: 'web' | 'app' = 'web'): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_move_step', {
    p_card_id: cardId,
    p_direction: direction,
    p_reason: reason ?? null,
    p_source: source,
  })
  if (error) rpcError(error)
  return data as StepRpcResult
}

/** Admin only (DBL-0268): send the car back to any earlier step it uses. The database checks again. */
export async function adminSendBack(cardId: number, toStep: number, reason: string): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_admin_send_back', { p_card_id: cardId, p_to_step: toStep, p_reason: reason })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function tickStepItem(cardId: number, step: number, itemKey: string, done: boolean, value?: string, fileUrl?: string): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_step_tick_item', {
    p_card_id: cardId,
    p_step: step,
    p_item_key: itemKey,
    p_done: done,
    p_value: value ?? null,
    p_file_url: fileUrl ?? null,
  })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function setHold(cardId: number, reason: HoldReason, note?: string): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_set_hold', { p_card_id: cardId, p_reason_code: reason, p_note: note ?? null })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function clearHold(cardId: number): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_clear_hold', { p_card_id: cardId })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function changePromisedDelivery(cardId: number, newAtIso: string, reason?: string): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_change_promised_delivery', {
    p_card_id: cardId,
    p_new_at: newAtIso,
    p_reason: reason ?? null,
  })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function setCustomerToldShare(cardId: number, amount: number): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_set_customer_told_share', { p_card_id: cardId, p_amount: amount })
  if (error) rpcError(error)
  return data as StepRpcResult
}

/** Writes the split fields AND legacy customer_type, so old screens and stage rules see the change. */
export async function setPaymentTypeAndGroup(cardId: number, paymentType: PaymentType | null, customerGroup: CustomerGroup | null): Promise<void> {
  const { error } = await supabase
    .from('bodyshop_repair_cards')
    .update({
      payment_type: paymentType,
      customer_group: customerGroup,
      customer_type: legacyCustomerType(paymentType, customerGroup),
    })
    .eq('id', cardId)
  if (error) rpcError(error)
}

export async function listStepMoves(cardId: number): Promise<StepMoveRow[]> {
  const { data, error } = await supabase
    .from('bodyshop_step_moves')
    .select('*')
    .eq('repair_card_id', cardId)
    .order('created_at', { ascending: false })
  if (error) rpcError(error)
  return (data ?? []) as StepMoveRow[]
}

export async function listStepSettings(): Promise<{ settings: StepSettingsRow[]; config: StepConfigRow | null }> {
  const [s, c] = await Promise.all([
    supabase.from('bodyshop_step_settings').select('*').order('step'),
    supabase.from('bodyshop_step_config').select('*').eq('id', 1).maybeSingle(),
  ])
  if (s.error) rpcError(s.error)
  if (c.error) rpcError(c.error)
  return { settings: (s.data ?? []) as StepSettingsRow[], config: (c.data ?? null) as StepConfigRow | null }
}

export async function updateStepSettings(
  step: number,
  patch: { limitMinutes?: number; appliesTo?: PaymentType[]; requiredItems?: StepSettingsRow['required_items']; ownerRoles?: string[] },
): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_update_step_settings', {
    p_step: step,
    p_limit_minutes: patch.limitMinutes ?? null,
    p_applies_to: patch.appliesTo ?? null,
    p_required_items: patch.requiredItems ?? null,
    p_owner_roles: patch.ownerRoles ?? null,
  })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function updateStepConfig(patch: StepConfigPatch): Promise<StepRpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_update_step_config', { p_patch: patch })
  if (error) rpcError(error)
  return data as StepRpcResult
}

export async function listDataProblems(branch?: string | null): Promise<DataProblemRow[]> {
  const { data, error } = await supabase.rpc('bodyshop_step_data_problems', { p_branch: branch ?? null })
  if (error) rpcError(error)
  return (data ?? []) as DataProblemRow[]
}

export type StepBoardRow = {
  repair_card_id: number
  step: StepNo
  missing: StepMissingItem[]
  limit_minutes: number | null
  used_minutes: number | null
  held_minutes: number | null
  status: StepStatus | null
  due_at: string | null
}

/** True when the error means the 9-step migration is not applied yet (function or table missing). */
export function isStepsNotInstalledError(e: { code?: string; message?: string } | null | undefined): boolean {
  const code = String(e?.code ?? '')
  const msg = String(e?.message ?? '')
  return code === 'PGRST202' || code === '42883' || code === 'PGRST205' || code === '42P01'
    || /could not find the function|does not exist|schema cache/i.test(msg)
}

/**
 * Step, missing items and timing for many cards. Returns null when the migration is not applied,
 * so the board can fall back to the old stage.
 */
export async function getStepBoard(cardIds: number[]): Promise<Map<number, StepBoardRow> | null> {
  const out = new Map<number, StepBoardRow>()
  const CHUNK = 500
  for (let i = 0; i < cardIds.length; i += CHUNK) {
    const { data, error } = await supabase.rpc('bodyshop_step_board', { p_card_ids: cardIds.slice(i, i + CHUNK) })
    if (error) {
      if (isStepsNotInstalledError(error)) return null
      rpcError(error)
    }
    for (const row of (data ?? []) as StepBoardRow[]) out.set(row.repair_card_id, row)
  }
  return out
}

/** Distinct cards with a data problem; null when the migration is not applied. */
export async function countDataProblemCards(branch?: string | null): Promise<number | null> {
  const { data, error } = await supabase.rpc('bodyshop_step_data_problems', { p_branch: branch ?? null })
  if (error) {
    if (isStepsNotInstalledError(error)) return null
    rpcError(error)
  }
  return new Set(((data ?? []) as DataProblemRow[]).filter((r) => r.repair_card_id != null).map((r) => r.repair_card_id)).size
}

/** Step settings, or null when the migration is not applied. */
export async function listStepSettingsSafe(): Promise<{ settings: StepSettingsRow[]; config: StepConfigRow | null } | null> {
  try {
    return await listStepSettings()
  } catch (e) {
    if (isStepsNotInstalledError(e as { message?: string })) return null
    throw e
  }
}

export async function countDeliveredSince(sinceIso: string, branch?: string | null): Promise<number> {
  let q = supabase
    .from('bodyshop_repair_cards')
    .select('id', { count: 'exact', head: true })
    .eq('overall_status', 'delivered')
    .gte('delivered_at', sinceIso)
    // bulk closes by a migration (old stale cards, DBL-0257/0259 backlog) were not delivered this month
    .is('closed_by_migration_at', null)
  if (branch) q = q.eq('branch', branch)
  const { count, error } = await q
  if (error) rpcError(error)
  return count ?? 0
}

/** Manager control figures for a period (manager only). */
export async function getManagerControl(fromIso: string, toIso: string, branch?: string | null): Promise<ManagerControl> {
  const { data, error } = await supabase.rpc('bodyshop_manager_control', { p_from: fromIso, p_to: toIso, p_branch: branch ?? null })
  if (error) rpcError(error)
  const r = data as ManagerControl
  if (!r?.ok) throw new Error(r?.error ?? 'Could not load Manager control.')
  return r
}

/** Recent Settings changes, newest first. */
export async function listSettingsLog(limit = 30): Promise<SettingsLogRow[]> {
  const { data, error } = await supabase
    .from('bodyshop_step_settings_log')
    .select('*')
    .order('changed_at', { ascending: false })
    .limit(limit)
  if (error) rpcError(error)
  return (data ?? []) as SettingsLogRow[]
}
