/**
 * Bodyshop Floor v2 in the app: floor board and one car on the floor (incharge).
 * Same database functions as the web floor board (src/lib/api/bodyshopFloor.ts); every rule,
 * right and job-order check is in the database.
 */
import { supabase } from '../supabase'
import { isFloorV2NotInstalled } from './bodyshopFloorTeam'
import { markJobDoneUpdate, type FloorBoardRow, type FloorJob, type FloorStatus, type ReinspectionCar } from '../bodyshopFloor/floorBoardApp'
import { countByStage, type FloorStageKey } from '../bodyshopFloor/floorStageModules'
import { carMatchesBodyshopFloorInchargeScope, loadBodyshopFloorInchargeScope } from '../bodyshopFloorInchargeScope'

export { isFloorV2NotInstalled }

export type FloorActionResult = { ok: true } | { ok: false; error: string }

/** Every car on the floor; null when Floor v2 is not installed. */
export async function fetchFloorBoard(): Promise<FloorBoardRow[] | null> {
  const { data, error } = await supabase.rpc('bodyshop_floor_board')
  if (error) {
    if (isFloorV2NotInstalled(error)) return null
    throw new Error(error.message || 'Could not load the floor board.')
  }
  return ((data ?? []) as FloorBoardRow[]).filter((r) => r && r.status)
}

export type FloorCarCard = {
  id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  payment_type: string | null
  sa_name: string | null
  bodyshop_floor: string | null
  promised_delivery_at: string | null
  step: number | null
  overall_status: string | null
}

export type FloorHistoryRow = { at: string; what: string; job_key: string | null; source: string; actor_code: string | null; actor_name: string | null }

export type FloorCarData = { card: FloorCarCard; status: FloorStatus; history: FloorHistoryRow[] }

export async function fetchFloorCar(cardId: number): Promise<FloorCarData> {
  const [statusRes, cardRes, histRes] = await Promise.all([
    supabase.rpc('bodyshop_floor_status', { p_card_id: cardId }),
    supabase.from('bodyshop_repair_cards')
      .select('id, reg_number, job_card_no, customer_name, payment_type, sa_name, bodyshop_floor, promised_delivery_at, step, overall_status')
      .eq('id', cardId).maybeSingle(),
    supabase.rpc('bodyshop_floor_history_for', { p_card_id: cardId }),
  ])
  if (statusRes.error) throw new Error(statusRes.error.message || 'Could not load this car.')
  if (cardRes.error) throw new Error(cardRes.error.message || 'Could not load this car.')
  const status = statusRes.data as FloorStatus | null
  const card = cardRes.data as FloorCarCard | null
  if (!status || !card) throw new Error('This car was not found, or you cannot see it.')
  return { card, status, history: histRes.error ? [] : ((histRes.data ?? []) as FloorHistoryRow[]) }
}

async function action(fn: string, args: Record<string, unknown>): Promise<FloorActionResult> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) return { ok: false, error: error.message || 'Could not save.' }
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  return r.ok ? { ok: true } : { ok: false, error: r.error || 'Could not save.' }
}

export const floorQc = (cardId: number, pass: boolean, defect: string | null, backTo: string | null, note: string | null) =>
  action('bodyshop_floor_qc', { p_card_id: cardId, p_pass: pass, p_defect: defect, p_back_to: backTo, p_note: note })
/** DBL-0304: put the signed-in person's name in "5. EDP (estimate update)" (the database checks the rights). */
export const floorEnterEdpName = (cardId: number, employeeCode: string) =>
  action('bodyshop_floor_assign', { p_card_id: cardId, p_job: 'edp', p_slot: 'worker', p_employee_code: employeeCode, p_not_needed_reason: null, p_dealer_code: null })
export const floorSetHold = (cardId: number, reason: string, note: string | null) =>
  action('bodyshop_floor_set_hold', { p_card_id: cardId, p_reason_code: reason, p_note: note })
export const floorClearHold = (cardId: number) => action('bodyshop_floor_clear_hold', { p_card_id: cardId })
export const floorReportExtraDamage = (cardId: number, note: string) =>
  action('bodyshop_floor_report_extra_damage', { p_card_id: cardId, p_note: note })

/** Incharge "Mark done" (same write as the web): row security and the job-order rule decide. */
export async function floorMarkJobDone(assignmentId: number, job: FloorJob): Promise<FloorActionResult> {
  const { data: auth } = await supabase.auth.getUser()
  const update = markJobDoneUpdate(job, auth.user?.email ?? null, new Date().toISOString())
  if (Object.keys(update).length === 0) return { ok: false, error: 'Nobody on this job is left to mark done.' }
  const { data, error } = await supabase.from('bodyshop_assignments').update(update).eq('id', assignmentId).select('id')
  if (error) return { ok: false, error: error.message || 'Could not save.' }
  if (!data || data.length === 0) return { ok: false, error: 'You can’t change this car’s floor work.' }
  return { ok: true }
}

/**
 * Cars at step 6 (re-inspection), for the "Ready for re-inspection" floor list: the floor incharge opens one,
 * records the re-inspection and moves it to step 7 (invoice). The database checks who may act (step 6 owners).
 */
export async function fetchReinspectionQueue(): Promise<ReinspectionCar[]> {
  const { data, error } = await supabase
    .from('bodyshop_repair_cards')
    .select('id, reg_number, job_card_no, customer_name, bodyshop_floor, reinspection_status, reinspection_by, reinspection_at, updated_at')
    .eq('overall_status', 'active')
    .eq('step', 6)
    .order('updated_at', { ascending: true })
    .limit(200)
  if (error) throw new Error(error.message || 'Could not load the re-inspection list.')
  return (data ?? []) as ReinspectionCar[]
}

/** Employee code of the signed-in user (for "your job" on the floor stage lists); null when not linked. */
export async function fetchMyEmployeeCode(): Promise<string | null> {
  const { data, error } = await supabase.rpc('my_employee_code')
  if (error) return null
  return String(data ?? '').trim().toUpperCase() || null
}

/**
 * Cars at each floor stage, for the yellow counts on the home page's floor tiles.
 * Same cars as the stage lists: an incharge locked to one floor counts only that floor. Null when unavailable.
 */
export async function countFloorStages(): Promise<Partial<Record<FloorStageKey, number>> | null> {
  const [rows, scope] = await Promise.all([fetchFloorBoard(), loadBodyshopFloorInchargeScope().catch(() => null)])
  if (!rows) return null
  const mine = scope ? rows.filter((r) => carMatchesBodyshopFloorInchargeScope(r.bodyshop_floor, r.status.incharge?.code, scope)) : rows
  return countByStage(mine)
}
