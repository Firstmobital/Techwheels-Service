// Bodyshop Floor v2 (DBL-0210): reads for the floor board. All floor rules live in the database
// (bodyshop_floor_status_of); the web only draws what bodyshop_floor_board() returns.
import { supabase } from '../supabase'
import { getReceptionEntriesByIds } from './reception'
import { isStepsNotInstalledError } from './bodyshopSteps'
import { floorLimitsFrom, type FloorBoardRow, type FloorJob, type FloorLimits, type FloorStatus } from '../bodyshopFloor/board'
import { markJobDoneUpdate } from '../bodyshopFloor/car'
import { getCachedUserResponse } from '../session'
import { DEFAULT_CALENDAR, type WorkCalendar } from '../bodyshopSteps/clock'
import { floorLoadFrom, type FloorLoadSettings } from '../bodyshopFloor/team'
import { BODYSHOP_FLOOR_EMPLOYEE_MASTER_OR_FILTER } from '../bodyshopFloorEmployeePicker'
import { resolveBodyshopAssignmentDealerCode } from '../bodyshopAssignmentDealerCode'

export type FloorBoardData = {
  rows: FloorBoardRow[]
  models: Map<number, string>
  limits: FloorLimits
  dueSoonPct: number
  calendar: WorkCalendar
  /** Team load thresholds (bodyshop_step_config.floor_load). */
  load: FloorLoadSettings
}

/** The floor board, or null when the Floor v2 database update is not installed yet. */
export async function getFloorBoard(): Promise<FloorBoardData | null> {
  const [{ data, error }, cfgRes] = await Promise.all([
    supabase.rpc('bodyshop_floor_board'),
    supabase.from('bodyshop_step_config').select('*').eq('id', 1).maybeSingle(),
  ])
  if (error) {
    if (isStepsNotInstalledError(error)) return null
    throw new Error(error.message || 'Could not load the floor board.')
  }
  const rows = ((data ?? []) as FloorBoardRow[]).filter((r) => r && r.status)
  const cfg = (cfgRes.data ?? null) as Record<string, unknown> | null

  const models = new Map<number, string>()
  const entryIds = rows.map((r) => Number(r.reception_entry_id)).filter((n) => Number.isFinite(n) && n > 0)
  if (entryIds.length) {
    const res = await getReceptionEntriesByIds(entryIds)
    if (!res.error) {
      const byEntry = new Map((res.data ?? []).map((e) => [Number(e.id), e.model ?? '']))
      for (const r of rows) {
        const m = byEntry.get(Number(r.reception_entry_id))
        if (m) models.set(r.repair_card_id, m)
      }
    }
  }

  return { rows, models, ...configToSettings(cfg), load: floorLoadFrom(cfg?.floor_load) }
}

function configToSettings(cfg: Record<string, unknown> | null): Pick<FloorBoardData, 'limits' | 'dueSoonPct' | 'calendar'> {
  return {
    limits: floorLimitsFrom(cfg?.floor_limits),
    dueSoonPct: typeof cfg?.due_soon_pct === 'number' ? cfg.due_soon_pct : 75,
    calendar: cfg
      ? {
          openMinute: Number(cfg.open_minute ?? DEFAULT_CALENDAR.openMinute),
          closeMinute: Number(cfg.close_minute ?? DEFAULT_CALENDAR.closeMinute),
          workDays: Array.isArray(cfg.work_days) ? (cfg.work_days as number[]) : DEFAULT_CALENDAR.workDays,
          utcOffsetMinutes: 330,
          workingHoursOnly: cfg.working_hours_only !== false,
        }
      : DEFAULT_CALENDAR,
  }
}

// ── Car on the floor (phase 3) ─────────────────────────────────────────────────

export type FloorCarCard = {
  id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  customer_group: string | null
  payment_type: string | null
  sa_name: string | null
  sa_employee_code: string | null
  branch: string | null
  bodyshop_floor: string | null
  panel_count: number | null
  step: number | null
  overall_status: string | null
  qc_status: string | null
  reception_entry_id: number | null
}

export type FloorHistoryRow = { at: string; what: string; job_key: string | null; source: string; actor_code: string | null; actor_name: string | null }

export type FloorCarData = {
  card: FloorCarCard
  status: FloorStatus
  history: FloorHistoryRow[]
  model: string | null
  dealerCode: string
  limits: FloorLimits
  dueSoonPct: number
  calendar: WorkCalendar
}

const CAR_COLUMNS = 'id, reg_number, job_card_no, customer_name, customer_group, payment_type, sa_name, sa_employee_code, branch, bodyshop_floor, panel_count, step, overall_status, qc_status, reception_entry_id'

/** One car's floor screen. null = Floor v2 not installed; throws when the card can't be read. */
export async function getFloorCar(cardId: number): Promise<FloorCarData | null> {
  // The reception entry (model, dealer) starts as soon as the card arrives, alongside the other calls.
  // Wrapped once: awaiting a query builder twice would send it twice.
  const cardP = Promise.resolve(supabase.from('bodyshop_repair_cards').select(CAR_COLUMNS).eq('id', cardId).maybeSingle())
  const entryP = cardP.then((res) => {
    const id = Number((res.data as FloorCarCard | null)?.reception_entry_id ?? 0)
    return id > 0 ? getReceptionEntriesByIds([id]) : null
  })
  const [statusRes, cardRes, histRes, cfgRes, entryRes] = await Promise.all([
    supabase.rpc('bodyshop_floor_status', { p_card_id: cardId }),
    cardP,
    supabase.rpc('bodyshop_floor_history_for', { p_card_id: cardId }),
    supabase.from('bodyshop_step_config').select('*').eq('id', 1).maybeSingle(),
    entryP.catch(() => null),
  ])
  if (statusRes.error) {
    if (isStepsNotInstalledError(statusRes.error)) return null
    throw new Error(statusRes.error.message || 'Could not load this car.')
  }
  if (cardRes.error) throw new Error(cardRes.error.message || 'Could not load this car.')
  const card = cardRes.data as FloorCarCard | null
  const status = statusRes.data as FloorStatus | null
  if (!card || !status) throw new Error('This car was not found, or you cannot see it.')

  const e = entryRes && !entryRes.error ? entryRes.data?.[0] : null
  const model: string | null = e?.model ?? null
  const dealerFromEntry: string | null = e?.dealer_code ?? null
  return {
    card,
    status,
    history: histRes.error ? [] : ((histRes.data ?? []) as FloorHistoryRow[]),
    model,
    dealerCode: resolveBodyshopAssignmentDealerCode({ dealer_code: dealerFromEntry, sa_employee_code: card.sa_employee_code, branch: card.branch }),
    ...configToSettings((cfgRes.data ?? null) as Record<string, unknown> | null),
  }
}

export type FloorEmployee = { employee_code: string; employee_name: string; department: string | null; role: string | null; location: string | null }

let employeesCache: { at: number; p: Promise<FloorEmployee[]> } | null = null
const EMPLOYEES_TTL_MS = 10 * 60_000

/** Active bodyshop floor staff (same list as the classic floor page). Kept for 10 minutes, so opening the next car is instant. */
export function listFloorEmployees(): Promise<FloorEmployee[]> {
  if (employeesCache && Date.now() - employeesCache.at < EMPLOYEES_TTL_MS) return employeesCache.p
  const p = fetchFloorEmployees()
  employeesCache = { at: Date.now(), p }
  p.catch(() => { if (employeesCache?.p === p) employeesCache = null })
  return p
}

async function fetchFloorEmployees(): Promise<FloorEmployee[]> {
  const { data, error } = await supabase
    .from('employee_master')
    .select('employee_code, employee_name, department, role, location')
    .eq('is_active', true)
    .or(BODYSHOP_FLOOR_EMPLOYEE_MASTER_OR_FILTER)
    .order('employee_name')
    .limit(1000)
  if (error) throw new Error(error.message || 'Could not load the floor staff.')
  return ((data ?? []) as FloorEmployee[]).filter((e) => e.employee_code)
}

export type FloorActionResult = { ok: true } | { ok: false; error: string }

async function action(fn: string, args: Record<string, unknown>): Promise<FloorActionResult> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) return { ok: false, error: error.message || 'Could not save.' }
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  return r.ok ? { ok: true } : { ok: false, error: r.error || 'Could not save.' }
}

/** Assign a person, or "not needed" with a reason (employeeCode null). For a helper, null removes the helper. */
export function floorAssign(cardId: number, job: string, slot: 'worker' | 'helper', employeeCode: string | null,
  notNeededReason: string | null, dealerCode: string | null): Promise<FloorActionResult> {
  return action('bodyshop_floor_assign', {
    p_card_id: cardId, p_job: job, p_slot: slot, p_employee_code: employeeCode,
    p_not_needed_reason: notNeededReason, p_dealer_code: dealerCode,
  })
}
export const floorSetDamageSize = (cardId: number, size: string) => action('bodyshop_floor_set_damage_size', { p_card_id: cardId, p_size: size })
/** DBL-0228: most active floor cars at once, per job (DENTOR, PAINTER, ...) and per person (employee code). */
export type FloorWorkLimits = { canEdit: boolean; roles: Record<string, number>; people: Record<string, number> }
export async function getFloorWorkLimits(): Promise<FloorWorkLimits> {
  const { data, error } = await supabase.rpc('bodyshop_floor_work_limits_get')
  if (error) throw new Error(error.message || 'Could not load the car limits.')
  const r = (data ?? {}) as { can_edit?: boolean; roles?: Record<string, number>; people?: Record<string, number> }
  return { canEdit: r.can_edit === true, roles: r.roles ?? {}, people: r.people ?? {} }
}
/** Set (1–20) or clear (null) one limit. Manager only; the database checks again. */
export const setFloorWorkLimit = (scope: 'role' | 'person', key: string, max: number | null) =>
  action('bodyshop_floor_set_work_limit', { p_scope: scope, p_key: key, p_max: max })

/** DBL-0230: one more worker (or helper) on a job, e.g. a second dentor. Pay for the role is split between them. */
export const floorAddExtra = (cardId: number, job: string, slot: 'worker' | 'helper', code: string, dealerCode: string | null) =>
  action('bodyshop_floor_add_extra', { p_card_id: cardId, p_job: job, p_slot: slot, p_employee_code: code, p_dealer_code: dealerCode })
export const floorRemoveExtra = (cardId: number, job: string, slot: 'worker' | 'helper', code: string, dealerCode: string | null) =>
  action('bodyshop_floor_remove_extra', { p_card_id: cardId, p_job: job, p_slot: slot, p_employee_code: code, p_dealer_code: dealerCode })

export const floorSetFloor = (cardId: number, floor: 'Floor 2' | 'Floor 3') => action('bodyshop_floor_set_floor', { p_card_id: cardId, p_floor: floor })
export const floorSetHold = (cardId: number, reason: string, note: string | null) =>
  action('bodyshop_floor_set_hold', { p_card_id: cardId, p_reason_code: reason, p_note: note })
export const floorClearHold = (cardId: number) => action('bodyshop_floor_clear_hold', { p_card_id: cardId })
export const floorReportExtraDamage = (cardId: number, note: string) => action('bodyshop_floor_report_extra_damage', { p_card_id: cardId, p_note: note })
export const floorQc = (cardId: number, pass: boolean, defect: string | null, backTo: string | null, note: string | null) =>
  action('bodyshop_floor_qc', { p_card_id: cardId, p_pass: pass, p_defect: defect, p_back_to: backTo, p_note: note })
export const floorExceptionDone = (cardId: number, reason: string) => action('bodyshop_floor_exception_done', { p_card_id: cardId, p_reason: reason })

/** Manager only (DBL-0210): floor time limits and Team load thresholds. Either may be null to keep it. */
export const floorUpdateSettings = (limits: FloorLimits | null, load: FloorLoadSettings | null) =>
  action('bodyshop_update_floor_settings', { p_floor_limits: limits, p_floor_load: load })

export type FloorExceptionRow = {
  at: string
  repair_card_id: number
  reg_number: string | null
  job_card_no: string | null
  reason: string | null
  by_code: string | null
  by_name: string | null
}

/**
 * Manager exceptions (job marked done without the person or photos) in a period (DBL-0211).
 * null when the floor alerts update isn't installed, so the section can hide itself.
 */
export async function listFloorExceptions(fromIso: string, toIso: string): Promise<FloorExceptionRow[] | null> {
  const { data, error } = await supabase.rpc('bodyshop_floor_exceptions', { p_from: fromIso, p_to: toIso })
  if (error) {
    if (isStepsNotInstalledError(error)) return null
    throw new Error(error.message || 'Could not load floor exceptions.')
  }
  return (data ?? []) as FloorExceptionRow[]
}

/**
 * Incharge "Mark done" on the car screen: the job's worker and helper are marked done on the active
 * assignment row, the same write the classic floor page makes (row security decides who may). The
 * database job-order rule refuses it when an earlier job is still open; floor history records it as Edited.
 */
export async function floorMarkJobDone(assignmentId: number, job: FloorJob): Promise<FloorActionResult> {
  const { data: { user } } = await getCachedUserResponse()
  const update = markJobDoneUpdate(job, user?.email ?? null, new Date().toISOString())
  if (Object.keys(update).length === 0) return { ok: false, error: 'Nobody on this job is left to mark done.' }
  const { data, error } = await supabase.from('bodyshop_assignments').update(update).eq('id', assignmentId).select('id')
  if (error) return { ok: false, error: error.message || 'Could not save.' }
  if (!data || data.length === 0) return { ok: false, error: 'You can’t change this car’s floor work.' }
  return { ok: true }
}
