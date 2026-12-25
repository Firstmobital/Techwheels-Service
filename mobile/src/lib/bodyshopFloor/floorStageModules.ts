/**
 * "Floor tracking for Bodyshop" on the app home page: one module per floor stage of the floor board
 * (waiting for a team, denting, painting, fitting & electrical, rubbing & polish, quality check,
 * ready for re-inspection).
 * Each lists the cars at that stage. A worker on that job opens their own job (photos, Done);
 * everyone else opens the car on the floor board.
 */
import type { FloorBoardRow, FloorColumnKey, FloorJobKey } from './floorBoardApp'

export type FloorStageKey = FloorColumnKey

export type FloorStageModule = { key: FloorStageKey; title: string; doing: string; empty: string }

export const FLOOR_STAGE_MODULES: FloorStageModule[] = [
  { key: 'waiting_team', title: 'Waiting for a team', doing: 'Pick the floor incharge and the team', empty: 'Every car on the floor has a team.' },
  { key: 'denting', title: 'Denting', doing: 'Cars being dented now', empty: 'No car is at denting.' },
  { key: 'painting', title: 'Painting', doing: 'Cars being painted now', empty: 'No car is at painting.' },
  { key: 'fitting', title: 'Fitting & electrical', doing: 'Cars at fitting and electrical now', empty: 'No car is at fitting & electrical.' },
  { key: 'rubbing', title: 'Rubbing & polish', doing: 'Cars at rubbing and polish now', empty: 'No car is at rubbing & polish.' },
  { key: 'qc', title: 'Quality check', doing: 'Cars waiting for the incharge’s QC', empty: 'No car is waiting for QC.' },
  { key: 'ready_ri', title: 'Ready for re-inspection', doing: 'Cars at step 6: record the re-inspection, then move to the invoice. Below: cars that passed QC today', empty: 'No car passed QC today.' },
]

export function floorStageModule(v: unknown): FloorStageModule | null {
  const k = String(Array.isArray(v) ? v[0] : v ?? '')
  return FLOOR_STAGE_MODULES.find((m) => m.key === k) ?? null
}

export function rowsAtStage(rows: FloorBoardRow[], key: FloorStageKey): FloorBoardRow[] {
  return rows.filter((r) => r.status.column === key)
}

const WORKER_ROLE: Partial<Record<FloorJobKey, string>> = { denting: 'DENTOR', painting: 'PAINTER', rubbing: 'RUBBING', fitting: 'TECHNICIAN' }
const HELPER_ROLE: Partial<Record<FloorJobKey, string>> = { denting: 'DENTOR_HELPER', painting: 'PAINTER_HELPER', fitting: 'FITTING_HELPER' }

/** The floor role (as in "My jobs today") when the signed-in employee works this car's job at this stage. */
export function myRoleOnStage(row: FloorBoardRow, key: FloorStageKey, myCode: string | null): string | null {
  const code = String(myCode ?? '').trim().toUpperCase()
  if (!code || key === 'waiting_team' || key === 'qc' || key === 'ready_ri') return null
  const job = row.status.jobs.find((j) => j.key === key)
  if (!job) return null
  const same = (c: string | null | undefined) => String(c ?? '').trim().toUpperCase() === code
  if (same(job.worker?.code)) return WORKER_ROLE[key] ?? null
  if (same(job.helper?.code)) return HELPER_ROLE[key] ?? null
  return null
}

/** The floor role when the signed-in employee is an extra worker on this car's job at this stage (DBL-0230). */
export function myExtraRoleOnStage(row: FloorBoardRow, key: FloorStageKey, myCode: string | null): string | null {
  const code = String(myCode ?? '').trim().toUpperCase()
  if (!code || key === 'waiting_team' || key === 'qc' || key === 'ready_ri') return null
  const job = row.status.jobs.find((j) => j.key === key)
  const mine = job?.extra?.find((x) => String(x.code ?? '').trim().toUpperCase() === code)
  if (!mine) return null
  return String(mine.role ?? '').trim().toUpperCase() || WORKER_ROLE[key] || null
}

/** Home tile key → floor stage, for the yellow counts ("Waiting for a team" is its own screen). */
export function floorStageOfTile(key: string): FloorStageKey | null {
  if (key === 'bodyshop-floor-team') return 'waiting_team'
  const m = /^floor-stage-(.+)$/.exec(key)
  return m ? floorStageModule(m[1])?.key ?? null : null
}

/** Cars at each floor stage. */
export function countByStage(rows: FloorBoardRow[]): Partial<Record<FloorStageKey, number>> {
  const out: Partial<Record<FloorStageKey, number>> = {}
  for (const m of FLOOR_STAGE_MODULES) out[m.key] = 0
  for (const r of rows) {
    const k = r.status.column
    if (k in out) out[k] = (out[k] ?? 0) + 1
  }
  return out
}
