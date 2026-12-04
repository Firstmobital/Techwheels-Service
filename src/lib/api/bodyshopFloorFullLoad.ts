import { supabase } from '../supabase'

const TABLE_PAGE = 1000

/** Active cards on floor stages 11–14. Does not download delivered history. */
const LIVE_FLOOR_STAGE_OR =
  'and(overall_status.eq.active,operational_stage.gte.11,operational_stage.lte.14),and(overall_status.eq.active,operational_stage.is.null,current_stage.gte.11,current_stage.lte.14),and(overall_status.is.null,operational_stage.gte.11,operational_stage.lte.14),and(overall_status.is.null,operational_stage.is.null,current_stage.gte.11,current_stage.lte.14)'

export async function fetchLiveFloorStageCards<T = Record<string, unknown>>(select: string): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += TABLE_PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select(select)
      .or(LIVE_FLOOR_STAGE_OR)
      .order('id', { ascending: false })
      .range(from, from + TABLE_PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as T[]
    all.push(...batch)
    if (batch.length < TABLE_PAGE) break
  }
  return all
}

/** PostgREST max-rows — walk `.range()` until exhausted. */
export async function fetchBodyshopRepairCardsAllPages<T = Record<string, unknown>>(
  select: string,
): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += TABLE_PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select(select)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + TABLE_PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as T[]
    all.push(...batch)
    if (batch.length < TABLE_PAGE) break
  }
  return all
}

export async function fetchActiveBodyshopAssignmentsAllPages<T = Record<string, unknown>>(): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += TABLE_PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_assignments')
      .select('*')
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + TABLE_PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as T[]
    all.push(...batch)
    if (batch.length < TABLE_PAGE) break
  }
  return all
}

export async function fetchActiveBodyshopSupportAssignmentsAllPages<T = Record<string, unknown>>(): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += TABLE_PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_floor_support_assignments')
      .select('*')
      .eq('is_active', true)
      .order('assigned_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + TABLE_PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as T[]
    all.push(...batch)
    if (batch.length < TABLE_PAGE) break
  }
  return all
}
