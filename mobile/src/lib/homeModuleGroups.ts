/**
 * Home screen groups, the same as the web top nav: admin-defined groups (Admin → Module Groups,
 * table nav_module_groups) in their order, then the default "Bodyshop" group for bodyshop
 * pages no admin group took, then "Floor tracking for Bodyshop" (the floor stages, floor board and
 * floor jobs; app only), then everything else under "Other modules".
 * The web groups list web routes, so each app tile names the web page it belongs to.
 */
import type { StaffHomeModule, StaffModuleRoute } from './staffHomeModules'

export type NavModuleGroup = { id: number; name: string; sort_order: number; routes: string[]; is_active: boolean }

export type HomeModuleGroup<M extends StaffHomeModule = StaffHomeModule> = { key: string; title: string; modules: M[] }

/** App screen → the web page (route) it matches. */
export const WEB_ROUTE_BY_APP_ROUTE: Partial<Record<StaffModuleRoute, string>> = {
  '/(tabs)/driver-tasks': '/driver-management',
  '/(tabs)/settings': '/settings',
  '/(tabs)/reception': '/reception',
  '/(tabs)/service-advisor': '/service-advisor',
  '/(tabs)/technician': '/technician',
  '/(tabs)/sa-tracker': '/sa-tracker',
  '/(tabs)/floor-incharge': '/floor-incharge',
  '/(tabs)/telecalling': '/telecalling',
  '/(tabs)/chat': '/chat',
  '/(tabs)/tasks': '/tasks',
  // the 9-step Repair Tracker is /bodyshop-repair on the web
  '/bodyshop-tracker': '/bodyshop-repair',
  '/bodyshop-steps/1': '/bodyshop-repair',
  '/bodyshop-steps/2': '/bodyshop-repair',
  '/bodyshop-steps/3': '/bodyshop-repair',
  '/bodyshop-steps/4': '/bodyshop-repair',
  '/(tabs)/bodyshop-repair': '/bodyshop-repair',
  '/(tabs)/bodyshop-floor': '/bodyshop-floor',
  '/(tabs)/bodyshop-floor-work': '/bodyshop-floor',
}

/** App screens of the "Floor tracking for Bodyshop" group, which has no web nav group. */
const FLOOR_TRACKING_ROUTES = new Set<string>([
  '/(tabs)/bodyshop-floor-team',
  '/bodyshop-floor-stage/denting',
  '/bodyshop-floor-stage/painting',
  '/bodyshop-floor-stage/rubbing',
  '/bodyshop-floor-stage/fitting',
  '/bodyshop-floor-stage/qc',
  '/bodyshop-floor-board',
  '/(tabs)/bodyshop-my-jobs',
])

/** Web pages that fall into the default "Bodyshop" group when no admin group takes them. */
const BODYSHOP_WEB_ROUTES = new Set(['/bodyshop-tracker', '/bodyshop-floor', '/bodyshop-repair', '/bodyshop-recovery'])

export function webRouteOf(module: Pick<StaffHomeModule, 'route'>): string | null {
  return (module.route && WEB_ROUTE_BY_APP_ROUTE[module.route]) || null
}

/** "Salary  Manager" → "Salary Manager". */
export function groupTitle(name: string): string {
  return name.replace(/\s+/g, ' ').trim()
}

/**
 * Split the user's home tiles into groups. Tiles keep their own order inside a group.
 * A web route belongs to the first active group (by sort order) that lists it, as on the web.
 * Empty groups are left out.
 */
export function groupHomeModules<M extends StaffHomeModule>(modules: M[], groups: NavModuleGroup[]): HomeModuleGroup<M>[] {
  const ordered = [...groups].filter((g) => g.is_active && groupTitle(g.name)).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
  const groupOfRoute = new Map<string, NavModuleGroup>()
  for (const g of ordered) for (const r of g.routes) if (!groupOfRoute.has(r)) groupOfRoute.set(r, g)

  const byGroup = new Map<number, M[]>()
  const bodyshop: M[] = []
  const floor: M[] = []
  const other: M[] = []
  for (const m of modules) {
    if (m.route && FLOOR_TRACKING_ROUTES.has(m.route)) {
      floor.push(m)
      continue
    }
    const web = webRouteOf(m)
    const g = web ? groupOfRoute.get(web) : undefined
    if (g) {
      byGroup.set(g.id, [...(byGroup.get(g.id) ?? []), m])
    } else if (web && BODYSHOP_WEB_ROUTES.has(web)) {
      bodyshop.push(m)
    } else {
      other.push(m)
    }
  }

  const out: HomeModuleGroup<M>[] = []
  for (const g of ordered) {
    const list = byGroup.get(g.id)
    if (list?.length) out.push({ key: `group-${g.id}`, title: groupTitle(g.name), modules: list })
  }
  if (bodyshop.length) out.push({ key: 'bodyshop', title: 'Bodyshop', modules: bodyshop })
  if (floor.length) out.push({ key: 'floor-tracking', title: 'Floor tracking for Bodyshop', modules: floor })
  if (other.length) out.push({ key: 'other', title: out.length ? 'Other modules' : 'Service modules', modules: other })
  return out
}
