// src/lib/api/bodyshopSteps.ts
// Repair Tracker 9 steps: thin wrappers over the RPCs in
// supabase/migrations/20261217100000_bodyshop_steps_v1_schema.sql.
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
  updated_by: string | null
  updated_at: string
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
  repair_card_id: number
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

export async function updateStepConfig(patch: Partial<Omit<StepConfigRow, 'id' | 'timezone' | 'updated_by' | 'updated_at'>>): Promise<StepRpcResult> {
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
  return new Set(((data ?? []) as DataProblemRow[]).map((r) => r.repair_card_id)).size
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
  if (branch) q = q.eq('branch', branch)
  const { count, error } = await q
  if (error) rpcError(error)
  return count ?? 0
}
