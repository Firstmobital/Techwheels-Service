/**
 * navModuleGroups.ts (web)
 * Admin-defined top-nav groups (table: nav_module_groups).
 * Each group = a name + ordered list of nav routes shown in one dropdown.
 */
import { supabase } from '../supabase'

export interface NavModuleGroup {
  id: number
  name: string
  icon: string
  sort_order: number
  routes: string[]
  is_active: boolean
}

export type NavModuleGroupInput = Omit<NavModuleGroup, 'id'>

const COLUMNS = 'id, name, icon, sort_order, routes, is_active'

function normalize(row: Partial<NavModuleGroup>): NavModuleGroup {
  return {
    id: Number(row.id),
    name: String(row.name ?? '').trim(),
    icon: row.icon || 'grid',
    sort_order: Number(row.sort_order ?? 0),
    routes: Array.isArray(row.routes) ? row.routes.filter((r) => typeof r === 'string') : [],
    is_active: row.is_active !== false,
  }
}

/**
 * Groups visible to the current user (active ones; admins also get inactive).
 * Never throws: returns [] if the table is missing or the request fails, so the nav
 * falls back to the ungrouped layout.
 */
export async function listNavModuleGroups(): Promise<NavModuleGroup[]> {
  const { data, error } = await supabase
    .from('nav_module_groups')
    .select(COLUMNS)
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true })
  if (error || !data) {
    if (error) console.warn('[navModuleGroups] list failed:', error.message)
    return []
  }
  return (data as Partial<NavModuleGroup>[]).map(normalize)
}

export async function createNavModuleGroup(input: NavModuleGroupInput): Promise<NavModuleGroup> {
  const { data, error } = await supabase
    .from('nav_module_groups')
    .insert({ ...input, name: input.name.trim() })
    .select(COLUMNS)
    .single()
  if (error) throw new Error(error.message)
  return normalize(data as Partial<NavModuleGroup>)
}

export async function updateNavModuleGroup(id: number, input: NavModuleGroupInput): Promise<NavModuleGroup> {
  const { data, error } = await supabase
    .from('nav_module_groups')
    .update({ ...input, name: input.name.trim() })
    .eq('id', id)
    .select(COLUMNS)
    .single()
  if (error) throw new Error(error.message)
  return normalize(data as Partial<NavModuleGroup>)
}

export async function deleteNavModuleGroup(id: number): Promise<void> {
  const { error } = await supabase.from('nav_module_groups').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

/** Fired after an admin saves/deletes a group so the top nav reloads without a page refresh. */
export const NAV_MODULE_GROUPS_CHANGED_EVENT = 'tw:nav-module-groups-changed'

export function notifyNavModuleGroupsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NAV_MODULE_GROUPS_CHANGED_EVENT))
}
