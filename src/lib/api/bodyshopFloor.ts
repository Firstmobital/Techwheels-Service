// Bodyshop Floor v2 (DBL-0210): reads for the floor board. All floor rules live in the database
// (bodyshop_floor_status_of); the web only draws what bodyshop_floor_board() returns.
import { supabase } from '../supabase'
import { getReceptionEntriesByIds } from './reception'
import { isStepsNotInstalledError } from './bodyshopSteps'
import { floorLimitsFrom, type FloorBoardRow, type FloorLimits } from '../bodyshopFloor/board'
import { DEFAULT_CALENDAR, type WorkCalendar } from '../bodyshopSteps/clock'

export type FloorBoardData = {
  rows: FloorBoardRow[]
  models: Map<number, string>
  limits: FloorLimits
  dueSoonPct: number
  calendar: WorkCalendar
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

  return {
    rows,
    models,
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
