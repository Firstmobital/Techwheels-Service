import type { IconName } from '../components/ui/Icon'
import { employeeRowIsBodyshopFloorIncharge } from './bodyshopFloorInchargeScope'
import {
  shouldUseMechanicalFloorInchargeScreen,
  type StaffLinkedEmployeeProfile,
} from './staffMechanicalFloorInchargeAccess'

export type StaffModuleRoute =
  | '/(tabs)/home'
  | '/(tabs)/settings'
  | '/(tabs)/floor-incharge'
  | '/(tabs)/reception'
  | '/(tabs)/telecalling'
  | '/(tabs)/bodyshop-repair'
  | '/bodyshop-tracker'
  | '/bodyshop-steps/1'
  | '/bodyshop-steps/2'
  | '/bodyshop-steps/3'
  | '/bodyshop-steps/4'
  | '/bodyshop-floor-board'
  | '/bodyshop-floor-stage/denting'
  | '/bodyshop-floor-stage/painting'
  | '/bodyshop-floor-stage/rubbing'
  | '/bodyshop-floor-stage/fitting'
  | '/bodyshop-floor-stage/qc'
  | '/(tabs)/bodyshop-floor'
  | '/(tabs)/bodyshop-floor-work'
  | '/(tabs)/bodyshop-my-jobs'
  | '/(tabs)/bodyshop-floor-team'
  | '/(tabs)/driver-tasks'
  | '/(tabs)/alerts'
  | '/(tabs)/chat'
  | '/(tabs)/tasks'
  | '/(tabs)/service-advisor'
  | '/(tabs)/technician'
  | '/(tabs)/sa-tracker'

export type StaffHomeModule = {
  key: string
  label: string
  icon: IconName
  iconBg: string
  description: string
  route?: StaffModuleRoute
}

export const STAFF_HOME_MODULES: StaffHomeModule[] = [
  { key: 'driver_tasks', label: 'Driver Tasks', icon: 'navigation', iconBg: 'bg-emerald-100', description: 'Doorstep pickup & drop navigation', route: '/(tabs)/driver-tasks' },
  { key: 'settings', label: 'Settings', icon: 'settings', iconBg: 'bg-amber-100', description: 'Preferences & device', route: '/(tabs)/settings' },
  { key: 'reception', label: 'Reception', icon: 'check-circle', iconBg: 'bg-green-100', description: 'Vehicle intake & entries', route: '/(tabs)/reception' },
  { key: 'service-advisor', label: 'Service Advisor', icon: 'user', iconBg: 'bg-sky-100', description: 'Mechanical JC · estimate · invoice', route: '/(tabs)/service-advisor' },
  { key: 'technician', label: 'Technician', icon: 'sliders', iconBg: 'bg-teal-100', description: 'Day-wise earnings & income reports', route: '/(tabs)/technician' },
  { key: 'sa-tracker', label: 'SA Tracker', icon: 'presentation', iconBg: 'bg-lime-100', description: 'SA labour earnings & payouts', route: '/(tabs)/sa-tracker' },
  { key: 'floor-incharge', label: 'Floor Incharge', icon: 'grid', iconBg: 'bg-indigo-100', description: 'Technician assignments · bay · status', route: '/(tabs)/floor-incharge' },
  { key: 'telecalling', label: 'Telecalling', icon: 'phone', iconBg: 'bg-cyan-100', description: 'Service reminders · call leads', route: '/(tabs)/telecalling' },
  { key: 'bodyshop-tracker', label: 'Repair Tracker', icon: 'list', iconBg: 'bg-violet-100', description: '9 steps · what is left · move, hold', route: '/bodyshop-tracker' },
  { key: 'bodyshop-step-1', label: '1. Receive the car', icon: 'camera', iconBg: 'bg-violet-100', description: 'Photos · claim form · job card no. · promised date', route: '/bodyshop-steps/1' },
  { key: 'bodyshop-step-2', label: '2. Make the estimate', icon: 'file-text', iconBg: 'bg-violet-100', description: 'Estimate amount & file · customer OK', route: '/bodyshop-steps/2' },
  { key: 'bodyshop-step-3', label: '3. Tell the insurance company', icon: 'send', iconBg: 'bg-violet-100', description: 'Claim intimation no.', route: '/bodyshop-steps/3' },
  { key: 'bodyshop-step-4', label: '4. Survey & approval', icon: 'shield-check', iconBg: 'bg-violet-100', description: 'Documents · survey · approved amount', route: '/bodyshop-steps/4' },
  { key: 'bodyshop-repair', label: 'Bodyshop Repair', icon: 'package', iconBg: 'bg-violet-100', description: 'Accident repair, step by step', route: '/(tabs)/bodyshop-repair' },
  { key: 'bodyshop-floor', label: 'Bodyshop Floor Incharge', icon: 'sliders', iconBg: 'bg-rose-100', description: 'Assign denter, painter & floor team', route: '/(tabs)/bodyshop-floor' },
  // Floor tracking for Bodyshop (own home group), in floor order
  { key: 'bodyshop-floor-team', label: 'Waiting for a team', icon: 'users', iconBg: 'bg-rose-100', description: 'Cars with no team · quick assign', route: '/(tabs)/bodyshop-floor-team' },
  { key: 'floor-stage-denting', label: 'Denting', icon: 'package', iconBg: 'bg-rose-100', description: 'Cars at denting · photos · Done', route: '/bodyshop-floor-stage/denting' },
  { key: 'floor-stage-painting', label: 'Painting', icon: 'edit', iconBg: 'bg-rose-100', description: 'Cars at painting · photos · Done', route: '/bodyshop-floor-stage/painting' },
  { key: 'floor-stage-rubbing', label: 'Rubbing & polish', icon: 'star', iconBg: 'bg-rose-100', description: 'Cars at rubbing & polish · photos · Done', route: '/bodyshop-floor-stage/rubbing' },
  { key: 'floor-stage-fitting', label: 'Fitting & electrical', icon: 'sliders', iconBg: 'bg-rose-100', description: 'Cars at fitting & electrical · photos · Done', route: '/bodyshop-floor-stage/fitting' },
  { key: 'floor-stage-qc', label: 'Quality check', icon: 'shield-check', iconBg: 'bg-rose-100', description: 'Cars waiting for the incharge’s QC', route: '/bodyshop-floor-stage/qc' },
  { key: 'bodyshop-floor-board', label: 'Floor board', icon: 'grid', iconBg: 'bg-rose-100', description: 'Every car on the floor · QC · holds', route: '/bodyshop-floor-board' },
  { key: 'bodyshop-my-jobs', label: 'My jobs today', icon: 'check-circle', iconBg: 'bg-emerald-100', description: 'Start · Done · Problem for your cars', route: '/(tabs)/bodyshop-my-jobs' },
  { key: 'bodyshop-floor-work', label: 'Bodyshop Floor Work', icon: 'edit', iconBg: 'bg-orange-100', description: 'Work update · photos · Done → next step', route: '/(tabs)/bodyshop-floor-work' },
]

/** Menu-only entries (not duplicated as permission-gated modules). */
export const STAFF_DRAWER_ALWAYS: StaffHomeModule[] = [
  { key: 'alerts', label: 'Alerts', icon: 'bell', iconBg: 'bg-slate-100', description: 'Cross-module activity feed', route: '/(tabs)/alerts' },
]

export const STAFF_MODULE_KEY_TO_DB: Record<string, string[]> = {
  settings: ['settings'],
  reception: ['reception'],
  'service-advisor': ['service_advisor'],
  technician: ['technician'],
  'sa-tracker': ['sa_tracker'],
  'floor-incharge': ['floor_incharge'],
  telecalling: ['telecalling'],
  'bodyshop-repair': ['bodyshop_repair'],
  'bodyshop-tracker': ['bodyshop_repair'],
  'bodyshop-step-1': ['bodyshop_repair'],
  'bodyshop-step-2': ['bodyshop_repair'],
  'bodyshop-step-3': ['bodyshop_repair'],
  'bodyshop-step-4': ['bodyshop_repair'],
  'bodyshop-floor': ['bodyshop_floor'],
  'bodyshop-floor-team': ['bodyshop_floor'],
  'bodyshop-floor-board': ['bodyshop_floor'],
  'bodyshop-floor-work': ['bodyshop_floor_work'],
  'floor-stage-denting': ['bodyshop_floor', 'bodyshop_floor_work'],
  'floor-stage-painting': ['bodyshop_floor', 'bodyshop_floor_work'],
  'floor-stage-rubbing': ['bodyshop_floor', 'bodyshop_floor_work'],
  'floor-stage-fitting': ['bodyshop_floor', 'bodyshop_floor_work'],
  'floor-stage-qc': ['bodyshop_floor', 'bodyshop_floor_work'],
  'bodyshop-my-jobs': ['bodyshop_floor_work'],
  tasks: ['task_management'],
  driver_tasks: ['driver_tasks', 'driver_management', 'driver'],
}

/** Body Shop FI often gets legacy `floor_incharge` in Admin; mobile uses `bodyshop_floor` tiles. */
function expandAllowedModulesForBodyshopFloorIncharge(
  allowedModules: Set<string>,
  linkedEmployee?: StaffLinkedEmployeeProfile | null,
): Set<string> {
  if (!linkedEmployee || !employeeRowIsBodyshopFloorIncharge(linkedEmployee)) {
    return allowedModules
  }
  const next = new Set(allowedModules)
  if (next.has('floor_incharge') || next.has('bodyshop_floor')) {
    next.add('bodyshop_floor')
  }
  if (next.has('bodyshop_floor_work') || (next.has('floor_incharge') && next.has('bodyshop_floor'))) {
    next.add('bodyshop_floor_work')
  }
  return next
}

function isLinkedBodyshopFloorIncharge(linkedEmployee?: StaffLinkedEmployeeProfile | null): boolean {
  return Boolean(linkedEmployee && employeeRowIsBodyshopFloorIncharge(linkedEmployee))
}

/** Body Shop FI keeps the home label "Floor Incharge" and opens bodyshop assignment, not mechanical bays. */
function presentFloorInchargeModule(
  module: StaffHomeModule,
  linkedEmployee?: StaffLinkedEmployeeProfile | null,
): StaffHomeModule {
  if (module.key !== 'floor-incharge' || !isLinkedBodyshopFloorIncharge(linkedEmployee)) return module
  return {
    ...module,
    label: 'Floor Incharge',
    description: 'Assign denter, painter & floor team',
    route: '/(tabs)/bodyshop-floor',
  }
}

export function filterStaffHomeModules(
  allowedModules: Set<string>,
  linkedEmployee?: StaffLinkedEmployeeProfile | null,
): StaffHomeModule[] {
  const effectiveAllowed = expandAllowedModulesForBodyshopFloorIncharge(allowedModules, linkedEmployee)
  if (effectiveAllowed.size === 0) return []
  const bodyShopFloorIncharge = isLinkedBodyshopFloorIncharge(linkedEmployee)
  if (effectiveAllowed.has('admin') && !bodyShopFloorIncharge) return [...STAFF_HOME_MODULES]
  return STAFF_HOME_MODULES.filter((module) => {
    if (module.key === 'bodyshop-floor' && bodyShopFloorIncharge) return false
    if (module.key === 'floor-incharge' && bodyShopFloorIncharge) {
      return effectiveAllowed.has('floor_incharge') || effectiveAllowed.has('bodyshop_floor')
    }
    if (module.key === 'floor-incharge' && linkedEmployee) {
      if (!shouldUseMechanicalFloorInchargeScreen(linkedEmployee)) return false
    }
    const dbNames = STAFF_MODULE_KEY_TO_DB[module.key]
    return dbNames ? dbNames.some((name) => effectiveAllowed.has(name)) : false
  }).map((module) => presentFloorInchargeModule(module, linkedEmployee))
}
