/**
 * Bodyshop Floor v2 — app calls for the incharge's "Waiting for a team" list.
 * Server side: supabase/migrations/20261220100000_bodyshop_floor_v2.sql (bodyshop_floor_board,
 * bodyshop_floor_assign, bodyshop_floor_set_damage_size). Rights, job order and "not needed" reasons
 * are checked in the database; this file only asks.
 */
import { supabase } from '../supabase'
import { parseBodyshopFloorRoles } from '../businessRoles'
import { BODYSHOP_FLOOR_EMPLOYEE_MASTER_OR_FILTER } from '../bodyshopFloorEmployeePicker'
import { resolveBodyshopAssignmentDealerCode } from '../bodyshopAssignmentDealerCode'
import type { FloorBoardRow, TeamChange, TeamEmployee } from '../bodyshopFloor/waitingTeam'

export type WaitingTeamCar = FloorBoardRow & { model: string | null; dealerCode: string }

/** True when the Floor v2 database update is not installed yet. */
export function isFloorV2NotInstalled(e: { code?: string; message?: string } | null | undefined): boolean {
  const code = String(e?.code ?? '')
  if (['PGRST202', '42883', 'PGRST205', '42P01'].includes(code)) return true
  return /bodyshop_floor_(board|assign|set_damage_size)/i.test(String(e?.message ?? ''))
    && /does not exist|could not find|schema cache/i.test(String(e?.message ?? ''))
}

/** Every car on the floor with its status; null when Floor v2 is not installed. */
export async function fetchFloorBoardForTeam(): Promise<WaitingTeamCar[] | null> {
  const { data, error } = await supabase.rpc('bodyshop_floor_board')
  if (error) {
    if (isFloorV2NotInstalled(error)) return null
    throw new Error(error.message || 'Could not load the floor.')
  }
  const rows = (data ?? []) as FloorBoardRow[]
  if (!rows.length) return []

  // SA code (for the dealer code a new assignment row needs) and the model, as the classic floor screen does.
  const ids = rows.map((r) => r.repair_card_id)
  const { data: cards } = await supabase
    .from('bodyshop_repair_cards')
    .select('id, sa_employee_code')
    .in('id', ids)
  const saById = new Map<number, string | null>((cards ?? []).map((c: { id: number; sa_employee_code: string | null }) => [c.id, c.sa_employee_code]))

  const entryIds = [...new Set(rows.map((r) => r.reception_entry_id).filter((v): v is number => v != null))]
  const entryById = new Map<number, { model: string | null; dealer_code: string | null }>()
  for (let i = 0; i < entryIds.length; i += 100) {
    const { data: entries } = await supabase.rpc('get_reception_entries_by_ids', { p_ids: entryIds.slice(i, i + 100) })
    for (const e of (entries ?? []) as { id: number; model: string | null; dealer_code: string | null }[]) {
      entryById.set(Number(e.id), { model: e.model ?? null, dealer_code: e.dealer_code ?? null })
    }
  }

  return rows.map((r) => {
    const entry = r.reception_entry_id != null ? entryById.get(Number(r.reception_entry_id)) : undefined
    return {
      ...r,
      model: entry?.model ?? null,
      dealerCode: resolveBodyshopAssignmentDealerCode({
        dealer_code: entry?.dealer_code ?? null,
        sa_employee_code: saById.get(r.repair_card_id) ?? null,
        branch: r.branch,
      }),
    }
  })
}

/** Active bodyshop floor staff (same list as the classic floor screen). */
export async function fetchFloorTeamEmployees(): Promise<TeamEmployee[]> {
  const { data, error } = await supabase
    .from('employee_master')
    .select('employee_code, employee_name, role')
    .eq('is_active', true)
    .or(BODYSHOP_FLOOR_EMPLOYEE_MASTER_OR_FILTER)
    .order('employee_name')
    .limit(400)
  if (error) throw new Error(error.message || 'Could not load the staff list.')
  const seen = new Set<string>()
  const out: TeamEmployee[] = []
  for (const e of (data ?? []) as { employee_code: string | null; employee_name: string | null; role: string | null }[]) {
    const code = String(e.employee_code ?? '').trim().toUpperCase()
    if (!code || seen.has(code)) continue
    seen.add(code)
    out.push({ employee_code: code, employee_name: String(e.employee_name ?? code), role: e.role, roles: parseBodyshopFloorRoles(e.role) })
  }
  return out
}

export type TeamSaveResult = { ok: true; saved: number } | { ok: false; saved: number; error: string }

/** Send the changes one by one, in order; stop at the first one the database refuses. */
export async function saveFloorTeam(car: Pick<WaitingTeamCar, 'repair_card_id' | 'dealerCode'>, changes: TeamChange[]): Promise<TeamSaveResult> {
  let saved = 0
  for (const c of changes) {
    const res = c.kind === 'size'
      ? await supabase.rpc('bodyshop_floor_set_damage_size', { p_card_id: car.repair_card_id, p_size: c.size })
      : await supabase.rpc('bodyshop_floor_assign', {
          p_card_id: car.repair_card_id,
          p_job: c.job,
          p_slot: c.part,
          p_employee_code: c.code,
          p_not_needed_reason: c.reason,
          p_dealer_code: car.dealerCode,
        })
    const what = c.kind === 'size' ? 'Damage size' : c.label
    if (res.error) return { ok: false, saved, error: `${what}: ${res.error.message || 'not saved.'}` }
    const body = (res.data ?? {}) as { ok?: boolean; error?: string }
    if (body.ok === false) return { ok: false, saved, error: `${what}: ${body.error ?? 'not saved.'}` }
    saved += 1
  }
  return { ok: true, saved }
}
