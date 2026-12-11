/**
 * navCatalog.ts
 * Single list of top-nav modules (route, label, icon). Shared by the top nav (App.tsx)
 * and the Admin "Module Groups" editor so both see the same modules.
 */

export type NavCatalogItem = {
  to: string
  label: string
  icon: string
}

export const NAV_ITEMS: NavCatalogItem[] = [
  { to: '/reception', label: 'Reception', icon: 'reception' },
  { to: '/service-advisor', label: 'Service Advisor', icon: 'admin' },
  { to: '/floor-incharge', label: 'Floor Incharge', icon: 'floor' },
  { to: '/sa-tracker', label: 'SA Tracker', icon: 'user' },
  { to: '/bodyshop-tracker', label: 'Bodyshop', icon: 'floor' },
  { to: '/bodyshop-floor', label: 'Bodyshop Floor', icon: 'floor' },
  { to: '/bodyshop-floor-work', label: 'Bodyshop Floor Work', icon: 'floor' },
  { to: '/technician', label: 'Technician', icon: 'tech' },
  { to: '/payroll', label: 'Payroll', icon: 'reports' },
  { to: '/import', label: 'Imports', icon: 'import' },
  { to: '/busy', label: 'BUSY', icon: 'banknote' },
  { to: '/accounts', label: 'Accounts', icon: 'reports' },
  { to: '/cash-book', label: 'Cash Book', icon: 'banknote' },
  { to: '/reports', label: 'Reports', icon: 'reports' },
  { to: '/autodoc', label: 'AutoDoc', icon: 'autodoc' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
  { to: '/admin', label: 'Admin', icon: 'admin' },

  { to: '/chat', label: 'Chat', icon: 'message-circle' },
  { to: '/tasks', label: 'Tasks', icon: 'check' },
  { to: '/complaints', label: 'Complaints', icon: 'complaints' },
  { to: '/help-tickets', label: 'Help Tickets', icon: 'message-circle' },
  { to: '/bodyshop-repair', label: 'Repair Tracker', icon: 'floor' },
  { to: '/bodyshop-recovery', label: 'Bodyshop Recovery', icon: 'reports' },
  { to: '/ew-reminder', label: 'EW Reminder', icon: 'shield' },
  { to: '/service-booking', label: 'Service Booking', icon: 'calendar' },
  { to: '/wa-agent', label: 'WA AI Agent', icon: 'message-circle' },
  { to: '/telecalling', label: 'Telecalling', icon: 'phone' },
  { to: '/insurance-renewal-telecalling', label: 'Insurance Renewal Telecalling', icon: 'shield' },
  { to: '/auto-service-reminder', label: 'WA Automations', icon: 'bell' },
  { to: '/cre-incentive', label: 'CRE Incentive', icon: 'reports' },
  { to: '/post-service-feedback', label: 'Post Service Feedback', icon: 'message-circle' },
  // Kept at the end of the list on purpose so it always lands in the "More modules"
  // overflow menu (per request) rather than the main inline nav row.
  { to: '/parts-spm', label: 'Parts SPM Dashboard', icon: 'truck' },
  { to: '/driver-management', label: 'Driver Management', icon: 'truck' },
]

/**
 * Every module an admin can put into a group. Includes Bodyshop Dashboard, which is
 * not a standalone nav item (it lives inside the Bodyshop dropdown by default).
 */
export const GROUPABLE_NAV_ITEMS: NavCatalogItem[] = [
  ...NAV_ITEMS,
  { to: '/bodyshop-dashboard', label: 'Bodyshop Dashboard', icon: 'grid' },
]

export const NAV_GROUP_ICON_OPTIONS = [
  'grid', 'floor', 'reports', 'reception', 'admin', 'tech', 'user', 'truck', 'car',
  'shield', 'calendar', 'phone', 'message-circle', 'bell', 'banknote', 'settings',
  'import', 'autodoc', 'complaints', 'list', 'sparkles', 'tag', 'doc', 'sliders',
] as const
