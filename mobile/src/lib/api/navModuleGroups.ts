/**
 * Module groups made on the web (Admin → Module Groups, table nav_module_groups).
 * The app home uses the same groups. Never throws: on any error the home shows one plain list.
 */
import { supabase } from '../supabase'
import type { NavModuleGroup } from '../homeModuleGroups'

export async function listNavModuleGroups(): Promise<NavModuleGroup[]> {
  const { data, error } = await supabase
    .from('nav_module_groups')
    .select('id, name, sort_order, routes, is_active')
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true })
  if (error || !data) return []
  return (data as Partial<NavModuleGroup>[]).map((g) => ({
    id: Number(g.id),
    name: String(g.name ?? ''),
    sort_order: Number(g.sort_order ?? 0),
    routes: Array.isArray(g.routes) ? g.routes.filter((r): r is string => typeof r === 'string') : [],
    is_active: g.is_active !== false,
  }))
}
