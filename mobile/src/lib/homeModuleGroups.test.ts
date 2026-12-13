import { describe, expect, it, vi } from 'vitest'

// staffHomeModules imports these for the floor incharge rules; they reach native Expo code
vi.mock('./bodyshopFloorInchargeScope', () => ({ employeeRowIsBodyshopFloorIncharge: () => false }))
vi.mock('./staffMechanicalFloorInchargeAccess', () => ({ shouldUseMechanicalFloorInchargeScreen: () => false }))
import { STAFF_HOME_MODULES, type StaffHomeModule } from './staffHomeModules'
import { groupHomeModules, groupTitle, webRouteOf, type NavModuleGroup } from './homeModuleGroups'

const mod = (key: string): StaffHomeModule => {
  const m = STAFF_HOME_MODULES.find((x) => x.key === key)
  if (!m) throw new Error(key)
  return m
}

// the groups saved on the web today
const WEB_GROUPS: NavModuleGroup[] = [
  { id: 1, name: 'Salary  Manager', sort_order: 1, is_active: true, routes: ['/payroll', '/sa-tracker', '/technician', '/bodyshop-tracker'] },
  { id: 2, name: 'Service Bookings', sort_order: 2, is_active: true, routes: ['/telecalling', '/wa-agent', '/driver-management', '/service-booking', '/post-service-feedback'] },
  { id: 3, name: 'Mechinical', sort_order: 3, is_active: true, routes: ['/service-advisor', '/floor-incharge'] },
  { id: 4, name: 'Accounts', sort_order: 4, is_active: true, routes: ['/busy', '/accounts', '/bodyshop-recovery', '/cash-book'] },
  { id: 5, name: 'Parts management', sort_order: 5, is_active: true, routes: ['/parts-spm'] },
  { id: 6, name: 'CRM Management', sort_order: 6, is_active: true, routes: ['/chat', '/complaints', '/tasks'] },
  { id: 7, name: 'Settings', sort_order: 7, is_active: true, routes: ['/import', '/settings', '/admin'] },
]

const titles = (g: { title: string; modules: StaffHomeModule[] }[]) => g.map((x) => `${x.title}: ${x.modules.map((m) => m.key).join(',')}`)

describe('groupHomeModules', () => {
  it('follows the web groups for an admin who sees every tile', () => {
    expect(titles(groupHomeModules(STAFF_HOME_MODULES, WEB_GROUPS))).toEqual([
      'Salary Manager: technician,sa-tracker',
      'Service Bookings: driver_tasks,telecalling',
      'Mechinical: service-advisor,floor-incharge',
      'Settings: settings',
      'Bodyshop: bodyshop-tracker,bodyshop-step-1,bodyshop-step-2,bodyshop-step-3,bodyshop-step-4,bodyshop-repair,bodyshop-floor,bodyshop-floor-work',
      'Floor tracking for Bodyshop: bodyshop-floor-team,floor-stage-denting,floor-stage-painting,floor-stage-rubbing,floor-stage-fitting,floor-stage-qc,bodyshop-floor-board,bodyshop-my-jobs',
      'Other modules: reception',
    ])
  })

  it('leaves out groups the user has no tiles in', () => {
    const g = groupHomeModules([mod('bodyshop-tracker'), mod('telecalling')], WEB_GROUPS)
    expect(titles(g)).toEqual(['Service Bookings: telecalling', 'Bodyshop: bodyshop-tracker'])
  })

  it('an admin group can take bodyshop pages', () => {
    const groups = [...WEB_GROUPS, { id: 9, name: 'Body shop team', sort_order: 0, is_active: true, routes: ['/bodyshop-repair'] }]
    const g = groupHomeModules([mod('bodyshop-tracker'), mod('bodyshop-floor-work')], groups)
    expect(titles(g)).toEqual(['Body shop team: bodyshop-tracker', 'Bodyshop: bodyshop-floor-work'])
  })

  it('floor stages get their own group, even when an admin group lists the floor page', () => {
    const groups = [...WEB_GROUPS, { id: 9, name: 'Floor', sort_order: 0, is_active: true, routes: ['/bodyshop-floor'] }]
    const g = groupHomeModules([mod('floor-stage-painting'), mod('bodyshop-my-jobs')], groups)
    expect(titles(g)).toEqual(['Floor tracking for Bodyshop: floor-stage-painting,bodyshop-my-jobs'])
  })

  it('skips inactive groups and gives a route to the first group only', () => {
    const groups: NavModuleGroup[] = [
      { id: 1, name: 'Off', sort_order: 1, is_active: false, routes: ['/reception'] },
      { id: 2, name: 'A', sort_order: 2, is_active: true, routes: ['/reception'] },
      { id: 3, name: 'B', sort_order: 3, is_active: true, routes: ['/reception'] },
    ]
    expect(titles(groupHomeModules([mod('reception')], groups))).toEqual(['A: reception'])
  })

  it('no groups (or they failed to load): one plain list', () => {
    expect(titles(groupHomeModules([mod('reception'), mod('telecalling')], []))).toEqual(['Service modules: reception,telecalling'])
  })

  it('a bodyshop floor incharge tile counts as the bodyshop floor page', () => {
    const fi = { ...mod('floor-incharge'), route: '/(tabs)/bodyshop-floor' as const }
    expect(webRouteOf(fi)).toBe('/bodyshop-floor')
    expect(titles(groupHomeModules([fi], WEB_GROUPS))).toEqual(['Bodyshop: floor-incharge'])
  })

  it('cleans group names', () => {
    expect(groupTitle('  Salary   Manager ')).toBe('Salary Manager')
  })
})
