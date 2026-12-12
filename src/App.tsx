import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
const AccidentalDashboardApp = lazy(() => import('./prototypes/accidental-dashboard/AccidentalDashboardApp'))
const ImportPage = lazy(() => import('./pages/ImportPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx'))
import { visibleReportCategories } from './pages/reports/categories'
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
import LoginPage from './pages/LoginPage'
const CustomerPortalPage = lazy(() => import('./pages/CustomerPortalPage'))
import { customerEndSession, customerListMyVehicles } from './lib/api/customerAuth'
import { type CustomerVehicle } from './lib/api/customer'
import SignUpPage from './pages/SignUpPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import AuthCallback from './pages/AuthCallback'
import PasswordUpdatePage from './pages/PasswordUpdatePage'
import { locationHasAuthCallbackPayload } from './lib/authCallbackSession'
const AutoDocPage = lazy(() => import('./pages/AutoDocPage'))
const JobCardPage = lazy(() => import('./pages/JobCardPage'))
const ReceptionPage = lazy(() => import('./pages/ReceptionPage'))
const ServiceAdvisorPage = lazy(() => import('./pages/ServiceAdvisorPage'))
const SATrackerPage = lazy(() => import('./pages/SATrackerPage'))
const BodyshopTrackerPage = lazy(() => import('./pages/BodyshopTrackerPage'))
const BodyshopFloorPage = lazy(() => import('./pages/BodyshopFloorPage'))
const BodyshopFloorWorkPage = lazy(() => import('./pages/BodyshopFloorWorkPage'))
const BodyshopFloorWorkVehiclePage = lazy(() => import('./pages/BodyshopFloorWorkVehiclePage'))
const BodyshopRepairPage = lazy(() => import('./pages/BodyshopRepairPage'))
const RepairTrackerPage = lazy(() => import('./pages/bodyshopRepair/RepairTrackerPage'))
const RepairCarPage = lazy(() => import('./pages/bodyshopRepair/CarDetailPage'))
const BodyshopRecoveryPage = lazy(() => import('./pages/BodyshopRecoveryPage'))
const BodyshopRecoveryPreviewPage = lazy(() => import('./pages/BodyshopRecoveryPreviewPage'))
const FloorInchargePage = lazy(() => import('./pages/FloorInchargePage'))
const TechnicianPage = lazy(() => import('./pages/TechnicianPage'))
const PayrollPage = lazy(() => import('./pages/PayrollPage'))
const CREIncentivePage = lazy(() => import('./pages/CREIncentivePage'))
import { Icon } from './components/Icon'
const ComplaintsPage = lazy(() => import('./pages/ComplaintsPage'))
const ComplaintPortalPage = lazy(() => import('./pages/ComplaintPortalPage'))
import {
  listMyComplaintNotifications,
  markAllComplaintNotificationsRead,
  markComplaintNotificationRead,
  type InAppComplaintNotification,
} from './lib/api/complaints'
import {
  helpTicketNotificationPath,
  listMyHelpTicketNotifications,
  markAllHelpTicketNotificationsRead,
  markHelpTicketNotificationRead,
  type InAppHelpTicketNotification,
} from './lib/api/helpTickets'
const EWReminderPage = lazy(() => import('./pages/EWReminderPage'))
const ServiceBookingPage = lazy(() => import('./pages/ServiceBookingPage'))
const WAAgentPage = lazy(() => import('./pages/WAAgentPage'))
const TelecallingPage = lazy(() => import('./pages/TelecallingPage'))
const InsuranceRenewalTelecallingPage = lazy(() => import('./pages/InsuranceRenewalTelecallingPage'))
const WhatsAppAutomationsPage = lazy(() => import('./pages/WhatsAppAutomationsPage'))
const PostServiceFeedbackCREPage = lazy(() => import('./pages/PostServiceFeedbackCREPage'))
const PartsSPMDashboardPage = lazy(() => import('./pages/PartsSPMDashboardPage'))
const DriverManagementPage = lazy(() => import('./pages/DriverManagementPage'))
const BusyAccountingPage = lazy(() => import('./pages/BusyAccountingPage'))
const AccountsPage = lazy(() => import('./pages/AccountsPage'))
const CashBookPage = lazy(() => import('./pages/CashBookPage'))
const ChatPage = lazy(() => import('./pages/ChatPage'))
const TaskManagementPage = lazy(() => import('./pages/TaskManagementPage'))
const VerifyScreenPreview = lazy(() => import('./pages/VerifyScreenPreview'))
const HelpTicketsAdminPage = lazy(() => import('./pages/HelpTicketsAdminPage'))
const MyHelpTicketsPage = lazy(() => import('./pages/help/MyHelpTicketsPage'))
const RaiseHelpTicketPage = lazy(() => import('./pages/help/RaiseHelpTicketPage'))
const HelpTicketDetailPage = lazy(() => import('./pages/help/HelpTicketDetailPage'))
import GetHelpFab from './components/help/GetHelpFab'
import './pages/help/helpTickets.css'
import { hasSupabaseEnv, supabase } from './lib/supabase'
import { onAuthEvent, useAuthSession } from './lib/session'
import { useNavBadges } from './hooks/useNavBadges'
import { sessionCacheClear, sessionCacheGet, sessionCacheSet } from './lib/sessionCache'
import { getDealerScopeContext } from './lib/api/auth'
import { NAV_ITEMS } from './lib/nav/navCatalog'
import {
  listNavModuleGroups,
  NAV_MODULE_GROUPS_CHANGED_EVENT,
  type NavModuleGroup,
} from './lib/api/navModuleGroups'
import { DirtyProvider, useDirty } from './context/DirtyContext'
import { useOnline } from './hooks/useOnline'
import type { User } from '@supabase/supabase-js'

// ─── Nav items ────────────────────────────────────────────────────────────────

type ModuleName =
  | 'job_cards'
  | 'invoices'
  | 'parts_inventory'
  | 'parts_orders'
  | 'parts_consumption'
  | 'employees'
  | 'reports'
  | 'admin'
  | 'autodoc'
  | 'reception'
  | 'service_advisor'
  | 'floor_incharge'
  | 'sa_tracker'
  | 'bodyshop_tracker'
  | 'bodyshop_floor'
  | 'bodyshop_floor_work'
  | 'technician'
  | 'payroll'
  | 'chat'
  | 'complaints'
  | 'help_tickets'
  | 'bodyshop_repair'
  | 'bodyshop_recovery'
  | 'bodyshop_dashboard'
  | 'ew_reminder'
  | 'service_booking'
  | 'driver_management'
  | 'wa_agent'
  | 'telecalling'
  | 'insurance_renewal_telecalling'
  | 'auto_service_reminder'
  | 'cre_incentive'
  | 'post_service_feedback_cre'
  | 'parts_spm'
  | 'busy'
  | 'accounts'
  | 'cash_book'
  | 'task_management'

type AppRoute = '/import' | '/reports' | '/settings' | '/admin' | '/autodoc' | '/reception' | '/service-advisor' | '/floor-incharge' | '/sa-tracker' | '/bodyshop-tracker' | '/bodyshop-floor' | '/bodyshop-floor-work' | '/technician' | '/payroll' | '/chat' | '/tasks' | '/complaints' | '/help-tickets' | '/bodyshop-repair' | '/bodyshop-recovery' | '/bodyshop-dashboard' | '/ew-reminder' | '/service-booking' | '/driver-management' | '/wa-agent' | '/telecalling' | '/insurance-renewal-telecalling' | '/auto-service-reminder' | '/cre-incentive' | '/post-service-feedback' | '/parts-spm' | '/busy' | '/accounts' | '/cash-book'

interface PermissionRow {
  module_name: string
}

const ROUTE_MODULE_MAP: Record<AppRoute, ModuleName[]> = {
  '/import': ['job_cards'],
  // driver_management may open Reports to reach Reports > Drivers only (see visibleReportCategories).
  '/reports': ['reports', 'driver_management'],
  '/settings': ['employees'],
  '/admin': ['admin'],
  '/autodoc': ['autodoc'],
  '/reception': ['reception'],
  '/service-advisor': ['service_advisor'],
  '/floor-incharge': ['floor_incharge'],
  '/sa-tracker': ['sa_tracker'],
  '/bodyshop-tracker': ['bodyshop_tracker'],
  '/bodyshop-floor': ['bodyshop_floor'],
  '/bodyshop-floor-work': ['bodyshop_floor_work'],
  '/technician': ['technician'],
  '/payroll': ['payroll'],
  '/chat': ['chat'],
  '/tasks': ['task_management'],
  '/complaints': ['complaints'],
  '/help-tickets': ['help_tickets'],
  '/bodyshop-repair': ['bodyshop_repair'],
  '/bodyshop-recovery': ['bodyshop_recovery'],
  '/bodyshop-dashboard': ['admin'],
  '/ew-reminder': ['ew_reminder'],
  '/service-booking': ['service_booking'],
  '/driver-management': ['driver_management', 'admin'],
  '/wa-agent': ['wa_agent'],
  '/telecalling': ['telecalling'],
  '/insurance-renewal-telecalling': ['insurance_renewal_telecalling'],
  '/auto-service-reminder': ['auto_service_reminder'],
  '/cre-incentive': ['cre_incentive'],
  '/post-service-feedback': ['post_service_feedback_cre'],
  '/parts-spm': ['parts_spm'],
  '/busy': ['busy'],
  '/accounts': ['accounts'],
  '/cash-book': ['cash_book'],
}

const NAV_GROUP_PREFIX = '__group__:' as const
const BODYSHOP_GROUP_ROUTE = `${NAV_GROUP_PREFIX}bodyshop` as const
const BODYSHOP_ROUTE_PATHS = ['/bodyshop-dashboard', '/bodyshop-tracker', '/bodyshop-floor', '/bodyshop-floor-work', '/bodyshop-repair', '/bodyshop-recovery'] as const

type NavItem = {
  to: AppRoute
  label: string
  icon: string
  key?: string
}

/** A dropdown slot in the top nav: admin-defined group or the default Bodyshop group. */
type GroupNavItem = {
  to: `${typeof NAV_GROUP_PREFIX}${string}`
  label: string
  icon: string
  key: string
  items: NavItem[]
}

type DisplayNavItem = NavItem | GroupNavItem

function isGroupNavItem(item: DisplayNavItem): item is GroupNavItem {
  return item.to.startsWith(NAV_GROUP_PREFIX)
}

/** Label/icon for routes that are not standalone nav items but can sit inside a group. */
const EXTRA_GROUPABLE_ITEMS: NavItem[] = [
  { to: '/bodyshop-dashboard', label: 'Bodyshop Dashboard', icon: 'grid' },
]

const HOME_ROUTE = '/home'

function isPublicAuthPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/signup' || pathname === '/forgot-password' || pathname === '/auth/callback' || pathname.startsWith('/c/')
}

/** Demo preview only. Staff /home stays the workshop dashboard. */
function isCustomerPreviewPath(pathname: string): boolean {
  return pathname === '/customer-preview'
}

function isDemoCustomerVehicle(vehicle: CustomerVehicle | null): boolean {
  if (!vehicle) return false
  return vehicle.id === 0 || vehicle.reg_number === 'RJ-14-EA-2024'
}

const CUSTOMER_PORTAL_PREVIEW_VEHICLE: CustomerVehicle = {
  id: 0,
  reg_number: 'RJ-14-EA-2024',
  owner_name: 'Rahul Sharma',
  owner_phone: '9876543210',
  model: 'Tata Nexon EV Creative Plus',
  variant: 'Empowered Plus LR',
  branch: 'Sitapura Main Workshop',
  service_type: 'Periodic Maintenance & Battery Health',
  jc_number: 'JC-84920',
  sa_name: 'Vikram Singh',
  sa_display_name: 'Vikram Singh (Senior Advisor)',
  km_reading: 14250,
  payment_status: 'Pending',
  gate_pass_issued: false,
  billed_amount: 6450,
  amount_received: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  invoice_done_at: null,
}

function isNavItemActive(pathname: string, route: AppRoute) {
  if (route === '/reports') return pathname.startsWith('/reports')
  return pathname === route || pathname.startsWith(`${route}/`)
}

function hasAnyModuleAccess(allowedModules: Set<string>, modules: readonly ModuleName[]) {
  return modules.some((moduleName) => allowedModules.has(moduleName))
}

/** Match RequireAccess / canAccessPath: admins see all nav + util shortcuts without per-module grants. */
function canAccessNavRoute(allowedModules: Set<string>, route: AppRoute): boolean {
  if (allowedModules.has('admin')) return true
  return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP[route])
}

type UnifiedNavNotification = {
  key: string
  source: 'complaint' | 'help_ticket'
  id: number
  event_type: string
  created_at: string
  read_at: string | null
  seen_at: string | null
  payload: Record<string, unknown> | null
  complaint_id?: number
  ticket_id?: string
  recipient_type?: string
}

function TopNav({
  visibleItems,
  navGroups,
  allowedModules,
  pathname,
  onNavigate,
  onSignOut,
  user,
  isDirty,
  effectiveDealerCode,
  effectiveDealerName,
  impersonating,
  onStopImpersonating,
}: {
  visibleItems: NavItem[]
  navGroups: NavModuleGroup[]
  allowedModules: Set<string>
  pathname: string
  onNavigate: (to: string) => void
  onSignOut: () => void
  user: User | null
  isDirty: boolean
  effectiveDealerCode: string | null
  effectiveDealerName: string | null
  impersonating?: { id: string; email: string; name: string } | null
  onStopImpersonating?: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  // Group expanded inside the "More" menu (separate so the More menu stays open).
  const [overflowGroupOpen, setOverflowGroupOpen] = useState<string | null>(null)
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  const [notificationRows, setNotificationRows] = useState<UnifiedNavNotification[]>([])
  const [notificationLoading, setNotificationLoading] = useState(false)
  const canOpenChat = canAccessNavRoute(allowedModules, '/chat')
  const canOpenTasks = canAccessNavRoute(allowedModules, '/tasks')
  // One get_nav_badges() call per minute, only while the tab is visible.
  const navBadges = useNavBadges(user?.id ?? null)
  const [notificationUnreadOffset, setNotificationUnreadOffset] = useState(0)
  useEffect(() => setNotificationUnreadOffset(0), [navBadges.notifications])
  const notificationUnread = Math.max(0, navBadges.notifications - notificationUnreadOffset)
  const setNotificationUnread = (update: number | ((prev: number) => number)) => {
    const next = typeof update === 'function' ? update(notificationUnread) : update
    setNotificationUnreadOffset(Math.max(0, navBadges.notifications - next))
  }
  const chatUnread = canOpenChat ? navBadges.chat : 0
  const taskBadge = canOpenTasks ? navBadges.taskBadge : 0
  const [windowWidth, setWindowWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  )
  const navRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (navRef.current && !navRef.current.contains(event.target as Node)) {
        setOpen(null)
        setOverflowGroupOpen(null)
        setMobileDrawerOpen(false)
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [])

  const refreshNotificationCount = navBadges.refresh

  const loadNotifications = async () => {
    if (!user) {
      setNotificationRows([])
      return
    }
    setNotificationLoading(true)
    try {
      const [complaintRows, helpRows] = await Promise.all([
        listMyComplaintNotifications(8, 0, false).catch(() => [] as InAppComplaintNotification[]),
        listMyHelpTicketNotifications(8, 0, false).catch(() => [] as InAppHelpTicketNotification[]),
      ])

      const unified: UnifiedNavNotification[] = [
        ...complaintRows.map((row) => ({
          key: `complaint-${row.id}`,
          source: 'complaint' as const,
          id: Number(row.id),
          event_type: row.event_type,
          created_at: row.created_at,
          read_at: row.read_at,
          seen_at: row.seen_at,
          payload: row.payload,
          complaint_id: Number(row.complaint_id),
        })),
        ...helpRows.map((row) => ({
          key: `help-${row.id}`,
          source: 'help_ticket' as const,
          id: Number(row.id),
          event_type: row.event_type,
          created_at: row.created_at,
          read_at: row.read_at,
          seen_at: row.seen_at,
          payload: row.payload,
          ticket_id: row.ticket_id,
          recipient_type: row.recipient_type,
        })),
      ]
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .slice(0, 12)

      setNotificationRows(unified)
    } catch {
      setNotificationRows([])
    } finally {
      setNotificationLoading(false)
    }
  }

  useEffect(() => {
    if (open !== 'notifications') return
    void loadNotifications()
    void refreshNotificationCount()
  }, [open, user?.id])

  const notificationEventLabel = (source: UnifiedNavNotification['source'], eventType: string): string => {
    if (source === 'help_ticket') {
      const map: Record<string, string> = {
        raised: 'Help ticket raised',
        assigned: 'Help ticket assigned',
        status_changed: 'Help ticket updated',
        message_added: 'Help ticket reply',
        resolved: 'Help ticket resolved',
        reopened: 'Help ticket reopened',
        closed: 'Help ticket closed',
        escalated: 'Help ticket escalated',
        held: 'Help ticket on hold',
        sla_breached: 'Help ticket SLA breached',
      }
      return map[eventType] || `Help: ${eventType.replaceAll('_', ' ')}`
    }
    const map: Record<string, string> = {
      raised: 'Complaint raised',
      acknowledged: 'Complaint acknowledged',
      in_progress: 'Complaint in progress',
      resolved: 'Complaint resolved',
      closed: 'Complaint closed',
      escalated: 'Complaint escalated',
      reopened: 'Complaint reopened',
      reassigned: 'Complaint reassigned',
    }
    return map[eventType] || eventType.replaceAll('_', ' ')
  }

  const openNotification = async (row: UnifiedNavNotification) => {
    try {
      if (!row.read_at) {
        if (row.source === 'help_ticket') {
          await markHelpTicketNotificationRead(row.id)
        } else {
          await markComplaintNotificationRead(row.id)
        }
      }
    } catch {
      // Navigation should still proceed even if mark-read fails.
    }

    setNotificationRows((prev) => prev.map((item) => (
      item.key === row.key
        ? { ...item, read_at: item.read_at || new Date().toISOString(), seen_at: item.seen_at || new Date().toISOString() }
        : item
    )))
    setNotificationUnread((prev) => Math.max(0, prev - (row.read_at ? 0 : 1)))

    if (row.source === 'help_ticket') {
      onNavigate(helpTicketNotificationPath({
        ticket_id: row.ticket_id || '',
        recipient_type: row.recipient_type || 'raiser',
      }))
    } else {
      onNavigate('/complaints')
    }
    setOpen(null)
  }

  const markAllNotificationsRead = async () => {
    try {
      await Promise.all([
        markAllComplaintNotificationsRead().catch(() => null),
        markAllHelpTicketNotificationsRead().catch(() => null),
      ])
      setNotificationRows((prev) => prev.map((item) => ({
        ...item,
        read_at: item.read_at || new Date().toISOString(),
        seen_at: item.seen_at || new Date().toISOString(),
      })))
      setNotificationUnread(0)
    } catch {
      // no-op
    }
  }

  useEffect(() => {
    function handleResize() {
      setWindowWidth(window.innerWidth)
    }

    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const maxInlineItems = useMemo(() => {
    if (windowWidth >= 1700) return 8
    if (windowWidth >= 1520) return 7
    if (windowWidth >= 1360) return 6
    if (windowWidth >= 1240) return 5
    return 4
  }, [windowWidth])

  // ── Grouping ──
  // 1. Admin-defined groups (Admin → Module Groups) come first, in their sort order,
  //    each as one dropdown with the modules this user can open.
  // 2. Bodyshop routes not claimed by any admin group stay in the default "Bodyshop"
  //    dropdown, placed where the first Bodyshop item would have been.
  // 3. Everything else stays a plain nav button.
  const navItemByRoute = new Map<string, NavItem>()
  for (const item of [...(NAV_ITEMS as NavItem[]), ...EXTRA_GROUPABLE_ITEMS]) navItemByRoute.set(item.to, item)

  const claimedRoutes = new Set<string>()
  const customGroupItems: GroupNavItem[] = []
  for (const group of navGroups) {
    if (!group.is_active) continue
    const items: NavItem[] = []
    for (const route of group.routes) {
      if (claimedRoutes.has(route)) continue
      claimedRoutes.add(route)
      const item = navItemByRoute.get(route)
      if (item && canAccessNavRoute(allowedModules, item.to)) items.push(item)
    }
    if (items.length === 0) continue
    customGroupItems.push({
      to: `${NAV_GROUP_PREFIX}custom-${group.id}`,
      label: group.name,
      icon: group.icon || 'grid',
      key: `group-${group.id}`,
      items,
    })
  }

  const BODYSHOP_ROUTES_SET = new Set<string>(BODYSHOP_ROUTE_PATHS)
  // Dropdown order: Dashboard → Repair Tracker → …
  const bodyshopDropdownItems: NavItem[] = ([
    { to: '/bodyshop-dashboard', label: 'Dashboard', icon: 'grid', key: 'bodyshop-dashboard' },
    { to: '/bodyshop-repair', label: 'Repair Tracker', icon: 'floor', key: 'bodyshop-repair' },
    { to: '/bodyshop-floor', label: 'Bodyshop Floor', icon: 'floor', key: 'bodyshop-floor' },
    { to: '/bodyshop-floor-work', label: 'Bodyshop Floor Work', icon: 'floor', key: 'bodyshop-floor-work' },
    { to: '/bodyshop-tracker', label: 'Bodyshop', icon: 'floor', key: 'bodyshop-tracker' },
    { to: '/bodyshop-recovery', label: 'Bodyshop Recovery', icon: 'reports', key: 'bodyshop-recovery' },
  ] satisfies NavItem[]).filter((g) => !claimedRoutes.has(g.to) && canAccessNavRoute(allowedModules, g.to as AppRoute))

  const collapsedItems: DisplayNavItem[] = [...customGroupItems]
  let bodyshopGroupInserted = false
  for (const item of visibleItems) {
    if (claimedRoutes.has(item.to)) continue
    if (BODYSHOP_ROUTES_SET.has(item.to)) {
      if (!bodyshopGroupInserted && bodyshopDropdownItems.length > 0) {
        collapsedItems.push({
          to: BODYSHOP_GROUP_ROUTE,
          label: 'Bodyshop',
          icon: 'floor',
          key: 'bodyshop-group',
          items: bodyshopDropdownItems,
        })
        bodyshopGroupInserted = true
      }
      // Individual bodyshop items go inside the group dropdown — skip here.
    } else {
      collapsedItems.push(item)
    }
  }

  const isGroupActive = (group: GroupNavItem) => group.items.some((g) => isNavItemActive(pathname, g.to))

  const inlineItems = collapsedItems.slice(0, maxInlineItems)
  const overflowItems = collapsedItems.slice(maxInlineItems)

  const userName = user?.user_metadata?.full_name || user?.email || 'User'
  const userEmail = user?.email || ''
  const userInitials = userName
    .split(/\s+/)
    .map((part: string) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()

  const dealerName = effectiveDealerName || 'No dealer assigned'
  const dealerCode = effectiveDealerCode || 'NO-DEALER'

  const resolveNavTarget = (to: string) => {
    if (to === '/reports') return '/reports/labour-revenue/service-type-labour-revenue'
    return to
  }

  const navToReportsCategory = (categoryId: string) => onNavigate(`/reports/${categoryId}`)

  function renderNavItem(item: DisplayNavItem) {
    // ── Group dropdown (admin-defined or default Bodyshop) ──
    if (isGroupNavItem(item)) {
      const groupActive = isGroupActive(item)
      const groupOpen = open === item.to
      return (
        <div key={item.key} className="navrel">
          <button
            type="button"
            className={[`navitem`, groupActive ? 'is-active' : '', groupOpen ? 'open' : ''].join(' ').trim()}
            onClick={() => setOpen(groupOpen ? null : item.to)}
          >
            <span className="ic"><Icon name={item.icon} size={17} strokeWidth={1.7} /></span>
            {item.label}
            <Icon name="chevron" size={14} strokeWidth={1.9} className="caret" />
          </button>
          {groupOpen && (
            <div className="menu menu--left">
              <div className="menu__label">{item.label}</div>
              {item.items.map((g) => (
                <button
                  key={g.to}
                  type="button"
                  className={[`menu__item`, isNavItemActive(pathname, g.to) ? 'is-active' : ''].join(' ').trim()}
                  onClick={() => { onNavigate(resolveNavTarget(g.to)); setOpen(null) }}
                >
                  <span className="ic"><Icon name={g.icon} size={16} strokeWidth={1.9} /></span>
                  {g.label}
                  {g.to === '/autodoc' && isDirty && <span className="dirty" title="Unsaved changes" />}
                </button>
              ))}
            </div>
          )}
        </div>
      )
    }

    const active = isNavItemActive(pathname, item.to)
    const hasMenu = item.to === '/reports'

    return (
      <div key={item.to} className="navrel">
        <button
          type="button"
          className={[`navitem`, active ? 'is-active' : '', open === item.to ? 'open' : ''].join(' ').trim()}
          onClick={() => {
            if (!hasMenu) {
              onNavigate(resolveNavTarget(item.to))
              setOpen(null)
              return
            }
            setOpen(open === item.to ? null : item.to)
          }}
        >
          <span className="ic"><Icon name={item.icon} size={17} strokeWidth={1.7} /></span>
          {item.label}
          {item.to === '/autodoc' && isDirty && <span className="dirty" title="Unsaved changes" />}
          {hasMenu && <Icon name="chevron" size={14} strokeWidth={1.9} className="caret" />}
        </button>

        {hasMenu && open === item.to && (
          <div className="menu menu--left">
            <div className="menu__label">Reports categories</div>
            {visibleReportCategories(allowedModules).map((category, idx) => (
              <button
                key={category.id}
                type="button"
                className={[`menu__item`, pathname.startsWith(`/reports/${category.id}`) ? 'is-active' : ''].join(' ').trim()}
                onClick={() => {
                  navToReportsCategory(category.id)
                  setOpen(null)
                }}
              >
                <span className="num">{idx + 1}</span>
                {category.label}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  const overflowActive = overflowItems.some((item) =>
    isGroupNavItem(item) ? isGroupActive(item) : isNavItemActive(pathname, item.to)
  )
  const homeActive = pathname === '/' || pathname.startsWith('/home')

  return (
    <>
    <div ref={navRef}>
      <div className="util">
        <div className="util__dealer">
          <Icon name="building" size={16} strokeWidth={1.7} className="util__ic-muted" />
          <span className="nm">{dealerName}</span>
          <span className="code-badge">
            <Icon name="shield" size={12} strokeWidth={2} />
            {dealerCode}
          </span>
        </div>
        <div className="util__sp" />
        <button type="button" className="util__icon" title="Search">
          <Icon name="search" size={17} strokeWidth={1.9} />
        </button>
        {canOpenTasks && (
          <button
            type="button"
            className={`util__icon${pathname.startsWith('/tasks') ? ' is-active' : ''}`}
            title="Task Management"
            onClick={() => onNavigate('/tasks')}
          >
            <Icon name="check" size={17} strokeWidth={1.9} />
            {taskBadge > 0 && (
              <>
                <span className="dot dot--tasks" />
                <span className="dot-count">{taskBadge > 9 ? '9+' : taskBadge}</span>
              </>
            )}
          </button>
        )}
        {canOpenChat && (
          <>
            <button
              type="button"
              className="util__icon"
              title="Chat"
              onClick={() => onNavigate('/chat')}
            >
              <Icon name="message-circle" size={17} strokeWidth={1.9} />
              {chatUnread > 0 && (
                <>
                  <span className="dot" />
                  <span className="dot-count">{chatUnread > 9 ? '9+' : chatUnread}</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="util__chat-report-btn"
              title="Bodyshop Advisor Chat Reply Time Report"
              onClick={() => onNavigate('/chat?view=reports')}
            >
              Reports
            </button>
          </>
        )}
        <div className="navrel">
          <button
            type="button"
            className="util__icon"
            title="Notifications"
            onClick={() => setOpen(open === 'notifications' ? null : 'notifications')}
          >
            <Icon name="bell" size={17} strokeWidth={1.9} />
            {notificationUnread > 0 && (
              <>
                <span className="dot" />
                <span className="dot-count">{notificationUnread > 9 ? '9+' : notificationUnread}</span>
              </>
            )}
          </button>

          {open === 'notifications' && (
            <div className="menu menu--right-wide util__menu">
              <div className="menu__label">Notifications</div>

              {notificationLoading && (
                <div className="menu__notif-empty">Loading notifications...</div>
              )}

              {!notificationLoading && notificationRows.length === 0 && (
                <div className="menu__notif-empty">No new notifications</div>
              )}

              {!notificationLoading && notificationRows.map((row) => {
                const payloadTicket = String(row.payload?.ticket_number ?? '').trim()
                const when = new Date(row.created_at).toLocaleString()
                const fallbackSub = row.source === 'help_ticket' ? 'Help ticket update' : 'Complaint update'

                return (
                  <button
                    key={row.key}
                    type="button"
                    className={[`menu__item`, `menu__notif-item`, !row.read_at ? 'is-active' : ''].join(' ').trim()}
                    onClick={() => void openNotification(row)}
                  >
                    <span className="ic"><Icon name="bell" size={15} strokeWidth={1.9} /></span>
                    <span className="menu__notif-main">
                      <span className="menu__notif-title">{notificationEventLabel(row.source, row.event_type)}</span>
                      <span className="menu__notif-sub">{payloadTicket || fallbackSub}</span>
                      <span className="menu__notif-time">{when}</span>
                    </span>
                  </button>
                )
              })}

              {notificationRows.length > 0 && (
                <>
                  <div className="menu__sep" />
                  <button type="button" className="menu__item" onClick={() => void markAllNotificationsRead()}>
                    <span className="ic"><Icon name="check" size={15} strokeWidth={2} /></span>
                    Mark all as read
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <span className="util__sep" />
        <span className="util__ver">v1.0 · Firstmobital</span>
      </div>

      <div className="nav">
        <div className="nav__brand">
          <span className="brand">
            <span className="brand__mark"><Icon name="truck" size={19} strokeWidth={2} /></span>
            <span className="brand__name">Techwheels<small>Service</small></span>
          </span>
        </div>

        <button
          type="button"
          className="nav__burger"
          onClick={() => setMobileDrawerOpen((prev) => !prev)}
          aria-label="Toggle menu"
        >
          <Icon name={mobileDrawerOpen ? 'x' : 'menu'} size={20} strokeWidth={2} />
        </button>

        <nav className="nav__items">
          <button
            type="button"
            className={[`navitem`, homeActive ? 'is-active' : ''].join(' ').trim()}
            onClick={() => {
              onNavigate(HOME_ROUTE)
              setOpen(null)
            }}
          >
            <span className="ic"><Icon name="grid" size={17} strokeWidth={1.7} /></span>
            Home
          </button>

          {inlineItems.map((item) => renderNavItem(item))}

          {overflowItems.length > 0 && (
            <div className="navrel">
              <button
                type="button"
                className={[`navitem`, open === 'more' ? 'open' : '', overflowActive ? 'is-active' : ''].join(' ').trim()}
                onClick={() => setOpen(open === 'more' ? null : 'more')}
              >
                <span className="ic"><Icon name="dots" size={17} strokeWidth={1.9} /></span>
                More
                <Icon name="chevron" size={14} strokeWidth={1.9} className="caret" />
              </button>
              {open === 'more' && (
                <div className="menu menu--left">
                  <div className="menu__label">More modules</div>
              {overflowItems.map((item) => {
                if (isGroupNavItem(item)) {
                  const groupOpen = overflowGroupOpen === item.to
                  return (
                    <div key={`${item.key}-overflow`}>
                      <button
                        type="button"
                        className={[`menu__item`, groupOpen ? 'open' : '', isGroupActive(item) ? 'is-active' : ''].join(' ').trim()}
                        onClick={() => setOverflowGroupOpen(groupOpen ? null : item.to)}
                      >
                        <span className="ic"><Icon name={item.icon} size={16} strokeWidth={1.9} /></span>
                        {item.label}
                        <Icon name="chevron" size={13} strokeWidth={1.9} className="caret" />
                      </button>
                      {groupOpen && item.items.map((g) => (
                        <button
                          key={g.to}
                          type="button"
                          className={[`menu__item`, 'menu__item--nested', isNavItemActive(pathname, g.to) ? 'is-active' : ''].join(' ').trim()}
                          onClick={() => { onNavigate(resolveNavTarget(g.to)); setOpen(null); setOverflowGroupOpen(null) }}
                        >
                          <span className="ic"><Icon name={g.icon} size={16} strokeWidth={1.9} /></span>
                          {g.label}
                        </button>
                      ))}
                    </div>
                  )
                }

                return (
                  <button
                    key={item.to}
                    type="button"
                    className={[`menu__item`, isNavItemActive(pathname, item.to) ? 'is-active' : ''].join(' ').trim()}
                    onClick={() => {
                      onNavigate(resolveNavTarget(item.to))
                      setOpen(null)
                    }}
                  >
                    <span className="ic"><Icon name={item.icon} size={16} strokeWidth={1.9} /></span>
                    {item.label}
                  </button>
                )
              })}
                </div>
              )}
            </div>
          )}
        </nav>

        <div className="nav__sp" />

        <div className="navrel">
          <button type="button" className="userchip" onClick={() => setOpen(open === 'user' ? null : 'user')}>
            <span className="avatar">{userInitials || 'U'}</span>
            <span className="ucmeta userchip__meta">
              <span className="nm userchip__nm-nowrap">{userName}</span>
              <span className="rl userchip__rl-nowrap">{dealerCode}</span>
            </span>
            <Icon name="chevron" size={14} strokeWidth={1.9} className="ucmeta userchip__caret" />
          </button>

          {open === 'user' && (
            <div className="menu menu--right-wide">
              <div className="menu__user-head">
                <span className="avatar avatar--lg">{userInitials || 'U'}</span>
                <div className="menu__user-meta">
                  <div className="menu__user-name">{userName}</div>
                  <div className="menu__user-email">{userEmail}</div>
                </div>
              </div>
              <div className="menu__sep" />
              <button type="button" className="menu__item">
                <span className="ic"><Icon name="user" size={16} strokeWidth={1.9} /></span>
                Your profile
              </button>
              <button type="button" className="menu__item">
                <span className="ic"><Icon name="building" size={16} strokeWidth={1.9} /></span>
                {dealerName}
              </button>
              <button type="button" className="menu__item">
                <span className="ic"><Icon name="settings" size={16} strokeWidth={1.9} /></span>
                Preferences
              </button>
              <div className="menu__sep" />
              <button type="button" className="menu__item menu__item--danger" onClick={onSignOut}>
                <span className="ic"><Icon name="signout" size={16} strokeWidth={2} /></span>
                Sign out
              </button>
            </div>
          )}
        </div>

        <div className={['nav__drawer', mobileDrawerOpen ? 'open' : ''].join(' ').trim()}>
          <button
            type="button"
            className={[`navdrawer__item`, homeActive ? 'is-active' : ''].join(' ').trim()}
            onClick={() => {
              onNavigate(HOME_ROUTE)
              setMobileDrawerOpen(false)
              setOpen(null)
            }}
          >
            <span className="ic"><Icon name="grid" size={18} strokeWidth={1.9} /></span>
            Home
          </button>

          {collapsedItems.map((entry) => {
            const renderDrawerItem = (item: NavItem, nested = false) => (
              <button
                key={item.to}
                type="button"
                className={[`navdrawer__item`, nested ? 'navdrawer__item--nested' : '', isNavItemActive(pathname, item.to) ? 'is-active' : ''].join(' ').trim()}
                onClick={() => {
                  onNavigate(resolveNavTarget(item.to))
                  setMobileDrawerOpen(false)
                  setOpen(null)
                }}
              >
                <span className="ic"><Icon name={item.icon} size={18} strokeWidth={1.9} /></span>
                {item.label}
                {item.to === '/autodoc' && isDirty && <span className="dirty dirty--end" />}
              </button>
            )
            if (!isGroupNavItem(entry)) return renderDrawerItem(entry)
            return (
              <div key={`${entry.key}-drawer`} className="navdrawer__group">
                <div className="navdrawer__label">
                  <Icon name={entry.icon} size={14} strokeWidth={1.9} />
                  {entry.label}
                </div>
                {entry.items.map((g) => renderDrawerItem(g, true))}
              </div>
            )
          })}
        </div>
      </div>
    </div>

    {/* ── Impersonation Banner ── */}
    {impersonating && (
      <div style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
        background: 'linear-gradient(90deg, #b45309 0%, #d97706 100%)',
        color: '#fff', display: 'flex', alignItems: 'center',
        gap: '0.75rem', padding: '0.45rem 1.25rem',
        fontSize: '0.8rem', fontWeight: 600, boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
      }}>
        <span style={{ fontSize: '1rem' }}>👁</span>
        <span>
          Viewing as&nbsp;<strong>{impersonating.name || impersonating.email}</strong>
          <span style={{ marginLeft: 8, opacity: 0.8, fontWeight: 400 }}>({impersonating.email})</span>
          <span style={{ marginLeft: 8, opacity: 0.7, fontWeight: 400 }}>— you see exactly what this user sees</span>
        </span>
        <div style={{ flex: 1 }} />
        <button
          onClick={onStopImpersonating}
          style={{
            background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.4)',
            color: '#fff', borderRadius: 6, padding: '0.28rem 0.9rem',
            fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
          }}
        >
          ✕ Exit · Back to Admin
        </button>
      </div>
    )}
    </>
  )
}

function canAccessPath(pathname: string, allowedModules: Set<string>) {
  if (pathname === '/') return true
  if (pathname.startsWith('/home')) return true
  // Admin always has full access to all modules and routes
  if (allowedModules.has('admin')) return true
  if (pathname.startsWith('/reports')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/reports'])
  if (pathname.startsWith('/import')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/import'])
  if (pathname.startsWith('/settings')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/settings'])
  if (pathname.startsWith('/admin')) return true // Admin always reachable (incl. during impersonation)
  if (pathname.startsWith('/autodoc')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/autodoc'])
  if (pathname.startsWith('/reception')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/reception'])
  if (pathname.startsWith('/service-advisor')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/service-advisor'])
  if (pathname.startsWith('/floor-incharge')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/floor-incharge'])
  if (pathname.startsWith('/sa-tracker')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/sa-tracker'])
  if (pathname.startsWith('/bodyshop-tracker')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-tracker'])
  if (pathname.startsWith('/bodyshop-floor-work')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-floor-work'])
  if (pathname.startsWith('/bodyshop-floor')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-floor'])
  if (pathname.startsWith('/technician')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/technician'])
  if (pathname.startsWith('/payroll')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/payroll'])
  if (pathname.startsWith('/chat')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/chat'])
  if (pathname.startsWith('/tasks')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/tasks'])
  if (pathname.startsWith('/complaints')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/complaints'])
  if (pathname.startsWith('/help-tickets')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/help-tickets'])
  // Employee Get Help self-service — auth only; RPCs enforce employee link
  if (pathname.startsWith('/help')) return true
  if (pathname.startsWith('/bodyshop-dashboard')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-dashboard'])
  if (pathname.startsWith('/bodyshop-repair')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-repair'])
  if (pathname.startsWith('/bodyshop-recovery')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/bodyshop-recovery'])
  if (pathname.startsWith('/ew-reminder')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/ew-reminder'])
  if (pathname.startsWith('/service-booking')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/service-booking'])
  if (pathname.startsWith('/driver-management')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/driver-management'])
  if (pathname.startsWith('/wa-agent')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/wa-agent'])
  if (pathname.startsWith('/telecalling')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/telecalling'])
  if (pathname.startsWith('/insurance-renewal-telecalling')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/insurance-renewal-telecalling'])
  if (pathname.startsWith('/auto-service-reminder')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/auto-service-reminder'])
  if (pathname.startsWith('/cre-incentive')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/cre-incentive'])
  if (pathname.startsWith('/post-service-feedback')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/post-service-feedback'])
  if (pathname.startsWith('/parts-spm')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/parts-spm'])
  if (pathname.startsWith('/busy')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/busy'])
  if (pathname.startsWith('/accounts')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/accounts'])
  if (pathname.startsWith('/cash-book')) return hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP['/cash-book'])
  if (pathname.startsWith('/c/')) return true
  if (pathname.startsWith('/reset-password') || pathname.startsWith('/auth/callback') || pathname.startsWith('/forgot-password')) return true
  return false
}

function getDefaultRoute(allowedModules: Set<string>): AppRoute | null {
  const preferenceOrder: AppRoute[] = ['/import', '/reception', '/service-advisor', '/floor-incharge', '/technician', '/reports', '/telecalling', '/settings', '/autodoc', '/admin']
  return preferenceOrder.find((route) => hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP[route]))
    ?? (NAV_ITEMS as NavItem[]).find((item) => hasAnyModuleAccess(allowedModules, ROUTE_MODULE_MAP[item.to]))?.to
    ?? null
}

const ALL_ROUTE_MODULES: ModuleName[] = Array.from(
  new Set(
    (Object.values(ROUTE_MODULE_MAP) as ModuleName[][]).flat(),
  ),
)

function AccessDenied() {
  return (
    <div className="page access-denied">
      <div className="card access-denied__card">
        <div className="card__head">
          <div className="access-denied__head">
            <span className="access-denied__icon"><Icon name="alert" size={20} strokeWidth={1.7} /></span>
            <div>
              <h3>Module access required</h3>
              <div className="sub">Your account is active, but no modules are currently assigned to your role.</div>
            </div>
          </div>
        </div>
        <div className="card__body">
          <p className="access-denied__copy">Contact your administrator to request access to:</p>
          <ul className="access-denied__list">
            <li><strong>Job Cards</strong> - Create and manage service jobs</li>
            <li><strong>Reports</strong> - View cross-module analytics and dashboards</li>
            <li><strong>Employees</strong> - Manage employee master data</li>
            <li><strong>AutoDoc</strong> - Build vehicle documentation and estimates</li>
            <li><strong>Reception</strong> - Capture front-desk intake entries</li>
            <li><strong>Service Advisor</strong> - Work only assigned intake rows</li>
            <li><strong>Floor Incharge</strong> - Assign technicians to open job cards</li>
            <li><strong>Technician</strong> - View assigned rows and day-wise income tracker</li>
          </ul>
          <div className="note note--info access-denied__note">
            <span className="ic"><Icon name="alert" size={16} /></span>
            <div>If you believe this is a mistake, ask your administrator to verify module assignments in Admin.</div>
          </div>
        </div>
      </div>
    </div>
  )
}

function RequireAccess({
  allowedModules,
  modules,
  children,
}: {
  allowedModules: Set<string>
  modules: readonly ModuleName[]
  children: React.ReactNode
}) {
  if (allowedModules.has('admin') || hasAnyModuleAccess(allowedModules, modules)) {
    return <>{children}</>
  }
  return <AccessDenied />
}

function PageLoading() {
  return <div className="min-h-[40vh] flex items-center justify-center"><div className="w-8 h-8 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" /></div>
}

// ─── Auth wrapper ─────────────────────────────────────────────────────────────

function AuthGate({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { ready: authReady, user: sessionUser } = useAuthSession()
  const user: User | null | undefined = authReady ? sessionUser : undefined
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const [authView, setAuthView] = useState<'login' | 'signup' | 'forgot'>('login')
  const [customerVehicle, setCustomerVehicle] = useState<CustomerVehicle | null>(() => {
    try {
      const saved = localStorage.getItem('active_customer_vehicle')
      const parsed = saved ? (JSON.parse(saved) as CustomerVehicle) : null
      if (isDemoCustomerVehicle(parsed)) {
        localStorage.removeItem('active_customer_vehicle')
        localStorage.removeItem('customer_session_token')
        return null
      }
      return parsed
    } catch {
      return null
    }
  })
  const [allCustomerVehicles, setAllCustomerVehicles] = useState<CustomerVehicle[]>([])
  const [customerSessionToken, setCustomerSessionToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem('customer_session_token')
    } catch {
      return null
    }
  })
  // Auth events come from the single app-wide subscription in lib/session (no getSession() here).
  useEffect(() => onAuthEvent((event, session) => {
    const nextUser = session?.user ?? null
    // Keep current module route on tab focus/session refresh.
    const recovery =
      event === 'PASSWORD_RECOVERY' ||
      new URLSearchParams(window.location.hash.replace(/^#/, '')).get('type') === 'recovery'
    if ((event === 'SIGNED_IN' || event === 'PASSWORD_RECOVERY') && nextUser && recovery) {
      navigate('/reset-password', { replace: true })
      return
    }
    if (event === 'SIGNED_IN' && nextUser && isPublicAuthPath(pathnameRef.current)) {
      navigate(HOME_ROUTE, { replace: true })
    }
  }), [navigate])

  useEffect(() => {
    if (!user) return
    setCustomerVehicle(null)
    setAllCustomerVehicles([])
    setCustomerSessionToken(null)
    try {
      localStorage.removeItem('active_customer_vehicle')
      localStorage.removeItem('customer_session_token')
    } catch { /* intentional */ }
  }, [user])

  useEffect(() => {
    if (user || customerVehicle || !customerSessionToken) return
    void customerListMyVehicles(customerSessionToken).then((vehicles) => {
      if (vehicles.length > 0) {
        setCustomerVehicle(vehicles[0])
        setAllCustomerVehicles(vehicles)
        try {
          localStorage.setItem('active_customer_vehicle', JSON.stringify(vehicles[0]))
        } catch { /* intentional */ }
      } else {
        try {
          localStorage.removeItem('customer_session_token')
          localStorage.removeItem('active_customer_vehicle')
        } catch { /* intentional */ }
        setCustomerSessionToken(null)
      }
    })
  }, [user, customerVehicle, customerSessionToken])

  useEffect(() => {
    if (user || customerVehicle) return
    if (location.pathname === '/forgot-password') {
      setAuthView('forgot')
      return
    }
    if (location.pathname === '/signup') {
      setAuthView('signup')
      return
    }
    setAuthView('login')
  }, [location.pathname, user, customerVehicle])

  if (user === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="w-8 h-8 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
      </div>
    )
  }
  const isPreviewCustomer = isCustomerPreviewPath(location.pathname)
  const hasRealCustomerSession = Boolean(
    customerVehicle && customerSessionToken && !isDemoCustomerVehicle(customerVehicle),
  )
  // Logged-in staff always get the workshop app (/home = dashboard with live data).
  const showCustomerPortal = !user && (isPreviewCustomer || hasRealCustomerSession)

  if (showCustomerPortal) {
    const activeVehicle: CustomerVehicle =
      hasRealCustomerSession && customerVehicle
        ? customerVehicle
        : CUSTOMER_PORTAL_PREVIEW_VEHICLE
    return (
      <Suspense fallback={<PageLoading />}>
      <CustomerPortalPage
        vehicle={activeVehicle}
        allVehicles={allCustomerVehicles.length > 0 ? allCustomerVehicles : [activeVehicle]}
        sessionToken={customerSessionToken}
        onLogout={() => {
          void customerEndSession(customerSessionToken)
          localStorage.removeItem('active_customer_vehicle')
          localStorage.removeItem('customer_session_token')
          setCustomerVehicle(null)
          setAllCustomerVehicles([])
          setCustomerSessionToken(null)
          if (isPreviewCustomer) {
            navigate('/', { replace: true })
          }
        }}
        onSelectVehicle={(v) => {
          setCustomerVehicle(v)
          localStorage.setItem('active_customer_vehicle', JSON.stringify(v))
        }}
      />
      </Suspense>
    )
  }

  if (!user) {
    if (authView === 'forgot') {
      return (
        <ForgotPasswordPage
          onSwitchToLogin={() => {
            setAuthView('login')
            navigate(HOME_ROUTE, { replace: true })
          }}
        />
      )
    }

    if (authView === 'signup') {
      return (
        <SignUpPage
          onSwitchToLogin={() => {
            setAuthView('login')
            navigate(HOME_ROUTE, { replace: true })
          }}
        />
      )
    }

    return (
      <LoginPage
        onSwitchToSignUp={() => {
          setAuthView('signup')
          navigate('/signup', { replace: true })
        }}
        onSwitchToForgot={() => {
          setAuthView('forgot')
          navigate('/forgot-password', { replace: true })
        }}
        onCustomerLogin={(veh, all, token) => {
          setCustomerVehicle(veh)
          setAllCustomerVehicles(all)
          setCustomerSessionToken(token)
          localStorage.setItem('active_customer_vehicle', JSON.stringify(veh))
          localStorage.setItem('customer_session_token', token)
        }}
      />
    )
  }

  const mustChangePassword = Boolean(user.user_metadata?.force_password_change)
  const onResetPasswordPage = location.pathname === '/reset-password'

  if (mustChangePassword && !onResetPasswordPage) {
    return <Navigate to="/reset-password" replace />
  }

  return <>{children}</>
}

// ─── Main App ─────────────────────────────────────────────────────────────────

export default function App() {
  return (
    <DirtyProvider>
      <AppInner />
    </DirtyProvider>
  )
}

function AppInner() {
  const location       = useLocation()
  const navigate       = useNavigate()
  const online         = useOnline()
  const { isDirty }    = useDirty()
  const { user } = useAuthSession()
  const [effectiveDealerCode, setEffectiveDealerCode] = useState<string | null>(null)
  const [effectiveDealerName, setEffectiveDealerName] = useState<string | null>(null)
  const [allowedModules, setAllowedModules] = useState<Set<string>>(new Set())
  const [permissionsLoading, setPermissionsLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)

  // ── Impersonation (View-as-user) ─────────────────────────────────────────
  const [impersonating, setImpersonating] = useState<{ id: string; email: string; name: string } | null>(() => {
    try { return JSON.parse(localStorage.getItem('tw_impersonate') || 'null') } catch { return null }
  })

  const startImpersonating = (id: string, email: string, name: string) => {
    const data = { id, email, name }
    localStorage.setItem('tw_impersonate', JSON.stringify(data))
    setImpersonating(data)
  }

  const stopImpersonating = () => {
    localStorage.removeItem('tw_impersonate')
    setImpersonating(null)
  }

  useEffect(() => {
    if (location.pathname === '/') {
      navigate(HOME_ROUTE, { replace: true })
    }
  }, [location.pathname, navigate])

  const userId = user?.id ?? null

  useEffect(() => {
    let mounted = true

    async function loadDealerContext() {
      if (!userId) {
        if (mounted) {
          setEffectiveDealerCode(null)
          setEffectiveDealerName(null)
        }
        return
      }

      const cached = sessionCacheGet<{ dealerCode: string | null; dealerName: string | null }>('dealer', userId)
      if (cached && mounted) {
        setEffectiveDealerCode(cached.dealerCode)
        setEffectiveDealerName(cached.dealerName)
      }

      const resolved = await getDealerScopeContext()
      if (!mounted) return

      if (resolved.data) {
        sessionCacheSet('dealer', userId, { dealerCode: resolved.data.dealerCode, dealerName: resolved.data.dealerName })
        setEffectiveDealerCode(resolved.data.dealerCode)
        setEffectiveDealerName(resolved.data.dealerName)
      } else {
        setEffectiveDealerCode(null)
        setEffectiveDealerName(null)
      }
    }

    void loadDealerContext()

    return () => {
      mounted = false
    }
  }, [userId])

  useEffect(() => {
    let mounted = true

    async function loadAccess() {
      if (!userId) {
        if (mounted) {
          setAllowedModules(new Set())
          setPermissionsLoading(false)
        }
        return
      }

      // Paint from this tab's cached permissions at once; refresh them in the background.
      const cachedAccess = sessionCacheGet<{ modules: string[]; isAdmin: boolean }>('access', userId)
      if (cachedAccess && mounted) {
        setAllowedModules(new Set(cachedAccess.modules))
        setIsAdmin(cachedAccess.isAdmin)
        setPermissionsLoading(false)
      } else {
        setPermissionsLoading(true)
      }

      const [{ data: profile }, { data: permissionRows }] = await Promise.all([
        supabase.from('users').select('role').eq('id', userId).maybeSingle(),
        supabase.rpc('get_all_my_permissions'),
      ])

      const nextModules = new Set<string>(((permissionRows ?? []) as PermissionRow[]).map((row) => row.module_name))

      const userRole = (profile?.role || user?.user_metadata?.role || '').toLowerCase()

      if (userRole === 'admin') {
        if (mounted) setIsAdmin(true)
        ALL_ROUTE_MODULES.forEach((moduleName) => nextModules.add(moduleName))
        nextModules.add('admin')
        nextModules.add('driver_management')
        nextModules.add('service_booking')
        nextModules.add('task_management')

        const { data: activeModules } = await supabase
          .from('modules')
          .select('name')
          .eq('is_active', true)
        ;(activeModules ?? []).forEach((moduleRow) => {
          if (moduleRow.name) {
            nextModules.add(moduleRow.name)
          }
        })
      }

      if (mounted) {
        sessionCacheSet('access', userId, { modules: [...nextModules], isAdmin: userRole === 'admin' })
        setAllowedModules(nextModules)
        setPermissionsLoading(false)
      }
    }

    // When impersonating: fetch that user's permissions via service role
    async function loadImpersonatedAccess() {
      if (!userId || !impersonating) return
      setPermissionsLoading(true)
      try {
        const { data: rows } = await supabase
          .rpc('get_permissions_for_user', { target_user_id: impersonating.id })
        const modules = new Set<string>(((rows ?? []) as PermissionRow[]).map((r) => r.module_name))
        if (mounted) {
          setAllowedModules(modules)
          setPermissionsLoading(false)
        }
      } catch {
        if (mounted) setPermissionsLoading(false)
      }
    }

    if (impersonating) {
      void loadImpersonatedAccess()
    } else {
      void loadAccess()
    }

    return () => {
      mounted = false
    }
  }, [userId, impersonating])

  const handleSignOut   = () => {
    sessionCacheClear()
    return supabase.auth.signOut()
  }
  const defaultRoute    = useMemo(() => getDefaultRoute(allowedModules), [allowedModules])
  const canSeeCurrentPath = useMemo(
    () => canAccessPath(location.pathname, allowedModules),
    [allowedModules, location.pathname],
  )

  const [navGroups, setNavGroups] = useState<NavModuleGroup[]>([])
  useEffect(() => {
    if (!userId) {
      setNavGroups([])
      return
    }
    let active = true
    const cachedGroups = sessionCacheGet<NavModuleGroup[]>('nav_groups', userId)
    if (cachedGroups) setNavGroups(cachedGroups)
    const load = () => {
      void listNavModuleGroups().then((rows) => {
        if (!active) return
        sessionCacheSet('nav_groups', userId, rows)
        setNavGroups(rows)
      })
    }
    load()
    window.addEventListener(NAV_MODULE_GROUPS_CHANGED_EVENT, load)
    return () => {
      active = false
      window.removeEventListener(NAV_MODULE_GROUPS_CHANGED_EVENT, load)
    }
  }, [userId])

  const visibleNavItems = useMemo(
    () => (NAV_ITEMS as NavItem[]).filter((item) => canAccessNavRoute(allowedModules, item.to)),
    [allowedModules],
  )

  if (!hasSupabaseEnv) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-100 px-6 py-10">
        <div className="w-full max-w-2xl rounded-xl border border-amber-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold text-gray-900">Supabase config missing</h1>
          <p className="mt-2 text-sm text-gray-600">
            Create a <span className="font-mono">.env.local</span> file in the project root with:
          </p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-gray-900 p-4 text-xs text-gray-100">
{`VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key`}
          </pre>
          <p className="mt-3 text-xs text-gray-500">After saving, restart the dev server.</p>
        </div>
      </div>
    )
  }

  if (location.pathname === '/auth/callback' || locationHasAuthCallbackPayload()) return <AuthCallback />

  if (location.pathname === '/reset-password') {
    return (
      <AuthGate>
        <PasswordUpdatePage />
      </AuthGate>
    )
  }

  if (location.pathname.startsWith('/c/')) {
    return (
      <Suspense fallback={<PageLoading />}>
      <Routes>
        <Route path="/verify-preview" element={<VerifyScreenPreview />} />
        <Route path="/c/:token" element={<ComplaintPortalPage />} />
        <Route path="*" element={<Navigate to={HOME_ROUTE} replace />} />
      </Routes>
      </Suspense>
    )
  }

  if (permissionsLoading) {
    return (
      <AuthGate>
        <div className="min-h-screen flex items-center justify-center bg-gray-50">
          <div className="w-8 h-8 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
        </div>
      </AuthGate>
    )
  }

  return (
    <AuthGate>
      <div className="app">
        {!online && (
          <div className="flex items-center justify-center gap-2 bg-amber-500 px-4 py-2 text-xs font-semibold text-white">
            <Icon name="alert" size={15} strokeWidth={2.2} />
            You're offline - changes will sync when reconnected
          </div>
        )}

        <TopNav
          visibleItems={visibleNavItems}
          navGroups={navGroups}
          allowedModules={allowedModules}
          pathname={location.pathname}
          onNavigate={(to) => navigate(to)}
          onSignOut={handleSignOut}
          user={user}
          isDirty={isDirty}
          effectiveDealerCode={effectiveDealerCode}
          effectiveDealerName={effectiveDealerName}
          impersonating={impersonating}
          onStopImpersonating={stopImpersonating}
        />

        {userId ? <GetHelpFab /> : null}

        <main className="main">
          <div className={location.pathname.startsWith('/chat') ? 'page page--chat' : 'page'}>
            {!defaultRoute ? (
              <AccessDenied />
            ) : !canSeeCurrentPath ? (
              <AccessDenied />
            ) : (
              <Suspense fallback={<PageLoading />}>
              <Routes>
                <Route index element={<Navigate to={HOME_ROUTE} replace />} />
                <Route path="/" element={<Navigate to={HOME_ROUTE} replace />} />
                <Route
                  path="/home"
                  element={(
                    <DashboardPage
                      visibleModules={visibleNavItems}
                      roleModuleCount={allowedModules.size}
                      onNavigate={(to) => navigate(to)}
                    />
                  )}
                />
                <Route
                  path="/import"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/import']}>
                      <ImportPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/reports"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/reports']}>
                      <Navigate to="/reports/labour-revenue" replace />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/reports/:categoryId"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/reports']}>
                      <ReportsPage allowedModules={allowedModules} />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/reports/:categoryId/:reportId"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/reports']}>
                      <ReportsPage allowedModules={allowedModules} />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/settings"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/settings']}>
                      <SettingsPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/admin"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/admin']}>
                      <AdminPage onViewAsUser={isAdmin ? startImpersonating : undefined} />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/reception"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/reception']}>
                      <ReceptionPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/service-advisor"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/service-advisor']}>
                      <ServiceAdvisorPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/floor-incharge"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/floor-incharge']}>
                      <FloorInchargePage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/sa-tracker"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/sa-tracker']}>
                      <SATrackerPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-tracker"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-tracker']}>
                      <BodyshopTrackerPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-floor"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-floor']}>
                      <BodyshopFloorPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-floor-work/v/:vehicleKey"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-floor-work']}>
                      <BodyshopFloorWorkVehiclePage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-floor-work"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-floor-work']}>
                      <BodyshopFloorWorkPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/technician"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/technician']}>
                      <TechnicianPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/payroll"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/payroll']}>
                      <PayrollPage />
                    </RequireAccess>
                  )}
                />
                <Route path="/reset-password" element={<PasswordUpdatePage />} />
                <Route
                  path="/autodoc"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/autodoc']}>
                      <AutoDocPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/autodoc/:id"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/autodoc']}>
                      <JobCardPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/chat"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/chat']}>
                      <ChatPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/tasks"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/tasks']}>
                      <TaskManagementPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/complaints"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/complaints']}>
                      <ComplaintsPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/help-tickets"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/help-tickets']}>
                      <HelpTicketsAdminPage />
                    </RequireAccess>
                  )}
                />
                <Route path="/help/tickets" element={<MyHelpTicketsPage />} />
                <Route path="/help/tickets/new" element={<RaiseHelpTicketPage />} />
                <Route path="/help/tickets/:id" element={<HelpTicketDetailPage />} />
                <Route
                  path="/bodyshop-dashboard"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-dashboard']}>
                      <AccidentalDashboardApp basePath="/bodyshop-dashboard" />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-repair"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-repair']}>
                      <BodyshopRepairPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-repair/board"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-repair']}>
                      <RepairTrackerPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-repair/board/car/:id"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-repair']}>
                      <RepairCarPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-recovery/preview"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-recovery']}>
                      <BodyshopRecoveryPreviewPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/bodyshop-recovery"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/bodyshop-recovery']}>
                      <BodyshopRecoveryPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/ew-reminder"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/ew-reminder']}>
                      <EWReminderPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/service-booking"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/service-booking']}>
                      <ServiceBookingPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/wa-agent"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/wa-agent']}>
                      <WAAgentPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/telecalling"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/telecalling']}>
                      <TelecallingPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/insurance-renewal-telecalling"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/insurance-renewal-telecalling']}>
                      <InsuranceRenewalTelecallingPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/auto-service-reminder"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/auto-service-reminder']}>
                      <WhatsAppAutomationsPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/cre-incentive"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/cre-incentive']}>
                      <CREIncentivePage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/post-service-feedback"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/post-service-feedback']}>
                      <PostServiceFeedbackCREPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/parts-spm"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/parts-spm']}>
                      <PartsSPMDashboardPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/driver-management"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/driver-management']}>
                      <DriverManagementPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/busy"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/busy']}>
                      <BusyAccountingPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/accounts"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/accounts']}>
                      <AccountsPage />
                    </RequireAccess>
                  )}
                />
                <Route
                  path="/cash-book"
                  element={(
                    <RequireAccess allowedModules={allowedModules} modules={ROUTE_MODULE_MAP['/cash-book']}>
                      <CashBookPage />
                    </RequireAccess>
                  )}
                />
                <Route path="*" element={<Navigate to={HOME_ROUTE} replace />} />
              </Routes>
              </Suspense>
            )}
          </div>
        </main>

      </div>
    </AuthGate>
  )
}
